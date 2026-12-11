// The lesson player's container in full screen (option B of the owner's approved mock of 11 Dec,
// player-controls.html, P8): the whole player, its frame, goes full screen with our bar and our
// note, and the container lays its parts out by whether it is there. watchFullScreen tells the
// reducer on each change the page reports, through the standard event and WebKit's, which Safari
// before 16.4 alone sends, so Escape and the browser's own exit keep the state right. Jest runs in
// node, with no DOM, so the document is a stand-in whose listeners the test fires.
import { FULL_SCREEN_EVENTS, watchFullScreen } from "@/lib/player/player-effects";
import { playerReducer, initialPlayerState } from "@/lib/player/player-state";
import { dispatched, dispatcher } from "./fixtures/effects-fixtures";

/** A document whose full-screen element the test sets, and whose listeners it fires and counts. */
function fakeDocument() {
  const listening: Array<readonly [type: string, listener: () => void]> = [];
  const doc = {
    fullscreenElement: null as unknown,
    webkitFullscreenElement: null as unknown,
    addEventListener: (type: string, listener: () => void): void => {
      listening.push([type, listener]);
    },
    removeEventListener: (type: string, listener: () => void): void => {
      const at = listening.findIndex(([t, l]) => t === type && l === listener);
      if (at >= 0) listening.splice(at, 1);
    },
  };
  const fire = (type: string): void => listening.filter(([t]) => t === type).forEach(([, listener]) => listener());
  return { doc, asDocument: doc as unknown as Document, listening, fire };
}

const FRAME = Object.freeze({ nodeName: "DIV" });
const ON = { type: "fullScreen", on: true } as const;
const OFF = { type: "fullScreen", on: false } as const;

describe("watchFullScreen", () => {
  it("listens for the standard change and WebKit's", () => {
    expect([...FULL_SCREEN_EVENTS]).toEqual(["fullscreenchange", "webkitfullscreenchange"]);
  });

  it("tells the reducer on each change whether the frame is the element in full screen, and nothing at mount", () => {
    const { doc, asDocument, fire } = fakeDocument();
    const dispatch = dispatcher();
    watchFullScreen({ doc: asDocument, frame: FRAME, dispatch });
    // A frame just mounted is never in full screen, so there is nothing to tell yet.
    expect(dispatch).not.toHaveBeenCalled();
    doc.fullscreenElement = FRAME;
    fire("fullscreenchange");
    // Escape, or the browser's own exit, reads as leaving, as the bar's button does.
    doc.fullscreenElement = null;
    fire("fullscreenchange");
    // Safari before 16.4 names only its own.
    doc.webkitFullscreenElement = FRAME;
    fire("webkitfullscreenchange");
    // Another element in full screen, as the editors' video through the browser's own controls, is not the frame's.
    doc.webkitFullscreenElement = { nodeName: "VIDEO" };
    fire("webkitfullscreenchange");
    expect(dispatched(dispatch)).toStrictEqual([ON, OFF, ON, OFF]);
  });

  it("its cleanup takes exactly its listeners off", () => {
    const { asDocument, listening, fire } = fakeDocument();
    const other = (): void => undefined;
    asDocument.addEventListener("fullscreenchange", other);
    const dispatch = dispatcher();
    const cleanup = watchFullScreen({ doc: asDocument, frame: FRAME, dispatch });
    expect(listening.map(([type]) => type)).toEqual(["fullscreenchange", "fullscreenchange", "webkitfullscreenchange"]);
    cleanup();
    expect(listening).toEqual([["fullscreenchange", other]]);
    fire("fullscreenchange");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("without a frame, the page is never in its full screen", () => {
    const { doc, asDocument, fire } = fakeDocument();
    const dispatch = dispatcher();
    watchFullScreen({ doc: asDocument, frame: null, dispatch });
    doc.fullscreenElement = null;
    fire("fullscreenchange");
    expect(dispatched(dispatch)).toStrictEqual([OFF]);
  });
});

describe("the reducer's full screen", () => {
  it("starts out of full screen, and follows what the page says, changing nothing else", () => {
    const start = initialPlayerState();
    expect(start.fullScreen).toBe(false);
    const inside = playerReducer(start, ON);
    expect(inside).toStrictEqual({ ...start, fullScreen: true });
    expect(playerReducer(inside, OFF)).toStrictEqual(start);
    // The same news twice is the very same state, so React skips the render.
    expect(playerReducer(inside, ON)).toBe(inside);
  });
});
