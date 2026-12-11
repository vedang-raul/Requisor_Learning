// Putting the whole player in full screen (the owner's approved mock of 11 Dec, player-controls.html,
// option B, P8): the frame, not the video, so our bar and our note show there, through the standard
// call or WebKit's (Safari before 16.4, and iPads); and on an iPhone, which can put no element in
// full screen, the video's own full screen, with the phone's own controls (P7's notes). Jest runs in
// node, with no DOM, so the document, the frame and the video are stand-ins that write down each
// call and the object it was called on: in a browser a DOM method called on anything else throws,
// and the quiet wrapper would hide that.
import { enterFullScreen, fullScreenElement, isFullScreen, toggleFullScreen } from "@/lib/player/page-actions";

type Answer = () => unknown;

/** Writes down each call a stand-in gets, in order, with the object it was called on. */
function callLog() {
  const calls: Array<readonly [name: string, receiver: unknown]> = [];
  const method = (name: string, answer: Answer = () => undefined): Answer =>
    function (this: unknown) {
      calls.push([name, this]);
      return answer();
    };
  return { calls, method };
}

/** A stand-in for the player's frame, or an element in full screen, with only the names given, as browsers differ in them. */
const element = (parts: Readonly<Record<string, unknown>>): Element => parts as unknown as Element;
/** A stand-in for the video, typed as the calls take it: lib.dom has none of WebKit's names for its own full screen. */
const videoOf = (parts: Readonly<Record<string, unknown>>): Parameters<typeof enterFullScreen>[1] => parts as Parameters<typeof enterFullScreen>[1];
/** A stand-in document that shows what it is given in full screen, through either name. */
const page = (parts: Readonly<Record<string, unknown>>): Document => parts as unknown as Document;

// A rejection nobody handles reaches Node once the microtasks run out, and Jest then fails the
// running test with it. Waiting for the next turn of the event loop keeps the test running until then.
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("what the document shows in full screen", () => {
  it("reads the standard name, else WebKit's, which Safari before 16.4 alone has, else none", () => {
    const frame = element({ nodeName: "DIV" });
    expect(fullScreenElement(page({ fullscreenElement: frame }))).toBe(frame);
    expect(fullScreenElement(page({ fullscreenElement: null, webkitFullscreenElement: frame }))).toBe(frame);
    expect(fullScreenElement(page({ webkitFullscreenElement: frame }))).toBe(frame);
    expect(fullScreenElement(page({ fullscreenElement: null, webkitFullscreenElement: null }))).toBeNull();
    expect(fullScreenElement(page({}))).toBeNull();
  });

  it("says whether the very element given is the one in full screen, and never for no element", () => {
    const frame = element({ nodeName: "DIV" });
    const other = element({ nodeName: "VIDEO" });
    expect(isFullScreen(page({ fullscreenElement: frame }), frame)).toBe(true);
    expect(isFullScreen(page({ webkitFullscreenElement: frame }), frame)).toBe(true);
    expect(isFullScreen(page({ fullscreenElement: other }), frame)).toBe(false);
    expect(isFullScreen(page({ fullscreenElement: null }), frame)).toBe(false);
    expect([isFullScreen(page({ fullscreenElement: null }), null), isFullScreen(page({}), undefined)]).toEqual([false, false]);
  });
});

describe("entering full screen", () => {
  it("puts the frame in full screen through the standard call, called on the frame, and leaves the video alone", () => {
    const { calls, method } = callLog();
    const frame = element({ requestFullscreen: method("frame.requestFullscreen", () => Promise.resolve()), webkitRequestFullscreen: method("frame.webkitRequestFullscreen") });
    const video = videoOf({ webkitEnterFullscreen: method("video.webkitEnterFullscreen") });
    expect(enterFullScreen(frame, video)).toBe("frame");
    expect(calls).toEqual([["frame.requestFullscreen", frame]]);
  });

  it("uses WebKit's call where only it is there: Safari before 16.4, and iPads", () => {
    const { calls, method } = callLog();
    const frame = element({ webkitRequestFullscreen: method("frame.webkitRequestFullscreen") });
    expect(enterFullScreen(frame, videoOf({ webkitEnterFullscreen: method("video.webkitEnterFullscreen") }))).toBe("frame");
    expect(calls).toEqual([["frame.webkitRequestFullscreen", frame]]);
  });

  it("on an iPhone, which can put no element in full screen, falls back to the video's own, with the phone's own controls", () => {
    const { calls, method } = callLog();
    const video = videoOf({ webkitEnterFullscreen: method("video.webkitEnterFullscreen") });
    expect(enterFullScreen(element({ nodeName: "DIV" }), video)).toBe("video");
    expect(enterFullScreen(null, video)).toBe("video");
    expect(calls).toEqual([["video.webkitEnterFullscreen", video], ["video.webkitEnterFullscreen", video]]);
  });

  it("does nothing, and says so, where neither the frame nor the video can go full screen", () => {
    expect([enterFullScreen(element({}), videoOf({})), enterFullScreen(null, null)]).toEqual([null, null]);
  });

  it("throws nothing and leaves no unhandled rejection when the browser refuses", async () => {
    const refuse = (): never => {
      throw new DOMException("Not allowed.", "NotAllowedError");
    };
    const rejecting = element({ requestFullscreen: () => Promise.reject(new TypeError("Permissions check failed")) });
    const throwing = element({ webkitRequestFullscreen: refuse });
    const phone = videoOf({ webkitEnterFullscreen: refuse });
    expect([enterFullScreen(rejecting, null), enterFullScreen(throwing, null), enterFullScreen(null, phone)]).toEqual(["frame", "frame", "video"]);
    await nextTurn();
  });
});

describe("the full-screen button and F", () => {
  it("leave full screen while the frame is in it, through the name that reports it", () => {
    const { calls, method } = callLog();
    const frame = element({ requestFullscreen: method("frame.requestFullscreen") });
    const standard = page({ fullscreenElement: frame, exitFullscreen: method("document.exitFullscreen", () => Promise.resolve()) });
    toggleFullScreen(standard, frame, null);
    const webkit = page({ fullscreenElement: null, webkitFullscreenElement: frame, webkitExitFullscreen: method("document.webkitExitFullscreen") });
    toggleFullScreen(webkit, frame, null);
    expect(calls).toEqual([["document.exitFullscreen", standard], ["document.webkitExitFullscreen", webkit]]);
  });

  it("put the frame in full screen otherwise, even while something else is", () => {
    const { calls, method } = callLog();
    const frame = element({ requestFullscreen: method("frame.requestFullscreen") });
    const doc = page({ fullscreenElement: null, exitFullscreen: method("document.exitFullscreen") });
    toggleFullScreen(doc, frame, null);
    const elsewhere = page({ fullscreenElement: element({ nodeName: "IFRAME" }), exitFullscreen: method("document.exitFullscreen") });
    toggleFullScreen(elsewhere, frame, null);
    expect(calls).toEqual([["frame.requestFullscreen", frame], ["frame.requestFullscreen", frame]]);
  });

  it("on an iPhone, open the video's own full screen", () => {
    const { calls, method } = callLog();
    const video = videoOf({ webkitEnterFullscreen: method("video.webkitEnterFullscreen") });
    toggleFullScreen(page({}), element({ nodeName: "DIV" }), video);
    expect(calls).toEqual([["video.webkitEnterFullscreen", video]]);
  });
});
