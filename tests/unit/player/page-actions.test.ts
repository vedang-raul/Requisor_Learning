// What the lesson player does to the page around the video (plan task 4.2.9): full screen, focus,
// reload, poster and sign-in. Jest runs in node, with no DOM, so the helpers get stand-ins for the
// document, the video, an element and the window, which write down what is done to them and on what.
// signInAgain also needs a global window with sessionStorage, since rememberAfterSignIn writes
// there (fact 18), so its test installs one as share-and-workspace.test.ts:6-15 does.
import { peekAfterSignIn } from "@/lib/navigation/after-sign-in";
import { focusQuietly, leaveFullscreen, posterUrl, reloadPage, signInAgain } from "@/lib/player/page-actions";
import type { PlaybackSession } from "@/lib/player/playback-session";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

type Answer = () => unknown;

/** What a stand-in document may carry: the standard full screen names and WebKit's, any of them missing, as in browsers. */
type DocumentParts = {
  readonly fullscreenElement?: Element | null;
  readonly exitFullscreen?: Answer;
  readonly webkitFullscreenElement?: Element | null;
  readonly webkitExitFullscreen?: Answer;
};

/** What a stand-in video may carry: WebKit's names for the element's own full screen and for how it is shown. */
type VideoParts = {
  readonly webkitDisplayingFullscreen?: boolean;
  readonly webkitPresentationMode?: string;
  readonly webkitExitFullscreen?: Answer;
};

const asDocument = (parts: DocumentParts): Document => parts as unknown as Document;
const asVideo = (parts: VideoParts): HTMLMediaElement => parts as unknown as HTMLMediaElement;

/** The element a document reports in full screen: the video, sent there by its own controls. */
const IN_FULL_SCREEN = { nodeName: "VIDEO" } as unknown as Element;

/**
 * Writes down each exit a stand-in is asked for, in order, so a test sees which ran and that no other
 * did, and the object each was called on: in a browser a DOM method called on anything else throws,
 * and quietly would hide that, leaving the page in full screen.
 */
function exitLog(): {
  readonly called: readonly string[];
  readonly receivers: readonly unknown[];
  readonly exit: (name: string, answer?: Answer) => Answer;
} {
  const called: string[] = [];
  const receivers: unknown[] = [];
  const exit = (name: string, answer: Answer = () => undefined): Answer =>
    function (this: unknown) {
      called.push(name);
      receivers.push(this);
      return answer();
    };
  return { called, receivers, exit };
}

/** A browser call that refuses by throwing, with the DOM's own kind of error. */
const refuse = (): never => {
  throw new DOMException("The object is in an invalid state.", "InvalidStateError");
};

// A rejection nobody handles reaches Node once the microtasks run out, and Jest then fails the
// running test with it. Waiting for the next turn of the event loop keeps the test running until then.
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("leaveFullscreen", () => {
  // Browsers that have both names report the same element through each, so one exit is enough.
  it("leaves document full screen", () => {
    const { called, receivers, exit } = exitLog();
    const doc = asDocument({
      fullscreenElement: IN_FULL_SCREEN,
      exitFullscreen: exit("document.exitFullscreen", () => Promise.resolve()),
      webkitFullscreenElement: IN_FULL_SCREEN,
      webkitExitFullscreen: exit("document.webkitExitFullscreen"),
    });
    const video = asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen") });
    leaveFullscreen(doc, video);
    expect(called).toEqual(["document.exitFullscreen"]);
    expect(receivers[0]).toBe(doc);
  });

  // Safari before 16.4 has no standard names, only WebKit's.
  it("leaves Safari's prefixed full screen", () => {
    const { called, receivers, exit } = exitLog();
    const doc = asDocument({ webkitFullscreenElement: IN_FULL_SCREEN, webkitExitFullscreen: exit("document.webkitExitFullscreen") });
    const video = asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen") });
    leaveFullscreen(doc, video);
    expect(called).toEqual(["document.webkitExitFullscreen"]);
    expect(receivers[0]).toBe(doc);
  });

  // iPhone's own video full screen: the document reports none, and only the element can leave it (D7).
  it("leaves an element's own full screen", () => {
    const { called, receivers, exit } = exitLog();
    const doc = asDocument({
      fullscreenElement: null,
      exitFullscreen: exit("document.exitFullscreen", () => Promise.resolve()),
      webkitFullscreenElement: null,
      webkitExitFullscreen: exit("document.webkitExitFullscreen"),
    });
    const video = asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen") });
    leaveFullscreen(doc, video);
    expect(called).toEqual(["video.webkitExitFullscreen"]);
    expect(receivers[0]).toBe(video);
  });

  // WebKit's video flag is also true in picture-in-picture, and the element's exit would close that
  // window. Closing it never shows the note: on a computer the page is still on screen behind it, and
  // on an iPhone the page stays in the background. So it would only take the learner's window away.
  it("leaves picture-in-picture alone", () => {
    const { called, exit } = exitLog();
    const doc = asDocument({ fullscreenElement: null, webkitFullscreenElement: null });
    const video = asVideo({
      webkitDisplayingFullscreen: true,
      webkitPresentationMode: "picture-in-picture",
      webkitExitFullscreen: exit("video.webkitExitFullscreen"),
    });
    leaveFullscreen(doc, video);
    expect(called).toEqual([]);
  });

  it("does nothing outside full screen", () => {
    const { called, exit } = exitLog();
    const doc = asDocument({
      fullscreenElement: null,
      exitFullscreen: exit("document.exitFullscreen", () => Promise.resolve()),
      webkitFullscreenElement: null,
      webkitExitFullscreen: exit("document.webkitExitFullscreen"),
    });
    leaveFullscreen(doc, asVideo({ webkitDisplayingFullscreen: false, webkitExitFullscreen: exit("video.webkitExitFullscreen") }));
    // A video without WebKit's names, as in Firefox, and no video at all, before the player starts.
    leaveFullscreen(doc, asVideo({}));
    leaveFullscreen(doc, null);
    // A browser with no full screen names at all.
    leaveFullscreen(asDocument({}), null);
    expect(called).toEqual([]);
  });

  // The calls that throw come first, so a version that lets a throw through fails before it makes
  // a rejection nobody handles, which Jest would pin on a later test.
  it("never throws when the browser refuses", async () => {
    const { called, exit } = exitLog();
    const pages: readonly (readonly [Document, HTMLMediaElement | null])[] = [
      [asDocument({ fullscreenElement: IN_FULL_SCREEN, exitFullscreen: exit("document.exitFullscreen throws", refuse) }), null],
      [asDocument({ webkitFullscreenElement: IN_FULL_SCREEN, webkitExitFullscreen: exit("document.webkitExitFullscreen throws", refuse) }), null],
      [asDocument({}), asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen throws", refuse) })],
      [
        asDocument({
          fullscreenElement: IN_FULL_SCREEN,
          exitFullscreen: exit("document.exitFullscreen rejects", () => Promise.reject(new TypeError("Document not active"))),
        }),
        null,
      ],
    ];
    for (const [doc, video] of pages) expect(() => leaveFullscreen(doc, video)).not.toThrow();
    expect(called).toEqual([
      "document.exitFullscreen throws",
      "document.webkitExitFullscreen throws",
      "video.webkitExitFullscreen throws",
      "document.exitFullscreen rejects",
    ]);
    await nextTurn();
  });

  // exitFullscreenFor moves focus only after a real exit (D16, task 4.2.13a), so leaveFullscreen
  // says whether it called one. A refused exit still counts: quietly absorbs the refusal, and the
  // standard exit's comes only later, as a rejection. As above, the calls that throw come before the
  // one that rejects.
  it("says whether it called an exit", async () => {
    const { called, exit } = exitLog();
    type Page = readonly [doc: Document, video: HTMLMediaElement | null];
    // The three exits, the video's own again as an iPhone reports it, then each refused by a throw,
    // then the standard exit refused by a rejection.
    const callsAnExit: readonly Page[] = [
      [asDocument({ fullscreenElement: IN_FULL_SCREEN, exitFullscreen: exit("document.exitFullscreen", () => Promise.resolve()) }), null],
      [asDocument({ webkitFullscreenElement: IN_FULL_SCREEN, webkitExitFullscreen: exit("document.webkitExitFullscreen") }), null],
      [asDocument({}), asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen") })],
      // An iPhone in its own video full screen, with webkitPresentationMode too: it reads
      // "fullscreen" there, not picture-in-picture, so the video still leaves it (D7).
      [
        asDocument({}),
        asVideo({
          webkitDisplayingFullscreen: true,
          webkitPresentationMode: "fullscreen",
          webkitExitFullscreen: exit("video.webkitExitFullscreen in its fullscreen mode"),
        }),
      ],
      [asDocument({ fullscreenElement: IN_FULL_SCREEN, exitFullscreen: exit("document.exitFullscreen throws", refuse) }), null],
      [asDocument({ webkitFullscreenElement: IN_FULL_SCREEN, webkitExitFullscreen: exit("document.webkitExitFullscreen throws", refuse) }), null],
      [asDocument({}), asVideo({ webkitDisplayingFullscreen: true, webkitExitFullscreen: exit("video.webkitExitFullscreen throws", refuse) })],
      [
        asDocument({
          fullscreenElement: IN_FULL_SCREEN,
          exitFullscreen: exit("document.exitFullscreen rejects", () => Promise.reject(new TypeError("Document not active"))),
        }),
        null,
      ],
    ];
    // A page outside full screen, whose exits would write themselves down if called.
    const inPage = asDocument({
      fullscreenElement: null,
      exitFullscreen: exit("document.exitFullscreen in the page", () => Promise.resolve()),
      webkitFullscreenElement: null,
      webkitExitFullscreen: exit("document.webkitExitFullscreen in the page"),
    });
    const callsNone: readonly Page[] = [
      [inPage, asVideo({ webkitDisplayingFullscreen: false, webkitExitFullscreen: exit("video.webkitExitFullscreen in the page") })],
      // No video, before the player starts; a video without WebKit's names, as in Firefox; and a
      // browser with no full screen names at all.
      [inPage, null],
      [inPage, asVideo({})],
      [asDocument({}), null],
      [
        inPage,
        asVideo({
          webkitDisplayingFullscreen: true,
          webkitPresentationMode: "picture-in-picture",
          webkitExitFullscreen: exit("video.webkitExitFullscreen in picture-in-picture"),
        }),
      ],
    ];
    expect(callsAnExit.map(([doc, video]) => leaveFullscreen(doc, video))).toStrictEqual(callsAnExit.map(() => true));
    expect(callsNone.map(([doc, video]) => leaveFullscreen(doc, video))).toStrictEqual(callsNone.map(() => false));
    // True exactly when it called an exit: one for each page in full screen, and none for the others.
    expect(called).toEqual([
      "document.exitFullscreen",
      "document.webkitExitFullscreen",
      "video.webkitExitFullscreen",
      "video.webkitExitFullscreen in its fullscreen mode",
      "document.exitFullscreen throws",
      "document.webkitExitFullscreen throws",
      "video.webkitExitFullscreen throws",
      "document.exitFullscreen rejects",
    ]);
    await nextTurn();
  });
});

describe("focusQuietly", () => {
  it("focuses with preventScroll, never throws, and does nothing without an element", () => {
    const focus = jest.fn();
    const element = { focus };
    focusQuietly(element);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    // Called on the element: a browser's focus throws on anything else, and quietly would hide that.
    expect(focus.mock.contexts[0]).toBe(element);
    const refusing = jest.fn(refuse);
    expect(() => focusQuietly({ focus: refusing })).not.toThrow();
    expect(refusing).toHaveBeenCalledTimes(1);
    expect(() => focusQuietly(null)).not.toThrow();
    expect(() => focusQuietly(undefined)).not.toThrow();
  });
});

describe("reloadPage", () => {
  it("reloads the page", () => {
    const reload = jest.fn();
    const location = { reload };
    reloadPage({ location });
    expect(reload).toHaveBeenCalledTimes(1);
    // Called on the location: a browser's reload throws on anything else.
    expect(reload.mock.contexts[0]).toBe(location);
  });
});

describe("posterUrl", () => {
  /** A session as readPlaybackSession lets it through: the poster route's path, and 16 hex characters for the version and the edit. */
  const SESSION: PlaybackSession = {
    src: PLAYLIST_SRC,
    poster: "/api/media/lessons/intro-course-lesson-1/poster/",
    captions: [],
    expiresAt: "2026-11-20T12:10:00.000Z",
    version: "0123456789abcdef",
    edit: "a1b2c3d4e5f60718",
  };

  // The poster follows the render, not the version (task 4.R-F): each render picks its own poster
  // (reconcile.ts), and a tutor's edit keeps the version and changes only the edit (playback-links.ts).
  it("?v= is the session's edit", () => {
    expect(posterUrl(SESSION)).toBe("/api/media/lessons/intro-course-lesson-1/poster/?v=a1b2c3d4e5f60718");
    // The version takes no part: a session that differs only there gives the very same URL.
    const otherVersion: PlaybackSession = { ...SESSION, version: "fedcba9876543210" };
    expect(posterUrl(otherVersion)).toBe(posterUrl(SESSION));
  });

  // A new render changes the attribute, so the browser fetches its poster instead of keeping the old one (D14).
  it("the same version with another edit gives another URL", () => {
    expect(posterUrl({ ...SESSION, edit: "8171605f4e3d2c1b" })).toBe("/api/media/lessons/intro-course-lesson-1/poster/?v=8171605f4e3d2c1b");
  });

  it("gives no poster without one", () => {
    expect(posterUrl({ ...SESSION, poster: null })).toBeUndefined();
  });
});

describe("signInAgain", () => {
  type StandInWindow = {
    readonly sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    readonly location: Pick<Location, "pathname" | "search" | "assign">;
  };

  /** Runs with the stand-in as the global window, as share-and-workspace.test.ts:6-15 does, then puts back what was there. */
  function withWindow(win: StandInWindow, run: () => void): void {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    try {
      run();
    } finally {
      if (original) Object.defineProperty(globalThis, "window", original);
      else delete (globalThis as { window?: unknown }).window;
    }
  }

  it("remembers the lesson and opens the sign-in page with a full load", () => {
    const saved = new Map<string, string>();
    // The global window's location is on another page, with its own assign, so a helper that used
    // the global window instead of the one it is given would remember or leave the wrong page.
    const assignElsewhere = jest.fn();
    const globalWindow: StandInWindow = {
      sessionStorage: {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => {
          saved.set(key, value);
        },
        removeItem: (key) => {
          saved.delete(key);
        },
      },
      location: { pathname: "/app/dashboard/", search: "", assign: assignElsewhere },
    };
    const assign = jest.fn();
    const win = { location: { pathname: "/app/learn/", search: "?course=a&lesson=b", assign } };
    withWindow(globalWindow, () => {
      signInAgain(win);
      expect(peekAfterSignIn()).toBe("/app/learn/?course=a&lesson=b");
    });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/login/");
    // Called on the location: a browser's assign throws on anything else.
    expect(assign.mock.contexts[0]).toBe(win.location);
    expect(assignElsewhere).not.toHaveBeenCalled();
  });
});
