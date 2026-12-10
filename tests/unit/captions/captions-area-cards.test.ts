// The Captions area's cards (plan task 5.1e; the approved captions mock, C4 and C5): which answer
// brings which card, where it stands, what it does to the form, and when it goes. Each card's words
// are written out as the mock writes them. captions-area.test.ts holds the list and the form; this
// file has its own copies of that file's builders.
import { captionBody, type RemoveOutcome, type SaveOutcome, type SaveRefusal } from "@/lib/captions/caption-requests";
import {
  emptyCaptionsArea, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type AreaStep, type CaptionRow, type ChosenFile, type PickTarget,
} from "@/lib/captions/captions-area";
import { captionsAreaView, type AreaView, type CardView, type FormView } from "@/lib/captions/captions-area-view";

const DOT = String.fromCharCode(0xb7);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LENGTH_MS = 2_538_347;
const ADD: PickTarget = { mode: "add" };
const REPLACE_EN: PickTarget = { mode: "replace", language: "en" };
const TYPED = "Cours de logistique";

const row = (language: string, label: string, cueCount: number, updatedAt: number): CaptionRow =>
  ({ language, label, cueCount, updatedAt: new Date(updatedAt).toISOString(), source: "upload" });
const EN = row("en", "English", 812, T);
const ES = row("es-419", "Spanish (Latin America)", 798, new Date(2026, 11, 3, 9, 0, 0).getTime());
const FR = row("fr", "French", 640, T);
/** Nine languages of the list, none of them French: one place of the ten is left. */
const NINE: readonly CaptionRow[] = ["ar", "de", "es", "hi", "it", "ja", "ko", "sv", "zh-Hans"].map((code) => row(code, `Track ${code}`, 10, T));

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read",
  read: {
    assetId: ASSET, captions: [EN, ES], canChangeCaptions: true, autoCaptions: null, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, versionBeingMade: false,
    sentAt: T, ...over,
  },
});
const FILE: ChosenFile = {
  name: "week-3-supply-chains.srt", sizeBytes: 65_536,
  text: "1\n00:00:01,000 --> 00:00:04,000\nHello and welcome.\n\n2\n00:00:04,500 --> 00:00:07,250\nSee you next week.\n",
};
const OTHER_FILE: ChosenFile = { name: "week-3-supply-chains-fixed.srt", sizeBytes: 67_584, text: FILE.text };
const picked = (target: PickTarget = ADD, browserLanguage: string | null = "en-US", file: ChosenFile = FILE): AreaEvent =>
  ({ type: "picked", target, file, browserLanguage });
const language = (code: string): AreaEvent => ({ type: "language", code });
const name = (value: string): AreaEvent => ({ type: "name", value });
const SUBMIT: AreaEvent = { type: "submit" };
const CANCEL: AreaEvent = { type: "cancel" };
const removeOf = (code: string): AreaEvent => ({ type: "remove", language: code });
const saveAnswered = (id: number, outcome: SaveOutcome, at: number = T): AreaEvent => ({ type: "save_answered", id, outcome, at });
const removeAnswered = (id: number, outcome: RemoveOutcome, at: number = T): AreaEvent => ({ type: "remove_answered", id, outcome, at });
const refused = (reason: SaveRefusal): SaveOutcome => ({ kind: "refused", reason });
const SAVED: SaveOutcome = { kind: "saved", language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 3, leftOutNoLength: 1, revision: "0123456789abcdef" };

const step = (state: AreaState, event: AreaEvent): AreaStep => stepCaptionsArea(state, event);
const from = (state: AreaState, ...events: readonly AreaEvent[]): AreaState => events.reduce((now, event) => step(now, event).state, state);
const after = (...events: readonly AreaEvent[]): AreaState => from(emptyCaptionsArea(), ...events);
const view = (state: AreaState): AreaView => captionsAreaView(state, T + 20_000);

type Shown<K extends AreaView["kind"]> = Extract<AreaView, { readonly kind: K }>;
function shown<K extends AreaView["kind"]>(state: AreaState, kind: K): Shown<K> {
  const drawn = view(state);
  if (drawn.kind !== kind) throw new Error(`the area shows ${drawn.kind}, not ${kind}`);
  return drawn as Shown<K>;
}
const formOf = (state: AreaState): FormView => shown(state, "form").form;
const valueOf = (state: AreaState): string => {
  const field = formOf(state).language;
  return field.kind === "choice" ? field.value : `fixed on ${field.code}`;
};
const optionOf = (state: AreaState, code: string): unknown => {
  const field = formOf(state).language;
  return field.kind === "choice" ? field.options.find((option) => option.code === code) : undefined;
};
const namesOf = (state: AreaState): readonly string[] => shown(state, "list").rows.map((shownRow) => shownRow.name);
/** The card above the list, or null when the list's notice is no card. */
const listCard = (state: AreaState): CardView | null => {
  const { notice } = shown(state, "list");
  return notice !== null && notice.kind === "card" ? notice.card : null;
};

/** Each card's words as the mock writes them (C4), under the reason that brings it. */
const A = ["That file has no captions in it.", "Use a .vtt or .srt subtitle file."];
const C_TOO_BIG = ["This file is too big for captions.", "Subtitle files are usually well under 1 MB. Check that it's the subtitle file for this video."];
const F_SHORT = ["None of this file's captions fall inside the video.", "Check that this file is for this video."];
const F = ["None of this file's captions fall inside the video.", "The video is 42:18 long. Check that this file is for this video."];
const H = ["This video already has captions in 10 languages.", "That's the most it can have. Remove one to add another."];
const I = ["You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."];
const J = ["Captions are switched off right now.", "This file wasn't saved. Try again later."];
const K = ["The lesson's video changed, so this file wasn't saved.", "Captions can be added once the lesson's video is ready."];
// A save refused because an edit went live: k's title, then the edited video's limit (the 5.R review's ruling; mock A7).
const K_EDITED = ["The lesson's video changed, so this file wasn't saved.", "On an edited video, captions can be removed but not uploaded or edited."];
const L = ["Only the video's uploader or a university admin can change its captions.", "This file wasn't saved."];
const M = ["Couldn't save the captions.", "Check your connection and try again."];
const N = ["You were signed out, so this file wasn't saved.", "Sign in again in a new tab, then come back and press Upload captions."];
const N_REPLACE = ["You were signed out, so this file wasn't saved.", "Sign in again in a new tab, then come back and press Replace captions."];
const O = ["This lesson is gone, or you can no longer change it.", "This file wasn't saved. Reload the course to see it as it is now."];
const card = (tone: "red" | "amber", lines: readonly string[], actions: readonly string[] = [], target: PickTarget | null = null, lock = false): unknown =>
  ({ tone, lock, lines, actions, target });

/** Over Spanish alone: an Add form holding French, picked by hand, and a typed name. */
const frenchForm = after(read({ captions: [ES] }), picked(), language("fr"), name(TYPED));
/** That form's file, sent and answered. */
const answered = (outcome: SaveOutcome): AreaState => from(frenchForm, SUBMIT, saveAnswered(1, outcome));
/** Remove on the English row, answered. */
const removal = (outcome: RemoveOutcome): AreaState => after(read(), removeOf("en"), removeAnswered(1, outcome));

describe("a refused save's cards", () => {
  it.each<readonly [reason: SaveRefusal, title: string]>([
    ["caption_no_cues", "That file has no captions in it."],
    ["caption_not_utf8", "That file isn't UTF-8 text."],
    ["caption_too_large", "This file's captions come to more than 1 MB."],
    ["file_too_big", "This file is too big for captions."],
    ["caption_too_many_cues", "This file has more than 20,000 captions."],
    ["caption_long_text", "A caption in this file is over 500 characters."],
    ["caption_none_inside", "None of this file's captions fall inside the video."],
  ])("a to f and the too-big file: the card stands where the form stood, the list shows again, and Choose another file brings the form back with its language and name: %s", (reason, title) => {
    const refusedFile = answered(refused(reason));
    const shownCard = listCard(refusedFile);
    expect(shownCard).toMatchObject({ tone: "red", lock: false, actions: ["choose"], target: { mode: "add" } });
    expect(shownCard?.lines[0]).toBe(title);
    expect(shownCard?.lines).toHaveLength(2);
    // The list is under the card, so a tutor with no better file at hand still sees the rows.
    expect(namesOf(refusedFile)).toEqual(["Spanish (Latin America)"]);
    expect([refusedFile.form, shown(refusedFile, "list").busy]).toEqual([null, false]);
    // The next file opens the form as it was, whatever the browser's language is.
    const reopened = from(refusedFile, picked(ADD, "en-US", OTHER_FILE));
    const form = formOf(reopened);
    expect([valueOf(reopened), form.name.value, form.fileName, form.sizeText, shown(reopened, "form").card]).toEqual(["fr", TYPED, OTHER_FILE.name, "66 KB", null]);
    // Still a name the tutor typed, and a language the tutor picked by hand.
    expect(formOf(from(reopened, language("de"))).name.value).toBe(TYPED);
    expect(form.language).toMatchObject({ hint: null });
  });

  it.each<readonly [label: string, outcome: SaveOutcome, lines: readonly string[], tone: "red" | "amber", actions: readonly string[], target: PickTarget | null]>([
    ["i, the limit", { kind: "limited", retryAfterMs: 42_000 }, I, "amber", [], null],
    ["m, a failed save", { kind: "failed" }, M, "red", ["retry", "choose"], ADD],
    ["n, signed out", refused("signed_out"), N, "amber", [], null],
  ])("i, m and n: the card sits above the form, which keeps the file: %s", (_label, outcome, lines, tone, actions, target) => {
    const kept = answered(outcome);
    expect(shown(kept, "form").card).toEqual(card(tone, lines, actions, target));
    const form = formOf(kept);
    expect([form.sending, form.fileName, valueOf(kept), form.name.value, form.submit]).toEqual([false, FILE.name, "fr", TYPED, { label: "Upload captions", disabled: false }]);
    expect(kept.out).toBeNull();
  });

  it("m's Try again sends the same file again, and the card goes as it is sent", () => {
    const first = step(frenchForm, SUBMIT);
    const again = step(from(first.state, saveAnswered(1, { kind: "failed" })), SUBMIT);
    expect(first.call).toEqual({ id: 1, kind: "save", language: "fr", body: captionBody(TYPED, FILE.text) });
    expect(again.call).toEqual({ id: 2, kind: "save", language: "fr", body: captionBody(TYPED, FILE.text) });
    expect([shown(again.state, "form").card, formOf(again.state).sending]).toEqual([null, true]);
    // m's Choose another file keeps the form's fields, as the form's own button does.
    const swapped = from(first.state, saveAnswered(1, { kind: "failed" }), picked(ADD, "en-US", OTHER_FILE));
    expect([valueOf(swapped), formOf(swapped).name.value, formOf(swapped).fileName, shown(swapped, "form").card]).toEqual(["fr", TYPED, OTHER_FILE.name, null]);
  });

  // The time limit gave up on a save that the server went on to finish, or the answer was lost on
  // its way back. The route can't tell an add from a replace, and this file is the tutor's own, so
  // the form keeps the language its own save went out for, and Try again overwrites on purpose.
  it("after a failed save whose file a read then lists, Try again still hands back the same save", () => {
    const english = after(read({ captions: [ES] }), picked());
    const first = step(english, SUBMIT);
    const lost = from(first.state, saveAnswered(1, { kind: "failed" }, T + 1000), read({ captions: [EN, ES], sentAt: T + 5000 }));
    expect(shown(lost, "form").card).toEqual(card("red", M, ["retry", "choose"], ADD));
    expect([valueOf(lost), formOf(lost).submit]).toEqual(["en", { label: "Upload captions", disabled: false }]);
    // Its own language is not offered as another language's would be: chosen, and not marked added.
    expect(optionOf(lost, "en")).toEqual({ code: "en", label: `English ${DOT} en`, disabled: false });
    expect(optionOf(lost, "es-419")).toEqual({ code: "es-419", label: `Spanish (Latin America) ${DOT} added`, disabled: true });
    const again = step(lost, SUBMIT);
    expect(again.call).toEqual({ id: 2, kind: "save", language: "en", body: (first.call as { readonly body: string }).body });
    expect(again.call).toEqual({ id: 2, kind: "save", language: "en", body: captionBody("English", FILE.text) });
    // The same after the caller gave the call up, and with a new file chosen from card m.
    const gaveUp = from(first.state, saveAnswered(1, { kind: "aborted" }, T + 1000), read({ captions: [EN, ES], sentAt: T + 5000 }));
    expect([valueOf(gaveUp), (step(gaveUp, SUBMIT).call as { readonly language: string } | null)?.language]).toEqual(["en", "en"]);
    expect(valueOf(from(lost, picked(ADD, "fr-FR", OTHER_FILE)))).toBe("en");
    // Once the tutor moves to another language, English is another row's: it reads as added and can't be chosen again.
    const moved = from(lost, language("fr"));
    expect([valueOf(moved), optionOf(moved, "en")]).toEqual(["fr", { code: "en", label: `English ${DOT} added`, disabled: true }]);
    expect(step(moved, language("en")).state).toBe(moved);
    // A form that never sent keeps no such claim: a language another tab added is dropped (decision 23).
    const unsent = from(english, read({ captions: [EN, ES], sentAt: T + 5000 }));
    expect([valueOf(unsent), formOf(unsent).submit.disabled, step(unsent, SUBMIT).call]).toEqual(["", true, null]);
    // A later answer that says nothing was saved ends the claim a lost one left: the way on is Cancel, then Replace on the row.
    const limitedSince = from(again.state, saveAnswered(2, { kind: "limited", retryAfterMs: null }, T + 6000));
    expect([valueOf(limitedSince), formOf(limitedSince).submit.disabled, step(limitedSince, SUBMIT).call]).toEqual(["", true, null]);
  });

  // The limit and every refusal say this save wrote nothing: the route answers each before it
  // stores the file, or once it has taken the file off again. So a row a read then lists in the
  // form's language is not this save's, and the choice is dropped as for a form that never sent:
  // sending would overwrite that file with no line like Replace's (decision 23).
  it.each<readonly [label: string, outcome: SaveOutcome]>([
    ["i, the limit", { kind: "limited", retryAfterMs: 42_000 }],
    ["n, signed out", refused("signed_out")],
    ["the name the server refused", refused("caption_bad_name")],
    ["a stale answer, shown as m", refused("stale")],
    ["a, whose Choose another file brings the form back", refused("caption_no_cues")],
  ])("after a refused or limited save, a language another tab then adds is dropped: %s", (_label, outcome) => {
    const french = after(read({ captions: [ES] }), picked(ADD, "fr-FR"));
    const listed = from(french, SUBMIT, saveAnswered(1, outcome, T + 1000), read({ captions: [ES, FR], sentAt: T + 5000 }));
    const open = listed.form === null ? from(listed, picked(ADD, "fr-FR", OTHER_FILE)) : listed;
    expect([valueOf(open), optionOf(open, "fr"), formOf(open).submit]).toEqual(["", { code: "fr", label: `French ${DOT} added`, disabled: true }, { label: "Upload captions", disabled: true }]);
    const pressed = step(open, SUBMIT);
    expect([pressed.call, pressed.state === open]).toEqual([null, true]);
  });

  it("the form's own row takes none of the ten places, so Choose another file still swaps the file", () => {
    const lostOver = (rows: readonly CaptionRow[]): AreaState =>
      after(read({ captions: NINE }), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "failed" }, T + 1000), read({ captions: rows, sentAt: T + 5000 }));
    // French was saved after all, and is listed as the tenth row: both of card m's buttons still act.
    const tenth = lostOver([...NINE, FR]);
    expect(shown(tenth, "form").card).toEqual(card("red", M, ["retry", "choose"], ADD));
    const swapped = step(from(tenth, picked(ADD, "fr-FR", OTHER_FILE)), SUBMIT);
    expect([valueOf(swapped.state), formOf(swapped.state).fileName]).toEqual(["fr", OTHER_FILE.name]);
    expect(swapped.call).toEqual({ id: 2, kind: "save", language: "fr", body: captionBody("French", OTHER_FILE.text) });
    // Ten rows of other languages leave no place, whatever the form sent for; nor does a row the form never sent for.
    const full = lostOver([...NINE, row("nl", "Dutch", 10, T)]);
    const neverSent = after(read({ captions: NINE }), picked(ADD, "fr-FR"), read({ captions: [...NINE, FR], sentAt: T + 5000 }));
    const anotherFile = picked(ADD, "fr-FR", OTHER_FILE);
    expect([step(full, anotherFile).state === full, step(neverSent, anotherFile).state === neverSent]).toEqual([true, true]);
  });

  it("n names the button to press: Upload captions, or Replace captions", () => {
    expect(shown(answered(refused("signed_out")), "form").card).toEqual(card("amber", N));
    const replacing = after(read(), picked(REPLACE_EN), SUBMIT, saveAnswered(1, refused("signed_out")));
    expect(shown(replacing, "form").card).toEqual(card("amber", N_REPLACE));
    expect(formOf(replacing).submit).toEqual({ label: "Replace captions", disabled: false });
    // A refusal leaves the Replace form as it stood before the send: its row's language, name and line.
    expect(formOf(replacing)).toEqual(formOf(after(read(), picked(REPLACE_EN))));
  });

  it.each<readonly [reason: SaveRefusal, lines: readonly string[], tone: "red" | "amber", actions: readonly string[], lock: boolean]>([
    ["caption_too_many_languages", H, "red", [], false],
    ["captions_off", J, "amber", [], false],
    ["wrong_state", K, "amber", [], false],
    ["caption_not_uploader", L, "red", [], true],
    ["lesson_gone", O, "red", ["reload"], false],
  ])("h, j, k, l and o close the form for good: %s", (reason, lines, tone, actions, lock) => {
    const closed = answered(refused(reason));
    expect(listCard(closed)).toEqual(card(tone, lines, actions, null, lock));
    expect([closed.form, namesOf(closed)]).toEqual([null, ["Spanish (Latin America)"]]);
    // A later file starts a new form on the browser's language, not the one held before.
    const reopened = from(closed, picked(ADD, "en-US", OTHER_FILE));
    expect([valueOf(reopened), formOf(reopened).name.value, shown(reopened, "form").card]).toEqual(["en", "English", null]);
  });

  it("a refusal for an edited video shows its own card, k's title and the edited video's limit, and a stale answer shows m", () => {
    const edited = answered(refused("caption_edited_video"));
    expect([listCard(edited), edited.form]).toEqual([card("amber", K_EDITED), null]);
    const stale = answered(refused("stale"));
    expect(shown(stale, "form").card).toEqual(card("red", M, ["retry", "choose"], ADD));
    expect(formOf(stale).fileName).toBe(FILE.name);
  });

  it("the server's own refusal of the name shows C2 e's first line until the name changes", () => {
    const asked = answered(refused("caption_bad_name"));
    expect(shown(asked, "form").card).toBeNull();
    // The name passes the browser's own check, and the server's refusal still shows.
    expect(formOf(asked).name).toEqual({
      value: TYPED, count: "19 / 40", over: false, error: "Type the name learners see in the captions menu.",
      hint: "Shown in the video player's captions menu.", focus: 1,
    });
    expect([formOf(asked).sending, formOf(asked).fileName]).toEqual([false, FILE.name]);
    expect(formOf(from(asked, name("Cours"))).name).toMatchObject({ value: "Cours", error: null, focus: 1 });
    // Another language leaves a typed name as it is, so the line stays; a name that follows the language changes, so the line goes.
    expect(formOf(from(asked, language("de"))).name).toMatchObject({ value: TYPED, error: "Type the name learners see in the captions menu." });
    const followed = after(read({ captions: [ES] }), picked(), SUBMIT, saveAnswered(1, refused("caption_bad_name")));
    expect(formOf(followed).name).toMatchObject({ value: "English", error: "Type the name learners see in the captions menu." });
    expect(formOf(from(followed, language("fr"))).name).toMatchObject({ value: "French", error: null });
    // A second refusal asks for the field again.
    expect(formOf(from(asked, SUBMIT, saveAnswered(2, refused("caption_bad_name")))).name).toMatchObject({ focus: 2 });
  });

  it("a file refused as it is chosen shows its card with no form", () => {
    const listed = after(read());
    const tooBig = from(listed, { type: "pick_refused", target: ADD, reason: "too_big" });
    expect(listCard(tooBig)).toEqual(card("red", C_TOO_BIG, ["choose"], ADD));
    const unreadable = from(listed, { type: "pick_refused", target: REPLACE_EN, reason: "unreadable" });
    expect(listCard(unreadable)).toEqual(card("red", A, ["choose"], REPLACE_EN));
    expect([tooBig.form, unreadable.form, namesOf(unreadable)]).toEqual([null, null, ["English", "Spanish (Latin America)"]]);
    // From an open form, the card keeps that form's language and name for the next file.
    const fromForm = from(frenchForm, { type: "pick_refused", target: ADD, reason: "too_big" });
    expect([listCard(fromForm), fromForm.form]).toEqual([card("red", C_TOO_BIG, ["choose"], ADD), null]);
    const reopened = from(fromForm, picked(ADD, "en-US", OTHER_FILE));
    expect([valueOf(reopened), formOf(reopened).name.value, formOf(reopened).fileName]).toEqual(["fr", TYPED, OTHER_FILE.name]);
    // A card kept for one target is not another target's: Replace opens on its own row.
    const other = from(after(read(), picked(ADD, "fr-FR"), name(TYPED), { type: "pick_refused", target: ADD, reason: "unreadable" }), picked(REPLACE_EN));
    expect([valueOf(other), formOf(other).name.value]).toEqual(["fixed on en", "English"]);
    const otherRow = from(after(read(), picked(REPLACE_EN), name(TYPED), { type: "pick_refused", target: REPLACE_EN, reason: "too_big" }), picked({ mode: "replace", language: "es-419" }));
    expect([valueOf(otherRow), formOf(otherRow).name.value]).toEqual(["fixed on es-419", "Spanish (Latin America)"]);
  });

  it("card f names the length the last read gave, and leaves it out when it isn't known", () => {
    expect(listCard(answered(refused("caption_none_inside")))).toEqual(card("red", F, ["choose"], ADD));
    const unknown = after(read({ captions: [ES], durationMs: null }), picked(), SUBMIT, saveAnswered(1, refused("caption_none_inside")));
    expect(listCard(unknown)).toEqual(card("red", F_SHORT, ["choose"], ADD));
  });
});

describe("a refused Remove's cards", () => {
  it.each<readonly [label: string, outcome: RemoveOutcome, expected: unknown]>([
    ["the limit", { kind: "limited", retryAfterMs: null }, card("amber", I)],
    ["a failed call", { kind: "failed" }, card("red", ["Check your connection and try again."])],
    ["signed out", { kind: "refused", reason: "signed_out" }, card("amber", ["Sign in again in a new tab, then come back and press Remove."])],
    ["a co-tutor", { kind: "refused", reason: "caption_not_uploader" }, card("red", ["Only the video's uploader or a university admin can change its captions."], [], null, true)],
    ["the lesson gone", { kind: "refused", reason: "lesson_gone" }, card("red", ["This lesson is gone, or you can no longer change it.", "Reload the course to see it as it is now."], ["reload"])],
    ["captions off", { kind: "refused", reason: "captions_off" }, card("amber", ["Captions are switched off right now.", "Try again later."])],
  ])("a refused Remove shows its card above the list, in approved sentences only: %s", (_label, outcome, expected) => {
    const kept = removal(outcome);
    expect(listCard(kept)).toEqual(expected);
    expect([namesOf(kept), shown(kept, "list").busy, kept.out]).toEqual([["English", "Spanish (Latin America)"], false, null]);
  });

  it("a Remove that finds the video changed shows no card", () => {
    const changed = removal({ kind: "refused", reason: "wrong_state" });
    expect(shown(changed, "list")).toMatchObject({ notice: null, busy: false });
    expect(namesOf(changed)).toEqual(["English", "Spanish (Latin America)"]);
  });
});

describe("where a notice stands, and when it goes", () => {
  it("a card shows above the empty area; a note does not", () => {
    const first = after(read({ captions: [] }), picked(), SUBMIT, saveAnswered(1, refused("caption_no_cues")));
    expect(view(first)).toEqual({ kind: "empty", card: card("red", A, ["choose"], ADD), auto: null, busy: false });
    const last = after(read({ captions: [EN] }), removeOf("en"), removeAnswered(1, { kind: "removed" }));
    expect(view(last)).toEqual({ kind: "empty", card: null, auto: null, busy: false });
    // The note is kept, not drawn: it shows again if the list comes back before the next action.
    expect(last.notice).toEqual({ kind: "removed", name: "English" });
  });

  it("a notice goes once the tutor does something else, and a read leaves it", () => {
    // A card with no button above the list.
    const off = after(read(), picked(REPLACE_EN), SUBMIT, saveAnswered(1, refused("captions_off")));
    expect(listCard(off)).toEqual(card("amber", J));
    expect(listCard(from(off, read({ sentAt: T + 5000 })))).toEqual(card("amber", J));
    expect(shown(from(off, picked(ADD, "fr-FR")), "form").card).toBeNull();
    expect(shown(from(off, removeOf("es-419")), "list")).toMatchObject({ notice: null, busy: true });
    // A card above a form: a read, another language and a typed name leave it.
    const limited = answered({ kind: "limited", retryAfterMs: null });
    const stillThere = from(limited, read({ captions: [ES], sentAt: T + 5000 }), language("de"), name("Deutsch"));
    expect(shown(stillThere, "form").card).toEqual(card("amber", I));
    expect(namesOf(from(limited, CANCEL))).toEqual(["Spanish (Latin America)"]);
    expect(shown(from(limited, CANCEL), "list").notice).toBeNull();
    expect(shown(from(limited, SUBMIT), "form").card).toBeNull();
    expect(shown(from(limited, picked(ADD, "en-US", OTHER_FILE)), "form").card).toBeNull();
    // The result, and C5 b's note.
    const saved = from(after(read({ captions: [ES] }), picked(), SUBMIT), saveAnswered(1, SAVED));
    expect(shown(saved, "list").notice?.kind).toBe("saved");
    expect(shown(from(saved, read({ captions: [EN, ES], sentAt: T + 5000 })), "list").notice?.kind).toBe("saved");
    expect(shown(from(saved, picked(REPLACE_EN)), "form").card).toBeNull();
    expect(shown(from(saved, removeOf("en")), "list").notice).toBeNull();
    expect(from(saved, picked(REPLACE_EN), CANCEL).notice).toBeNull();
    const removed = removal({ kind: "removed" });
    expect(shown(removed, "list").notice).toEqual({ kind: "removed", line: "English captions removed." });
    expect(shown(from(removed, read({ captions: [ES], sentAt: T + 5000 })), "list").notice).toEqual({ kind: "removed", line: "English captions removed." });
    expect(shown(from(removed, removeOf("es-419")), "list").notice).toBeNull();
    expect(from(removed, picked(ADD, "fr-FR"), CANCEL).notice).toBeNull();
    // A file refused as it is chosen takes the place of whatever stood there.
    expect(listCard(from(removed, { type: "pick_refused", target: ADD, reason: "too_big" }))).toEqual(card("red", C_TOO_BIG, ["choose"], ADD));
  });

  it("a co-tutor's list draws no card and no form", () => {
    const locked = read({ canChangeCaptions: false, sentAt: T + 5000 });
    const unlocked = read({ canChangeCaptions: true, sentAt: T + 10_000 });
    const withCard = removal({ kind: "failed" });
    expect(view(from(withCard, locked))).toMatchObject({ kind: "locked", rows: [{ name: "English", edit: null }, { name: "Spanish (Latin America)", edit: null }] });
    expect(Object.keys(view(from(withCard, locked)))).toEqual(["kind", "auto", "rows", "moved", "belongs"]);
    expect(listCard(from(withCard, locked, unlocked))).toEqual(card("red", ["Check your connection and try again."]));
    const withForm = after(read(), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, { kind: "failed" }));
    expect(Object.keys(view(from(withForm, locked)))).toEqual(["kind", "auto", "rows", "moved", "belongs"]);
    const back = from(withForm, locked, unlocked);
    expect([shown(back, "form").card, valueOf(back), formOf(back).fileName]).toEqual([card("red", M, ["retry", "choose"], ADD), "fr", FILE.name]);
  });
});
