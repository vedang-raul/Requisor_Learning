// The leave warning (plan task 3.5): while an upload from this tab sends its parts, the browser asks
// before the page unloads. Jest runs in node, with no DOM, so the window is the fixture's stand-in,
// which writes down each add and remove, and the uploads are 3.2a's real store driven by hand.
// Whether a browser then shows its dialog is the browser's own business (Chrome asks only once the
// page has had a click or a key press, and iOS Safari never asks), so the tests check what the
// warning asks of the window and of the event.
import { anyUploadSending, warnBeforeLeaving, warnWhileSending } from "@/lib/uploads/leave-warning";
import type { RunOutcome } from "@/lib/uploads/types";
import {
  ASSET, ENDS, finished, makeLeaveTarget, makeUploadSource, OTHER_ASSET, progressed, started, THIRD_ASSET, type LeaveTargetByHand,
  type UploadsByHand,
} from "./fixtures/leave-warning";

/** A source whose one upload started and then ended as the outcome says. */
function endedSource(outcome: RunOutcome): UploadsByHand {
  const source = makeUploadSource();
  source.apply(started(ASSET));
  source.apply(finished(ASSET, outcome));
  return source;
}

/** A source and a stand-in window, with the warning following the one onto the other. */
function following(): { readonly source: UploadsByHand; readonly page: LeaveTargetByHand; readonly stop: () => void } {
  const source = makeUploadSource();
  const page = makeLeaveTarget();
  const stop = warnWhileSending(source, page.target);
  return { source, page, stop };
}

describe("warnBeforeLeaving", () => {
  it("asks the browser to confirm, in its own words", () => {
    const event = { preventDefault: jest.fn(), returnValue: "" as unknown };
    expect(warnBeforeLeaving(event)).toBeUndefined();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe(true);
  });
});

describe("anyUploadSending", () => {
  it("says an upload is sending only while one is", () => {
    expect(anyUploadSending(makeUploadSource().getSnapshot())).toBe(false);
    // Named, so a failure shows which end still counts as sending.
    expect(ENDS.map(([end, outcome]) => [end, anyUploadSending(endedSource(outcome).getSnapshot())])).toEqual(ENDS.map(([end]) => [end, false]));
    const source = makeUploadSource();
    source.apply(started(ASSET));
    expect(anyUploadSending(source.getSnapshot())).toBe(true);
    source.apply(started(OTHER_ASSET));
    source.apply(finished(ASSET, { kind: "uploaded" }));
    expect(anyUploadSending(source.getSnapshot())).toBe(true);
    // The newest upload ends while an older one still sends, so no one upload's place decides.
    source.apply(started(THIRD_ASSET));
    source.apply(finished(THIRD_ASSET, { kind: "canceled", done: [] }));
    expect(anyUploadSending(source.getSnapshot())).toBe(true);
  });
});

describe("warnWhileSending", () => {
  it("puts nothing on the window while no upload sends", () => {
    const page = makeLeaveTarget();
    warnWhileSending(makeUploadSource(), page.target);
    expect(page.calls()).toEqual([]);
    const seen = ENDS.map(([end, outcome]) => {
      const ended = makeLeaveTarget();
      warnWhileSending(endedSource(outcome), ended.target);
      return [end, ended.calls()];
    });
    expect(seen).toEqual(ENDS.map(([end]) => [end, []]));
  });

  it("adds one beforeunload listener when an upload starts sending, and keeps it through progress", () => {
    const { source, page } = following();
    source.apply(started(ASSET));
    expect(page.calls()).toEqual(["add beforeunload"]);
    for (const uploadedBytes of [100, 200, 300]) source.apply(progressed(ASSET, uploadedBytes));
    // Each report changed the state, so each one told the warning.
    expect(source.getSnapshot().uploads[ASSET].uploadedBytes).toBe(300);
    expect(page.calls()).toEqual(["add beforeunload"]);
    expect(page.listenerCount()).toBe(1);
  });

  it("adds it at once for an upload that is already sending when it starts following", () => {
    const source = makeUploadSource();
    source.apply(started(ASSET));
    const page = makeLeaveTarget();
    warnWhileSending(source, page.target);
    expect(page.calls()).toEqual(["add beforeunload"]);
    expect(page.listenerCount()).toBe(1);
  });

  it.each(ENDS)("takes it away when the upload ends, whatever the end: %s", (_end, outcome) => {
    const { source, page } = following();
    source.apply(started(ASSET));
    source.apply(finished(ASSET, outcome));
    expect(page.calls()).toEqual(["add beforeunload", "remove beforeunload"]);
    expect(page.listenerCount()).toBe(0);
  });

  it("keeps it while any upload sends, and takes it away only when the last one ends", () => {
    const { source, page } = following();
    source.apply(started(ASSET));
    source.apply(started(OTHER_ASSET));
    expect(page.calls()).toEqual(["add beforeunload"]);
    source.apply(finished(ASSET, { kind: "uploaded" }));
    expect(page.calls()).toEqual(["add beforeunload"]);
    expect(page.listenerCount()).toBe(1);
    // A newer upload starts and ends while the second still sends: the warning stays.
    source.apply(started(THIRD_ASSET));
    source.apply(finished(THIRD_ASSET, { kind: "canceled", done: [] }));
    expect(page.calls()).toEqual(["add beforeunload"]);
    expect(page.listenerCount()).toBe(1);
    source.apply(finished(OTHER_ASSET, { kind: "canceled", done: [] }));
    expect(page.calls()).toEqual(["add beforeunload", "remove beforeunload"]);
    expect(page.listenerCount()).toBe(0);
  });

  it("adds it again for a later upload", () => {
    const { source, page } = following();
    source.apply(started(ASSET));
    source.apply(finished(ASSET, { kind: "uploaded" }));
    source.apply(started(OTHER_ASSET));
    expect(page.calls()).toEqual(["add beforeunload", "remove beforeunload", "add beforeunload"]);
    expect(page.listenerCount()).toBe(1);
  });

  it("the listener it adds warns", () => {
    const { source, page } = following();
    source.apply(started(ASSET));
    const event = page.leave();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe(true);
  });

  it("the stop takes a held listener away and stops listening, though the source never says the upload ended", () => {
    // 3.2a's dispose tells no one, so an upload it aborts stays sending in the last snapshot.
    const { source, page, stop } = following();
    source.apply(started(ASSET));
    expect(source.subscriberCount()).toBe(1);
    stop();
    expect(page.listenerCount()).toBe(0);
    expect(source.subscriberCount()).toBe(0);
    source.apply(started(OTHER_ASSET));
    expect(page.calls()).toEqual(["add beforeunload", "remove beforeunload"]);
    // A second call finds nothing held, so it takes nothing more away.
    stop();
    expect(page.calls()).toEqual(["add beforeunload", "remove beforeunload"]);
  });

  it("follows nothing with no window", () => {
    const source = makeUploadSource();
    source.apply(started(ASSET));
    const subscribe = jest.fn(source.subscribe);
    const getSnapshot = jest.fn(source.getSnapshot);
    const stop = warnWhileSending({ subscribe, getSnapshot }, null);
    expect([subscribe.mock.calls.length, getSnapshot.mock.calls.length, source.subscriberCount()]).toEqual([0, 0, 0]);
    expect(stop()).toBeUndefined();
  });

  it("keeps two warnings on one window apart", () => {
    const page = makeLeaveTarget();
    const first = makeUploadSource();
    const second = makeUploadSource();
    warnWhileSending(first, page.target);
    warnWhileSending(second, page.target);
    first.apply(started(ASSET));
    second.apply(started(ASSET));
    expect(page.listenerCount()).toBe(2);
    first.apply(finished(ASSET, { kind: "uploaded" }));
    expect(page.listenerCount()).toBe(1);
    second.apply(finished(ASSET, { kind: "uploaded" }));
    expect(page.listenerCount()).toBe(0);
  });
});
