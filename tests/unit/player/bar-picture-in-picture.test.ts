// Picture in picture from the learner's control bar (Q3 of the owner's approved mock of 11 Dec,
// player-controls.html, option B): a button only where the browser has the standard API, Chrome,
// Edge and Safari, and the video doesn't turn it off; Firefox has none and shows its own toggle over
// the video. Pressing it asks for picture in picture, or leaves it while the video is in it. Jest
// runs in node, so the document and the video are stand-ins that write down each call and the object
// it was called on, since a DOM method called on anything else throws in a browser.
import { BAR_EVENTS, pictureInPictureOffered, togglePictureInPicture } from "@/lib/player/bar-media";

type Answer = () => Promise<void>;

function callLog() {
  const calls: Array<readonly [name: string, receiver: unknown]> = [];
  const method = (name: string): Answer =>
    function (this: unknown) {
      calls.push([name, this]);
      return Promise.resolve();
    };
  return { calls, method };
}

// A rejection nobody handles reaches Node once the microtasks run out, and Jest then fails the
// running test with it. Waiting for the next turn of the event loop keeps the test running until then.
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("whether the bar offers picture in picture (Q3)", () => {
  const video = { requestPictureInPicture: () => Promise.resolve() };

  it("offers it where the browser has the standard API and the video doesn't turn it off", () => {
    expect(pictureInPictureOffered({ pictureInPictureEnabled: true }, video)).toBe(true);
    expect(pictureInPictureOffered({ pictureInPictureEnabled: true }, { ...video, disablePictureInPicture: false })).toBe(true);
  });

  it("not in Firefox, which has no API and shows its own, nor where the browser or the video turns it off", () => {
    expect(pictureInPictureOffered({}, video)).toBe(false);
    expect(pictureInPictureOffered({ pictureInPictureEnabled: false }, video)).toBe(false);
    expect(pictureInPictureOffered({ pictureInPictureEnabled: true }, { ...video, disablePictureInPicture: true })).toBe(false);
    expect(pictureInPictureOffered({ pictureInPictureEnabled: true }, {})).toBe(false);
  });

  it("not without a document or a video, as on a server", () => {
    expect([pictureInPictureOffered(null, video), pictureInPictureOffered(undefined, video), pictureInPictureOffered({ pictureInPictureEnabled: true }, null)]).toEqual([false, false, false]);
  });
});

describe("the picture-in-picture button", () => {
  it("asks for picture in picture on the video, and leaves it on the document while the video is in it", () => {
    const { calls, method } = callLog();
    const video = { requestPictureInPicture: method("video.requestPictureInPicture") };
    const page = { pictureInPictureElement: null as Element | null, exitPictureInPicture: method("document.exitPictureInPicture") };
    togglePictureInPicture(page, video);
    page.pictureInPictureElement = video as unknown as Element;
    togglePictureInPicture(page, video);
    expect(calls).toEqual([["video.requestPictureInPicture", video], ["document.exitPictureInPicture", page]]);
  });

  it("asks for it while another video is in picture in picture: the browser swaps them", () => {
    const { calls, method } = callLog();
    const video = { requestPictureInPicture: method("video.requestPictureInPicture") };
    togglePictureInPicture({ pictureInPictureElement: { nodeName: "VIDEO" } as unknown as Element }, video);
    expect(calls).toEqual([["video.requestPictureInPicture", video]]);
  });

  it("throws nothing and leaves no unhandled rejection when the browser refuses, as before the video has loaded", async () => {
    const refused = (): Promise<never> => Promise.reject(new DOMException("Metadata for the video element are not loaded yet.", "InvalidStateError"));
    const thrown = (): never => {
      throw new DOMException("Not allowed.", "NotAllowedError");
    };
    expect(() => togglePictureInPicture({}, { requestPictureInPicture: refused })).not.toThrow();
    expect(() => togglePictureInPicture({}, { requestPictureInPicture: thrown })).not.toThrow();
    const video = {};
    expect(() => togglePictureInPicture({ pictureInPictureElement: video as Element, exitPictureInPicture: refused }, video)).not.toThrow();
    await nextTurn();
  });

  it("does nothing without a document, a video or the calls", () => {
    expect(() => [togglePictureInPicture(null, {}), togglePictureInPicture({}, null), togglePictureInPicture({}, {})]).not.toThrow();
    // In picture in picture, a document without the exit call leaves the video there, and asks for nothing.
    const { calls, method } = callLog();
    const video = { requestPictureInPicture: method("video.requestPictureInPicture") };
    togglePictureInPicture({ pictureInPictureElement: video as unknown as Element }, video);
    expect(calls).toEqual([]);
  });

  it("the bar hears the video go into picture in picture and come out", () => {
    expect(BAR_EVENTS).toEqual(expect.arrayContaining(["enterpictureinpicture", "leavepictureinpicture"]));
  });
});
