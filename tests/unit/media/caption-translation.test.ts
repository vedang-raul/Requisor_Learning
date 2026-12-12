import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";
import {
  captionVtt, cleanCueText, MAX_CAPTION_CUES, MAX_CUE_CHARACTERS, readCaptionCues, type CaptionCue,
} from "@/lib/media/caption-cues";
import { retimeCaptionCues } from "@/lib/media/caption-retime";
import * as captionTranslation from "@/lib/media/caption-translation";
import {
  alignedLines,
  OUTPUT_START,
  outputTotals,
  splitLongCue,
  TRANSLATE_BATCH_BYTES,
  translatedCues,
  translationBatches,
  translationChars,
  type TranslationBatch,
} from "@/lib/media/caption-translation";
import { MIN_KEPT_SPAN_MS, type KeptSpan } from "@/lib/media/clips";
import { MIB } from "@/lib/media/rules";
import { loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";
import { moduleReferences } from "./fixtures/module-references";

// Captions translated one cue per line (FB-LANGS, design 3.4 and task B3, under OQ-B (a)): each
// source cue's words go to Amazon Translate as one line of a batch, each reply is read back line for
// line, and each translated line takes its source cue's times, split into pieces inside them when it
// is over a cue's limit. Pure: nothing here reaches AWS or a database.

// Built from code points, so this file holds no escape a tool could turn raw.
const N_TILDE = String.fromCodePoint(0xf1); // 2 bytes in UTF-8, 1 UTF-16 code unit
const E_ACUTE = String.fromCodePoint(0xe9);
const GRINNING = String.fromCodePoint(0x1f600); // 4 bytes in UTF-8, 2 UTF-16 code units
const RECORD_SEPARATOR = String.fromCharCode(0x1e); // the assistant's action frame
const BELL = String.fromCharCode(0x07);
const DELETE = String.fromCharCode(0x7f);
const NEXT_LINE = String.fromCharCode(0x85);

const cue = (start: number, end: number, text: string): CaptionCue => ({ start, end, text });
const bytesOf = (text: string): number => Buffer.byteLength(text, "utf8");
const pointsOf = (text: string): number => Array.from(text).length;
const timesOf = (cues: readonly CaptionCue[]): number[][] => cues.map(({ start, end }) => [start, end]);
const textsOf = (cues: readonly CaptionCue[]): string[] => cues.map(({ text }) => text);

function present<T>(value: T | null): T {
  if (value === null) throw new Error("expected a value, got null");
  return value;
}

/** The one batch a short list of cues makes. */
function onlyBatch(cues: readonly CaptionCue[]): TranslationBatch {
  const batches = translationBatches(cues, TRANSLATE_BATCH_BYTES);
  expect(batches).toHaveLength(1);
  return batches[0];
}

// mulberry32: the same seed gives the same cases on every run.
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const SYMBOLS: readonly string[] = [..."abcdefghijklmnopqrstuvwxyz", N_TILDE, E_ACUTE, GRINNING];
const symbolOf = (next: () => number): string => SYMBOLS[Math.floor(next() * SYMBOLS.length)];
const wordOf = (next: () => number): string => Array.from({ length: 1 + Math.floor(next() * 11) }, () => symbolOf(next)).join("");

/** A clean line of about length code points: words and single spaces, or one time in ten a run with no space. */
function lineOf(next: () => number, length: number): string {
  if (next() < 0.1) return Array.from({ length }, () => symbolOf(next)).join("");
  const words: string[] = [];
  let size = 0;
  while (size < length) {
    const word = wordOf(next);
    words.push(word);
    size += pointsOf(word) + 1;
  }
  return words.join(" ");
}

/** 1 to 6 kept spans in order, each at least MIN_KEPT_SPAN_MS long, as a cut list holds them. */
function keptSpans(next: () => number): readonly KeptSpan[] {
  const count = 1 + Math.floor(next() * 6);
  return Array.from({ length: count }).reduce<readonly KeptSpan[]>((spans) => {
    const startMs = spans.length === 0 ? Math.floor(next() * 20_000) : spans[spans.length - 1].endMs + Math.floor(next() * 60_000);
    return [...spans, { startMs, endMs: startMs + MIN_KEPT_SPAN_MS + Math.floor(next() * 120_000) }];
  }, []);
}

describe("the batches", () => {
  it("allow 9,000 UTF-8 bytes each, under the 10,000 TranslateText takes", () => {
    expect(TRANSLATE_BATCH_BYTES).toBe(9000);
  });

  it("send one cue as one line, and count its characters", () => {
    const batches = translationBatches([cue(1, 2.5, "Good morning, everyone.")], TRANSLATE_BATCH_BYTES);
    expect(batches).toEqual([{ first: 0, count: 1, text: "Good morning, everyone.", chars: 23 }]);
    expect(translationChars(batches)).toBe(23);
  });

  it("send a 500-code-point cue of 4-byte characters, 2,000 bytes, alone and whole when no neighbour fits beside it", () => {
    const big = GRINNING.repeat(MAX_CUE_CHARACTERS);
    expect([pointsOf(big), bytesOf(big), big.length]).toEqual([500, 2000, 1000]);
    const cues = [cue(0, 1, "Before."), cue(1, 2, big), cue(2, 3, "After.")];
    const batches = translationBatches(cues, 2000);
    expect(batches.map(({ first, count }) => [first, count])).toEqual([[0, 1], [1, 1], [2, 1]]);
    expect([batches[1].text, batches[1].chars]).toEqual([big, 1000]);
    // With room for all three it rides with its neighbours, still one whole line.
    const together = translationBatches(cues, TRANSLATE_BATCH_BYTES);
    expect(together).toHaveLength(1);
    expect(together[0].text.split("\n")).toEqual(["Before.", big, "After."]);
  });

  it("pack many cues, in order and each whole, into as few batches of at most 9,000 bytes as fit", () => {
    const next = seeded(7);
    const cues = Array.from({ length: 3000 }, (_, i) => cue(i, i + 1, lineOf(next, 1 + Math.floor(next() * 480))));
    const batches = translationBatches(cues, TRANSLATE_BATCH_BYTES);
    expect(batches.length).toBeGreaterThan(10);
    // Every cue once, in order: each batch starts where the one before it ended.
    const starts = batches.map((_, i) => batches.slice(0, i).reduce((sum, batch) => sum + batch.count, 0));
    expect(batches.map((batch) => batch.first)).toEqual(starts);
    expect(batches.flatMap((batch) => batch.text.split("\n"))).toEqual(textsOf(cues));
    expect(batches.filter((batch) => bytesOf(batch.text) > TRANSLATE_BATCH_BYTES)).toEqual([]);
    // Packed: no batch but the last could have taken the next cue too.
    const roomy = batches.slice(0, -1)
      .filter((batch) => bytesOf(`${batch.text}\n${cues[batch.first + batch.count].text}`) <= TRANSLATE_BATCH_BYTES);
    expect(roomy).toEqual([]);
    expect(batches.map((batch) => batch.chars)).toEqual(batches.map((batch) => batch.text.length));
  });

  it("count UTF-8 bytes for the limit and UTF-16 code units for the characters: an n with tilde is 2 bytes and 1 unit, an emoji 4 bytes and 2 units", () => {
    const spanish = `Ma${N_TILDE}ana`;
    const smile = `Hola ${GRINNING}`;
    expect([bytesOf(spanish), spanish.length, pointsOf(spanish)]).toEqual([7, 6, 6]);
    expect([bytesOf(smile), smile.length, pointsOf(smile)]).toEqual([9, 7, 6]);
    const cues = [cue(0, 1, spanish), cue(1, 2, smile)];
    // Together they are 7 + 1 + 9 = 17 bytes, so 17 takes both and 16 sends them apart.
    expect(translationBatches(cues, 17).map((batch) => batch.count)).toEqual([2]);
    expect(translationBatches(cues, 16).map((batch) => batch.count)).toEqual([1, 1]);
    // 14 code units, where there are 13 code points: never fewer than the code points.
    expect(translationChars(translationBatches(cues, 17))).toBe(6 + 1 + 7);
    expect(translationChars(translationBatches(cues, 16))).toBe(6 + 7);
  });

  it("count the line breaks between cues, as they are sent", () => {
    const cues = [cue(0, 1, "One."), cue(1, 2, "Two."), cue(2, 3, "Three.")];
    const batches = translationBatches(cues, TRANSLATE_BATCH_BYTES);
    expect(batches.map((batch) => batch.text)).toEqual(["One.\nTwo.\nThree."]);
    expect(translationChars(batches)).toBe(4 + 1 + 4 + 1 + 6);
    // Over several batches the characters are the sum of what each sends.
    const apart = translationBatches(cues, 9);
    expect(apart.map((batch) => batch.text)).toEqual(["One.\nTwo.", "Three."]);
    expect(translationChars(apart)).toBe(9 + 6);
  });

  it("send the decoded plain text a stored file reads as, never its escaped WebVTT", () => {
    const stored = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nTom &amp; Jerry &lt;3\n";
    expect(onlyBatch(readCaptionCues(stored)).text).toBe("Tom & Jerry <3");
  });

  it("send each cue's words as one clean line, so a line break inside a cue can't add a line", () => {
    const batch = onlyBatch([cue(0, 1, `  Two\nlines\there ${RECORD_SEPARATOR} `), cue(1, 2, "Next.")]);
    expect(batch.text).toBe("Two lines here\nNext.");
    expect(batch.count).toBe(2);
  });

  it("are frozen", () => {
    const batches = translationBatches([cue(0, 1, "One."), cue(1, 2, "Two.")], 5);
    expect(Object.isFrozen(batches)).toBe(true);
    expect(batches.every((batch) => Object.isFrozen(batch))).toBe(true);
  });

  it("refuse a cue whose words don't fit the limit, a cue with no words, an entry that isn't a cue, and no cues", () => {
    expect(thrownBy(() => translationBatches([cue(0, 1, "x".repeat(11))], 10))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationBatches([cue(0, 1, ` ${RECORD_SEPARATOR}\t`)], TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationBatches([loose<CaptionCue>({ start: 0, end: 1 })], TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationBatches([loose<CaptionCue>(null)], TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationBatches([], TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationBatches(loose<CaptionCue[]>("One."), TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
  });

  // A stored file never holds one (its cues are checked), but its translation would be refused
  // after every batch was paid for, so the batches refuse it before anything is sent.
  it("refuse a cue that doesn't end after it starts, or whose times aren't 0 or more", () => {
    for (const bad of [cue(1, 1, "Still."), cue(2, 1, "Backwards."), cue(-1, 1, "Early."), cue(0, Number.NaN, "Never.")]) {
      expect(thrownBy(() => translationBatches([cue(0, 1, "Fine."), bad], TRANSLATE_BATCH_BYTES))).toBeInstanceOf(TypeError);
    }
  });

  it.each<unknown>([0, -1, 9001, 1.5, Number.NaN, "9000", null])("refuse a limit of %p: it must be a whole number from 1 to 9,000", (limit) => {
    expect(thrownBy(() => translationBatches([cue(0, 1, "One.")], loose<number>(limit)))).toBeInstanceOf(TypeError);
  });

  it("refuse a list of batches whose characters aren't counts", () => {
    expect(thrownBy(() => translationChars(loose<TranslationBatch[]>(null)))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationChars([loose<TranslationBatch>({ first: 0, count: 1, text: "x", chars: -1 })]))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translationChars([loose<TranslationBatch>(null)]))).toBeInstanceOf(TypeError);
  });
});

describe("a reply", () => {
  const THREE = [cue(0, 1, "One."), cue(1, 2, "Two."), cue(2, 3, "Three.")];

  it("gives the batch's lines, one per cue", () => {
    expect(alignedLines(onlyBatch(THREE), "Uno.\nDos.\nTres.")).toEqual(["Uno.", "Dos.", "Tres."]);
  });

  it("is refused one line short or one line long", () => {
    const batch = onlyBatch(THREE);
    expect(alignedLines(batch, "Uno.\nDos.")).toBeNull();
    expect(alignedLines(batch, "Uno.\nDos.\nTres.\nCuatro.")).toBeNull();
  });

  it("may end with one line break, not two", () => {
    const batch = onlyBatch(THREE);
    expect(alignedLines(batch, "Uno.\nDos.\nTres.\n")).toEqual(["Uno.", "Dos.", "Tres."]);
    expect(alignedLines(batch, "Uno.\nDos.\nTres.\n\n")).toBeNull();
  });

  it("is refused with an empty line, or one that is empty once cleaned, wherever it is", () => {
    const batch = onlyBatch(THREE);
    expect(alignedLines(batch, "Uno.\n\nTres.")).toBeNull();
    expect(alignedLines(batch, `Uno.\n ${RECORD_SEPARATOR}\t \nTres.`)).toBeNull();
    expect(alignedLines(batch, "\nUno.\nDos.")).toBeNull();
    expect(alignedLines(onlyBatch([cue(0, 1, "One.")]), "")).toBeNull();
  });

  it("reads \\r\\n as \\n", () => {
    const batch = onlyBatch(THREE);
    expect(alignedLines(batch, "Uno.\r\nDos.\r\nTres.\r\n")).toEqual(["Uno.", "Dos.", "Tres."]);
    expect(alignedLines(batch, "Uno.\r\nDos.\r\nTres.\r\n\r\n")).toBeNull();
  });

  it("loses U+001E and the other control characters, and folds whitespace, as cleanCueText does", () => {
    const reply = `Ho${RECORD_SEPARATOR}la${BELL}\n\tDos${DELETE}  ${NEXT_LINE}mas \nTres.`;
    expect(alignedLines(onlyBatch(THREE), reply)).toEqual(["Hola", "Dos mas", "Tres."]);
  });

  it("takes &amp; and <b> as plain text: captionVtt escapes them once when the file is written", () => {
    const source = [cue(1, 2, "Tom & Jerry")];
    const batch = onlyBatch(source);
    const lines = present(alignedLines(batch, "Tom &amp; Jerry <b>hola</b>"));
    expect(lines).toEqual(["Tom &amp; Jerry <b>hola</b>"]);
    const vtt = captionVtt(present(translatedCues(source, batch, lines)));
    expect(vtt).toContain("\nTom &amp;amp; Jerry &lt;b&gt;hola&lt;/b&gt;\n");
    expect(textsOf(readCaptionCues(vtt))).toEqual(["Tom &amp; Jerry <b>hola</b>"]);
  });

  it("is refused when it isn't text", () => {
    const batch = onlyBatch(THREE);
    for (const reply of [5, null, undefined, ["Uno.", "Dos.", "Tres."], { toString: () => "Uno.\nDos.\nTres." }]) {
      expect(alignedLines(batch, loose<string>(reply))).toBeNull();
    }
  });

  it("gives a frozen list", () => {
    expect(Object.isFrozen(alignedLines(onlyBatch(THREE), "Uno.\nDos.\nTres."))).toBe(true);
  });

  it("refuses a batch that isn't one", () => {
    for (const batch of [null, { first: 0, count: 0, text: "", chars: 0 }, { first: -1, count: 1, text: "x", chars: 1 }, { first: 0 }]) {
      expect(thrownBy(() => alignedLines(loose<TranslationBatch>(batch), "Uno."))).toBeInstanceOf(TypeError);
    }
  });
});

describe("a long line", () => {
  it("of up to 500 code points stays whole, with its cue's own times", () => {
    const line = `${"a".repeat(499)}${N_TILDE}`;
    expect(splitLongCue(cue(5.25, 7.5, line))).toEqual([cue(5.25, 7.5, line)]);
  });

  it("of 501 code points becomes two pieces, cut at its last space before the limit, back to back inside its cue's time", () => {
    const words = Array.from({ length: 100 }, () => "abcd").join(" ");
    const line = `${words} a`;
    expect(pointsOf(line)).toBe(501);
    const pieces = present(splitLongCue(cue(10, 12, line)));
    expect(textsOf(pieces)).toEqual([words, "a"]);
    expect(pieces.map((piece) => pointsOf(piece.text))).toEqual([499, 1]);
    expect(timesOf(pieces)).toEqual([[10, 11.995], [11.995, 12]]);
  });

  it("is cut so a piece holds up to exactly 500 code points", () => {
    const pieces = present(splitLongCue(cue(0, 2, `${"a".repeat(500)} b`)));
    expect(textsOf(pieces)).toEqual(["a".repeat(500), "b"]);
  });

  it("of 1,600 code points with no space becomes four pieces, cut at 500", () => {
    const pieces = present(splitLongCue(cue(0, 4, "x".repeat(1600))));
    expect(pieces.map((piece) => pointsOf(piece.text))).toEqual([500, 500, 500, 100]);
    expect(timesOf(pieces)).toEqual([[0, 1.25], [1.25, 2.5], [2.5, 3.749], [3.749, 4]]);
  });

  it("with no space is cut between code points, never inside one", () => {
    const pieces = present(splitLongCue(cue(0, 1, GRINNING.repeat(501))));
    expect(textsOf(pieces)).toEqual([GRINNING.repeat(500), GRINNING]);
  });

  it("shares its cue's time by the pieces' lengths, in whole milliseconds", () => {
    const pieces = present(splitLongCue(cue(0, 6, `${"y".repeat(500)} ${"z".repeat(100)}`)));
    // 6,000 ms for 500 and 100 code points: about 5,000 and 1,000 ms.
    expect(timesOf(pieces)).toEqual([[0, 4.999], [4.999, 6]]);
  });

  it("gives each piece at least 1 ms, and null when its cue is too short for that", () => {
    expect(timesOf(present(splitLongCue(cue(0, 0.004, "x".repeat(1600)))))).toEqual([
      [0, 0.001], [0.001, 0.002], [0.002, 0.003], [0.003, 0.004],
    ]);
    expect(splitLongCue(cue(0, 0.003, "x".repeat(1600)))).toBeNull();
    expect(splitLongCue(cue(1, 1, "a"))).toBeNull();
    expect(splitLongCue(cue(2, 1, "a"))).toBeNull();
  });

  it("is cut into the fewest pieces, none empty, none over 500 code points, none with a space at an end, losing only the spaces cut at", () => {
    const next = seeded(42);
    const lines = Array.from({ length: 400 }, () => lineOf(next, 1 + Math.floor(next() * 2000)));
    const problems = lines.flatMap((line, index) => {
      const pieces = textsOf(present(splitLongCue(cue(0, 600, line))));
      const bad = pieces.filter((piece) => piece === "" || pointsOf(piece) > 500 || piece !== cleanCueText(piece));
      // Two neighbours that would fit in one piece would mean one piece more than needed.
      const mergeable = pieces.slice(1).filter((piece, i) => pointsOf(pieces[i]) + 1 + pointsOf(piece) <= 500);
      const lost = pieces.join("").replace(/ /g, "") !== line.replace(/ /g, "");
      return bad.length > 0 || mergeable.length > 0 || lost ? [index] : [];
    });
    expect(problems).toEqual([]);
  });

  it("gives frozen pieces in a frozen list", () => {
    const pieces = present(splitLongCue(cue(0, 4, "x".repeat(1600))));
    expect(Object.isFrozen(pieces)).toBe(true);
    expect(pieces.every((piece) => Object.isFrozen(piece))).toBe(true);
  });

  it("refuses what isn't a cue with words and times of 0 or more", () => {
    for (const value of [
      null, "x", cue(0, 1, ""), cue(0, 1, ` ${RECORD_SEPARATOR} `), cue(Number.NaN, 1, "a"), cue(-1, 1, "a"),
      cue(0, Number.POSITIVE_INFINITY, "a"), { start: 0, end: 1 }, { start: "0", end: 1, text: "a" },
    ]) {
      expect(thrownBy(() => splitLongCue(loose<CaptionCue>(value)))).toBeInstanceOf(TypeError);
    }
  });
});

describe("the translated cues", () => {
  it("take their source cues' starts and ends exactly", () => {
    const stored = "WEBVTT\n\n00:00:01.001 --> 00:00:02.999\nGood morning.\n\n00:01:00.123 --> 00:01:03.456\nLet's begin.\n";
    const cues = readCaptionCues(stored);
    const batch = onlyBatch(cues);
    const translated = present(translatedCues(cues, batch, present(alignedLines(batch, "Buenos dias.\nEmpecemos."))));
    expect(timesOf(translated)).toEqual(timesOf(cues));
    expect(timesOf(translated)).toEqual([[1.001, 2.999], [60.123, 63.456]]);
    expect(textsOf(translated)).toEqual(["Buenos dias.", "Empecemos."]);
  });

  it("are each line's pieces in order, from the batch's own first cue", () => {
    const next = seeded(11);
    const cues = Array.from({ length: 40 }, (_, i) => cue(i * 10, i * 10 + 8, `Cue ${i}.`));
    const batches = translationBatches(cues, 60);
    expect(batches.length).toBeGreaterThan(3);
    const all = batches.flatMap((batch) => {
      const lines = Array.from({ length: batch.count }, () => lineOf(next, 1 + Math.floor(next() * 1200)));
      const expected = lines.flatMap((line, i) => present(splitLongCue({ ...cues[batch.first + i], text: line })));
      expect(translatedCues(cues, batch, lines)).toEqual(expected);
      return expected;
    });
    expect(all.length).toBeGreaterThan(cues.length);
  });

  it("are refused whole when one cue is too short for its pieces", () => {
    const cues = [cue(0, 2, "Fine."), cue(2, 2.003, "Short.")];
    const batch = onlyBatch(cues);
    expect(translatedCues(cues, batch, ["Bien.", "x".repeat(1600)])).toBeNull();
    expect(translatedCues(cues, batch, ["Bien.", "Corto."])).toEqual([cue(0, 2, "Bien."), cue(2, 2.003, "Corto.")]);
  });

  it("are frozen", () => {
    const cues = [cue(0, 4, "Long.")];
    const translated = present(translatedCues(cues, onlyBatch(cues), ["x".repeat(1600)]));
    expect(Object.isFrozen(translated)).toBe(true);
    expect(translated.every((piece) => Object.isFrozen(piece))).toBe(true);
  });

  it("refuse lines that don't match the batch, and a batch outside the cues", () => {
    const cues = [cue(0, 1, "One."), cue(1, 2, "Two.")];
    const batch = onlyBatch(cues);
    expect(thrownBy(() => translatedCues(cues, batch, ["Uno."]))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translatedCues(cues, batch, loose<string[]>("Uno.\nDos.")))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translatedCues(cues, batch, ["Uno.", loose<string>(2)]))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translatedCues(cues.slice(0, 1), batch, ["Uno.", "Dos."]))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translatedCues(loose<CaptionCue[]>(null), batch, ["Uno.", "Dos."]))).toBeInstanceOf(TypeError);
    expect(thrownBy(() => translatedCues([cues[0], loose<CaptionCue>(null)], batch, ["Uno.", "Dos."]))).toBeInstanceOf(TypeError);
  });
});

describe("a cut or a trim", () => {
  // OQ-B (a), decision 3: every translated piece lies inside its own source cue's time, and
  // retimeCaptionCues maps every time through one monotone map, so it drops a piece whenever it
  // drops the piece's source cue. A piece may go where its source stays (it can sit wholly inside a
  // cut part), never the other way.
  it("never keeps a translated caption whose source caption it drops, for random kept spans", () => {
    const next = seeded(20261212);
    const sources = Array.from({ length: 150 }, () => {
      const startMs = Math.floor(next() * 590_000);
      return cue(startMs / 1000, (startMs + 1 + Math.floor(next() * 6000)) / 1000, "Source.");
    });
    const pairs = sources.flatMap((source) => {
      const pieces = splitLongCue({ ...source, text: lineOf(next, 1 + Math.floor(next() * 1600)) });
      return pieces === null ? [] : pieces.map((piece) => ({ source, piece }));
    });
    expect(pairs.length).toBeGreaterThan(sources.length);
    const keeps = (one: CaptionCue, kept: readonly KeptSpan[]): boolean => retimeCaptionCues([one], kept).length === 1;
    const outcomes = Array.from({ length: 200 }, () => keptSpans(next)).flatMap((kept) =>
      pairs.map(({ source, piece }) => ({ source: keeps(source, kept), piece: keeps(piece, kept) })));
    expect(outcomes.filter((one) => one.piece && !one.source)).toEqual([]);
    // Not vacuous: the cuts dropped source cues, and dropped pieces whose source cues stayed.
    expect(outcomes.filter((one) => !one.source).length).toBeGreaterThan(0);
    expect(outcomes.filter((one) => one.source && !one.piece).length).toBeGreaterThan(0);
  });
});

describe("the output totals", () => {
  const fileBytesOf = (cues: readonly CaptionCue[]): number => bytesOf(captionVtt(cues));

  it("start with the file's header alone and no caption", () => {
    expect(OUTPUT_START).toEqual({ captions: 0, bytes: fileBytesOf([]), passed: false });
    expect(Object.isFrozen(OUTPUT_START)).toBe(true);
  });

  it("count the captions and the written file's bytes exactly, batch by batch, as numbers pass 9, 99, 999 and 9,999", () => {
    const next = seeded(3);
    const cues = Array.from({ length: 10_500 }, (_, i) =>
      cue(i, i + 0.9, lineOf(next, i % 500 === 0 ? 501 + Math.floor(next() * 700) : 1 + Math.floor(next() * 40))));
    const { totals, all } = translationBatches(cues, TRANSLATE_BATCH_BYTES).reduce(
      (sum, batch) => {
        const translated = present(translatedCues(cues, batch, present(alignedLines(batch, batch.text))));
        return { totals: outputTotals(sum.totals, translated), all: [...sum.all, ...translated] };
      },
      { totals: OUTPUT_START, all: [] as readonly CaptionCue[] },
    );
    expect(all.length).toBeGreaterThan(10_000);
    expect(totals).toEqual({ captions: all.length, bytes: fileBytesOf(all), passed: false });
    expect(Object.isFrozen(totals)).toBe(true);
  });

  it("pass at 20,001 captions, not at 20,000", () => {
    const tiny = Array.from({ length: MAX_CAPTION_CUES }, (_, i) => cue(i / 1000, (i + 1) / 1000, "a"));
    const at = outputTotals(OUTPUT_START, tiny);
    expect(at).toEqual({ captions: 20_000, bytes: fileBytesOf(tiny), passed: false });
    expect(at.bytes).toBeLessThan(MIB);
    expect(outputTotals(at, [cue(20, 20.001, "a")])).toEqual({ captions: 20_001, bytes: fileBytesOf([...tiny, cue(20, 20.001, "a")]), passed: true });
  });

  it("pass at 1 MiB plus one byte of written file, not at 1 MiB", () => {
    // Full captions of 500 code points, then a last one whose words make the file the size wanted:
    // up to 500 bytes in a's, then n with tilde for 2 bytes a code point, so it stays a caption's size.
    const wordsOf = (bytes: number): string => (bytes <= 500 ? "a".repeat(bytes) : `${"a".repeat(1000 - bytes)}${N_TILDE.repeat(bytes - 500)}`);
    const file = (count: number, last: string): readonly CaptionCue[] => [
      ...Array.from({ length: count }, (_, i) => cue(i, i + 1, "a".repeat(MAX_CUE_CHARACTERS))),
      cue(count, count + 1, last),
    ];
    let count = Math.floor(MIB / 540);
    while (fileBytesOf(file(count + 1, "")) < MIB) count += 1;
    const room = MIB - fileBytesOf(file(count, ""));
    expect(room).toBeGreaterThan(0);
    expect(pointsOf(wordsOf(room + 1))).toBeLessThanOrEqual(MAX_CUE_CHARACTERS);
    const exact = file(count, wordsOf(room));
    expect(fileBytesOf(exact)).toBe(MIB);
    expect(outputTotals(OUTPUT_START, exact)).toEqual({ captions: count + 1, bytes: MIB, passed: false });
    expect(outputTotals(OUTPUT_START, file(count, wordsOf(room + 1)))).toEqual({ captions: count + 1, bytes: MIB + 1, passed: true });
  });

  it("refuse totals that aren't counts, and cues that aren't a list", () => {
    for (const totals of [null, { captions: -1, bytes: 7, passed: false }, { captions: 0, bytes: 1.5, passed: false }, { captions: 0 }]) {
      expect(thrownBy(() => outputTotals(loose<typeof OUTPUT_START>(totals), [cue(0, 1, "a")]))).toBeInstanceOf(TypeError);
    }
    expect(thrownBy(() => outputTotals(OUTPUT_START, loose<CaptionCue[]>(null)))).toBeInstanceOf(TypeError);
  });
});

describe("the module", () => {
  it("loads only caption-cues.ts and rules.ts, and no package: no SDK and no database", () => {
    const core = join(SRC, "lib", "media");
    const file = join(core, "caption-translation.ts");
    const named = (files: readonly string[]): readonly string[] => files.map((one) => relative(ROOT, one)).sort();
    const { files, packages } = loadsFrom(file);
    expect(named(files)).toEqual(named([file, join(core, "caption-cues.ts"), join(core, "rules.ts")]));
    expect(packages).toEqual([]);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    expect(moduleReferences(source)).toEqual(["./caption-cues"]);
  });

  it("exports only functions, numbers and frozen objects", () => {
    const changeable = Object.entries(captionTranslation)
      .filter(([, value]) => !["function", "number"].includes(typeof value) && !Object.isFrozen(value))
      .map(([name]) => name);
    expect(changeable).toEqual([]);
  });
});
