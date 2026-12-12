// The trim's handlers (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, frame
// S3, and the review of 11 Dec), moved out of the lesson video editor so the recorder's trim (board row TK, D13) has
// the same rules: a move shows the moved end in the video; a time committed by leaving its box leaves the video where
// it stands; a typed time drops the draft; Set start here and Set end here read the standing video; a click on the
// timeline moves the video alone. Driven here with fakes for the shell's change, the standing video and the draft's
// setter; lesson-video-editor-trim.test.ts drives the same handlers through the editor's tree, as a tutor would.
import type { TrimDraft } from "@/components/tutor/trim-controls";
import { trimHandlersOf, type TrimCalls } from "@/components/tutor/trim-handlers";
import { openEdit, type Edit } from "@/lib/video/edit-cuts";
import type { HandleKey } from "@/lib/video/trim-input";

/** S3's video: 2:26, never edited. */
const WHOLE = openEdit({ originalMs: 146_000, kept: null }, 1800);
const key = (name: string, shiftKey = false): HandleKey => ({ key: name, shiftKey, ctrlKey: false, altKey: false, metaKey: false });

type Video = { currentTime: number };
/** What the fakes saw: the edit now, each draft handed to the setter, and how many times change was called. */
type Seen = { edit: Edit | null; readonly drafts: Array<TrimDraft | null>; changes: number };

/**
 * A shell of fakes: change steps from the edit now and answers the new one, or null when the step changed nothing or
 * there is no edit yet, as the editor's changeFrom does; standing gives the video, or null for none.
 */
function shellWith(video: Video | null, edit: Edit | null = WHOLE): { readonly seen: Seen; readonly calls: TrimCalls } {
  const seen: Seen = { edit, drafts: [], changes: 0 };
  const calls: TrimCalls = {
    change: (step) => {
      seen.changes += 1;
      const base = seen.edit;
      const next = base === null ? null : step(base);
      if (next === null || next === base) return null;
      seen.edit = next;
      return next;
    },
    standing: () => video,
    setDraft: (draft) => {
      seen.drafts.push(draft);
    },
  };
  return { seen, calls };
}

const trimOf = (seen: Seen): readonly [number, number] | null => (seen.edit === null ? null : [seen.edit.trimStart, seen.edit.trimEnd]);

describe("a move shows the moved end in the video", () => {
  it("a drag, a key, a nudge and a time typed with Enter each move their end, and the video goes to it", () => {
    const video: Video = { currentTime: 30 };
    const { seen, calls } = shellWith(video);
    const on = trimHandlersOf(calls);
    const after = (act: () => void): readonly unknown[] => {
      act();
      return [trimOf(seen), video.currentTime];
    };
    expect(after(() => on.move("start", 5))).toEqual([[5, 146], 5]);
    expect(after(() => on.move("end", 140))).toEqual([[5, 140], 140]);
    expect(after(() => on.key("start", key("ArrowRight", true)))).toEqual([[6, 140], 6]);
    expect(after(() => on.key("end", key("End")))).toEqual([[6, 146], 146]);
    expect(after(() => on.nudge("end", -0.1))).toEqual([[6, 145.9], 145.9]);
    expect(after(() => on.type("start", "0:10"))).toEqual([[10, 145.9], 10]);
  });

  it("with no video standing, a move still moves its end", () => {
    const { seen, calls } = shellWith(null);
    trimHandlersOf(calls).move("start", 5);
    expect(trimOf(seen)).toEqual([5, 146]);
  });
});

describe("a change that answers null seeks nothing", () => {
  it("a move that changes nothing, a key the handle doesn't take, and a refused typed time leave the video where it stands", () => {
    const video: Video = { currentTime: 30 };
    const { seen, calls } = shellWith(video);
    const on = trimHandlersOf(calls);
    on.move("start", 0);
    on.key("start", key("a"));
    on.nudge("start", -0.1);
    on.type("end", "abc");
    expect([seen.edit, video.currentTime, seen.changes]).toEqual([WHOLE, 30, 4]);
  });

  it("before the first session there is no edit: change answers null, and the video stays", () => {
    const video: Video = { currentTime: 30 };
    const { seen, calls } = shellWith(video, null);
    const on = trimHandlersOf(calls);
    on.move("start", 5);
    on.here("end");
    expect([seen.edit, video.currentTime, seen.changes]).toEqual([null, 30, 2]);
  });
});

describe("leave, type and the draft", () => {
  it("leave commits the typed time but leaves the video where it stands (the review of 11 Dec)", () => {
    const video: Video = { currentTime: 70 };
    const { seen, calls } = shellWith(video);
    trimHandlersOf(calls).leave("start", "0:05");
    expect([trimOf(seen), video.currentTime]).toEqual([[5, 146], 70]);
  });

  it("type and leave drop the draft whatever the time, a refused one too, so the box shows the last good time", () => {
    const { seen, calls } = shellWith({ currentTime: 0 });
    const on = trimHandlersOf(calls);
    on.type("start", "abc");
    on.leave("end", "3:00");
    on.type("start", "0:05");
    on.leave("end", "2:20");
    expect(seen.drafts).toEqual([null, null, null, null]);
    expect(trimOf(seen)).toEqual([5, 140]);
  });

  it("draft is the shell's setter itself, so the box's text goes straight to it", () => {
    const { seen, calls } = shellWith({ currentTime: 0 });
    const on = trimHandlersOf(calls);
    expect(on.draft).toBe(calls.setDraft);
    on.draft({ side: "end", text: "2:2" });
    expect([seen.drafts, seen.changes]).toEqual([[{ side: "end", text: "2:2" }], 0]);
  });
});

describe("Set start here and Set end here, and a click on the timeline", () => {
  it("here takes where the video stands, in whole milliseconds, and leaves it there", () => {
    const video: Video = { currentTime: 62.4371 };
    const { seen, calls } = shellWith(video);
    const on = trimHandlersOf(calls);
    on.here("start");
    // Left exactly where it stood: not even sent to the whole millisecond the trim took, which a seek would do.
    expect([trimOf(seen), video.currentTime]).toEqual([[62.437, 146], 62.4371]);
    video.currentTime = 140;
    on.here("end");
    expect([trimOf(seen), video.currentTime]).toEqual([[62.437, 140], 140]);
  });

  it("here does nothing with no video standing: change is never called", () => {
    const { seen, calls } = shellWith(null);
    trimHandlersOf(calls).here("start");
    expect([seen.edit, seen.changes]).toEqual([WHOLE, 0]);
  });

  it("seek moves only the video, and does nothing with none", () => {
    const video: Video = { currentTime: 0 };
    const { seen, calls } = shellWith(video);
    trimHandlersOf(calls).seek(30);
    expect([video.currentTime, seen.edit, seen.changes]).toEqual([30, WHOLE, 0]);
    const none = shellWith(null);
    expect(() => trimHandlersOf(none.calls).seek(30)).not.toThrow();
    expect([none.seen.edit, none.seen.changes]).toEqual([WHOLE, 0]);
  });
});
