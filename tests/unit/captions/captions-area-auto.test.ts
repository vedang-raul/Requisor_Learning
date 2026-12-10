// What the tutor's Captions area shows and does for automatic captions (plan task 5.3d; the
// automatic-captions mock, frames A1 to A9, approved by the product owner on 9 Dec): the making
// line, the failed card and Try again, the no-speech line, an automatic row, the result note, an
// edited video's list, and the area waiting while a new version is made. Words are written out as
// the mock writes them. The builders are copies of captions-area.test.ts's.
import type { AutoCaptionsOutcome, RemoveOutcome, SaveOutcome } from "@/lib/captions/caption-requests";
import {
  emptyCaptionsArea, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type AreaStep, type CaptionRow, type ChosenFile, type PickTarget,
} from "@/lib/captions/captions-area";
import { captionsAreaView, type AreaView, type FormView } from "@/lib/captions/captions-area-view";
import type { AutoCaptions } from "@/lib/uploads/types";

const DOT = String.fromCharCode(0xb7);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const OTHER_ASSET = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const LENGTH_MS = 2_538_347;
const ADD: PickTarget = { mode: "add" };
const LANGUAGE_HINT = "Picked from your browser's language. Change it if the file is in another language.";

// The automatic captions' parts as the status route words them (5.3b).
const AUTO_FAILED: AutoCaptions = { state: "failed", language: "en", canTryAgain: true };
const AUTO_FINAL: AutoCaptions = { ...AUTO_FAILED, canTryAgain: false };
const MAKING: AutoCaptions = { state: "making", language: "en", canTryAgain: false };
const MADE: AutoCaptions = { state: "made", language: "en", canTryAgain: false };
const NO_SPEECH_JOB: AutoCaptions = { ...MADE, state: "no_speech" };
const HELD: AutoCaptions = { ...MADE, state: "held" };
const NO_JOB: AutoCaptions = { ...MADE, state: "none" };

// The mock's words, under the frame that draws each.
const MAKING_LINE = "English captions are being made from the video's sound. This can take several minutes."; // A1
const FORM_NOTE = "Automatic English captions are being made. Yours will be used instead."; // A1 c
const NO_SPEECH = "No speech was found in the video, so no automatic captions were made."; // A4
const MAKE_FAILED = "Couldn't make the English captions."; // A3 a
const NO_TRIES = "No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file."; // A3 c
const NO_TRIES_EDITED = "No tries are left for today. Try again tomorrow."; // A3 c on an edited video, which takes no upload (S3)
const BELONGS = "Captions belong to this video. If you replace the video, the new one starts with no captions."; // C3
const AUTO_BELONGS = "Captions belong to this video. If you replace the video, the new one starts without these captions."; // A8 b
const MOVED = "Captions were moved to match your cuts."; // E4, A9 c
const EDITED_LIMIT = "On an edited video, captions can be removed but not uploaded or edited."; // A7
const EDITED_LINE = `${MOVED} ${EDITED_LIMIT}`; // A7
const VIDEO_CHANGED = "The lesson's video changed, so this file wasn't saved."; // C4 k's title
const LIMITED = ["You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."]; // C4 i
const EDITED_EMPTY = "Captions can't be uploaded to an edited video."; // A7 c
const CHIP = "Automatic"; // A2, Q1
const NUDGE = "Made from the video's sound, so names and terms can be wrong. Check them in the editor."; // A2, Q2
const INSTEAD = "These are used instead of the automatic captions being made."; // A5 a
// Remove's sentences (C5 a; A8 c, d and e).
const FIRST = "Learners who open the lesson from now on won't see them.";
const AGAIN = "To bring them back, upload the file again.";
const NOT_AGAIN = "Automatic captions won't be made for this video again.";
const NOT_REPLACED = "Automatic captions won't take their place.";
const USED_INSTEAD = "The automatic captions being made will be used instead.";

const MAKING_VIEW = { kind: "making", line: MAKING_LINE };
const NO_SPEECH_VIEW = { kind: "no_speech", line: NO_SPEECH };
const failedCard = (lines: readonly string[], actions: readonly string[]): unknown => ({ kind: "card", card: { tone: "red", lock: false, lines, actions, target: null } });
const TRY_CARD = failedCard([MAKE_FAILED], ["try_again"]);
const FINAL_CARD = failedCard([MAKE_FAILED, NO_TRIES], []);
const FINAL_EDITED_CARD = failedCard([MAKE_FAILED, NO_TRIES_EDITED], []);
const REFUSED_CARD = failedCard([MAKE_FAILED], []);

const row = (language: string, label: string, cueCount: number, updatedAt: number): CaptionRow =>
  ({ language, label, cueCount, updatedAt: new Date(updatedAt).toISOString(), source: "upload" });
const EN = row("en", "English", 812, T);
const ES = row("es-419", "Spanish (Latin America)", 798, new Date(2026, 11, 3, 9, 0, 0).getTime());
/** English made by Amazon Transcribe. */
const AUTO_EN: CaptionRow = { ...EN, cueCount: 642, source: "transcribe" };

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read",
  read: {
    assetId: ASSET, captions: [EN, ES], canChangeCaptions: true, autoCaptions: null, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, versionBeingMade: false,
    sentAt: T, ...over,
  },
});
const failedRead = read({ captions: [ES], autoCaptions: AUTO_FAILED });

const FILE: ChosenFile = { name: "week-3-supply-chains.srt", sizeBytes: 65_536, text: "1\n00:00:01,000 --> 00:00:04,000\nHello and welcome.\n" };
const picked = (target: PickTarget = ADD, browserLanguage: string | null = "en-US"): AreaEvent => ({ type: "picked", target, file: FILE, browserLanguage });
const language = (code: string): AreaEvent => ({ type: "language", code });
const SUBMIT: AreaEvent = { type: "submit" };
const TRY_AGAIN: AreaEvent = { type: "try_again" };
const removeOf = (code: string): AreaEvent => ({ type: "remove", language: code });
const saved = (over: Partial<Extract<SaveOutcome, { readonly kind: "saved" }>> = {}): SaveOutcome =>
  ({ kind: "saved", language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: "0123456789abcdef", ...over });
const saveAnswered = (id: number, outcome: SaveOutcome, at: number = T): AreaEvent => ({ type: "save_answered", id, outcome, at });
const removeAnswered = (id: number, outcome: RemoveOutcome, at: number = T): AreaEvent => ({ type: "remove_answered", id, outcome, at });
const tryAnswered = (id: number, outcome: AutoCaptionsOutcome, at: number = T + 1000): AreaEvent => ({ type: "try_again_answered", id, outcome, at });
const STARTED: AutoCaptionsOutcome = { kind: "started", autoCaptions: MAKING };

const step = (state: AreaState, event: AreaEvent): AreaStep => stepCaptionsArea(state, event);
const from = (state: AreaState, ...events: readonly AreaEvent[]): AreaState => events.reduce((now, event) => step(now, event).state, state);
const after = (...events: readonly AreaEvent[]): AreaState => from(emptyCaptionsArea(), ...events);
/** The view 20 seconds after T, so a row saved at T reads "Updated just now". */
const view = (state: AreaState): AreaView => captionsAreaView(state, T + 20_000);

type Shown<K extends AreaView["kind"]> = Extract<AreaView, { readonly kind: K }>;
function shown<K extends AreaView["kind"]>(state: AreaState, kind: K): Shown<K> {
  const drawn = view(state);
  if (drawn.kind !== kind) throw new Error(`the area shows ${drawn.kind}, not ${kind}`);
  return drawn as Shown<K>;
}
const formOf = (state: AreaState): FormView => shown(state, "form").form;
function choiceOf(state: AreaState): Extract<FormView["language"], { readonly kind: "choice" }> {
  const field = formOf(state).language;
  if (field.kind !== "choice") throw new Error("the language is fixed, not a choice");
  return field;
}
const optionOf = (state: AreaState, code: string): unknown => choiceOf(state).options.find((option) => option.code === code);
/** What a step that changes nothing hands back: the very state it was given, and no call. */
const unchangedBy = (state: AreaState, ...events: readonly AreaEvent[]): readonly boolean[] =>
  events.map((event) => { const next = step(state, event); return next.state === state && next.call === null; });
const allTrue = (count: number): readonly boolean[] => Array.from({ length: count }, () => true);

const question = (sentence: string, message: string): Readonly<Record<string, unknown>> =>
  ({ title: `Remove the ${sentence} captions?`, message, confirm: "Remove captions", cancel: "Keep the captions", danger: true });
/** A row as the list draws it, in upload mode's words. */
const rowView = (code: string, label: string, count: string, updated: string): Readonly<Record<string, unknown>> => ({
  language: code, name: label, count, updated, chip: null, nudge: null,
  labels: { edit: `Edit the ${label} captions`, replace: `Replace the ${label} captions`, remove: `Remove the ${label} captions` },
  edit: { label: "Edit", name: `Edit the ${label} captions` },
  question: question(label, `${FIRST} ${AGAIN}`),
});
const EN_VIEW = rowView("en", "English", "812 captions", "Updated just now");
const ES_VIEW = rowView("es-419", "Spanish (Latin America)", "798 captions", "Updated Dec 3");
/** The same row on an edited video: no Edit, and Remove's question with its first sentence only (R2). */
const editedRow = (shownRow: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  ({ ...shownRow, edit: null, question: { ...(shownRow.question as object), message: FIRST } });

/** Freezes a value and everything it holds, so a step that changed its input would throw. */
function frozen<V>(value: V): V {
  if (typeof value !== "object" || value === null) return value;
  Object.values(value).forEach((inner) => frozen(inner));
  return Object.freeze(value);
}

describe("a language being made", () => {
  const makingOverSpanish = after(read({ captions: [ES], autoCaptions: MAKING }), picked(ADD, "en-US"));

  it("English being made stays on the Add form's list and starts the field from en-US, and the form says the tutor's own file is used instead (R1)", () => {
    expect([choiceOf(makingOverSpanish).value, choiceOf(makingOverSpanish).hint]).toEqual(["en", LANGUAGE_HINT]);
    expect(optionOf(makingOverSpanish, "en")).toEqual({ code: "en", label: `English ${DOT} en`, disabled: false });
    expect([formOf(makingOverSpanish).note, formOf(makingOverSpanish).submit]).toEqual([FORM_NOTE, { label: "Upload captions", disabled: false }]);
    expect(step(makingOverSpanish, SUBMIT).call).toMatchObject({ id: 1, kind: "save", language: "en" });
  });

  it("the form's note shows only while English is chosen and being made", () => {
    const french = from(makingOverSpanish, language("fr"));
    expect(formOf(french).note).toBeNull();
    expect(formOf(from(french, language("en"))).note).toBe(FORM_NOTE);
    // The waiting form drops it, as it drops Replace's note (C2 c).
    expect(formOf(from(makingOverSpanish, SUBMIT)).note).toBeNull();
    // The job ends while the form is open: the note goes with it.
    expect(formOf(from(makingOverSpanish, read({ captions: [ES], autoCaptions: HELD, sentAt: T + 5000 }))).note).toBeNull();
    // Without automatic captions, and on a Replace form, the notes are as approved.
    expect(formOf(after(read({ captions: [ES] }), picked(ADD, "en-US"))).note).toBeNull();
    expect(formOf(after(read({ captions: [ES], autoCaptions: MAKING }), picked({ mode: "replace", language: "es-419" }))).note)
      .toBe("This replaces all 798 Spanish (Latin America) captions, with any changes made to them in the editor.");
  });

  it("making shows its line before the empty line and after the intro, until a row has English", () => {
    expect(view(after(read({ captions: [], autoCaptions: MAKING })))).toEqual({ kind: "empty", card: null, auto: MAKING_VIEW, busy: false });
    expect(shown(after(read({ captions: [ES], autoCaptions: MAKING })), "list")).toMatchObject({ auto: MAKING_VIEW, belongs: AUTO_BELONGS });
    // The tutor's own English came first: the job still runs, and the line is gone.
    expect(shown(after(read({ autoCaptions: MAKING })), "list").auto).toBeNull();
    // English gets a row from the tutor's upload (A5 a).
    expect(shown(from(makingOverSpanish, SUBMIT, saveAnswered(1, saved())), "list").auto).toBeNull();
  });

  it("made, held and none draw no line; no speech draws its own until English has a row", () => {
    for (const autoCaptions of [MADE, HELD, NO_JOB]) {
      expect([view(after(read({ captions: [], autoCaptions }))), shown(after(read({ captions: [ES], autoCaptions })), "list").auto])
        .toEqual([{ kind: "empty", card: null, auto: null, busy: false }, null]);
    }
    expect(view(after(read({ captions: [], autoCaptions: NO_SPEECH_JOB })))).toEqual({ kind: "empty", card: null, auto: NO_SPEECH_VIEW, busy: false });
    expect(shown(after(read({ captions: [ES], autoCaptions: NO_SPEECH_JOB })), "list").auto).toEqual(NO_SPEECH_VIEW);
    expect(shown(after(read({ autoCaptions: NO_SPEECH_JOB })), "list").auto).toBeNull();
  });

  it("an English file saved while English is being made says it is used instead (A5 a)", () => {
    const english = from(makingOverSpanish, SUBMIT, saveAnswered(1, saved()));
    const insteadNote = { kind: "saved", lines: ["English captions saved: 812 captions.", INSTEAD] };
    expect(shown(english, "list").notice).toEqual(insteadNote);
    // Later reads leave it while the job runs on or ends held. A read sent before the save answered may say made: the job
    // ended just before the file was saved over its captions, and the tutor's own row is never announced as made.
    for (const autoCaptions of [MAKING, HELD]) {
      expect(shown(from(english, read({ captions: [EN, ES], autoCaptions, sentAt: T + 5000 })), "list").notice).toEqual(insteadNote);
    }
    const raced = from(makingOverSpanish, SUBMIT, saveAnswered(1, saved(), T + 6000), read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 5000 }));
    expect([shown(raced, "list").notice, shown(raced, "list").rows[0].chip]).toEqual([insteadNote, null]);
    // Another language, or English with no job being made: C3's result as approved.
    const french = from(makingOverSpanish, language("fr"), SUBMIT, saveAnswered(1, saved({ language: "fr", label: "French" })));
    expect(shown(french, "list").notice).toEqual({ kind: "saved", lines: ["French captions saved: 812 captions."] });
    const held = after(read({ captions: [ES], autoCaptions: HELD }), picked(ADD, "en-US"), SUBMIT, saveAnswered(1, saved()));
    expect(shown(held, "list").notice).toEqual({ kind: "saved", lines: ["English captions saved: 812 captions."] });
  });
});

describe("a failed job's card", () => {
  it("failed with Try again left: A3's card in red, with Try again, above the empty area and the list", () => {
    expect(view(after(read({ captions: [], autoCaptions: AUTO_FAILED })))).toEqual({ kind: "empty", card: null, auto: TRY_CARD, busy: false });
    expect(shown(after(failedRead), "list")).toMatchObject({ auto: TRY_CARD, notice: null, belongs: AUTO_BELONGS });
  });

  it("no try left is the card with A3 c's line and no button; no card once a row has the language, or while a form is open", () => {
    expect(shown(after(read({ captions: [ES], autoCaptions: AUTO_FINAL })), "list").auto).toEqual(FINAL_CARD);
    expect(shown(after(read({ autoCaptions: AUTO_FAILED })), "list").auto).toBeNull();
    // Only "en" holds the job's language: a tutor's en-GB file leaves the card (the en-* ruling).
    const british = row("en-GB", "English (United Kingdom)", 700, T);
    expect(shown(after(read({ captions: [british], autoCaptions: AUTO_FAILED })), "list").auto).toEqual(TRY_CARD);
    expect(Object.keys(view(from(after(failedRead), picked(ADD, "fr-FR"))))).toEqual(["kind", "card", "form"]);
  });

  it("a co-tutor sees the news lines, never the card, and nothing with no rows (A9)", () => {
    const lockedAuto = (autoCaptions: AutoCaptions | null): unknown => {
      const drawn = view(after(read({ captions: [ES], canChangeCaptions: false, autoCaptions })));
      return drawn.kind === "locked" ? drawn.auto : drawn.kind;
    };
    expect([MAKING, NO_SPEECH_JOB, AUTO_FAILED, null].map(lockedAuto)).toEqual([MAKING_VIEW, NO_SPEECH_VIEW, null, null]);
    expect(view(after(read({ captions: [], canChangeCaptions: false, autoCaptions: MAKING })))).toEqual({ kind: "none" });
  });

  it("auto mode's belongs line says a new video starts without these captions; without automatic captions the approved line stays", () => {
    expect(shown(after(read({ autoCaptions: null })), "list").belongs).toBe(BELONGS);
    for (const autoCaptions of [NO_JOB, MAKING, MADE, NO_SPEECH_JOB, HELD, AUTO_FAILED]) {
      expect(shown(after(read({ autoCaptions })), "list").belongs).toBe(AUTO_BELONGS);
    }
    expect(view(after(read({ canChangeCaptions: false, autoCaptions: MADE })))).toMatchObject({ kind: "locked", belongs: AUTO_BELONGS, moved: null });
  });
});

describe("an automatic row", () => {
  it("an automatic row carries the Automatic chip, and the nudge only where the tutor can open the editor (A2, A9 b, A7)", () => {
    const list = shown(after(read({ captions: [AUTO_EN, ES], autoCaptions: MADE })), "list");
    expect(list.rows.map((shownRow) => [shownRow.chip, shownRow.nudge])).toEqual([[CHIP, NUDGE], [null, null]]);
    const marks = (over: Partial<AreaRead>): unknown => {
      const drawn = view(after(read({ captions: [AUTO_EN, ES], autoCaptions: MADE, ...over })));
      return drawn.kind === "locked" || drawn.kind === "edited" ? drawn.rows.map((shownRow) => [shownRow.chip, shownRow.nudge]) : drawn.kind;
    };
    expect([marks({ canChangeCaptions: false }), marks({ captionLengthMs: null })]).toEqual([[[CHIP, null], [null, null]], [[CHIP, null], [null, null]]]);
  });

  it("the result note shows when the area sees a job end with captions, and goes once the tutor does something else (A2 a)", () => {
    const making = after(read({ captions: [ES], autoCaptions: MAKING }));
    const made = from(making, read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 5000 }));
    const note = { kind: "saved", lines: ["English captions made automatically: 642 captions."] };
    expect(shown(made, "list")).toMatchObject({ notice: note, auto: null });
    // A read leaves it, and the tutor's next action takes it away.
    expect(shown(from(made, read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 10_000 })), "list").notice).toEqual(note);
    expect(shown(from(made, removeOf("es-419")), "list").notice).toBeNull();
    // A tutor who opens the area after the job ended sees the row with no note, and a job that ends another way brings none.
    expect(shown(after(read({ captions: [AUTO_EN, ES], autoCaptions: MADE })), "list").notice).toBeNull();
    expect(shown(from(making, read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 5000 })), "list").notice).toBeNull();
    expect(shown(from(making, read({ captions: [AUTO_EN, ES], autoCaptions: null, sentAt: T + 5000 })), "list").notice).toBeNull();
    // The state says the job ended made: a row in its language while the job runs on, or once it ended held, brings none (Q3 a).
    for (const autoCaptions of [MAKING, HELD]) {
      for (const english of [EN, AUTO_EN]) {
        expect(shown(from(making, read({ captions: [english, ES], autoCaptions, sentAt: T + 5000 })), "list").notice).toBeNull();
      }
    }
    // Only an automatic row is the job's: the tutor's own file, saved over its captions as the job ended, is not announced.
    expect(shown(from(making, read({ captions: [EN, ES], autoCaptions: MADE, sentAt: T + 5000 })), "list").notice).toBeNull();
    // Made with no row in the language (removed in another tab), or over an open form: no note either.
    expect(shown(from(making, read({ captions: [ES], autoCaptions: MADE, sentAt: T + 5000 })), "list").notice).toBeNull();
    expect(from(making, picked(ADD, "fr-FR"), read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 5000 })).notice).toBeNull();
  });

  it("the result note never takes the place of a card that stands, and the new row still shows (R5)", () => {
    // Remove was refused while English was being made: the card asks the tutor to sign in again and press Remove, so it must stay.
    const refused = after(read({ captions: [ES], autoCaptions: MAKING }), removeOf("es-419"), removeAnswered(1, { kind: "refused", reason: "signed_out" }));
    const card = { kind: "card", card: { tone: "amber", lock: false, lines: ["Sign in again in a new tab, then come back and press Remove."], actions: [], target: null } };
    expect(shown(refused, "list").notice).toEqual(card);
    const made = shown(from(refused, read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 5000 })), "list");
    expect([made.notice, made.auto, made.rows.map((shownRow) => [shownRow.name, shownRow.chip])]).toEqual([card, null, [["English", CHIP], ["Spanish (Latin America)", null]]]);
    // Only a card holds the note back: a removal's note gives way to it, as any note but a card does (A2 a).
    const french = row("fr", "French", 700, T);
    const removed = after(read({ captions: [ES, french], autoCaptions: MAKING }), removeOf("es-419"), removeAnswered(1, { kind: "removed" }));
    expect(shown(removed, "list").notice).toEqual({ kind: "removed", line: "Spanish (Latin America) captions removed." });
    const removedThenMade = from(removed, read({ captions: [AUTO_EN, french], autoCaptions: MADE, sentAt: T + 5000 }));
    expect(shown(removedThenMade, "list").notice).toEqual({ kind: "saved", lines: ["English captions made automatically: 642 captions."] });
  });

  it("a card an edited video never draws holds no note back: a refused pick's card from before the edit went live", () => {
    const hidden = after(
      read({ captions: [], autoCaptions: MAKING }), { type: "pick_refused", target: ADD, reason: "too_big" },
      read({ captions: [], autoCaptions: MAKING, captionLengthMs: null, sentAt: T + 1000 }),
      read({ captions: [AUTO_EN], autoCaptions: MADE, captionLengthMs: null, sentAt: T + 2000 }),
    );
    expect(shown(hidden, "edited").notice).toEqual({ kind: "saved", lines: ["English captions made automatically: 642 captions."] });
  });

  it("nor does C4 n's card for a save refused as signed out before the edit went live", () => {
    const hidden = after(
      read({ captions: [], autoCaptions: MAKING }), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "refused", reason: "signed_out" }),
      read({ captions: [], autoCaptions: MAKING, captionLengthMs: null, sentAt: T + 1000 }),
      read({ captions: [AUTO_EN], autoCaptions: MADE, captionLengthMs: null, sentAt: T + 2000 }),
    );
    expect(hidden.notice).toEqual(expect.objectContaining({ kind: "made" }));
    expect(shown(hidden, "edited").notice).toEqual({ kind: "saved", lines: ["English captions made automatically: 642 captions."] });
  });

  it("on a video that isn't edited, a refused pick's card still holds the note back (R5): the list draws it", () => {
    const kept = after(
      read({ captions: [], autoCaptions: MAKING }), { type: "pick_refused", target: ADD, reason: "too_big" },
      read({ captions: [AUTO_EN], autoCaptions: MADE, sentAt: T + 2000 }),
    );
    expect(kept.notice).toEqual(expect.objectContaining({ kind: "card", card: "file_too_big" }));
  });

  it("Remove's question follows the row's source and the job (A8 c to e), and drops the upload sentence on an edited video (R2)", () => {
    const messages = (captions: readonly CaptionRow[], autoCaptions: AutoCaptions | null, captionLengthMs: number | null = LENGTH_MS): unknown => {
      const drawn = view(after(read({ captions, autoCaptions, captionLengthMs })));
      return drawn.kind === "list" || drawn.kind === "edited" ? drawn.rows.map((shownRow) => shownRow.question.message) : drawn.kind;
    };
    expect(messages([AUTO_EN, ES], MADE)).toEqual([`${FIRST} ${NOT_AGAIN}`, `${FIRST} ${AGAIN}`]);
    expect(messages([EN, ES], HELD)).toEqual([`${FIRST} ${AGAIN} ${NOT_REPLACED}`, `${FIRST} ${AGAIN}`]);
    expect(messages([EN, ES], MAKING)).toEqual([`${FIRST} ${AGAIN} ${USED_INSTEAD}`, `${FIRST} ${AGAIN}`]);
    expect(messages([EN, ES], null)).toEqual([`${FIRST} ${AGAIN}`, `${FIRST} ${AGAIN}`]);
    expect(messages([AUTO_EN, ES], MADE, null)).toEqual([`${FIRST} ${NOT_AGAIN}`, FIRST]);
    expect(messages([EN, ES], HELD, null)).toEqual([`${FIRST} ${NOT_REPLACED}`, FIRST]);
    expect(messages([EN, ES], MAKING, null)).toEqual([`${FIRST} ${USED_INSTEAD}`, FIRST]);
  });
});

describe("Try again", () => {
  const failed = after(failedRead);
  const pressed = step(failed, TRY_AGAIN);

  it("Try again hands back one call of kind auto and switches the buttons off; a second press sends nothing", () => {
    expect([pressed.call, pressed.state.out]).toEqual([{ id: 1, kind: "auto" }, { id: 1, kind: "auto" }]);
    // The card stays while the call is out; its button is off through busy.
    expect(shown(pressed.state, "list")).toMatchObject({ busy: true, auto: TRY_CARD, notice: null });
    expect(unchangedBy(pressed.state, TRY_AGAIN, removeOf("es-419"), picked(ADD))).toEqual(allTrue(3));
  });

  it("a press takes away the card the press before left: none while the second call is out, and none once it started", () => {
    const again = step(from(pressed.state, tryAnswered(1, { kind: "failed" })), TRY_AGAIN);
    expect([again.call, shown(again.state, "list").notice]).toEqual([{ id: 2, kind: "auto" }, null]);
    expect(shown(from(again.state, tryAnswered(2, STARTED, T + 2000)), "list")).toMatchObject({ notice: null, auto: MAKING_VIEW });
  });

  it("no call when nothing failed, when no try is left, when a row has the language, for a co-tutor, or while a form is open", () => {
    expect([
      ...unchangedBy(after(read({ autoCaptions: MAKING })), TRY_AGAIN),
      ...unchangedBy(after(read({ captions: [ES], autoCaptions: AUTO_FINAL })), TRY_AGAIN),
      ...unchangedBy(after(read({ autoCaptions: AUTO_FAILED })), TRY_AGAIN),
      ...unchangedBy(after(read({ captions: [ES], autoCaptions: AUTO_FAILED, canChangeCaptions: false })), TRY_AGAIN),
      ...unchangedBy(from(failed, picked(ADD, "fr-FR")), TRY_AGAIN),
      ...unchangedBy(after(read({ autoCaptions: null })), TRY_AGAIN),
      ...unchangedBy(emptyCaptionsArea(), TRY_AGAIN),
    ]).toEqual(allTrue(7));
  });

  it("started: the card goes and the making line comes back, from the answer, until a read sent after it (A3 d)", () => {
    const started = from(pressed.state, tryAnswered(1, STARTED));
    expect(shown(started, "list")).toMatchObject({ auto: MAKING_VIEW, busy: false, notice: null });
    // English stays offered, with the form's note (R1).
    const form = from(started, picked(ADD, "en-US"));
    expect([choiceOf(form).value, formOf(form).note]).toEqual(["en", FORM_NOTE]);
    // A read sent in the answer's own millisecond may have left before the job was made.
    expect(shown(from(started, read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 1000 })), "list").auto).toEqual(MAKING_VIEW);
    expect(shown(from(started, read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 1001 })), "list").auto).toEqual(TRY_CARD);
    // A read that can't list the captions keeps the last list, and the answer with it.
    const unlisted = read({ captions: null, canChangeCaptions: null, autoCaptions: null, captionLengthMs: null, sentAt: T + 5000 });
    expect(shown(from(started, unlisted), "list").auto).toEqual(MAKING_VIEW);
  });

  it("a refusal that comes after a read with no automatic captions clears the call and nothing else", () => {
    const switched = from(pressed.state, read({ captions: [ES], autoCaptions: null, sentAt: T + 500 }));
    const refusedNow = from(switched, tryAnswered(1, { kind: "refused", reason: "auto_captions_off" }));
    expect(refusedNow).toEqual({ ...switched, out: null });
    expect(shown(refusedNow, "list")).toMatchObject({ auto: null, belongs: BELONGS, busy: false });
  });

  it.each(["auto_captions_off", "auto_captions_active", "auto_captions_exists", "wrong_state"] as const)(
    "a refusal that says the job can't start now leaves the card with no button and no second line until the next read, and no card of its own: %s",
    (reason) => {
      const refusedNow = from(pressed.state, tryAnswered(1, { kind: "refused", reason }));
      expect(shown(refusedNow, "list")).toMatchObject({ notice: null, auto: REFUSED_CARD, busy: false });
      expect(shown(from(refusedNow, read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 1001 })), "list").auto).toEqual(TRY_CARD);
    },
  );

  it("a refusal for the caps says no tries are left, until a read says otherwise (A3's notes)", () => {
    const capped = from(pressed.state, tryAnswered(1, { kind: "refused", reason: "auto_captions_limit" }));
    expect(shown(capped, "list")).toMatchObject({ notice: null, auto: FINAL_CARD });
    expect(shown(from(capped, read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 1001 })), "list").auto).toEqual(TRY_CARD);
  });

  it.each<readonly [label: string, outcome: AutoCaptionsOutcome, card: Readonly<Record<string, unknown>>]>([
    ["signed out", { kind: "refused", reason: "signed_out" }, { tone: "amber", lock: false, lines: ["Sign in again in a new tab, then come back and press Try again."], actions: [] }],
    ["a co-tutor", { kind: "refused", reason: "caption_not_uploader" }, {
      tone: "red", lock: true, lines: ["Only the video's uploader or a university admin can change its captions."], actions: [],
    }],
    ["the lesson gone", { kind: "refused", reason: "lesson_gone" }, {
      tone: "red", lock: false, lines: ["This lesson is gone, or you can no longer change it.", "Reload the course to see it as it is now."], actions: ["reload"],
    }],
    ["captions off", { kind: "refused", reason: "captions_off" }, { tone: "amber", lock: false, lines: ["Captions are switched off right now.", "Try again later."], actions: [] }],
    ["the limit", { kind: "limited", retryAfterMs: 42_000 }, {
      tone: "amber", lock: false, lines: ["You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."], actions: [],
    }],
    ["a failed call", { kind: "failed" }, { tone: "red", lock: false, lines: ["Check your connection and try again."], actions: [] }],
  ])("every other answer shows its card under the failed card, which keeps Try again (A3 f): %s", (_label, outcome, card) => {
    const answered = from(pressed.state, tryAnswered(1, outcome));
    expect(shown(answered, "list")).toMatchObject({ notice: { kind: "card", card: { ...card, target: null } }, auto: TRY_CARD, busy: false });
  });

  it("aborted clears the call and nothing else; an answer for a call that is no longer out changes nothing", () => {
    const aborted = from(pressed.state, tryAnswered(1, { kind: "aborted" }));
    expect(aborted).toEqual({ ...failed, nextId: 2 });
    expect([...unchangedBy(pressed.state, tryAnswered(2, STARTED)), ...unchangedBy(aborted, tryAnswered(1, STARTED))]).toEqual(allTrue(2));
  });

  it("another video drops the answer and the call", () => {
    for (const state of [pressed.state, from(pressed.state, tryAnswered(1, STARTED))]) {
      const other = from(state, read({ assetId: OTHER_ASSET, captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 5000 }));
      expect([other.auto, other.out, shown(other, "list").auto]).toEqual([null, null, TRY_CARD]);
    }
  });
});

describe("an edited video", () => {
  it("an edited video's list: the rows with Remove only, under E4's line and A7's limit, and no Add", () => {
    expect(view(after(read({ captionLengthMs: null })))).toEqual({
      kind: "edited", notice: null, auto: null, moved: EDITED_LINE, rows: [editedRow(EN_VIEW), editedRow(ES_VIEW)], belongs: BELONGS, busy: false,
    });
    expect(view(after(read({ captionLengthMs: null, autoCaptions: MADE })))).toMatchObject({ kind: "edited", belongs: AUTO_BELONGS });
  });

  it("Remove works on an edited video: one removal, and its answer takes the row away with the note", () => {
    const asked = step(after(read({ captionLengthMs: null })), removeOf("en"));
    expect([asked.call, shown(asked.state, "edited").busy]).toEqual([{ id: 1, kind: "remove", language: "en" }, true]);
    const removed = shown(from(asked.state, removeAnswered(1, { kind: "removed" })), "edited");
    expect([removed.rows.map((shownRow) => shownRow.language), removed.notice]).toEqual([["es-419"], { kind: "removed", line: "English captions removed." }]);
  });

  it("an edited video with no rows shows the making line or the failed card over A7 c's line, and nothing otherwise (the owner's Q6 a)", () => {
    expect(view(after(read({ captionLengthMs: null, captions: [] })))).toEqual({ kind: "none" });
    expect(view(after(read({ captionLengthMs: null, captions: [], autoCaptions: NO_SPEECH_JOB })))).toEqual({ kind: "none" });
    const failedEdit = after(read({ captionLengthMs: null, captions: [], autoCaptions: AUTO_FAILED }));
    expect(view(failedEdit)).toEqual({ kind: "edited_empty", card: null, auto: TRY_CARD, line: EDITED_EMPTY, busy: false });
    expect(view(after(read({ captionLengthMs: null, captions: [], autoCaptions: MAKING }))))
      .toEqual({ kind: "edited_empty", card: null, auto: MAKING_VIEW, line: EDITED_EMPTY, busy: false });
    // Try again goes from there too, and its failure shows its card under the failed card.
    const pressed = step(failedEdit, TRY_AGAIN);
    expect([pressed.call, view(pressed.state)]).toEqual([{ id: 1, kind: "auto" }, { kind: "edited_empty", card: null, auto: TRY_CARD, line: EDITED_EMPTY, busy: true }]);
    expect(view(from(pressed.state, tryAnswered(1, { kind: "failed" })))).toEqual({
      kind: "edited_empty", card: { tone: "red", lock: false, lines: ["Check your connection and try again."], actions: [], target: null },
      auto: TRY_CARD, line: EDITED_EMPTY, busy: false,
    });
  });

  it("with no try left, an edited video's failed card leaves out the own-file clause, with no rows and over them, and the list keeps A3 c's line (S3)", () => {
    // An edited video takes no upload, so "or add your own .vtt or .srt file" is untrue there; Try again does work on one, so tomorrow stays.
    const noRows = shown(after(read({ captionLengthMs: null, captions: [], autoCaptions: AUTO_FINAL })), "edited_empty");
    const overSpanish = shown(after(read({ captionLengthMs: null, captions: [ES], autoCaptions: AUTO_FINAL })), "edited");
    expect(noRows).toEqual({ kind: "edited_empty", card: null, auto: FINAL_EDITED_CARD, line: EDITED_EMPTY, busy: false });
    expect(overSpanish.auto).toEqual(FINAL_EDITED_CARD);
    // The caps' refusal of Try again on an edited video says the same.
    const capped = from(after(read({ captionLengthMs: null, captions: [], autoCaptions: AUTO_FAILED })), TRY_AGAIN, tryAnswered(1, { kind: "refused", reason: "auto_captions_limit" }));
    expect(shown(capped, "edited_empty").auto).toEqual(FINAL_EDITED_CARD);
    const secondLines = [noRows.auto, overSpanish.auto].map((auto) => (auto !== null && auto.kind === "card" ? auto.card.lines[1] : null));
    expect(secondLines).toEqual([NO_TRIES_EDITED, NO_TRIES_EDITED]);
    expect(secondLines.filter((line) => line === null || line.includes(".vtt"))).toEqual([]);
    // A video with no edit keeps A3 c's whole line, over the empty area and the list.
    expect(view(after(read({ captions: [], autoCaptions: AUTO_FINAL })))).toEqual({ kind: "empty", card: null, auto: FINAL_CARD, busy: false });
    expect(shown(after(read({ captions: [ES], autoCaptions: AUTO_FINAL })), "list").auto).toEqual(FINAL_CARD);
  });

  it.each(["auto_captions_off", "auto_captions_active", "auto_captions_exists", "wrong_state"] as const)(
    "on an edited video too, a refusal that says the job can't start now leaves A3's title alone, with no no-tries line, with no rows and over them: %s",
    (reason) => {
      // Only the caps' refusal says no try is left; these take the button away, one of them while a job runs in another tab (S3).
      const refusedOver = (captions: readonly CaptionRow[]): AreaState =>
        from(after(read({ captionLengthMs: null, captions, autoCaptions: AUTO_FAILED })), TRY_AGAIN, tryAnswered(1, { kind: "refused", reason }));
      expect([shown(refusedOver([]), "edited_empty").auto, shown(refusedOver([ES]), "edited").auto]).toEqual([REFUSED_CARD, REFUSED_CARD]);
    },
  );

  it("a co-tutor's locked view of an edited video gains E4's line alone (A9 c)", () => {
    expect(view(after(read({ captionLengthMs: null, canChangeCaptions: false })))).toEqual({
      kind: "locked", auto: null, rows: [editedRow(EN_VIEW), editedRow(ES_VIEW)], moved: MOVED, belongs: BELONGS,
    });
  });

  it("a form kept from before the edit is not drawn and sends nothing, nor is its card; Remove and Try again still go", () => {
    const open = after(failedRead, picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "failed" }));
    expect(shown(open, "form").card?.actions).toEqual(["retry", "choose"]);
    const edited = from(open, read({ captions: [ES], autoCaptions: AUTO_FAILED, captionLengthMs: null, sentAt: T + 5000 }));
    expect(shown(edited, "edited")).toMatchObject({ notice: null, auto: TRY_CARD });
    expect(unchangedBy(edited, SUBMIT)).toEqual([true]);
    expect(step(edited, removeOf("es-419")).call).toEqual({ id: 2, kind: "remove", language: "es-419" });
    expect(step(edited, TRY_AGAIN).call).toEqual({ id: 2, kind: "auto" });
  });

  it("C4 n's card goes with the form it names, in either mode, while Try again's own signed-out card stays", () => {
    const targets: readonly PickTarget[] = [ADD, { mode: "replace", language: "es-419" }];
    for (const target of targets) {
      const signedOut = after(failedRead, picked(target, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "refused", reason: "signed_out" }));
      const edited = from(signedOut, read({ captions: [ES], autoCaptions: AUTO_FAILED, captionLengthMs: null, sentAt: T + 5000 }));
      expect([shown(signedOut, "form").card?.lines[0], shown(edited, "edited").notice]).toEqual(["You were signed out, so this file wasn't saved.", null]);
      const tryRefused = from(edited, TRY_AGAIN, tryAnswered(2, { kind: "refused", reason: "signed_out" }));
      expect(shown(tryRefused, "edited").notice)
        .toEqual({ kind: "card", card: { tone: "amber", lock: false, lines: ["Sign in again in a new tab, then come back and press Try again."], actions: [], target: null } });
    }
  });

  it("a failed job's card shows on an edited video too, and a card with no button stays above the rows", () => {
    expect(shown(after(read({ captions: [ES], autoCaptions: AUTO_FAILED, captionLengthMs: null })), "edited").auto).toEqual(TRY_CARD);
    const failedRemove = after(read({ captionLengthMs: null }), removeOf("en"), removeAnswered(1, { kind: "failed" }));
    expect(shown(failedRemove, "edited").notice)
      .toEqual({ kind: "card", card: { tone: "red", lock: false, lines: ["Check your connection and try again."], actions: [], target: null } });
  });

  it("over an edited video, the card for a save the edit refused keeps k's title alone, since the view's own line says the limit; before that read it keeps both lines (S6)", () => {
    const refusedFor = (captions: readonly CaptionRow[], autoCaptions: AutoCaptions | null): AreaState =>
      after(read({ captions, autoCaptions }), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "refused", reason: "caption_edited_video" }));
    const bothLines = { kind: "card", card: { tone: "amber", lock: false, lines: [VIDEO_CHANGED, EDITED_LIMIT], actions: [], target: null } };
    const titleOnly = { kind: "card", card: { tone: "amber", lock: false, lines: [VIDEO_CHANGED], actions: [], target: null } };
    // The refusal comes while the list stands, before the read that shows the edit: both lines, over the list and the empty area.
    const overList = refusedFor([ES], null);
    const overEmpty = refusedFor([], MAKING);
    expect([shown(overList, "list").notice, view(overEmpty)]).toEqual([bothLines, { kind: "empty", card: bothLines.card, auto: MAKING_VIEW, busy: false }]);
    // The read that shows the edit draws the edited view, whose own line says the limit: the card keeps its title alone.
    const edited = from(overList, read({ captions: [ES], captionLengthMs: null, sentAt: T + 5000 }));
    expect(shown(edited, "edited")).toMatchObject({ notice: titleOnly, moved: EDITED_LINE });
    const editedEmpty = from(overEmpty, read({ captions: [], autoCaptions: MAKING, captionLengthMs: null, sentAt: T + 5000 }));
    expect(view(editedEmpty)).toEqual({ kind: "edited_empty", card: titleOnly.card, auto: MAKING_VIEW, line: EDITED_EMPTY, busy: false });
    // No other card changes: a two-line card set on the edited video keeps both lines, over the rows and with none.
    const limited = { kind: "card", card: { tone: "amber", lock: false, lines: LIMITED, actions: [], target: null } };
    expect(shown(from(edited, removeOf("es-419"), removeAnswered(2, { kind: "limited", retryAfterMs: null })), "edited").notice).toEqual(limited);
    const triedEmpty = from(after(read({ captions: [], autoCaptions: AUTO_FAILED, captionLengthMs: null })), TRY_AGAIN, tryAnswered(1, { kind: "limited", retryAfterMs: 42_000 }));
    expect(shown(triedEmpty, "edited_empty").card).toEqual(limited.card);
  });
});

describe("while a new version is being made", () => {
  it("nothing in the area can be pressed until the new version is live (the 5.R review's ruling)", () => {
    const making = after(read({ captions: [ES], autoCaptions: AUTO_FAILED, versionBeingMade: true }));
    const refusedPick: AreaEvent = { type: "pick_refused", target: ADD, reason: "too_big" };
    const openWhileMaking = from(after(read({ captions: [ES] }), picked(ADD, "fr-FR")), read({ captions: [ES], versionBeingMade: true, sentAt: T + 5000 }));
    expect([
      ...unchangedBy(making, picked(ADD), picked({ mode: "replace", language: "es-419" }), removeOf("es-419"), TRY_AGAIN, refusedPick),
      ...unchangedBy(openWhileMaking, SUBMIT),
    ]).toEqual(allTrue(6));
    // The list and its card still show.
    expect(shown(making, "list")).toMatchObject({ auto: TRY_CARD, rows: [ES_VIEW] });
    // A read with no version being made gives the presses back, a read with no list included.
    const unlisted = read({ captions: null, canChangeCaptions: null, captionLengthMs: null, sentAt: T + 5000 });
    expect(step(from(making, unlisted), TRY_AGAIN).call).toEqual({ id: 1, kind: "auto" });
  });
});

describe("the step's inputs", () => {
  it("no step changes the state or the event it was given", () => {
    const reasons = [
      "auto_captions_off", "auto_captions_active", "auto_captions_limit", "auto_captions_exists", "wrong_state", "captions_off", "caption_not_uploader",
      "signed_out", "lesson_gone",
    ] as const;
    const outcomes: readonly AutoCaptionsOutcome[] = [
      STARTED, { kind: "aborted" }, { kind: "failed" }, { kind: "limited", retryAfterMs: 42_000 },
      ...reasons.map((reason): AutoCaptionsOutcome => ({ kind: "refused", reason })),
    ];
    const scripts: readonly (readonly AreaEvent[])[] = [
      ...outcomes.map((outcome) => [failedRead, TRY_AGAIN, tryAnswered(1, outcome), read({ captions: [ES], autoCaptions: AUTO_FAILED, sentAt: T + 9000 })]),
      [read({ captions: [ES], autoCaptions: MAKING }), picked(ADD), language("en"), SUBMIT, saveAnswered(1, saved()), read({ autoCaptions: MAKING, sentAt: T + 9000 })],
      [read({ captions: [ES], autoCaptions: MAKING }), read({ captions: [AUTO_EN, ES], autoCaptions: MADE, sentAt: T + 5000 }), removeOf("en")],
      [read({ captionLengthMs: null }), removeOf("en"), removeAnswered(1, { kind: "removed" })],
      [read({ captions: [], captionLengthMs: null, autoCaptions: AUTO_FAILED }), TRY_AGAIN, tryAnswered(1, STARTED)],
      [read({ versionBeingMade: true }), picked(ADD), read({ sentAt: T + 5000 })],
    ];
    const run = (events: readonly AreaEvent[]): AreaState => events.reduce((state, event) => {
      const next = stepCaptionsArea(frozen(state), frozen(event)).state;
      captionsAreaView(frozen(next), T + 20_000);
      return next;
    }, emptyCaptionsArea());
    expect(scripts).toHaveLength(18);
    // A write to a frozen input throws here, so a script that runs through changed nothing it was given.
    expect(scripts.map((events) => { run(events); return events.length; })).toEqual(scripts.map((events) => events.length));
  });

  it("a read that leaves autoCaptions out takes no job state, as a list without the flag is locked: the browser fails closed", () => {
    const left = { assetId: ASSET, captions: [EN, ES], canChangeCaptions: true, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, versionBeingMade: false, sentAt: T };
    const listed = after({ type: "read", read: left } as unknown as AreaEvent);
    expect([listed.listed?.autoCaptions, shown(listed, "list").auto, shown(listed, "list").belongs]).toEqual([null, null, BELONGS]);
  });

  it("a save's row is the tutor's upload", () => {
    const savedFrench = after(read(), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, saved({ language: "fr", label: "French" })));
    expect(savedFrench.changes[0]).toMatchObject({ kind: "saved", row: { language: "fr", source: "upload" } });
  });
});
