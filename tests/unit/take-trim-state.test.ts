// The recorder's trim of a take (board row TK; the TK design's T11, D8 and D9): useTakeTrim keeps the trim beside the
// take, keyed by the take's object URL, and never inside the recorder's recording state, whose effect revokes that URL
// on every change. Each change is kept in a ref at once, so the press reads the newest trim, even one a box's blur
// committed in the same click. Its pure helpers are tested as they are. The hook runs on stand-in hooks (useState and
// useRef by call order, as lesson-video-editor-trim.test.ts stands in the editor's), and each render runs again at
// once while it sets its own state, as React runs a render-phase update, so a test can render, press and render again.
import { openSlot, resetTrim, slotOf, useTakeTrim, type TakeKey, type TakeTrimHandle, type TrimSlot } from "@/components/tutor/take-trim-state";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";
import { openEdit, type Edit } from "@/lib/video/edit-cuts";
import { openTakeTrim, trimTouched } from "@/lib/video/take-trim-frame";
import { moveTrim } from "@/lib/video/trim-input";

type RefSlot = { current: unknown };
/** One useState's value, and its setter, which keeps each value it is handed for the next render and records it. */
type StateSlot = { value: unknown; readonly set: jest.Mock };
type Hooks = { refs: RefSlot[]; nextRef: number; states: StateSlot[]; nextState: number };
const mockHooks: Hooks = { refs: [], nextRef: 0, states: [], nextState: 0 };

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useRef: (initial: unknown): RefSlot => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
    useState: (initial: unknown): [unknown, jest.Mock] => {
      const at = mockHooks.nextState++;
      if (mockHooks.states[at] === undefined) {
        const slot: StateSlot = { value: initial, set: jest.fn((value: unknown) => { slot.value = value; }) };
        mockHooks.states[at] = slot;
      }
      return [mockHooks.states[at].value, mockHooks.states[at].set];
    },
  };
});

/** A take's file as Stop makes it: a WebM of the given size in bytes. */
const fileOf = (bytes: number): File => new File([new Uint8Array(bytes)], "pricing-bread-recording.webm", { type: "video/webm" });
/** The mock's take (recorder-trim.html), 12:41, and the next take after Record again, 0:42. Object URLs are made up. */
const TAKE: TakeKey = Object.freeze({ url: "blob:http://localhost:3000/5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f", seconds: 761, file: fileOf(3000) });
const NEXT: TakeKey = Object.freeze({ url: "blob:http://localhost:3000/0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d", seconds: 42, file: fileOf(3000) });
/**
 * The caps the recorder's page hands the hook (useLectureVideo): the dev account's 30 minutes, and a size cap a few bytes
 * long, so a take can be a byte over it, as start-take.test.ts's caps are.
 */
const LIMITS = Object.freeze({ maxUploadBytes: 3000, maxDurationSeconds: 1800 });
const CAP = LIMITS.maxDurationSeconds;

/** Every call any setter had, so a test can tell whether a render or a press set state. */
const setCount = (): number => mockHooks.states.reduce((sum, slot) => sum + slot.set.mock.calls.length, 0);

/**
 * One render of the hook as React runs it: a render that set its own state runs again at once, as a render-phase update
 * does. One that set it on every pass would make React render for good, so it fails here.
 */
function render(take: TakeKey | null, limits: LectureVideoLimits | null = LIMITS): TakeTrimHandle | null {
  for (let pass = 0; pass < 3; pass += 1) {
    mockHooks.nextRef = 0;
    mockHooks.nextState = 0;
    const before = setCount();
    const handle = useTakeTrim(take, limits);
    if (setCount() === before) return handle;
  }
  throw new Error("the hook set its own state on every pass");
}

const handleOf = (take: TakeKey = TAKE): TakeTrimHandle => {
  const handle = render(take);
  if (handle === null) throw new Error("no trim for the take");
  return handle;
};

/** The take's trim, opened whole under the cap. */
function whole(take: TakeKey = TAKE): Edit {
  const edit = openTakeTrim(take.seconds, CAP);
  if (edit === null) throw new Error("no trim for the take");
  return edit;
}

beforeEach(() => {
  mockHooks.refs = [];
  mockHooks.states = [];
});

describe("the take trim's pure helpers", () => {
  it("openSlot opens a take's trim whole, keyed by its URL; a take the trim can't open keeps its key; no take, no slot", () => {
    expect(openSlot(TAKE, LIMITS)).toEqual({ url: TAKE.url, edit: whole() });
    expect(openSlot(TAKE, LIMITS)?.edit).toEqual(openEdit({ originalMs: 761_000, kept: null }, CAP));
    expect(Object.isFrozen(openSlot(TAKE, LIMITS))).toBe(true);
    // Under a second, or with lecture video off (no caps): the key stays, so the next render finds the very same slot.
    expect([openSlot({ ...TAKE, seconds: 0.4 }, LIMITS), openSlot(TAKE, null)]).toEqual([{ url: TAKE.url, edit: null }, { url: TAKE.url, edit: null }]);
    expect(openSlot(null, LIMITS)).toBeNull();
  });

  // TK's fix (the spec review of 11 Dec): a take the press will refuse over a cap (start-take.ts's takeOverCap) can't be
  // rescued by a trim (D7, the owner's answer to open question 3), so it gets no trim, as a take under a second gets none
  // (the design's section 5, item 6 a): R1 stays today's, and Use this take shows C-R15's card, with no R2 line promising
  // an upload. The key stays, so the next render finds the very same slot.
  it("openSlot opens no trim for a take over the length cap or the size cap, keeping its key; at each cap's edge it opens one", () => {
    const over = [{ ...TAKE, seconds: 1801 }, { ...TAKE, seconds: CAP + 0.6 }, { ...TAKE, file: fileOf(3001) }];
    expect(over.map((take) => openSlot(take, LIMITS))).toEqual(over.map(() => ({ url: TAKE.url, edit: null })));
    // Half a second past the length cap, and exactly the size cap, the press lets through, so the trim opens.
    const edge = { ...TAKE, seconds: CAP + 0.5 };
    expect([openSlot(edge, LIMITS)?.edit, openSlot(TAKE, LIMITS)?.edit]).toEqual([openTakeTrim(CAP + 0.5, CAP), whole()]);
  });

  it("slotOf keeps the slot of the take's own URL, opens another take's whole, and drops the trim with the take", () => {
    const held: TrimSlot = Object.freeze({ url: TAKE.url, edit: moveTrim(whole(), "start", 4) });
    // The same take: that very slot, its trim kept.
    expect([slotOf(held, TAKE, LIMITS), slotOf(held, { ...TAKE, seconds: 700 }, LIMITS)]).toEqual([held, held]);
    expect(slotOf(held, TAKE, LIMITS)).toBe(held);
    // Another take, after Record again and Stop: its own trim, whole.
    expect(slotOf(held, NEXT, LIMITS)).toEqual({ url: NEXT.url, edit: whole(NEXT) });
    // No take: no slot, so a trim goes with its take; and the first take opens whole.
    expect([slotOf(held, null, LIMITS), slotOf(null, null, LIMITS)]).toEqual([null, null]);
    expect(slotOf(null, TAKE, LIMITS)).toEqual(openSlot(TAKE, LIMITS));
  });

  it("resetTrim opens the trim whole again on the same take and cap, and leaves a whole trim as it is", () => {
    const moved = moveTrim(moveTrim(whole(), "start", 4), "end", 751);
    const reset = resetTrim(moved);
    expect([trimTouched(moved), trimTouched(reset), reset]).toEqual([true, false, whole()]);
    const untouched = whole();
    expect(resetTrim(untouched)).toBe(untouched);
    // Moved back to both ends, a trim is whole by value (D4), so it stays as it is too.
    const movedBack = moveTrim(moveTrim(whole(), "start", 4), "start", 0);
    expect(resetTrim(movedBack)).toBe(movedBack);
  });
});

describe("useTakeTrim, on stand-in hooks", () => {
  it("opens a new take's trim whole, and keeps that very trim from render to render, setting nothing", () => {
    const first = handleOf();
    expect([first.edit, first.wire()]).toEqual([whole(), null]);
    const sets = setCount();
    const again = handleOf();
    expect([again.edit === first.edit, setCount() - sets]).toEqual([true, 0]);
  });

  it("a step applies to the newest trim and is kept at once: the press reads it before any render, from the handle it holds", () => {
    const held = handleOf();
    const started = held.change((edit) => moveTrim(edit, "start", 4));
    expect(started?.trimStart).toBe(4);
    // No render between: wire reads the ref, so a time a box's blur committed in the press's own click counts (D9).
    expect(held.wire()).toEqual({ startMs: 4000, endMs: null });
    // A second step through the same handle starts from the newest trim, not from the one the handle was drawn with.
    const ended = held.change((edit) => moveTrim(edit, "end", 751));
    expect([ended?.trimStart, ended?.trimEnd, held.wire()]).toEqual([4, 751, { startMs: 4000, endMs: 751_000 }]);
    // The state was handed each trim in turn, so the next render draws the newest, and its handle reads it too.
    const next = handleOf();
    expect([next.edit === ended, next.wire()]).toEqual([true, { startMs: 4000, endMs: 751_000 }]);
  });

  it("a step that changes nothing answers null and keeps nothing, as trimHandlersOf needs (trim-handlers.ts)", () => {
    const held = handleOf();
    const sets = setCount();
    expect(held.change((edit) => edit)).toBeNull();
    expect([setCount() - sets, held.wire(), handleOf().edit === held.edit]).toEqual([0, null, true]);
  });

  it("Reset opens the trim whole again at once, and on a whole trim does nothing", () => {
    const held = handleOf();
    held.change((edit) => moveTrim(edit, "start", 4));
    const reset = held.reset();
    expect([reset, held.wire()]).toEqual([whole(), null]);
    expect(handleOf().edit).toBe(reset);
    const sets = setCount();
    expect([held.reset(), setCount() - sets]).toEqual([null, 0]);
    // A trim moved back to both ends by hand is whole by value: it sends nothing (D4), and Reset has nothing to do.
    held.change((edit) => moveTrim(edit, "end", 700));
    held.change((edit) => moveTrim(edit, "end", 761));
    expect([held.wire(), held.reset()]).toEqual([null, null]);
  });

  it("Record again drops the trim, and the next take opens its own, whole, even after the last take's trim changed", () => {
    const held = handleOf();
    held.change((edit) => moveTrim(edit, "start", 4));
    expect(render(null)).toBeNull();
    const next = handleOf(NEXT);
    expect([next.edit, next.wire()]).toEqual([whole(NEXT), null]);
    // A step on the new take starts from its own trim, not from the last take's.
    expect(next.change((edit) => moveTrim(edit, "end", 30))?.trimStart).toBe(0);
    expect(next.wire()).toEqual({ startMs: 0, endMs: 30_000 });
    // A new take straight after another, as a second Stop would give: its own whole trim too.
    expect(handleOf(TAKE).edit).toEqual(whole());
  });

  it("no trim for a take under a second or with lecture video off, and no state set for no take", () => {
    expect(render({ ...TAKE, seconds: 0.4 })).toBeNull();
    // Lecture video switched off under a take that has a trim: none is handed on.
    expect(handleOf(NEXT).edit).toEqual(whole(NEXT));
    expect(render(NEXT, null)).toBeNull();
    mockHooks.states = [];
    mockHooks.refs = [];
    expect([render(null), setCount()]).toEqual([null, 0]);
  });

  // TK's fix: the press will refuse these takes over a cap (C-R15), and a trim can't rescue one (D7), so none is handed
  // on, to R1 or to the press, and each stays so from render to render, setting nothing.
  it("no trim for an 1801 s take at an 1800 s cap, nor for a take a byte over maxUploadBytes; the next take within both gets its own", () => {
    for (const over of [{ ...TAKE, seconds: 1801 }, { ...TAKE, file: fileOf(3001) }]) {
      // A recorder of its own for each, as both takes share TAKE's URL, so neither finds the other's slot.
      mockHooks.states = [];
      mockHooks.refs = [];
      expect(render(over)).toBeNull();
      const sets = setCount();
      expect([render(over), setCount() - sets]).toEqual([null, 0]);
    }
    expect([handleOf(NEXT).edit, handleOf(NEXT).wire()]).toEqual([whole(NEXT), null]);
  });
});
