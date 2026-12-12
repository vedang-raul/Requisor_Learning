// The caption languages' words (board row FB-LANGS, task D1), each written out here as the approved
// caption-languages mock writes it (frames L1 to L5, approved by the product owner on 11 Dec), under
// the frame that draws it, never read from the module under test, so a changed word fails. L6 is the
// learner's player, whose "(translated)" the server adds, and L7's words are Part E's, a later round,
// so neither is here. The words the mock reuses from the approved captions and automatic-captions
// mocks are caption-words.ts's: where the module uses one it is the very same string, and its source
// writes none of them, so none can drift from the approved one. Apostrophes are straight, as the mock
// writes them, and this file is plain ASCII.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPTION_LANGUAGE_WORDS, TRANSLATION_CARDS, translateAgainQuestion, translatedText } from "@/lib/captions/caption-language-words";
import { AUTO_CAPTIONS, CARD_BUTTONS, captionCard, removeQuestion, replacesAllText, type CaptionCardKey } from "@/lib/captions/caption-words";

const ROOT = join(__dirname, "..", "..", "..");
const CURLY_QUOTES: readonly string[] = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));

/** L5's title, the red card's first line. */
const FAILED_TITLE = "Couldn't translate the Spanish captions.";

describe("the caption languages' words, as the approved mock draws them", () => {
  it("are the mock's, character for character, under the frame that draws each", () => {
    expect(CAPTION_LANGUAGE_WORDS).toEqual({
      // L1: the settings' two labels, the spoken language's hint after its locked box, and the
      // languages to come, greyed, with the tab bar's chip.
      spokenIn: "Spoken in",
      makeIn: "Make captions in",
      spokenLocked: "Can't be unticked: it's the spoken language.",
      moreLanguages: "More languages",
      comingLater: "Coming later",
      // L1: the line under the boxes, worked out from the ticks: its first sentence alone with only
      // English ticked (L1 c), its second alone once the automatic English is removed (L3's notes).
      fromSound: "English captions are made from the video's sound.",
      translatedFrom: "Spanish captions are translated from the English ones.",
      // L1, L2 a and L5 c: the grey waiting line, while English is being made or couldn't be.
      waiting: "Spanish captions will be translated once the English captions are made.",
      // L2 b and L4 b: the translating line, with A1's spinner.
      translating: "Spanish captions are being translated from the English ones.",
      // L2's notes: the Add form's note when Spanish is chosen, by A1 c's rule.
      formNote: "Spanish captions will be translated automatically. Yours will be used instead.",
      // L3 a: the Spanish row's chip and the reminder under it.
      chip: "Translated",
      reminder: "Translated by machine from the English captions, so names and terms can be wrong. Check them in the editor.",
      // L3 b: Remove's last sentence for Spanish made by machine, after C5 a's first.
      tickAgain: "To bring them back, tick Spanish again.",
      // L4 a: the line in the reminder's place once English changed, its button, and the button's
      // name to a screen reader; L4 c's question confirms with the same button's words.
      stale: "The English captions have changed since these were translated.",
      translateAgain: "Translate again",
      translateAgainLabel: "Translate the Spanish captions again",
    });
    expect(Object.keys(CAPTION_LANGUAGE_WORDS)).toHaveLength(16);
  });

  // L1 c draws the line with only English ticked, and L3's notes drop its first sentence once the
  // automatic English is removed: so each sentence stands alone, with its own full stop.
  it("the line under the boxes is its two sentences, L1 a's whole line together", () => {
    const { fromSound, translatedFrom } = CAPTION_LANGUAGE_WORDS;
    expect(`${fromSound} ${translatedFrom}`).toBe("English captions are made from the video's sound. Spanish captions are translated from the English ones.");
  });

  // L3 b: C5 a's title, first sentence and buttons, as approved, and the new last sentence.
  it("Remove's question for Spanish made by machine is C5 a's first sentence, then the new one (L3 b)", () => {
    const c5a = removeQuestion("Spanish", { uploadAgain: false, auto: null });
    expect([c5a.title, `${c5a.message} ${CAPTION_LANGUAGE_WORDS.tickAgain}`, c5a.cancel, c5a.confirm]).toEqual([
      "Remove the Spanish captions?", "Learners who open the lesson from now on won't see them. To bring them back, tick Spanish again.",
      "Keep the captions", "Remove captions",
    ]);
  });

  // L3 a draws 642; one caption and the thousands follow C3's result, as A2 a's note does (madeText).
  it("the note when a read shows Spanish arrive counts the captions as C3's result counts a file's (L3 a)", () => {
    expect([translatedText(642), translatedText(1), translatedText(1204)]).toEqual([
      "Spanish captions translated: 642 captions.", "Spanish captions translated: 1 caption.", "Spanish captions translated: 1,204 captions.",
    ]);
  });

  // L4 c: asked first when the tutor saved the translated Spanish in the editor, in the primary
  // style, Keep the captions first, as the app's confirm box lays its buttons out.
  it("Translate again's question is its title, C2 d's line, Translate again and Keep the captions (L4 c)", () => {
    expect(translateAgainQuestion(642)).toEqual({
      title: "Translate the Spanish captions again?",
      message: "This replaces all 642 Spanish captions, with any changes made to them in the editor.",
      confirm: "Translate again",
      cancel: "Keep the captions",
      danger: false,
    });
    expect(translateAgainQuestion(1204).message).toBe("This replaces all 1,204 Spanish captions, with any changes made to them in the editor.");
  });

  it("L5's card: Try again while a try is left (a); A3 c's line once none is (b), S3's on an edited video; its title alone when a refusal takes the button away (U3 a)", () => {
    expect(TRANSLATION_CARDS).toEqual({
      // L5 a, with Try again.
      failed: { tone: "red", lock: false, lines: [FAILED_TITLE], actions: ["try_again"] },
      // L5 b: A3 c's approved line, word for word, true for either cap (L5's notes).
      failedFinal: { tone: "red", lock: false, actions: [], lines: [FAILED_TITLE, "No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file."] },
      // L5 b on an edited video, which takes no upload: S3's form of the line.
      failedFinalEdited: { tone: "red", lock: false, actions: [], lines: [FAILED_TITLE, "No tries are left for today. Try again tomorrow."] },
      // U3 (a): captions too long for one day's characters, which no try would pass.
      failedRefused: { tone: "red", lock: false, lines: [FAILED_TITLE], actions: [] },
    });
    expect(Object.keys(TRANSLATION_CARDS)).toHaveLength(4);
    // L5 a's button reads C4 m's Try again, as A3 a's does.
    expect(CARD_BUTTONS.retry).toBe("Try again");
  });
});

describe("the words the mock reuses", () => {
  it("are caption-words.ts's own strings wherever the module uses one", () => {
    expect(TRANSLATION_CARDS.failedFinal.lines[1]).toBe(AUTO_CAPTIONS.failedFinal.lines[1]);
    expect(TRANSLATION_CARDS.failedFinalEdited.lines[1]).toBe(AUTO_CAPTIONS.failedFinalEdited.lines[1]);
    expect(translateAgainQuestion(642).message).toBe(replacesAllText(642, "Spanish"));
    expect(translateAgainQuestion(642).cancel).toBe(removeQuestion("Spanish").cancel);
    expect(translateAgainQuestion(642).confirm).toBe(CAPTION_LANGUAGE_WORDS.translateAgain);
  });

  // The cards and lines the mock reuses (C2 d's line, C4 h, C4 i, the refused Remove's cards, A3 c's
  // line and S3's form, Try again and Keep the captions) are imported where they are used, never
  // written again: a copy would go on saying the old words if caption-words.ts changed them. So no
  // string the module writes holds any of their sentences.
  it("are never written in the module: no string in its source holds one", () => {
    const source = readFileSync(join(ROOT, "src", "lib", "captions", "caption-language-words.ts"), "utf8");
    const strings = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map(([, quoted, template]) => quoted ?? template);
    expect(strings.length).toBeGreaterThan(10);
    const details = { durationMs: null, mode: "add" } as const;
    const keys: readonly CaptionCardKey[] = [
      "caption_too_many_languages", "limited", "failed", "remove_not_uploader", "remove_off", "remove_lesson_gone", "remove_failed", "remove_signed_out", "auto_signed_out",
    ];
    const reused = [
      ...keys.flatMap((key) => captionCard(key, details).lines), ...AUTO_CAPTIONS.failedFinal.lines, ...AUTO_CAPTIONS.failedFinalEdited.lines,
      replacesAllText(642, "Spanish"), ...Object.values(CARD_BUTTONS), removeQuestion("Spanish").cancel, removeQuestion("Spanish").confirm,
      removeQuestion("Spanish").message,
    ].flatMap((line) => line.split(/(?<=\.) /));
    expect(reused.length).toBeGreaterThan(20);
    // A sentence a template literal builds is matched by its words up to the first placeholder.
    const found = reused.filter((sentence) => strings.some((text) => text.includes(sentence) || text.includes(sentence.split(/\d/)[0].trim() || sentence)));
    expect(found).toEqual([]);
  });
});

describe("no caller can change the words", () => {
  it("every table, card, list and question is frozen", () => {
    const cards = Object.values(TRANSLATION_CARDS);
    expect([CAPTION_LANGUAGE_WORDS, TRANSLATION_CARDS, translateAgainQuestion(642)].map((table) => Object.isFrozen(table))).toEqual([true, true, true]);
    expect(cards.map((card) => [Object.isFrozen(card), Object.isFrozen(card.lines), Object.isFrozen(card.actions)])).toEqual(cards.map(() => [true, true, true]));
  });

  it("no word is empty or holds a curly quote, and the apostrophes are straight", () => {
    const words: readonly string[] = [
      ...Object.values(CAPTION_LANGUAGE_WORDS), ...Object.values(TRANSLATION_CARDS).flatMap((card) => card.lines), translatedText(642),
      ...Object.values(translateAgainQuestion(642)).filter((word): word is string => typeof word === "string"),
    ];
    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((word) => word === "")).toEqual([]);
    expect(words.filter((word) => CURLY_QUOTES.some((quote) => word.includes(quote)))).toEqual([]);
    expect(words.filter((word) => word.includes("'")).length).toBeGreaterThan(3);
  });
});
