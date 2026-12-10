import { join, relative, sep } from "node:path";
import {
  addLabel,
  changesLine,
  countLine,
  deleteLabel,
  discardQuestion,
  EDITOR_WORDS,
  fixingLine,
  leaveQuestion,
  LIST_PROBLEMS,
  LOAD_CARDS,
  loadingLine,
  playLabel,
  ROW_WORDS,
  SAVE_CARDS,
  savedLine,
  subtitleOf,
  textProblemLine,
  timeProblemLine,
  type CardButton,
  type CardWords,
  type LoadFailure,
  type SaveFailure,
} from "@/lib/captions/caption-editor-words";
import { MAX_CAPTION_BYTES, MAX_CAPTION_CUES, MAX_CUE_CHARACTERS } from "@/lib/media/caption-cues";
import { loadsFrom, ROOT, SRC } from "../media/fixtures/module-graph";

// The caption editor's words (plan task 5.2b), each written out here as the approved captions mock
// writes it (frames C6 and C7), with the mock's line beside it, never read from the module under
// test, so a changed word fails. The mock is outside the repo, so this file holds the literals. The
// forms composed from a drawn one, which the product owner may veto, are marked CE1 to CE12 where
// they are held. The middle dot and the ellipsis are built from their code points, so this file is
// plain ASCII. Times are built in local time, since the editor shows them in the tutor's own.

const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
const CURLY_QUOTES: readonly string[] = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));

/** A local time on 8 Dec 2026, as upload-words.test.ts builds its clock. */
const at = (hours: number, minutes: number): number => new Date(2026, 11, 8, hours, minutes).getTime();

/** Every string in a value: in its records and lists, at any depth. */
const stringsIn = (value: unknown): readonly string[] => {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(stringsIn);
};

const codePoints = (text: string): readonly number[] => Array.from(text, (char) => char.codePointAt(0) as number);

const card = (tone: CardWords["tone"], icon: CardWords["icon"], title: string, body: string, buttons: readonly CardButton[] = []): CardWords =>
  ({ tone, icon, title, body, buttons });

// The two buttons of C6 f (mock:1235), and C7 o's Close alone (mock:1399).
const TRY_AGAIN_LOAD: CardButton = { label: "Try again", does: "retryLoad", primary: true };
const CLOSE: CardButton = { label: "Close", does: "close", primary: false };

describe("the caption editor's words", () => {
  it("quotes the mock word for word: the editor's fixed words and each row's lines", () => {
    expect(EDITOR_WORDS).toStrictEqual({
      title: "Edit captions", // 1119
      dot: ` ${DOT} `, // 1119
      close: "Close", // 1120
      untilYouSave: "Nothing changes for learners until you save.", // 1123
      previewNote: "The video shows your changes as you type, before you save.", // 1133
      timesHint: "Times are minutes, seconds and thousandths.", // 1137
      heads: ["#", "Start", "End", "Caption"], // 1138
      discard: "Discard changes", // 1151
      save: "Save captions", // 1151
      saving: `Saving${ELLIPSIS}`, // 1296
      reloaded: "Reloaded. These are the latest captions.", // 1287
    });
    expect(ROW_WORDS).toStrictEqual({
      showingNow: "Showing now", // 1142
      overlaps: "Starts before the caption above ends, so both show at once.", // 1143
      newCaption: "New caption, starting at the playhead.", // 1177
      unreadable: "Use a time like 2:58.200.", // 1164
      endFirst: "The end must be after the start.", // 1144
      endsAfterVideo: "This caption ends after the video.", // 1248
      noWords: "Type the caption, or delete it.", // 1166
    });
  });

  it("quotes C7 k's three lines, with the caps the core holds", () => {
    expect(LIST_PROBLEMS).toStrictEqual({
      no_cues: "There must be at least one caption. To take them all away, close the editor and use Remove.", // 1355
      too_many: "There are more than 20,000 captions, the most a video can have. Delete some to save.", // 1356
      too_large: "These captions come to more than 1 MB, the most a video can have. Delete some to save.", // 1357
    });
    // The words write the caps out as the mock does, so a cap that moves must fail here.
    expect([MAX_CAPTION_CUES, MAX_CAPTION_BYTES, MAX_CUE_CHARACTERS]).toEqual([20_000, 1_048_576, 500]);
  });

  it("quotes the card for each answer to a save: C7 a, e to j and m", () => {
    const cards: Record<SaveFailure, CardWords> = {
      // C7 a, 1272-1274
      stale: card("amber", "alert", "These captions were changed somewhere else.", "Reload them, then make your changes again.", [
        { label: "Reload captions", does: "reload", primary: true },
      ]),
      // C7 e, 1310-1312: the lock icon
      not_allowed: card("red", "lock", "Only the video's uploader or a university admin can change its captions.", "Your changes weren't saved."),
      // C7 f, 1318-1319
      lesson_gone: card("red", "alert", "This lesson is gone, or you can no longer change it.", "Your changes weren't saved. Close the editor, then reload the course."),
      // C7 g, 1325-1326
      video_changed: card("amber", "alert", "The lesson's video changed, so your changes weren't saved.", "Close the editor to see the video as it is now."),
      // C7 h, 1332-1333
      captions_off: card("amber", "alert", "Captions are switched off right now.", "Your changes weren't saved. Try again later."),
      // C7 i, 1339-1340
      limited: card("amber", "alert", "You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."),
      // C7 m, 1376-1377, with Y26's second line in place of the mock's (approved on 10 Dec): getting a session back ends
      // this page, and the changes with it, so there is no Save captions to come back to.
      signed_out: card(
        "amber",
        "alert",
        "You were signed out, so your changes weren't saved.",
        "Copy out any changes you want to keep now: leaving this tab, or opening the app in another one, ends this page, and your changes with it. Then sign in again and make them again.",
      ),
      // C7 j, 1346-1348: of the cards beside the counts, the only one with a button, which saves again
      failed: card("red", "alert", "Couldn't save the captions.", "Check your connection and try again. Your changes are still here.", [
        { label: "Try again", does: "save", primary: true },
      ]),
    };
    expect(SAVE_CARDS).toStrictEqual(cards);
    expect(Object.keys(SAVE_CARDS)).toEqual(["stale", "not_allowed", "lesson_gone", "video_changed", "captions_off", "limited", "signed_out", "failed"]);
  });

  it("quotes the cards that take the list's place: C6 f, its line for the read limit, and C7 o", () => {
    const cards: Record<LoadFailure, CardWords> = {
      // C6 f, 1233-1235
      failed: card("red", "alert", "Couldn't load the captions.", "Check your connection and try again.", [TRY_AGAIN_LOAD, CLOSE]),
      // CE11: C6 f with the read limit's second line, which mock:1249 gives in a note and no frame draws
      limited: card("red", "alert", "Couldn't load the captions.", "Try again in a minute.", [TRY_AGAIN_LOAD, CLOSE]),
      // C7 o, 1397-1399
      gone: card(
        "amber",
        "alert",
        "These captions are no longer there.",
        "Someone may have removed them, or replaced the video. Close the editor to see the lesson as it is now.",
        [CLOSE],
      ),
    };
    expect(LOAD_CARDS).toStrictEqual(cards);
  });

  it("writes the title's second part from the language and the lesson, leaving out an empty one", () => {
    expect(subtitleOf("English", "Supply chains basics")).toBe(`English ${DOT} Supply chains basics`); // 1119, 1189
    // CE8: a lesson with no title yet.
    expect(subtitleOf("English", "")).toBe("English");
    expect(subtitleOf("English", "   ")).toBe("English");
    expect(subtitleOf("  English ", " Week 3 ")).toBe(`English ${DOT} Week 3`);
  });

  it("names the playhead on Add a caption, in whole seconds, as a player's clock shows it", () => {
    expect(addLabel(358)).toBe("Add a caption at 5:58"); // 1134
    expect(addLabel(358.9)).toBe("Add a caption at 5:58");
    expect(addLabel(368)).toBe("Add a caption at 6:08"); // 1172
    // CE12: the hour form, which no frame draws.
    expect(addLabel(3723)).toBe("Add a caption at 1:02:03");
    expect(addLabel(0)).toBe("Add a caption at 0:00");
  });

  it("counts captions, with a composed singular and a comma from a thousand on", () => {
    expect(countLine(812)).toBe("812 captions"); // 1137
    // CE1.
    expect(countLine(1)).toBe("1 caption");
    expect(countLine(0)).toBe("0 captions");
    // CE7, as mock:1356 writes 20,000.
    expect(countLine(1204)).toBe("1,204 captions");
    expect(countLine(20000)).toBe("20,000 captions");
  });

  it("says which language's captions are loading", () => {
    const line = loadingLine("English");
    expect(line).toBe(`Loading the English captions${ELLIPSIS}`); // 1221
    expect(loadingLine("Spanish (Latin America)")).toBe(`Loading the Spanish (Latin America) captions${ELLIPSIS}`);
    expect(line.charCodeAt(line.length - 1)).toBe(0x2026);
    expect(line.includes("...")).toBe(false);
  });

  it("labels a row's two buttons as the mock does", () => {
    expect(playLabel("5:49.800")).toBe("Play from 5:49.800"); // 1140
    // CE9: the start as it is typed, whatever is typed.
    expect(playLabel("2:58.2o")).toBe("Play from 2:58.2o"); // 1164
    expect(playLabel("")).toBe("Play from");
    expect(playLabel("  ")).toBe("Play from");
    expect(deleteLabel(212)).toBe("Delete caption 212"); // 1140
    // A row's number names a row, so it takes no comma.
    expect(deleteLabel(1204)).toBe("Delete caption 1204");
  });

  it("words each time check (C6 b), and leaves the time out when the video's length isn't known", () => {
    expect(timeProblemLine("unreadable_start", 2_538_347, true)).toBe("Use a time like 2:58.200."); // 1164
    // N1: an end that can't be read gets the start's line, as no frame draws one.
    expect(timeProblemLine("unreadable_end", 2_538_347, true)).toBe("Use a time like 2:58.200.");
    expect(timeProblemLine("end_first", 2_538_347, true)).toBe("The end must be after the start."); // 1144
    expect(timeProblemLine("past_the_end", 2_538_347, true)).toBe("The video ends at 42:18.347. End this caption by then."); // 1167
    // CE10: a video over an hour.
    expect(timeProblemLine("past_the_end", 5_400_000, true)).toBe("The video ends at 1:30:00.000. End this caption by then.");
    // The server's fallback length is no time to tell a tutor (mock:1248).
    const unknown = timeProblemLine("past_the_end", 14_401_500, false);
    expect(unknown).toBe("This caption ends after the video.");
    expect(/\d/.test(unknown)).toBe(false);
  });

  it("words each words check (C6 b)", () => {
    expect(textProblemLine("empty_text", 0)).toBe("Type the caption, or delete it."); // 1166
    expect(textProblemLine("long_text", 512)).toBe("Captions can be up to 500 characters. This one has 512."); // 1165
    // CE7, and a pasted caption long enough to need a second comma.
    expect(textProblemLine("long_text", 1204)).toBe("Captions can be up to 500 characters. This one has 1,204.");
    expect(textProblemLine("long_text", 1_234_567)).toBe("Captions can be up to 500 characters. This one has 1,234,567.");
  });

  it("words the save bar's counts and the saved line", () => {
    expect(changesLine(3)).toBe("3 changes not saved"); // 1150
    // CE2.
    expect(changesLine(1)).toBe("1 change not saved");
    expect(changesLine(1204)).toBe("1,204 changes not saved");
    expect(fixingLine(1)).toBe("1 caption needs fixing"); // 1150
    // CE3.
    expect(fixingLine(2)).toBe("2 captions need fixing");
    expect(fixingLine(1204)).toBe("1,204 captions need fixing");
    // CE6: the app's clock, where the frame draws "10:42" (mock:1302).
    expect(savedLine(at(10, 42))).toBe("All changes saved at 10:42 am.");
    expect(savedLine(at(22, 5))).toBe("All changes saved at 10:05 pm.");
  });

  it("asks before leaving (C7 l) and before discarding (C7 n), Cancel first, with composed forms for one change", () => {
    expect(leaveQuestion(3, "English")).toStrictEqual({
      title: "Leave without saving?", // 1366
      message: "Your 3 changes to the English captions aren't saved. They'll be lost.", // 1367
      cancel: "Keep editing", // 1369
      confirm: "Leave", // 1369
    });
    // CE5.
    expect(leaveQuestion(1, "English")).toStrictEqual({
      title: "Leave without saving?",
      message: "Your 1 change to the English captions isn't saved. It'll be lost.",
      cancel: "Keep editing",
      confirm: "Leave",
    });
    expect(leaveQuestion(1204, "English").message).toBe("Your 1,204 changes to the English captions aren't saved. They'll be lost.");
    expect(discardQuestion(3, "English")).toStrictEqual({
      title: "Discard your 3 changes?", // 1385
      message: "The English captions go back to how they were last saved.", // 1386
      cancel: "Keep editing", // 1388
      confirm: "Discard changes", // 1388
    });
    // CE4.
    expect(discardQuestion(1, "English").title).toBe("Discard your 1 change?");
    expect(discardQuestion(1204, "English").title).toBe("Discard your 1,204 changes?");
  });

  // A curly apostrophe or three dots would pass a reader's eye but not a search, and the module must
  // stay ASCII, its two marks written as escapes.
  it("uses straight apostrophes, and nothing outside ASCII but the ellipsis and the middle dot", () => {
    const outputs = [
      subtitleOf("English", "Supply chains basics"), addLabel(358), countLine(1204), loadingLine("English"), playLabel("5:49.800"),
      deleteLabel(212), timeProblemLine("unreadable_start", 2_538_347, true), timeProblemLine("end_first", 2_538_347, true),
      timeProblemLine("past_the_end", 2_538_347, true), timeProblemLine("past_the_end", 14_401_500, false),
      textProblemLine("empty_text", 0), textProblemLine("long_text", 512), changesLine(3), fixingLine(1), savedLine(at(10, 42)),
      leaveQuestion(1, "English"), leaveQuestion(3, "English"), discardQuestion(1, "English"), discardQuestion(3, "English"),
    ];
    const strings = [...stringsIn([EDITOR_WORDS, ROW_WORDS, LIST_PROBLEMS, SAVE_CARDS, LOAD_CARDS]), ...stringsIn(outputs)];
    const outside = new Set(strings.flatMap(codePoints).filter((code) => code < 0x20 || code > 0x7e));
    expect([...outside].sort((a, b) => a - b)).toEqual([0xb7, 0x2026]);
    expect(strings.filter((text) => text.includes("...") || CURLY_QUOTES.some((quote) => text.includes(quote)))).toEqual([]);
    expect(strings.filter((text) => text.includes(ELLIPSIS))).toEqual([EDITOR_WORDS.saving, loadingLine("English")]);
  });

  it("freezes every record, so no caller can change the words another reads", () => {
    const cards = [...Object.values(SAVE_CARDS), ...Object.values(LOAD_CARDS)];
    const records: readonly unknown[] = [
      EDITOR_WORDS, EDITOR_WORDS.heads, ROW_WORDS, LIST_PROBLEMS, SAVE_CARDS, LOAD_CARDS, ...cards,
      ...cards.map((one) => one.buttons), ...cards.flatMap((one) => one.buttons),
    ];
    expect(records.filter((record) => !Object.isFrozen(record))).toEqual([]);
    // The shapes too: a missing record is frozen to Object.isFrozen, so the check alone could pass on nothing.
    expect(EDITOR_WORDS.heads).toHaveLength(4);
    expect([Object.keys(SAVE_CARDS).length, Object.keys(LOAD_CARDS).length]).toEqual([8, 3]);
    expect(cards.map((one) => one.buttons.length)).toEqual([1, 0, 0, 0, 0, 0, 0, 1, 2, 2, 1]);
  });

  // No package rests on upload-words.ts's own imports too: today formatClock from transcript.ts,
  // RENDER_CONFLICTS from render-request.ts (which loads upload-answers.ts), and two of types only.
  it("loads no package, and nothing from the server or the components", () => {
    const { files, packages } = loadsFrom(join(SRC, "lib", "captions", "caption-editor-words.ts"));
    const shown = files.map((file) => relative(ROOT, file));
    expect(packages).toEqual([]);
    expect(shown).toContain(join("src", "lib", "media", "caption-edits.ts"));
    const outside = [join("src", "lib", "server"), join("src", "components"), join("src", "app")].map((folder) => folder + sep);
    expect(shown.filter((file) => outside.some((folder) => file.startsWith(folder)))).toEqual([]);
  });
});
