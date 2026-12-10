// What the tutor's Captions area shows and does (plan task 5.1e), stepped event by event with no
// screen: which approved state shows (C1's empty area, C3's list, the co-tutor's locked list, C2's
// form), what a status read changes, and the one call a step hands back. Words are written out as
// the approved captions mock writes them. captions-area-cards.test.ts holds C4's cards, and
// captions-area-auto.test.ts the automatic captions, Try again and an edited video's list (5.3d).
import { CAPTION_BODY_MAX_BYTES, bodyBytes, captionBody, type RemoveOutcome, type SaveOutcome } from "@/lib/captions/caption-requests";
import {
  emptyCaptionsArea, readChosenFile, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type AreaStep, type CaptionRow, type ChosenFile, type PickTarget,
} from "@/lib/captions/captions-area";
import { captionsAreaView, type AreaView, type FormView } from "@/lib/captions/captions-area-view";

const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const OTHER_ASSET = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const LENGTH_MS = 2_538_347;
const ADD: PickTarget = { mode: "add" };
const REPLACE_EN: PickTarget = { mode: "replace", language: "en" };
const LONG_NAME = "English (with speaker names and sound effects)";
const QUESTION = "Learners who open the lesson from now on won't see them. To bring them back, upload the file again.";
// C3's last line in upload mode (mock:769), and E4's line with A7's limit over an edited video's rows.
const BELONGS = "Captions belong to this video. If you replace the video, the new one starts with no captions.";
const EDITED_LINE = "Captions were moved to match your cuts. On an edited video, captions can be removed but not uploaded or edited.";
// C2's lines that several tests meet (mock:622, :627, :705), and C2 c's button and status (mock:669-670).
const LANGUAGE_HINT = "Picked from your browser's language. Change it if the file is in another language.";
const NAME_HINT = "Shown in the video player's captions menu.";
const NAME_EMPTY = "Type the name learners see in the captions menu.";
const UPLOADING = { label: `Uploading${ELLIPSIS}`, disabled: true };
const CHECKING = "Checking the file and saving it.";

const row = (language: string, label: string, cueCount: number, updatedAt: number): CaptionRow =>
  ({ language, label, cueCount, updatedAt: new Date(updatedAt).toISOString(), source: "upload" });
const EN = row("en", "English", 812, T);
const ES = row("es-419", "Spanish (Latin America)", 798, new Date(2026, 11, 3, 9, 0, 0).getTime());
const FR = row("fr", "French", 640, T);
/** Ten languages of the list, in the order of their codes. */
const TEN: readonly CaptionRow[] = ["ar", "de", "en", "es", "fr", "hi", "it", "ja", "ko", "zh-Hans"].map((language) => row(language, `Track ${language}`, 10, T));

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read",
  read: {
    assetId: ASSET, captions: [EN, ES], canChangeCaptions: true, autoCaptions: null, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, versionBeingMade: false,
    sentAt: T, ...over,
  },
});
/** A read that couldn't list the captions: all three caption fields come null together. */
const unlisted = (sentAt: number): AreaEvent => read({ captions: null, canChangeCaptions: null, captionLengthMs: null, sentAt });

const SRT = "1\n00:00:01,000 --> 00:00:04,000\nHello and welcome.\n\n2\n00:00:04,500 --> 00:00:07,250\nSee you next week.\n";
const FILE: ChosenFile = { name: "week-3-supply-chains.srt", sizeBytes: 65_536, text: SRT };
const picked = (target: PickTarget = ADD, browserLanguage: string | null = "en-US", file: ChosenFile = FILE): AreaEvent =>
  ({ type: "picked", target, file, browserLanguage });
const language = (code: string): AreaEvent => ({ type: "language", code });
const name = (value: string): AreaEvent => ({ type: "name", value });
const SUBMIT: AreaEvent = { type: "submit" };
const CANCEL: AreaEvent = { type: "cancel" };
const removeOf = (code: string): AreaEvent => ({ type: "remove", language: code });
const saved = (over: Partial<Extract<SaveOutcome, { readonly kind: "saved" }>> = {}): SaveOutcome =>
  ({ kind: "saved", language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 3, leftOutNoLength: 1, revision: "0123456789abcdef", ...over });
const saveAnswered = (id: number, outcome: SaveOutcome, at: number = T): AreaEvent => ({ type: "save_answered", id, outcome, at });
const removeAnswered = (id: number, outcome: RemoveOutcome, at: number = T): AreaEvent => ({ type: "remove_answered", id, outcome, at });

const step = (state: AreaState, event: AreaEvent): AreaStep => stepCaptionsArea(state, event);
const from = (state: AreaState, ...events: readonly AreaEvent[]): AreaState => events.reduce((now, event) => step(now, event).state, state);
/** Steps from the empty area and gives the last state. */
const after = (...events: readonly AreaEvent[]): AreaState => from(emptyCaptionsArea(), ...events);
/** The view 20 seconds after T, so a row saved at T reads "Updated just now". */
const view = (state: AreaState): AreaView => captionsAreaView(state, T + 20_000);

type Shown<K extends AreaView["kind"]> = Extract<AreaView, { readonly kind: K }>;
/** The view, once it is the kind a test expects; any other kind fails the test with what showed instead. */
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

/** A row as the list draws it; sentence is the list's English name where the name learners see differs. */
const rowView = (code: string, label: string, count: string, updated: string, sentence: string = label): Readonly<Record<string, unknown>> => ({
  language: code, name: label, count, updated, chip: null, nudge: null,
  labels: { edit: `Edit the ${sentence} captions`, replace: `Replace the ${sentence} captions`, remove: `Remove the ${sentence} captions` },
  edit: { label: "Edit", name: `Edit the ${sentence} captions` },
  question: { title: `Remove the ${sentence} captions?`, message: QUESTION, confirm: "Remove captions", cancel: "Keep the captions", danger: true },
});
const EN_VIEW = rowView("en", "English", "812 captions", "Updated just now");
const ES_VIEW = rowView("es-419", "Spanish (Latin America)", "798 captions", "Updated Dec 3");
const namesOf = (state: AreaState): readonly string[] => shown(state, "list").rows.map((shownRow) => shownRow.name);

/** Freezes a value and everything it holds, so a step that changed its input would throw. */
function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  Object.values(value).forEach((inner) => frozen(inner));
  return Object.freeze(value);
}

describe("what a status read shows", () => {
  it("shows nothing before a read, and nothing while the first read lists no captions", () => {
    const empty = emptyCaptionsArea();
    expect(empty).toEqual({
      assetId: null, listed: null, durationMs: null, sentAt: null, changes: [], form: null, notice: null, out: null, auto: null, versionBeingMade: false, nextId: 1,
    });
    expect([Object.isFrozen(empty), Object.isFrozen(empty.changes)]).toEqual([true, true]);
    expect(view(empty)).toEqual({ kind: "none" });
    // Captions are off, or the list couldn't be read: the browser can't tell which.
    expect(view(after(unlisted(T)))).toEqual({ kind: "none" });
  });

  it("C1: a ready video with no captions is the empty area", () => {
    expect(view(after(read({ captions: [] })))).toEqual({ kind: "empty", card: null, auto: null, busy: false });
  });

  it("C3: the rows as the read lists them, each with its name, count, age and labels, and the count of languages", () => {
    // The English row with every word written out (mock:757-758, and C5 a's question, mock:1076-1079).
    const english = {
      language: "en", name: "English", count: "812 captions", updated: "Updated just now", chip: null, nudge: null,
      labels: { edit: "Edit the English captions", replace: "Replace the English captions", remove: "Remove the English captions" },
      edit: { label: "Edit", name: "Edit the English captions" },
      question: { title: "Remove the English captions?", message: QUESTION, confirm: "Remove captions", cancel: "Keep the captions", danger: true },
    };
    expect(view(after(read()))).toEqual({
      kind: "list", notice: null, auto: null, rows: [english, ES_VIEW], canAdd: true, countLine: "2 of 10 languages", belongs: BELONGS, busy: false,
    });
  });

  it("at 10 languages Add another language gives way to C4 h's line", () => {
    const full = shown(after(read({ captions: TEN })), "list");
    expect([full.rows.length, full.canAdd, full.countLine]).toEqual([10, false, "10 of 10 languages. Remove one to add another."]);
    // At 9 there is still room for one: Add another language shows, and a chosen file opens the form.
    const nine = after(read({ captions: TEN.slice(0, 9) }));
    const list = shown(nine, "list");
    expect([list.rows.length, list.canAdd, list.countLine]).toEqual([9, true, "9 of 10 languages"]);
    expect(view(from(nine, picked(ADD, "sv-SE"))).kind).toBe("form");
  });

  it("keeps the last list when a later read of the same video can't list it", () => {
    const listed = after(read());
    const later = from(listed, read({ captions: null, canChangeCaptions: null, captionLengthMs: null, durationMs: null, sentAt: T + 5000 }));
    expect(view(later)).toEqual(view(listed));
    expect(namesOf(later)).toEqual(["English", "Spanish (Latin America)"]);
    // The video's own length follows the newest read; the list keeps its lock flag and its caption length.
    expect([later.durationMs, later.sentAt]).toEqual([null, T + 5000]);
    expect(later.listed).toEqual({ rows: [EN, ES], canChange: true, captionLengthMs: LENGTH_MS, autoCaptions: null });
  });

  it("starts afresh when another video is live, and when none is", () => {
    // A removed row, an open form and card m above it: every kind of thing the area holds.
    const busy = after(read(), removeOf("en"), removeAnswered(1, { kind: "removed" }), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(2, { kind: "failed" }));
    expect([busy.changes.length, busy.form === null, busy.notice === null, busy.nextId]).toEqual([1, false, false, 3]);
    const other = from(busy, read({ assetId: OTHER_ASSET, captions: [FR], sentAt: T + 5000 }));
    expect(view(other)).toEqual({
      kind: "list", notice: null, auto: null, rows: [rowView("fr", "French", "640 captions", "Updated just now")], canAdd: true, countLine: "1 of 10 languages",
      belongs: BELONGS, busy: false,
    });
    expect(other).toEqual({
      ...emptyCaptionsArea(), assetId: OTHER_ASSET, listed: { rows: [FR], canChange: true, captionLengthMs: LENGTH_MS, autoCaptions: null }, durationMs: LENGTH_MS,
      sentAt: T + 5000, nextId: 3,
    });
    // Another video's read counts whenever it was sent, and one that lists nothing shows nothing.
    const unread = from(busy, read({ assetId: OTHER_ASSET, captions: null, canChangeCaptions: null, captionLengthMs: null, sentAt: T - 1000 }));
    expect([view(unread), unread.assetId, unread.listed, unread.sentAt, unread.nextId]).toEqual([{ kind: "none" }, OTHER_ASSET, null, T - 1000, 3]);
    const none = from(busy, read({ assetId: null, captions: null, canChangeCaptions: null, captionLengthMs: null, durationMs: null, sentAt: T + 5000 }));
    expect(view(none)).toEqual({ kind: "none" });
    expect(none).toEqual({ ...emptyCaptionsArea(), nextId: 3 });
  });

  // An edit is live: a list with no caption length. captions-area-auto.test.ts's E1 to E5 hold what the edited view does.
  it("an edited video's list is the edited view, until a read with a length", () => {
    const edited = after(read({ captionLengthMs: null }));
    const editedRow = (shownRow: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
      ({ ...shownRow, edit: null, question: { ...(shownRow.question as object), message: "Learners who open the lesson from now on won't see them." } });
    const drawn = { kind: "edited", notice: null, auto: null, moved: EDITED_LINE, rows: [editedRow(EN_VIEW), editedRow(ES_VIEW)], belongs: BELONGS, busy: false };
    expect(view(edited)).toEqual(drawn);
    const stillEdited = from(edited, unlisted(T + 5000));
    expect(view(stillEdited)).toEqual(drawn);
    expect(namesOf(from(stillEdited, read({ sentAt: T + 10_000 })))).toEqual(["English", "Spanish (Latin America)"]);
  });

  it("a co-tutor sees the rows without buttons, and nothing when there are none", () => {
    expect(view(after(read({ canChangeCaptions: false })))).toEqual({
      kind: "locked", auto: null, rows: [{ ...EN_VIEW, edit: null }, { ...ES_VIEW, edit: null }], moved: null, belongs: BELONGS,
    });
    expect(view(after(read({ canChangeCaptions: false, captions: [] })))).toEqual({ kind: "none" });
  });

  it("a list that comes without the lock flag is locked", () => {
    expect(view(after(read({ canChangeCaptions: null }))).kind).toBe("locked");
    // The field missing altogether, as from a server that doesn't send it yet.
    expect(view(after(read({ canChangeCaptions: undefined as unknown as null }))).kind).toBe("locked");
  });

  it("the same read again changes nothing, and neither does an older one", () => {
    const listed = after(read());
    expect(unchangedBy(listed, read(), read({ captions: [], sentAt: T - 1000 }), read({ captions: null, sentAt: T }))).toEqual(allTrue(3));
    expect(unchangedBy(emptyCaptionsArea(), read({ assetId: null, captions: null, canChangeCaptions: null, captionLengthMs: null, durationMs: null }))).toEqual([true]);
    // A newer read does make a new state, and hands back no call.
    const newer = step(listed, read({ sentAt: T + 5000 }));
    expect([newer.state === listed, newer.call]).toEqual([false, null]);
  });
});

describe("the form", () => {
  const blank = after(read({ captions: [] }));

  it("C2 a: a chosen file opens the form on the browser's language, named after it", () => {
    const drawn = shown(from(blank, picked()), "form");
    const { options, ...field } = choiceOf(from(blank, picked()));
    expect({ ...drawn, form: { ...drawn.form, language: field } }).toEqual({
      kind: "form", card: null,
      form: {
        mode: "add", heading: "Add captions", target: { mode: "add" }, fileName: "week-3-supply-chains.srt", sizeText: "64 KB", sending: false,
        fileHint: "A .vtt or .srt subtitle file, up to 1 MB.", language: { kind: "choice", value: "en", hint: LANGUAGE_HINT },
        name: { value: "English", count: "7 / 40", over: false, error: null, hint: NAME_HINT, focus: 0 },
        note: null, submit: { label: "Upload captions", disabled: false }, status: null,
      },
    });
    expect(options).toHaveLength(40);
    expect(options[0]).toEqual({ code: "ar", label: `Arabic ${DOT} ar`, disabled: false });
    expect(options[39]).toEqual({ code: "vi", label: `Vietnamese ${DOT} vi`, disabled: false });
    expect(options.filter((option) => option.disabled)).toEqual([]);
  });

  it("with the browser's language taken or outside the list, nothing is chosen, the hint is left out and Upload captions is off", () => {
    // English has captions already; the list has no plain Portuguese.
    for (const unchosen of [after(read(), picked(ADD, "en-US")), from(blank, picked(ADD, "pt")), from(blank, picked(ADD, null))]) {
      const form = formOf(unchosen);
      expect([choiceOf(unchosen).value, choiceOf(unchosen).hint]).toEqual(["", null]);
      expect(form.name).toEqual({ value: "", count: "0 / 40", over: false, error: null, hint: NAME_HINT, focus: 0 });
      expect(form.submit).toEqual({ label: "Upload captions", disabled: true });
      expect(unchangedBy(unchosen, SUBMIT)).toEqual([true]);
    }
  });

  it("the hint shows only while the field holds what the browser's language gave", () => {
    const french = from(blank, picked(), language("fr"));
    expect([choiceOf(french).value, choiceOf(french).hint]).toEqual(["fr", null]);
    const back = from(french, language("en"));
    expect([choiceOf(back).value, choiceOf(back).hint]).toEqual(["en", LANGUAGE_HINT]);
  });

  it("the name follows the language until the tutor types one", () => {
    const french = from(blank, picked(), language("fr"));
    expect(formOf(french).name.value).toBe("French");
    const typed = from(french, name("Cours de logistique"), language("de"));
    expect([choiceOf(typed).value, formOf(typed).name.value]).toEqual(["de", "Cours de logistique"]);
  });

  it("a language that has captions can't be chosen, and reads as added", () => {
    const open = after(read({ captions: [EN] }), picked(ADD, "fr-FR"));
    expect(optionOf(open, "en")).toEqual({ code: "en", label: `English ${DOT} added`, disabled: true });
    expect(optionOf(open, "fr")).toEqual({ code: "fr", label: `French ${DOT} fr`, disabled: false });
    expect(choiceOf(open).options.filter((option) => option.disabled).map((option) => option.code)).toEqual(["en"]);
    // A language with captions, a code outside the list, and the code already held.
    expect(unchangedBy(open, language("en"), language("xx"), language("constructor"), language("fr"))).toEqual(allTrue(4));
  });

  it("a chosen language that gains captions elsewhere is dropped, so nothing overwrites them unasked", () => {
    const french = after(read(), picked(ADD, "fr-FR"));
    expect([choiceOf(french).value, formOf(french).submit.disabled]).toEqual(["fr", false]);
    // Another tab added French: the route can't tell an add from a replace, so sending would overwrite that file.
    const taken = from(french, read({ captions: [EN, ES, FR], sentAt: T + 5000 }));
    expect([choiceOf(taken).value, choiceOf(taken).hint, formOf(taken).submit.disabled]).toEqual(["", null, true]);
    expect(optionOf(taken, "fr")).toEqual({ code: "fr", label: `French ${DOT} added`, disabled: true });
    expect(unchangedBy(taken, SUBMIT)).toEqual([true]);
  });

  it("C2 d: Replace opens its form on the row's language and name, with its one line and no hints", () => {
    const replacing = after(read(), picked(REPLACE_EN, "fr-FR", { name: "week-3-supply-chains-fixed.srt", sizeBytes: 67_584, text: FILE.text }));
    expect(view(replacing)).toEqual({
      kind: "form", card: null,
      form: {
        mode: "replace", heading: "Replace the English captions", target: { mode: "replace", language: "en" },
        fileName: "week-3-supply-chains-fixed.srt", sizeText: "66 KB", sending: false, fileHint: null,
        language: { kind: "fixed", name: "English", code: "en" }, name: { value: "English", count: "7 / 40", over: false, error: null, hint: null, focus: 0 },
        note: "This replaces all 812 English captions, with any changes made to them in the editor.",
        submit: { label: "Replace captions", disabled: false }, status: null,
      },
    });
    // A language event is for the Add form's field: Replace keeps its row's language.
    expect(unchangedBy(replacing, language("fr"))).toEqual([true]);
  });

  it("a pick that can't open a form changes nothing", () => {
    const listed = after(read());
    const sending = from(blank, picked(), SUBMIT);
    expect([
      ...unchangedBy(listed, picked({ mode: "replace", language: "fr" })),
      ...unchangedBy(after(read({ captions: TEN })), picked(ADD)),
      ...unchangedBy(after(read({ canChangeCaptions: false })), picked(ADD), picked(REPLACE_EN)),
      ...unchangedBy(after(read({ captionLengthMs: null })), picked(ADD), picked(REPLACE_EN)),
      ...unchangedBy(sending, picked(ADD), picked(REPLACE_EN)),
      ...unchangedBy(from(listed, removeOf("en")), picked(ADD), picked(REPLACE_EN)),
      ...unchangedBy(emptyCaptionsArea(), picked(ADD)),
    ]).toEqual(allTrue(11));
    // Replace at 10 languages still opens: it adds none.
    expect(view(after(read({ captions: TEN }), picked(REPLACE_EN))).kind).toBe("form");
  });

  // Remove does go out on an edited video: captions-area-auto.test.ts's E2 and E4.
  it("no call goes out, and nothing changes, for a co-tutor, and no file goes out for an edited video", () => {
    const open = after(read(), picked(ADD, "fr-FR"));
    const refusedPick: AreaEvent = { type: "pick_refused", target: ADD, reason: "too_big" };
    // A form kept from before the lock flag turned, or from before an edit went live, sends nothing.
    const lockedForm = from(open, read({ canChangeCaptions: false, sentAt: T + 5000 }));
    const editedForm = from(open, read({ captionLengthMs: null, sentAt: T + 5000 }));
    expect([lockedForm.form === null, editedForm.form === null]).toEqual([false, false]);
    expect([
      ...unchangedBy(lockedForm, SUBMIT, removeOf("en"), refusedPick),
      ...unchangedBy(editedForm, SUBMIT, refusedPick),
      ...unchangedBy(after(read({ canChangeCaptions: false })), removeOf("en"), SUBMIT, refusedPick),
      ...unchangedBy(after(read({ canChangeCaptions: null })), removeOf("en"), refusedPick),
      ...unchangedBy(after(read({ captionLengthMs: null })), SUBMIT, refusedPick),
      // While a call is out a refused pick shows no card either.
      ...unchangedBy(from(blank, picked(), SUBMIT), refusedPick),
      ...unchangedBy(after(read(), removeOf("en")), refusedPick),
      ...unchangedBy(emptyCaptionsArea(), SUBMIT, CANCEL, removeOf("en"), refusedPick, language("fr"), name("x")),
    ]).toEqual(allTrue(20));
  });

  it("Choose another file swaps the file and keeps the language and the name", () => {
    const typed = after(read({ captions: [ES] }), picked(), language("fr"), name("Cours de logistique"));
    const swapped = from(typed, picked(ADD, "de-DE", { name: "other.vtt", sizeBytes: 2048, text: "WEBVTT\n" }));
    const form = formOf(swapped);
    expect([form.fileName, form.sizeText, choiceOf(swapped).value, form.name.value]).toEqual(["other.vtt", "2 KB", "fr", "Cours de logistique"]);
    // Still a name the tutor typed: a later language change leaves it.
    expect(formOf(from(swapped, language("de"))).name.value).toBe("Cours de logistique");
    // The same file's form otherwise: the line under the name stays as it was.
    const asked = from(typed, name(""), SUBMIT);
    expect(formOf(from(asked, picked(ADD, "de-DE"))).name).toEqual(formOf(asked).name);
    // A file for another target opens that target's own form.
    expect(formOf(from(typed, picked({ mode: "replace", language: "es-419" }))).heading).toBe("Replace the Spanish (Latin America) captions");
  });

  it("C2 e: Upload captions with an empty or a too-long name sends nothing, shows its line and asks for the field", () => {
    const open = from(blank, picked());
    // Before any press the names show their count and no line.
    expect(formOf(from(open, name(""))).name).toMatchObject({ count: "0 / 40", over: false, error: null, focus: 0 });
    expect(formOf(from(open, name(LONG_NAME))).name).toMatchObject({ count: "46 / 40", over: true, error: null, focus: 0 });
    const empty = step(from(open, name("")), SUBMIT);
    expect(empty.call).toBeNull();
    expect(formOf(empty.state).name).toEqual({ value: "", count: "0 / 40", over: false, error: NAME_EMPTY, hint: NAME_HINT, focus: 1 });
    const long = step(from(empty.state, name(LONG_NAME)), SUBMIT);
    expect(long.call).toBeNull();
    const tooLong = "Names can be up to 40 characters. This one has 46.";
    expect(formOf(long.state).name).toEqual({ value: LONG_NAME, count: "46 / 40", over: true, error: tooLong, hint: NAME_HINT, focus: 2 });
    // A name of unseen characters only counts as empty.
    expect(formOf(from(long.state, name(` ${String.fromCodePoint(0x200b)} `))).name.error).toBe(NAME_EMPTY);
    // Once the name is fixed the line goes, and the next press sends.
    const fixed = from(long.state, name("English"));
    expect(formOf(fixed).name).toMatchObject({ error: null, count: "7 / 40", over: false, focus: 2 });
    expect(step(fixed, SUBMIT).call).not.toBeNull();
  });

  it("Upload captions hands back one save, with the cleaned name and the file's text, for the chosen language", () => {
    const sent = step(from(blank, picked(), name("  English \t (UK)  ")), SUBMIT);
    expect(sent.call).toEqual({ id: 1, kind: "save", language: "en", body: captionBody("English (UK)", FILE.text) });
    expect(JSON.parse((sent.call as { readonly body: string }).body)).toEqual({ label: "English (UK)", text: FILE.text });
    // The next call takes the next id, and the language the field holds then.
    const again = step(from(sent.state, saveAnswered(1, { kind: "aborted" }), language("fr")), SUBMIT);
    expect(again.call).toMatchObject({ id: 2, kind: "save", language: "fr" });
    expect([sent.state.nextId, again.state.nextId]).toEqual([2, 3]);
  });

  it("C2 c: while the save is out the form waits: fields off, no hints, no count, and no second send", () => {
    const sending = from(blank, picked(), SUBMIT);
    const { options, ...field } = choiceOf(sending);
    expect({ ...formOf(sending), language: field }).toEqual({
      mode: "add", heading: "Add captions", target: { mode: "add" }, fileName: "week-3-supply-chains.srt", sizeText: "64 KB", sending: true,
      fileHint: null, language: { kind: "choice", value: "en", hint: null },
      name: { value: "English", count: null, over: false, error: null, hint: null, focus: 0 },
      note: null, submit: UPLOADING, status: CHECKING,
    });
    expect(options).toHaveLength(40);
    // A read may list the very file being saved before its answer comes: the field keeps its own language.
    const listedMeanwhile = from(sending, read({ captions: [EN], sentAt: T + 5000 }));
    expect([choiceOf(listedMeanwhile).value, formOf(listedMeanwhile).sending]).toEqual(["en", true]);
    expect(optionOf(listedMeanwhile, "en")).toEqual({ code: "en", label: `English ${DOT} en`, disabled: false });
    const waits: readonly AreaEvent[] = [SUBMIT, CANCEL, name("Other"), language("fr"), picked(ADD), picked(REPLACE_EN), removeOf("en")];
    expect(unchangedBy(sending, ...waits)).toEqual(allTrue(7));
    expect(unchangedBy(listedMeanwhile, ...waits)).toEqual(allTrue(7));
  });

  it("a Replace waits the same way under its own heading", () => {
    const sent = step(after(read(), picked(REPLACE_EN)), SUBMIT);
    expect(sent.call).toEqual({ id: 1, kind: "save", language: "en", body: captionBody("English", FILE.text) });
    expect(formOf(sent.state)).toEqual({
      mode: "replace", heading: "Replace the English captions", target: { mode: "replace", language: "en" },
      fileName: "week-3-supply-chains.srt", sizeText: "64 KB", sending: true, fileHint: null,
      language: { kind: "fixed", name: "English", code: "en" }, name: { value: "English", count: null, over: false, error: null, hint: null, focus: 0 },
      note: null, submit: UPLOADING, status: CHECKING,
    });
  });

  it("a body over 2 MB is refused before anything is sent", () => {
    // The file's own size is under the cap: what counts is the body about to be sent, its JSON shell and escapes included.
    const big: ChosenFile = { name: "big.srt", sizeBytes: 2_000_000, text: "x".repeat(2_097_152) };
    const refused = step(from(blank, picked(ADD, "en-US", big)), SUBMIT);
    expect(refused.call).toBeNull();
    // C4 c's second card (mock:900-902), where the form stood.
    const lines = ["This file is too big for captions.", "Subtitle files are usually well under 1 MB. Check that it's the subtitle file for this video."];
    expect(view(refused.state)).toEqual({ kind: "empty", card: { tone: "red", lock: false, lines, actions: ["choose"], target: { mode: "add" } }, auto: null, busy: false });
    expect([refused.state.form, refused.state.out, refused.state.nextId]).toEqual([null, null, 1]);
    // A body of exactly the cap is sent, and one byte more is not.
    const shell = bodyBytes(captionBody("English", ""));
    const fits = step(from(blank, picked(ADD, "en-US", { ...big, text: "x".repeat(CAPTION_BODY_MAX_BYTES - shell) })), SUBMIT);
    expect(bodyBytes((fits.call as { readonly body: string }).body)).toBe(CAPTION_BODY_MAX_BYTES);
    expect(step(from(blank, picked(ADD, "en-US", { ...big, text: "x".repeat(CAPTION_BODY_MAX_BYTES - shell + 1) })), SUBMIT).call).toBeNull();
  });
});

describe("a call's answer", () => {
  const overSpanish = after(read({ captions: [ES] }));
  const savedEnglish = from(overSpanish, picked(), SUBMIT, saveAnswered(1, saved(), T + 3000));
  const removedEnglish = after(read(), removeOf("en"), removeAnswered(1, { kind: "removed" }, T + 3000));

  it("C3: a saved file closes the form, shows the result and its row from the answer", () => {
    const lines = [
      "English captions saved: 812 captions.", "3 were left out because they start after the video ends.",
      "1 was left out because its end time isn't after its start time.",
    ];
    expect(view(from(overSpanish, picked(), SUBMIT, saveAnswered(1, saved(), T)))).toEqual({
      kind: "list", notice: { kind: "saved", lines }, auto: null, rows: [EN_VIEW, ES_VIEW], canAdd: true, countLine: "2 of 10 languages", belongs: BELONGS, busy: false,
    });
    // The 200 carries no time, so the row's age is the browser's clock at the answer.
    expect(shown(savedEnglish, "list").rows[0]).toMatchObject({ name: "English", updated: "Updated just now" });
    expect(savedEnglish.changes).toEqual([{ kind: "saved", row: row("en", "English", 812, T + 3000), at: T + 3000 }]);
    // A file with nothing left out shows its first line alone.
    const whole = from(overSpanish, picked(), SUBMIT, saveAnswered(1, saved({ leftOutAfterEnd: 0, leftOutNoLength: 0 })));
    expect(shown(whole, "list").notice).toEqual({ kind: "saved", lines: ["English captions saved: 812 captions."] });
  });

  it("a saved row stands until a read sent after the answer lists the captions", () => {
    // The first read was sent at T and lists Spanish alone; the save was answered at T + 3000.
    const applied = (over: Partial<AreaRead>): readonly string[] => namesOf(from(savedEnglish, read({ captions: [ES], ...over })));
    expect(applied({ sentAt: T + 2000 })).toEqual(["English", "Spanish (Latin America)"]);
    // The answer's own millisecond: that read may have left before the server committed.
    expect(applied({ sentAt: T + 3000 })).toEqual(["English", "Spanish (Latin America)"]);
    expect(applied({ sentAt: T + 3001, captions: null, canChangeCaptions: null, captionLengthMs: null })).toEqual(["English", "Spanish (Latin America)"]);
    expect(applied({ sentAt: T + 3001 })).toEqual(["Spanish (Latin America)"]);
    const reread = from(savedEnglish, read({ sentAt: T + 3001, captions: [row("en", "English", 811, T + 3000), ES] }));
    expect(shown(reread, "list").rows.map((shownRow) => shownRow.count)).toEqual(["811 captions", "798 captions"]);
    expect(reread.changes).toEqual([]);
  });

  it("a replaced row takes the answer's name and count where it stood", () => {
    // A name that sorts after Spanish, so a row placed by its name and not its code would move.
    const replaced = after(read(), picked(REPLACE_EN), SUBMIT, saveAnswered(1, saved({ label: "US English", cueCount: 700, leftOutAfterEnd: 0, leftOutNoLength: 0 })));
    const list = shown(replaced, "list");
    expect(list.rows.map((shownRow) => [shownRow.name, shownRow.count])).toEqual([["US English", "700 captions"], ["Spanish (Latin America)", "798 captions"]]);
    // Sentences and labels name the language by the list's name, whatever learners see.
    expect(list.notice).toEqual({ kind: "saved", lines: ["English captions saved: 700 captions."] });
    expect(list.rows[0]).toEqual(rowView("en", "US English", "700 captions", "Updated just now", "English"));
    expect(list.countLine).toBe("2 of 10 languages");
    // Replace on that row: the field holds the name learners see, and the sentences the list's name.
    const again = formOf(from(replaced, picked(REPLACE_EN)));
    expect([again.name.value, again.heading, again.note]).toEqual(["US English", "Replace the English captions", "This replaces all 700 English captions, with any changes made to them in the editor."]);
  });

  it("a saved row goes where its code sorts among the listed rows", () => {
    const rows = [row("de", "German", 5, T), EN, ES];
    const between = after(read({ captions: rows }), picked(ADD, "el-GR"), SUBMIT, saveAnswered(1, saved({ language: "el", label: "Greek" })));
    expect(namesOf(between)).toEqual(["German", "Greek", "English", "Spanish (Latin America)"]);
    const last = after(read({ captions: rows }), picked(ADD, "vi-VN"), SUBMIT, saveAnswered(1, saved({ language: "vi", label: "Vietnamese" })));
    expect(namesOf(last)).toEqual(["German", "English", "Spanish (Latin America)", "Vietnamese"]);
  });

  it("C5 b: Remove hands back one removal and switches the buttons off, and its answer takes the row away with the note", () => {
    const asked = step(after(read()), removeOf("en"));
    expect(asked.call).toEqual({ id: 1, kind: "remove", language: "en" });
    expect(shown(asked.state, "list")).toMatchObject({ busy: true, notice: null, rows: [EN_VIEW, ES_VIEW] });
    expect(unchangedBy(asked.state, removeOf("en"), removeOf("es-419"), picked(ADD), picked(REPLACE_EN), SUBMIT)).toEqual(allTrue(5));
    const note = { kind: "removed", line: "English captions removed." };
    expect(view(from(asked.state, removeAnswered(1, { kind: "removed" })))).toEqual({
      kind: "list", notice: note, auto: null, rows: [ES_VIEW], canAdd: true, countLine: "1 of 10 languages", belongs: BELONGS, busy: false,
    });
    // A language with no row asks for nothing, and neither does a Remove over an open form.
    expect(unchangedBy(after(read()), removeOf("fr"))).toEqual([true]);
    expect(unchangedBy(after(read(), picked(ADD, "fr-FR")), removeOf("en"))).toEqual([true]);
    // The note names the language by the list's name, as it stood when Remove was pressed.
    const renamed = after(read({ captions: [row("en", "US English", 812, T), ES] }), removeOf("en"), removeAnswered(1, { kind: "removed" }));
    expect(shown(renamed, "list").notice).toEqual({ kind: "removed", line: "English captions removed." });
  });

  it("removing the last language brings back C1's empty area, with no note", () => {
    const asked = after(read({ captions: [EN] }), removeOf("en"));
    expect(shown(asked, "list").busy).toBe(true);
    expect(view(from(asked, removeAnswered(1, { kind: "removed" })))).toEqual({ kind: "empty", card: null, auto: null, busy: false });
    // Another tab removed it first: the empty area's button waits while this tab's removal is still out.
    expect(view(from(asked, read({ captions: [], sentAt: T + 5000 })))).toEqual({ kind: "empty", card: null, auto: null, busy: true });
  });

  it("a removed row stays gone until a read sent after the answer lists the captions", () => {
    // The first read lists both; the removal of English was answered at T + 3000.
    const applied = (over: Partial<AreaRead>): readonly string[] => namesOf(from(removedEnglish, read(over)));
    expect(applied({ sentAt: T + 2000 })).toEqual(["Spanish (Latin America)"]);
    expect(applied({ sentAt: T + 3000 })).toEqual(["Spanish (Latin America)"]);
    expect(applied({ sentAt: T + 3001, captions: null, canChangeCaptions: null, captionLengthMs: null })).toEqual(["Spanish (Latin America)"]);
    // Sent after the answer, the server's own list stands: it says the row is there.
    expect(applied({ sentAt: T + 3001 })).toEqual(["English", "Spanish (Latin America)"]);
  });

  it("one change a language: a newer answer takes the older one's place", () => {
    const savedFrench = after(read(), picked(ADD, "fr-FR"), SUBMIT, saveAnswered(1, saved({ language: "fr", label: "French" }), T + 1000));
    expect(namesOf(savedFrench)).toEqual(["English", "Spanish (Latin America)", "French"]);
    const removedAgain = from(savedFrench, removeOf("fr"), removeAnswered(2, { kind: "removed" }, T + 2000));
    expect(removedAgain.changes).toEqual([{ kind: "removed", language: "fr", at: T + 2000 }]);
    expect(namesOf(removedAgain)).toEqual(["English", "Spanish (Latin America)"]);
    // And the other way round: removed, then added again.
    const addedAgain = from(removedEnglish, picked(), SUBMIT, saveAnswered(2, saved(), T + 4000));
    expect(addedAgain.changes).toEqual([{ kind: "saved", row: row("en", "English", 812, T + 4000), at: T + 4000 }]);
    expect(namesOf(addedAgain)).toEqual(["English", "Spanish (Latin America)"]);
  });

  it("an answer for a call that is no longer out changes nothing", () => {
    const sending = from(overSpanish, picked(), SUBMIT);
    const removing = after(read(), removeOf("en"));
    expect([
      ...unchangedBy(sending, saveAnswered(2, saved()), removeAnswered(1, { kind: "removed" })),
      ...unchangedBy(removing, removeAnswered(2, { kind: "removed" }), saveAnswered(1, saved())),
      // Another video went live while the call was out.
      ...unchangedBy(from(sending, read({ assetId: OTHER_ASSET, sentAt: T + 5000 })), saveAnswered(1, saved())),
      ...unchangedBy(from(removing, read({ assetId: OTHER_ASSET, sentAt: T + 5000 })), removeAnswered(1, { kind: "removed" })),
      // The same answer twice.
      ...unchangedBy(from(sending, saveAnswered(1, saved())), saveAnswered(1, saved())),
      ...unchangedBy(from(removing, removeAnswered(1, { kind: "removed" })), removeAnswered(1, { kind: "removed" })),
      ...unchangedBy(overSpanish, saveAnswered(1, saved()), removeAnswered(1, { kind: "removed" })),
    ]).toEqual(allTrue(10));
    // A save is out only while its form is open. Were the form ever gone, the answer would only clear the call.
    const formless: AreaState = { ...sending, form: null };
    expect(from(formless, saveAnswered(1, saved()))).toEqual({ ...formless, out: null });
  });

  it("an aborted call leaves the form or the list as it was", () => {
    const open = from(overSpanish, picked(), language("fr"), name("Cours"));
    const aborted = from(open, SUBMIT, saveAnswered(1, { kind: "aborted" }));
    expect(view(aborted)).toEqual(view(open));
    expect([formOf(aborted).sending, formOf(aborted).fileName, choiceOf(aborted).value, formOf(aborted).name.value, shown(aborted, "form").card]).toEqual([false, FILE.name, "fr", "Cours", null]);
    const listed = after(read());
    const kept = from(listed, removeOf("en"), removeAnswered(1, { kind: "aborted" }));
    expect(view(kept)).toEqual(view(listed));
    expect(shown(kept, "list")).toMatchObject({ busy: false, notice: null });
    expect([aborted.out, kept.out]).toEqual([null, null]);
  });

  it("Cancel closes the form", () => {
    const listed = after(read());
    const cancelled = step(from(listed, picked(ADD, "fr-FR"), name("Cours")), CANCEL);
    expect(cancelled.call).toBeNull();
    expect(view(cancelled.state)).toEqual(view(listed));
    expect(shown(cancelled.state, "list").notice).toBeNull();
    // With no form open there is nothing to cancel, and no field to change.
    expect(unchangedBy(listed, CANCEL, language("fr"), name("Cours"))).toEqual(allTrue(3));
  });
});

describe("reading a chosen file", () => {
  const fileLike = (size: number, text: () => Promise<unknown>) => {
    const reads = { count: 0 };
    return { reads, file: { name: "week-3-supply-chains.vtt", size, text: (): Promise<string> => { reads.count += 1; return text() as Promise<string>; } } };
  };

  it("readChosenFile reads the file as text, refuses one over 2 MB without reading it, and says when it can't be read", async () => {
    const good = fileLike(12, () => Promise.resolve("WEBVTT\n\nHi"));
    await expect(readChosenFile(good.file)).resolves.toEqual({ ok: true, file: { name: "week-3-supply-chains.vtt", sizeBytes: 12, text: "WEBVTT\n\nHi" } });
    const huge = fileLike(CAPTION_BODY_MAX_BYTES + 1, () => Promise.resolve("WEBVTT"));
    await expect(readChosenFile(huge.file)).resolves.toEqual({ ok: false, reason: "too_big" });
    expect(huge.reads.count).toBe(0);
    const atTheCap = fileLike(CAPTION_BODY_MAX_BYTES, () => Promise.resolve("WEBVTT"));
    await expect(readChosenFile(atTheCap.file)).resolves.toMatchObject({ ok: true, file: { sizeBytes: CAPTION_BODY_MAX_BYTES } });
    expect(atTheCap.reads.count).toBe(1);
    // Moved or locked after the pick, or anything but text: nothing rejects.
    const unreadable: readonly (() => Promise<unknown>)[] = [() => Promise.reject(new Error("NotReadableError")), () => Promise.resolve(7), () => { throw new TypeError("not a file"); }];
    for (const text of unreadable) await expect(readChosenFile(fileLike(12, text).file)).resolves.toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("the step's inputs", () => {
  it("no step changes the state or the event it was given", () => {
    // Every answer a call can get: each outcome, and each of the sixteen and the five reasons.
    const refusals = [
      "caption_bad_name", "caption_not_utf8", "caption_no_cues", "caption_none_inside", "caption_too_many_cues", "caption_long_text", "caption_too_large",
      "caption_too_many_languages", "caption_edited_video", "caption_not_uploader", "captions_off", "wrong_state", "stale", "signed_out", "lesson_gone", "file_too_big",
    ] as const;
    const removeRefusals = ["caption_not_uploader", "captions_off", "wrong_state", "signed_out", "lesson_gone"] as const;
    const others = [{ kind: "aborted" }, { kind: "failed" }, { kind: "limited", retryAfterMs: 42_000 }] as const;
    const saves: readonly SaveOutcome[] = [saved(), ...others, ...refusals.map((reason): SaveOutcome => ({ kind: "refused", reason }))];
    const removals: readonly RemoveOutcome[] = [{ kind: "removed" }, ...others, ...removeRefusals.map((reason): RemoveOutcome => ({ kind: "refused", reason }))];
    const scripts: readonly (readonly AreaEvent[])[] = [
      ...saves.map((outcome) => [
        read(), picked(ADD, "fr-FR"), language("de"), name("  Deutsch  "), SUBMIT, read({ sentAt: T + 1000 }), saveAnswered(1, outcome, T + 2000),
        picked(ADD, "en-US"), SUBMIT, CANCEL, read({ sentAt: T + 9000 }),
      ]),
      ...removals.map((outcome) => [
        read(), removeOf("en"), unlisted(T + 1000), removeAnswered(1, outcome, T + 2000), picked(REPLACE_EN), name(""), SUBMIT, name("English"), SUBMIT,
        saveAnswered(2, saved(), T + 3000), read({ sentAt: T + 9000 }),
      ]),
      [read({ captions: [] }), { type: "pick_refused", target: ADD, reason: "too_big" }, picked(), { type: "pick_refused", target: ADD, reason: "unreadable" }, picked()],
      [read(), picked(ADD, "en-US", { name: "big.srt", sizeBytes: 9, text: "x".repeat(2_097_152) }), language("fr"), SUBMIT, picked()],
      [read({ canChangeCaptions: false }), picked(), read({ canChangeCaptions: true, sentAt: T + 1 }), read({ assetId: OTHER_ASSET }), read({ assetId: null })],
      // Three answers for one language: each change takes the older one's place, in a list that is frozen here.
      [read(), removeOf("en"), removeAnswered(1, { kind: "removed" }), picked(), SUBMIT, saveAnswered(2, saved(), T + 1), removeOf("en"), removeAnswered(3, { kind: "removed" }, T + 2)],
    ];
    const run = (events: readonly AreaEvent[]): AreaState => events.reduce((state, event) => {
      const next = stepCaptionsArea(frozen(state), frozen(event)).state;
      captionsAreaView(frozen(next), T + 20_000);
      return next;
    }, emptyCaptionsArea());
    expect(scripts).toHaveLength(33);
    // A write to a frozen input throws here, so a script that runs through changed nothing it was given.
    expect(scripts.map((events) => { run(events); return events.length; })).toEqual(scripts.map((events) => events.length));
  });
});
