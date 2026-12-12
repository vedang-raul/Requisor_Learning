// The captions area's words (plan task 5.1e), each written out here as the approved captions mock
// writes it (frames C1 to C5), never read from the module under test, so a changed word fails. The
// middle dot and the ellipsis are built from their code points, so this file is plain ASCII. Times
// are built in local time, since the area shows them in the tutor's own. The automatic captions' words
// (5.3d) are the automatic-captions mock's (frames A1 to A9), approved by the product owner on 9 Dec.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTO_CAPTIONS, CAPTIONS_AREA, CAPTION_DOT, CAPTION_FORM, CARD_BUTTONS, captionCard, captionCountText, captionSizeText, languagesText, madeText,
  nameCountText, nameTooLongText, optionLabel, removeQuestion, removedText, replaceHeading, replacesAllText, rowLabels, savedLines, sentenceName,
  updatedText, TRANSLATE_AGAIN, type CaptionCardKey, type RemoveTail,
} from "@/lib/captions/caption-words";
import { CAPTION_LANGUAGE_WORDS } from "@/lib/captions/caption-language-words";
import { MAX_CAPTION_BYTES, MAX_CAPTION_CUES, MAX_CUE_CHARACTERS } from "@/lib/media/caption-cues";
import { CAPTION_CUES_MAX, CAPTION_LABEL_MAX, CAPTION_LANGUAGES_MAX } from "@/lib/server/media/fields";

const ROOT = join(__dirname, "..", "..", "..");
const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
const CURLY_QUOTES: readonly string[] = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));

/** A local time on 8 Dec 2026, and the same as the text a status read carries. */
const at = (hours: number, minutes = 0, seconds = 0, day = 8): number => new Date(2026, 11, day, hours, minutes, seconds).getTime();
const iso = (time: number): string => new Date(time).toISOString();

const ADD = { durationMs: 2_538_347, mode: "add" } as const;

type CardRow = readonly [key: CaptionCardKey, tone: "red" | "amber", lock: boolean, lines: readonly string[], actions: readonly string[]];

/** C4's thirteen cards whose words never change, each under the reason that brings it (mock:868-1041). */
const FIXED_CARDS: readonly CardRow[] = [
  ["caption_no_cues", "red", false, ["That file has no captions in it.", "Use a .vtt or .srt subtitle file."], ["choose"]],
  ["caption_not_utf8", "red", false, [
    "That file isn't UTF-8 text.", "Save it as UTF-8 and try again. Most subtitle tools offer this when they save or export.",
  ], ["choose"]],
  ["caption_too_large", "red", false, [
    "This file's captions come to more than 1 MB.", "Captions can be up to 1 MB in each language. Check that it's the subtitle file for this video.",
  ], ["choose"]],
  ["file_too_big", "red", false, [
    "This file is too big for captions.", "Subtitle files are usually well under 1 MB. Check that it's the subtitle file for this video.",
  ], ["choose"]],
  ["caption_too_many_cues", "red", false, [
    "This file has more than 20,000 captions.", "A video can have up to 20,000. Check that it's the subtitle file for this video.",
  ], ["choose"]],
  ["caption_long_text", "red", false, [
    "A caption in this file is over 500 characters.", "Captions can be up to 500 characters each. Shorten it in your subtitle tool, then upload the file again.",
  ], ["choose"]],
  ["caption_too_many_languages", "red", false, ["This video already has captions in 10 languages.", "That's the most it can have. Remove one to add another."], []],
  ["limited", "amber", false, ["You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."], []],
  ["captions_off", "amber", false, ["Captions are switched off right now.", "This file wasn't saved. Try again later."], []],
  ["wrong_state", "amber", false, ["The lesson's video changed, so this file wasn't saved.", "Captions can be added once the lesson's video is ready."], []],
  ["caption_not_uploader", "red", true, ["Only the video's uploader or a university admin can change its captions.", "This file wasn't saved."], []],
  ["failed", "red", false, ["Couldn't save the captions.", "Check your connection and try again."], ["retry", "choose"]],
  ["lesson_gone", "red", false, ["This lesson is gone, or you can no longer change it.", "This file wasn't saved. Reload the course to see it as it is now."], ["reload"]],
];

/** The stopgaps for a refused Remove (decision 20): approved sentences only, until their frame is drawn. */
const REMOVE_CARDS: readonly CardRow[] = [
  ["remove_not_uploader", "red", true, ["Only the video's uploader or a university admin can change its captions."], []],
  ["remove_off", "amber", false, ["Captions are switched off right now.", "Try again later."], []],
  ["remove_lesson_gone", "red", false, ["This lesson is gone, or you can no longer change it.", "Reload the course to see it as it is now."], ["reload"]],
  ["remove_failed", "red", false, ["Check your connection and try again."], []],
  ["remove_signed_out", "amber", false, ["Sign in again in a new tab, then come back and press Remove."], []],
];

/** Try again's own card (5.3d): n's second line with the button it names, as Remove's above (mock A3 f, approved). */
const TRY_AGAIN_CARDS: readonly CardRow[] = [
  ["auto_signed_out", "amber", false, ["Sign in again in a new tab, then come back and press Try again."], []],
];
/** A save refused because an edit went live (the 5.R review's ruling): k's title, then the edited video's limit (mock A7). */
const EDITED_CARDS: readonly CardRow[] = [
  ["caption_edited_video", "amber", false, ["The lesson's video changed, so this file wasn't saved.", "On an edited video, captions can be removed but not uploaded or edited."], []],
];

const NONE_INSIDE_TITLE = "None of this file's captions fall inside the video.";
const SIGNED_OUT_TITLE = "You were signed out, so this file wasn't saved.";
const ALL_KEYS: readonly CaptionCardKey[] = [
  ...FIXED_CARDS.map(([key]) => key), "caption_none_inside", "signed_out", ...REMOVE_CARDS.map(([key]) => key), ...TRY_AGAIN_CARDS.map(([key]) => key),
  ...EDITED_CARDS.map(([key]) => key),
];

/** A line's sentences, each with its full stop. */
const sentencesOf = (line: string): readonly string[] => line.split(". ").map((part, index, parts) => (index < parts.length - 1 ? `${part}.` : part));

describe("the area's and the form's fixed words", () => {
  it("the area's fixed words are the approved mock's, frozen", () => {
    expect(CAPTIONS_AREA).toEqual({
      title: "Captions",
      empty: "No captions yet. Add a .vtt or .srt file, and learners can turn captions on in the video player.",
      add: "Add captions",
      intro: "Learners can turn these on in the video player. Each learner starts with them off.",
      edit: "Edit",
      replace: "Replace",
      remove: "Remove",
      addAnother: "Add another language",
      full: "10 of 10 languages. Remove one to add another.",
      belongs: "Captions belong to this video. If you replace the video, the new one starts with no captions.",
      locked: "Only the video's uploader or a university admin can change these captions.",
    });
    expect(Object.keys(CAPTIONS_AREA)).toHaveLength(11);
    expect(Object.isFrozen(CAPTIONS_AREA)).toBe(true);
  });

  it("the form's fixed words are the approved mock's, frozen", () => {
    expect(CAPTION_FORM).toEqual({
      add: "Add captions",
      chooseAnother: "Choose another file",
      fileHint: "A .vtt or .srt subtitle file, up to 1 MB.",
      language: "Language",
      languageHint: "Picked from your browser's language. Change it if the file is in another language.",
      name: "Name learners see",
      nameHint: "Shown in the video player's captions menu.",
      nameEmpty: "Type the name learners see in the captions menu.",
      upload: "Upload captions",
      replace: "Replace captions",
      cancel: "Cancel",
      uploading: `Uploading${ELLIPSIS}`,
      checking: "Checking the file and saving it.",
      added: "added",
    });
    expect(Object.keys(CAPTION_FORM)).toHaveLength(14);
    expect(Object.isFrozen(CAPTION_FORM)).toBe(true);
  });

  it("the cards' buttons are the approved three", () => {
    expect(CARD_BUTTONS).toEqual({ choose: "Choose another file", retry: "Try again", reload: "Reload course" });
    expect(Object.isFrozen(CARD_BUTTONS)).toBe(true);
    expect(CAPTION_DOT).toBe(` ${DOT} `);
  });
});

describe("the words that are made", () => {
  it("sentences name the language by the list's English name, and by the name learners see for a code outside the list", () => {
    expect(sentenceName("en", "English")).toBe("English");
    expect(sentenceName("es", "Castellano")).toBe("Spanish");
    expect(sentenceName("it-CH", "Italiano")).toBe("Italiano");
    // A code that is a member of every object finds no name either.
    expect(sentenceName("constructor", "Klingon")).toBe("Klingon");
  });

  it("counts captions, with a singular and a comma in the thousands", () => {
    expect([812, 1, 0, 999, 1000, 1204, 20000, 1234567].map(captionCountText)).toEqual([
      "812 captions", "1 caption", "0 captions", "999 captions", "1,000 captions", "1,204 captions", "20,000 captions", "1,234,567 captions",
    ]);
  });

  it("says how many of 10 languages a video has", () => {
    expect([1, 2, 9].map(languagesText)).toEqual(["1 of 10 languages", "2 of 10 languages", "9 of 10 languages"]);
  });

  // On a machine whose zone is UTC the local day is the UTC day, so there alone a version of the
  // day check that reads UTC would pass: the same-day cases from 00:30 to 23:30 tell them apart in
  // every other zone.
  it("Updated: just now, minutes ago, today's time, then the date", () => {
    const now = at(14);
    const rows: readonly (readonly [label: string, updatedAt: number, now: number, text: string])[] = [
      ["this second", now, now, "Updated just now"],
      ["59 seconds ago", now - 59_000, now, "Updated just now"],
      ["2 minutes ahead, by a clock that runs behind", now + 120_000, now, "Updated just now"],
      ["60 seconds ago", now - 60_000, now, "Updated 1 minute ago"],
      ["119 seconds ago", now - 119_000, now, "Updated 1 minute ago"],
      ["5 minutes ago", now - 5 * 60_000, now, "Updated 5 minutes ago"],
      ["59 minutes ago", now - 59 * 60_000, now, "Updated 59 minutes ago"],
      ["59 minutes and 59 seconds ago", now - 3_599_000, now, "Updated 59 minutes ago"],
      ["60 minutes ago on the same day", at(10, 42), at(11, 42), "Updated 10:42 am"],
      ["earlier the same day", at(10, 42), now, "Updated 10:42 am"],
      ["an afternoon time", at(13, 5), at(23, 30), "Updated 1:05 pm"],
      ["just after midnight, read late the same day", at(0, 30), at(23, 30), "Updated 12:30 am"],
      ["50 minutes ago across midnight", at(23, 40, 0, 7), at(0, 30), "Updated 50 minutes ago"],
      ["2 hours ago across midnight", at(23, 0, 0, 7), at(1), "Updated Dec 7"],
      ["the same time of day, the day before", at(14, 0, 0, 7), now, "Updated Dec 7"],
      ["5 days ago", at(9, 0, 0, 3), now, "Updated Dec 3"],
    ];
    expect(rows.map(([label, updatedAt, read]) => [label, updatedText(iso(updatedAt), read)])).toEqual(rows.map(([label, , , text]) => [label, text]));
    expect([updatedText("not a time", now), updatedText("", now)]).toEqual([null, null]);
  });

  it("a file's size reads in KB under 1 MB and in whole MB from there", () => {
    const rows: readonly (readonly [bytes: number, text: string])[] = [
      [65_536, "64 KB"], [67_584, "66 KB"], [1, "1 KB"], [511, "1 KB"], [1_536, "2 KB"], [0, "0 KB"], [1_048_063, "1023 KB"],
      [1_048_064, "1 MB"], [1_048_576, "1 MB"], [1_572_864, "2 MB"], [2_097_152, "2 MB"],
    ];
    expect(rows.map(([bytes]) => [bytes, captionSizeText(bytes)])).toEqual(rows);
  });

  it("the name's count and its too-long line", () => {
    expect([7, 0, 46].map(nameCountText)).toEqual(["7 / 40", "0 / 40", "46 / 40"]);
    expect(nameTooLongText(46)).toBe("Names can be up to 40 characters. This one has 46.");
    expect(nameTooLongText(41)).toBe("Names can be up to 40 characters. This one has 41.");
  });

  it("each row's buttons say which language they act on", () => {
    const english = rowLabels("English");
    expect(english).toEqual({ edit: "Edit the English captions", replace: "Replace the English captions", remove: "Remove the English captions" });
    const spanish = rowLabels("Spanish (Latin America)");
    expect(spanish).toEqual({
      edit: "Edit the Spanish (Latin America) captions", replace: "Replace the Spanish (Latin America) captions",
      remove: "Remove the Spanish (Latin America) captions",
    });
    expect([Object.isFrozen(english), Object.isFrozen(spanish)]).toEqual([true, true]);
  });

  it("Replace's heading and its one line", () => {
    expect(replaceHeading("English")).toBe("Replace the English captions");
    expect(replacesAllText(812, "English")).toBe("This replaces all 812 English captions, with any changes made to them in the editor.");
    expect(replacesAllText(1204, "English")).toBe("This replaces all 1,204 English captions, with any changes made to them in the editor.");
    // The drawn sentence as it stands for a file of one caption (the product owner may ask for a singular).
    expect(replacesAllText(1, "English")).toBe("This replaces all 1 English captions, with any changes made to them in the editor.");
  });

  it("the result says what was saved, and names each kind of left-out caption only when there is one", () => {
    const saved = "English captions saved: 812 captions.";
    expect(savedLines("English", 812, 3, 1)).toEqual([
      saved, "3 were left out because they start after the video ends.", "1 was left out because its end time isn't after its start time.",
    ]);
    expect(savedLines("English", 812, 0, 0)).toEqual([saved]);
    expect(savedLines("English", 812, 1, 0)).toEqual([saved, "1 was left out because it starts after the video ends."]);
    expect(savedLines("English", 812, 0, 2)).toEqual([saved, "2 were left out because their end times aren't after their start times."]);
    expect(savedLines("English", 1, 0, 0)).toEqual(["English captions saved: 1 caption."]);
    expect(savedLines("Spanish (Latin America)", 1204, 1000, 2000)).toEqual([
      "Spanish (Latin America) captions saved: 1,204 captions.", "1,000 were left out because they start after the video ends.",
      "2,000 were left out because their end times aren't after their start times.",
    ]);
  });

  it("Remove asks in the danger style, Cancel first, and its note names the language", () => {
    expect(removeQuestion("English")).toEqual({
      title: "Remove the English captions?",
      message: "Learners who open the lesson from now on won't see them. To bring them back, upload the file again.",
      confirm: "Remove captions",
      cancel: "Keep the captions",
      danger: true,
    });
    expect(removeQuestion("Spanish (Latin America)").title).toBe("Remove the Spanish (Latin America) captions?");
    expect(removedText("English")).toBe("English captions removed.");
  });

  it("Remove's message drops the upload sentence where it is untrue and adds the automatic captions' sentence (A7 b, A8 c to e)", () => {
    const tails: ReadonlyArray<readonly [tail: RemoveTail, message: string]> = [
      [{ uploadAgain: true, auto: null }, "Learners who open the lesson from now on won't see them. To bring them back, upload the file again."],
      // A7 b: an edited video takes no upload.
      [{ uploadAgain: false, auto: null }, "Learners who open the lesson from now on won't see them."],
      // A8 c: an automatic caption.
      [{ uploadAgain: false, auto: "not_again" }, "Learners who open the lesson from now on won't see them. Automatic captions won't be made for this video again."],
      // A8 d: the tutor's own English in auto mode, and A8 e, the same while English is being made.
      [{ uploadAgain: true, auto: "not_replaced" }, "Learners who open the lesson from now on won't see them. To bring them back, upload the file again. Automatic captions won't take their place."],
      [{ uploadAgain: true, auto: "used_instead" }, "Learners who open the lesson from now on won't see them. To bring them back, upload the file again. The automatic captions being made will be used instead."],
      // R2: the same two on an edited video.
      [{ uploadAgain: false, auto: "not_replaced" }, "Learners who open the lesson from now on won't see them. Automatic captions won't take their place."],
    ];
    expect(tails.map(([tail]) => removeQuestion("English", tail))).toEqual(tails.map(([, message]) => ({
      title: "Remove the English captions?", message, confirm: "Remove captions", cancel: "Keep the captions", danger: true,
    })));
    expect(tails.map(([tail]) => Object.isFrozen(removeQuestion("English", tail)))).toEqual(tails.map(() => true));
  });

  // Board row FB-LANGS (task D4), L3 b: captions made by machine have no file to upload again, so Remove's question ends by
  // saying how to bring them back. The sentence is caption-language-words.ts's, passed in by the view, since that module
  // imports this one; the question around it is C5 a's as approved.
  it("Remove's message ends with L3 b's tick-again sentence when one is passed in, after C5 a's first sentence", () => {
    const { tickAgain } = CAPTION_LANGUAGE_WORDS;
    const question = removeQuestion("Spanish", { uploadAgain: false, auto: null, tickAgain });
    expect(question).toEqual({
      title: "Remove the Spanish captions?", message: "Learners who open the lesson from now on won't see them. To bring them back, tick Spanish again.",
      confirm: "Remove captions", cancel: "Keep the captions", danger: true,
    });
    expect(Object.isFrozen(question)).toBe(true);
  });

  it("an option reads its name and code, or its name and added", () => {
    expect(optionLabel("Arabic", "ar", false)).toBe(`Arabic ${DOT} ar`);
    expect(optionLabel("English", "en", true)).toBe(`English ${DOT} added`);
  });
});

describe("the cards", () => {
  it.each(FIXED_CARDS)("each card's words, tone, icon and buttons are the approved mock's: %s", (key, tone, lock, lines, actions) => {
    expect(captionCard(key, ADD)).toEqual({ tone, lock, lines, actions });
    // The same words whatever the video's length and whichever form was open.
    expect(captionCard(key, { durationMs: null, mode: "replace" })).toEqual({ tone, lock, lines, actions });
  });

  it("each card's words, tone, icon and buttons are the approved mock's: the lock is on l alone", () => {
    expect(FIXED_CARDS).toHaveLength(13);
    expect(ALL_KEYS.filter((key) => captionCard(key, ADD).lock)).toEqual(["caption_not_uploader", "remove_not_uploader"]);
  });

  it("card f names the video's length, and leaves it out when it isn't known", () => {
    const card = (durationMs: number | null) => captionCard("caption_none_inside", { durationMs, mode: "add" });
    expect(card(2_538_347)).toEqual({
      tone: "red", lock: false, lines: [NONE_INSIDE_TITLE, "The video is 42:18 long. Check that this file is for this video."], actions: ["choose"],
    });
    expect(card(3_723_000).lines).toEqual([NONE_INSIDE_TITLE, "The video is 1:02:03 long. Check that this file is for this video."]);
    expect([card(null).lines, card(0).lines, card(-5).lines]).toEqual(Array.from({ length: 3 }, () => [NONE_INSIDE_TITLE, "Check that this file is for this video."]));
    expect(card(null)).toEqual({ tone: "red", lock: false, lines: [NONE_INSIDE_TITLE, "Check that this file is for this video."], actions: ["choose"] });
  });

  it("card n names the button to press again", () => {
    expect(captionCard("signed_out", ADD)).toEqual({
      tone: "amber", lock: false, lines: [SIGNED_OUT_TITLE, "Sign in again in a new tab, then come back and press Upload captions."], actions: [],
    });
    expect(captionCard("signed_out", { durationMs: null, mode: "replace" })).toEqual({
      tone: "amber", lock: false, lines: [SIGNED_OUT_TITLE, "Sign in again in a new tab, then come back and press Replace captions."], actions: [],
    });
  });

  it.each(TRY_AGAIN_CARDS)("Try again's signed-out card is C4 n's second line naming Try again: %s", (key, tone, lock, lines, actions) => {
    expect(captionCard(key, ADD)).toEqual({ tone, lock, lines, actions });
    expect(captionCard(key, { durationMs: null, mode: "replace" })).toEqual({ tone, lock, lines, actions });
  });

  it.each(EDITED_CARDS)("a save refused for an edited video has its own card: k's title and the edited video's limit: %s", (key, tone, lock, lines, actions) => {
    expect(captionCard(key, ADD)).toEqual({ tone, lock, lines, actions });
    expect(captionCard(key, { durationMs: null, mode: "replace" })).toEqual({ tone, lock, lines, actions });
  });

  it.each(REMOVE_CARDS)("a refused Remove's cards hold approved sentences only: %s", (key, tone, lock, lines, actions) => {
    expect(captionCard(key, ADD)).toEqual({ tone, lock, lines, actions });
    // Every sentence is one a C4 card holds, or n's second line with Remove as the button (mock:1060).
    const approved = [
      ...FIXED_CARDS.flatMap(([, , , fixed]) => fixed.flatMap(sentencesOf)),
      "Sign in again in a new tab, then come back and press Remove.",
    ];
    expect(captionCard(key, ADD).lines.flatMap(sentencesOf).filter((sentence) => !approved.includes(sentence))).toEqual([]);
  });

  // The numbers the cards and the form say are the server's own limits: a limit that moves on the
  // server fails here, where the words would otherwise go on saying the old one.
  it("the numbers in the words are the server's limits", () => {
    expect([CAPTION_CUES_MAX, MAX_CAPTION_CUES]).toEqual([20_000, 20_000]);
    expect(MAX_CUE_CHARACTERS).toBe(500);
    expect(MAX_CAPTION_BYTES).toBe(1024 * 1024);
    expect([CAPTION_LANGUAGES_MAX, CAPTION_LABEL_MAX]).toEqual([10, 40]);
    // Card i's 10 tries a minute: the caption route's limit on saves and removals, which it doesn't export.
    const route = readFileSync(join(ROOT, "src", "app", "api", "media", "lessons", "[lessonId]", "captions", "[language]", "route.ts"), "utf8");
    expect(route).toContain('const writeLimiter = createRateLimiter(10, 60_000, "media:caption-write");');
  });

  it("no caller can change the words", () => {
    const cards = ALL_KEYS.flatMap((key) => [captionCard(key, ADD), captionCard(key, { durationMs: null, mode: "replace" })]);
    expect(cards).toHaveLength(44);
    expect(cards.filter((card) => !Object.isFrozen(card) || !Object.isFrozen(card.lines) || !Object.isFrozen(card.actions))).toEqual([]);
    expect([CAPTIONS_AREA, CAPTION_FORM, CARD_BUTTONS, rowLabels("English"), removeQuestion("English"), AUTO_CAPTIONS].map((table) => Object.isFrozen(table)))
      .toEqual([true, true, true, true, true, true]);
    const autoCards = [AUTO_CAPTIONS.failed, AUTO_CAPTIONS.failedFinal, AUTO_CAPTIONS.failedFinalEdited, AUTO_CAPTIONS.failedRefused];
    expect(autoCards.map((card) => [Object.isFrozen(card), Object.isFrozen(card.lines), Object.isFrozen(card.actions)])).toEqual(autoCards.map(() => [true, true, true]));
    expect([savedLines("English", 812, 3, 1), savedLines("English", 1, 0, 0)].map((lines) => Object.isFrozen(lines))).toEqual([true, true]);
  });

  it("no word holds a curly quote", () => {
    const now = at(14);
    const words: readonly string[] = [
      ...Object.values(CAPTIONS_AREA), ...Object.values(CAPTION_FORM), ...Object.values(CARD_BUTTONS), CAPTION_DOT,
      ...ALL_KEYS.flatMap((key) => [...captionCard(key, ADD).lines, ...captionCard(key, { durationMs: null, mode: "replace" }).lines]),
      captionCountText(812), languagesText(2), updatedText(iso(now), now) ?? "", updatedText(iso(now - 300_000), now) ?? "",
      updatedText(iso(at(10, 42)), now) ?? "", updatedText(iso(at(9, 0, 0, 3)), now) ?? "", captionSizeText(65_536), nameCountText(7),
      nameTooLongText(46), ...Object.values(rowLabels("English")), replaceHeading("English"), replacesAllText(812, "English"),
      ...savedLines("English", 812, 3, 1), ...savedLines("English", 812, 1, 2), removedText("English"),
      removeQuestion("English").title, removeQuestion("English").message, removeQuestion("English").confirm, removeQuestion("English").cancel,
      optionLabel("English", "en", true), optionLabel("English", "en", false),
      ...Object.values(AUTO_CAPTIONS).flatMap((word) => (typeof word === "string" ? [word] : word.lines)), madeText(642),
      removeQuestion("English", { uploadAgain: false, auto: "not_again" }).message, removeQuestion("English", { uploadAgain: true, auto: "not_replaced" }).message,
      removeQuestion("English", { uploadAgain: true, auto: "used_instead" }).message,
    ];
    expect(words.length).toBeGreaterThan(100);
    expect(words.filter((word) => word === "")).toEqual([]);
    expect(words.filter((word) => CURLY_QUOTES.some((quote) => word.includes(quote)))).toEqual([]);
    // Apostrophes are straight, as the mock writes them.
    expect(words.filter((word) => word.includes("'")).length).toBeGreaterThan(10);
  });
});

describe("the automatic captions' words (plan task 5.3d)", () => {
  // Each sentence as the approved automatic-captions mock writes it, under the frame that draws it.
  it("the automatic captions' words are the approved mock's, character for character", () => {
    expect(AUTO_CAPTIONS).toEqual({
      // A1: the making line, and the Add form's note while English is being made (ruling R1).
      making: "English captions are being made from the video's sound. This can take several minutes.",
      formNote: "Automatic English captions are being made. Yours will be used instead.",
      // A4, the owner's Q5 a.
      noSpeech: "No speech was found in the video, so no automatic captions were made.",
      // A2, the owner's Q1 a and Q2 a.
      chip: "Automatic",
      nudge: "Made from the video's sound, so names and terms can be wrong. Check them in the editor.",
      // A5 a: the upload's result while English is being made.
      instead: "These are used instead of the automatic captions being made.",
      // A8 b: auto mode's belongs line.
      belongs: "Captions belong to this video. If you replace the video, the new one starts without these captions.",
      // A9 c, A7 and A7 c (the owner's Q6 a).
      moved: "Captions were moved to match your cuts.",
      edited: "Captions were moved to match your cuts. On an edited video, captions can be removed but not uploaded or edited.",
      editedEmpty: "Captions can't be uploaded to an edited video.",
      // A3 a, c (the owner's Q4 a), and a refusal that takes the button away with no second line (A3's notes).
      failed: { tone: "red", lock: false, lines: ["Couldn't make the English captions."], actions: ["try_again"] },
      failedFinal: {
        tone: "red", lock: false, actions: [],
        lines: ["Couldn't make the English captions.", "No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file."],
      },
      // S3: an edited video takes no upload, so its no-tries line ends before the own-file clause; Try again works there, so tomorrow stays.
      failedFinalEdited: { tone: "red", lock: false, actions: [], lines: ["Couldn't make the English captions.", "No tries are left for today. Try again tomorrow."] },
      failedRefused: { tone: "red", lock: false, lines: ["Couldn't make the English captions."], actions: [] },
    });
    expect(Object.keys(AUTO_CAPTIONS)).toHaveLength(14);
    // Both belongs lines start with the same first sentence, held in one place.
    expect(sentencesOf(AUTO_CAPTIONS.belongs)[0]).toBe(sentencesOf(CAPTIONS_AREA.belongs)[0]);
    // Try again's button reads card m's words.
    expect(CARD_BUTTONS.retry).toBe("Try again");
  });

  // A3 c's line is built from a part it shares with the edited video's line (S3), so the approved line is pinned as bytes too.
  it("A3 c's no-tries line is the approved one, byte for byte", () => {
    const approved = Buffer.from("No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file.", "utf8");
    expect(Buffer.from(AUTO_CAPTIONS.failedFinal.lines[1], "utf8")).toEqual(approved);
    expect(AUTO_CAPTIONS.failedFinal.lines).toHaveLength(2);
  });

  it("the result note counts the captions made, as C3's result counts a file's (A2 a, the owner's Q3 a)", () => {
    expect([madeText(642), madeText(1), madeText(1204)]).toEqual([
      "English captions made automatically: 642 captions.", "English captions made automatically: 1 caption.", "English captions made automatically: 1,204 captions.",
    ]);
  });
});

// Board row FB-LANGS, task D3: the caption languages' two new cards, each the sign-in pattern of C4 n's second line
// (mock:1060). A settings change signed out gets U9 (a)'s new words, since no button was pressed; a Translate again
// signed out names its button, as A3 f's rule names Try again's. Translate again is L4's word, written in this module
// once, since the caption languages' words module imports this one and reads it from here.
describe("the caption languages' signed-out cards (board row FB-LANGS, task D3)", () => {
  const LANGUAGE_CARDS: readonly CardRow[] = [
    ["settings_signed_out", "amber", false, ["Sign in again in a new tab, then come back and change it again."], []],
    ["translate_signed_out", "amber", false, ["Sign in again in a new tab, then come back and press Translate again."], []],
  ];

  it.each(LANGUAGE_CARDS)("each card's words, tone, icon and buttons: %s", (key, tone, lock, lines, actions) => {
    expect(captionCard(key, ADD)).toEqual({ tone, lock, lines, actions });
    expect(captionCard(key, { durationMs: null, mode: "replace" })).toEqual({ tone, lock, lines, actions });
    const card = captionCard(key, ADD);
    expect([Object.isFrozen(card), Object.isFrozen(card.lines), Object.isFrozen(card.actions)]).toEqual([true, true, true]);
    expect(card.lines.filter((line) => CURLY_QUOTES.some((quote) => line.includes(quote)))).toEqual([]);
  });

  it("Translate again's card names the very word the row's button reads", () => {
    expect(TRANSLATE_AGAIN).toBe("Translate again");
    expect(CAPTION_LANGUAGE_WORDS.translateAgain).toBe(TRANSLATE_AGAIN);
    expect(captionCard("translate_signed_out", ADD).lines).toEqual([`Sign in again in a new tab, then come back and press ${TRANSLATE_AGAIN}.`]);
  });

  it("the other signed-out lines keep their words", () => {
    const keys: readonly CaptionCardKey[] = ["remove_signed_out", "auto_signed_out"];
    expect(keys.map((key) => captionCard(key, ADD).lines)).toEqual([
      ["Sign in again in a new tab, then come back and press Remove."], ["Sign in again in a new tab, then come back and press Try again."],
    ]);
    expect(captionCard("signed_out", ADD).lines[1]).toBe("Sign in again in a new tab, then come back and press Upload captions.");
  });
});
