// Captions re-timed to an edit's kept parts (plan task 5.3c, board row 5.1c-L1). Caption files stay
// in the original's time, and an edit's render plays its kept clips back to back, each rounded out
// to whole frames as the job clips it, so each read moves the stored file's cues to the edit's
// time. Times are seconds, written out as numbers; a frame is 1/30 s.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { captionVtt, readCaptionCues, type CaptionCue } from "@/lib/media/caption-cues";
import { retimeCaptionCues, retimeCaptionVtt } from "@/lib/media/caption-retime";
import type { KeptSpan } from "@/lib/media/clips";
import { E2_KEPT, LIVE_KEPT } from "../video/fixtures/editor-frames";
import { CAPTION_VTT, EDIT_KEPT, EDITED_CAPTION_VTT } from "./fixtures/captions";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";

const cue = (start: number, end: number, text = "Hi"): CaptionCue => ({ start, end, text });
const timesOf = (cues: readonly CaptionCue[]): number[][] => cues.map(({ start, end }) => [start, end]);
/** One span over the whole of a 10-minute original: every time maps to itself. */
const WHOLE: readonly KeptSpan[] = [{ startMs: 0, endMs: 600_000 }];

it("frame E2's cuts: a cue after Cut 1 moves earlier by the cut's frame-rounded length", () => {
  const cues = [cue(60, 62.5), cue(190, 191), cue(245.5, 246.5), cue(250, 251), cue(720, 722)];
  // The second and third cues are 55.5 s apart in the original and 2.5 s apart in the edit: Cut 1's
  // 53 s, frames 5,760 to 7,350. Unrounded milliseconds would put the first at 48.390.
  expect(timesOf(retimeCaptionCues(cues, E2_KEPT))).toEqual([
    [48.433, 50.933], [164.767, 165.767], [167.267, 168.267], [171.767, 172.767], [546.367, 548.367],
  ]);
});

it("a cue inside a cut part is gone, and one crossing a cut ends at the cut", () => {
  // The first runs into Cut 2, from 520 s, and ends there; the second is inside it; the last ends at
  // the edit's end, 17,321 frames.
  expect(timesOf(retimeCaptionCues([cue(519, 521), cue(520.5, 530), cue(750.5, 755)], E2_KEPT))).toEqual([
    [400.6, 401.6], [576.867, 577.367],
  ]);
  // "a" is inside the trim, "e" inside Cut 1 and "h" after the end. "d" spans all of Cut 1 and keeps
  // its words: a cue is kept or dropped whole (the known limit).
  const cues = [
    cue(1, 3, "a"), cue(2, 6, "b"), cue(190, 195, "c"), cue(191, 246, "d"), cue(200, 210, "e"), cue(240, 250, "f"), cue(750, 760, "g"),
    cue(752, 755, "h"),
  ];
  const moved = retimeCaptionCues(cues, LIVE_KEPT);
  expect(moved.map(({ text }) => text)).toEqual(["b", "c", "d", "f", "g"]);
  expect(timesOf(moved)).toEqual([[0, 2], [186, 188], [187, 189], [188, 193], [693, 694]]);
});

it("a cue left with under half a millisecond is gone, and one with a whole millisecond stays", () => {
  // The clip starts at frame 32, 1.0667 s: the first cue keeps a third of a millisecond, the second 1.333.
  expect(retimeCaptionCues([cue(1, 1.067, "gone"), cue(1, 1.068, "kept")], [{ startMs: 1_067, endMs: 2_000 }])).toEqual([
    { start: 0, end: 0.001, text: "kept" },
  ]);
});

it("100 clips build up no drift: each window's offset is the sum of the frame-rounded windows before it", () => {
  const indexes = Array.from({ length: 100 }, (_, index) => index);
  // Each clip is 16 frames long, and 14 frames from the next.
  const kept = indexes.map((i) => ({ startMs: 1000 * i + 10, endMs: 1000 * i + 510 }));
  const moved = retimeCaptionCues(indexes.map((i) => cue((1000 * i + 100) / 1000, (1000 * i + 400) / 1000)), kept);
  expect(timesOf(moved)).toEqual(indexes.map((i) => [(Math.round((16000 * i) / 30) + 100) / 1000, (Math.round((16000 * i) / 30) + 400) / 1000]));
  // Unrounded milliseconds would give 49.59.
  expect(timesOf(moved)[99]).toEqual([52.9, 53.2]);
});

it("retimeCaptionVtt writes the re-timed file, or null when no cue is left", () => {
  expect(retimeCaptionVtt(CAPTION_VTT, EDIT_KEPT)).toBe(EDITED_CAPTION_VTT);
  const stored = captionVtt(readCaptionCues(CAPTION_VTT));
  expect(retimeCaptionVtt(stored, WHOLE)).toBe(stored);
  expect([
    retimeCaptionVtt(CAPTION_VTT, [{ startMs: 8_000, endMs: 600_000 }]), retimeCaptionVtt(CAPTION_VTT, []), retimeCaptionVtt("WEBVTT\n", EDIT_KEPT),
  ]).toEqual([null, null, null]);
});

it("escaped text stays escaped once", () => {
  const escaped = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nTom &amp; Jerry &lt;3\n";
  expect(retimeCaptionVtt(escaped, WHOLE)).toBe(escaped);
});

it("keeps the given order and overlaps, freezes what it gives and leaves its arguments as they were", () => {
  const cues = [cue(5, 6, "b"), cue(1, 3, "a"), cue(2, 4, "c")];
  const before = structuredClone([cues, WHOLE]);
  const moved = retimeCaptionCues(cues, WHOLE);
  expect(moved).toEqual([cue(5, 6, "b"), cue(1, 3, "a"), cue(2, 4, "c")]);
  expect([moved, ...moved].map((value) => Object.isFrozen(value))).toEqual([true, true, true, true]);
  expect(moved).not.toBe(cues);
  expect([cues, WHOLE]).toEqual(before);
  // Under a map that moves it, so a cue written back or frozen in place would show.
  const given = [cue(5, 6, "b")];
  expect(retimeCaptionCues(given, EDIT_KEPT)).toEqual([cue(2.033, 3.033, "b")]);
  expect([given, Object.isFrozen(given[0])]).toEqual([[cue(5, 6, "b")], false]);
});

it("refuses what it can't read with a TypeError naming cues or spans", () => {
  const badCues: readonly unknown[] = [
    null, [{ start: Number.NaN, end: 1, text: "a" }], [cue(-1, 1)], [cue(0, Number.POSITIVE_INFINITY)], [{ start: 0, end: 1, text: 7 }],
    [{ start: "0", end: 1, text: "a" }],
    // A cue that is no object, and a hole, which the loop reads where map would skip it.
    [null], new Array<unknown>(1),
  ];
  const refusedCues = badCues.map((cues) => isRefusalOf(thrownBy(() => retimeCaptionCues(loose<readonly CaptionCue[]>(cues), EDIT_KEPT)), "cues"));
  expect(refusedCues).toEqual([true, true, true, true, true, true, true, true]);
  const badSpans: readonly unknown[] = [[{ startMs: 1_000, endMs: 2_000 }, { startMs: 0, endMs: 500 }], [{ startMs: 0, endMs: 199 }], null];
  const refusedSpans = badSpans.map((kept) => isRefusalOf(thrownBy(() => retimeCaptionCues([cue(1, 2)], loose<readonly KeptSpan[]>(kept))), "spans"));
  expect(refusedSpans).toEqual([true, true, true]);
  // readCaptionCues' own words.
  expect(isRefusalOf(thrownBy(() => retimeCaptionVtt(loose<string>(7), EDIT_KEPT)), "vtt")).toBe(true);
});

// The browser could load it as caption-cues.ts is loaded, and the windows must be the job's own:
// the editor's unrounded map, in src/lib/video, is outside the core and off by up to two frames.
it("loads only caption-cues.ts, rules.ts and clips.ts, no package, and never editTimeOf", () => {
  const core = join(SRC, "lib", "media");
  const file = join(core, "caption-retime.ts");
  const named = (files: readonly string[]): readonly string[] => files.map((each) => relative(ROOT, each)).sort();
  const { files, packages } = loadsFrom(file);
  expect(named(files)).toEqual(named(["caption-cues.ts", "caption-retime.ts", "clips.ts", "rules.ts"].map((name) => join(core, name))));
  expect(packages).toEqual([]);
  const source = readFileSync(file, "utf8");
  expect([source.includes("editTimeOf"), source.includes("@/lib/video")]).toEqual([false, false]);
});
