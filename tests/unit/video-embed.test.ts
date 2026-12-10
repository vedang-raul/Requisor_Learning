// VideoEmbed's no-video placeholder (plan task 4.2.1; decision 24): learners and tutors see the same plain
// words, "Video coming soon" and "This lesson doesn't have a video yet.", and nothing else, so no advice
// on adding a video comes back in other words. renderToStaticMarkup writes ' as &#x27;. The real
// next/dynamic, lucide-react, LessonMarkdown and VideoNote all load in node. Four things have
// stand-ins: useState, so the YouTube cover's error look can render (task 4.2.10a); UploadedVideo,
// which plays a lesson's ready uploaded video in VideoEmbed's place (task 4.2.15) and has tests of
// its own (player/uploaded-video.test.ts); and useLessonReread and focusQuietly, so a test can set
// what the page knows of re-reads and see where Dismiss moves focus (task 4.2.16; the hook has
// player/use-lesson-reread.test.ts). While some tests call VideoEmbed as a plain function, as React
// renders one instance again and again, its useRef, useState and useEffect go to stand-ins as well.
// React keeps key off props, so the keys in video-embed.tsx are read from its source (task 4.2.16a).
import * as React from "react";
import {
  createElement, isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode,
} from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { useLessonReread, type LessonRereadHook } from "@/components/lesson/uploaded-video/use-lesson-reread";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { VideoEmbed } from "@/components/lesson/video-embed";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import type { RereadNote } from "@/lib/player/lesson-reread";
import { focusQuietly } from "@/lib/player/page-actions";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

// The YouTube cover's status starts at "loading" and leaves it only in an effect, which a server
// render never runs. This stand-in starts that state at mockPlayerStatus instead; every other state,
// and this one while mockPlayerStatus stays "loading", starts as React's own would.
let mockPlayerStatus = "loading";

/** A hook VideoEmbed asks for, by kind; useLessonReread is the stand-in below (task 4.2.16). */
type HookKind = "useRef" | "useState" | "useEffect" | "useLessonReread";
// What React keeps for one VideoEmbed between renders, set only while a test calls the component
// as a plain function: each ref and state by its place in the hook order, as React keeps them,
// and this render's hooks by kind and its effects and their deps, in order. While it is unset,
// every hook is React's own, useState with the stand-in start above.
type Kept = {
  readonly cells: { current: unknown }[];
  asked: HookKind[];
  effects: EffectCallback[];
  deps: (DependencyList | undefined)[];
};
let mockKept: Kept | undefined;

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  /** The cell kept at this hook's place in the order, made from initial on the first render, as React makes it. */
  const cellFor = (kept: Kept, kind: HookKind, initial: unknown): { current: unknown } =>
    (kept.cells[kept.asked.push(kind) - 1] ??= { current: initial });
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (mockKept === undefined) return actual.useState(initial === "loading" ? mockPlayerStatus : initial);
      const cell = cellFor(mockKept, "useState", initial);
      return [cell.current, (next: unknown) => { cell.current = next; }];
    },
    useRef: (initial: unknown) => (mockKept === undefined ? actual.useRef(initial) : cellFor(mockKept, "useRef", initial)),
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
      if (mockKept === undefined) return actual.useEffect(effect, deps);
      mockKept.asked.push("useEffect");
      mockKept.effects.push(effect);
      mockKept.deps.push(deps);
    },
  };
});

// UploadedVideo's stand-in (task 4.2.15). It shows what it is handed as data attributes, so the markup
// says which branch rendered, and Jest writes down each call, so a test can tell the lesson's own
// media object from a copy. None of the tests before "VideoEmbed with an uploaded video" reaches it.
type UploadedProps = ComponentProps<typeof UploadedVideo>;
jest.mock("@/components/lesson/uploaded-video/uploaded-video", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    UploadedVideo: jest.fn((props: UploadedProps) => actual.createElement("div", {
      "data-uploaded-video": props.lessonId,
      "data-title": props.title,
      "data-media": JSON.stringify(props.media),
      "data-on-ended": typeof props.onEnded,
    })),
  };
});

// useLessonReread's stand-in (task 4.2.16). It hands back what a test sets in mockRereadNote, at
// first nothing to say, as the hook starts, with markReread and dismiss watched and the same on
// every render, as the hook's own are while the lesson stays. While mockKept is set it writes
// itself into the hook log, so a call placed after a branch's return changes the hooks a render
// asks for. Jest writes down the lesson id each call is handed, and a test can answer a call with
// a lesson's own two functions (task 4.2.16a).
const START: RereadNote = { reread: false, dismissed: false };
let mockRereadNote: RereadNote = START;
const mockMarkReread = jest.fn();
const mockDismiss = jest.fn();
jest.mock("@/components/lesson/uploaded-video/use-lesson-reread", () => ({
  useLessonReread: jest.fn((): LessonRereadHook => {
    mockKept?.asked.push("useLessonReread");
    return { ...mockRereadNote, markReread: mockMarkReread, dismiss: mockDismiss };
  }),
}));

// focusQuietly watched and inert, so a test sees where Dismiss moves focus (D16); the other page actions stay real.
jest.mock("@/lib/player/page-actions", () => ({
  ...jest.requireActual<typeof import("@/lib/player/page-actions")>("@/lib/player/page-actions"),
  focusQuietly: jest.fn(),
}));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const render = (youtubeId: string): string =>
  renderToStaticMarkup(createElement(VideoEmbed, { youtubeId, title: "Week 1: Welcome" }));

// Every word a viewer can read: tags dropped, the gaps between them collapsed to one space. The lucide
// icon is paths only, so it adds no words.
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const PLACEHOLDER_WORDS = "Video coming soon This lesson doesn&#x27;t have a video yet.";

describe("VideoEmbed without a video", () => {
  it("shows the plain words for the placeholder id", () => {
    expect(visibleText(render("REPLACE_ME"))).toBe(PLACEHOLDER_WORDS);
  });

  it("shows the same words for a value that is not a YouTube id", () => {
    // Not "not-a-video": any 11 characters from the id alphabet pass as a YouTube id (src/lib/utils.ts),
    // so that value would take the YouTube branch. The spaces keep this one from looking like an id.
    expect(visibleText(render("not a video"))).toBe(PLACEHOLDER_WORDS);
  });

  it("no longer tells anyone to paste a YouTube URL", () => {
    expect(render("REPLACE_ME")).not.toContain("paste a YouTube URL");
  });

  it("leaves a real YouTube id on the YouTube branch", () => {
    const html = render("dQw4w9WgXcQ");
    expect(html).toContain("Loading video…");
    expect(html).toContain("on YouTube");
    expect(html).not.toContain("Video coming soon");
  });
});

const GREY = /\btext-zinc-\d+\b/g;

/** The YouTube branch, its cover's status starting at the given look. */
function renderYouTube(status: "loading" | "error"): string {
  mockPlayerStatus = status;
  try {
    return render("dQw4w9WgXcQ");
  } finally {
    mockPlayerStatus = "loading";
  }
}

/** The cover over the YouTube frame and the markup around it. It holds no div, so the first </div> after it closes it. */
function coverOf(html: string): { readonly classes: readonly string[]; readonly inner: string; readonly around: string } {
  const found = /<div class="([^"]*\binset-0\b[^"]*)">([\s\S]*?)<\/div>/.exec(html);
  expect(found).not.toBeNull();
  const [whole, classes, inner] = found as RegExpExecArray;
  return { classes: classes.split(" "), inner, around: html.replace(whole, "") };
}

describe("VideoEmbed's YouTube cover", () => {
  // Task 4.2.10a. This placeholder is the zinc-950 cover over the YouTube frame while it loads or
  // fails, not the "Video coming soon" box, which sits on the light card. The high-contrast
  // preference darkens muted greys for white pages; inside the marker they stay light
  // (high-contrast-dark-surfaces.test.ts checks the rule). The error look holds the grey line, and
  // the cover's own text-white keeps the other words off the preference's black body colour.
  it("video-embed's placeholder carries the dark-surface marker", () => {
    const looks = (["loading", "error"] as const).map((status) => {
      const cover = coverOf(renderYouTube(status));
      return {
        status,
        marked: cover.classes.includes("on-dark"),
        white: cover.classes.includes("text-white"),
        greysInside: cover.inner.match(GREY) ?? [],
        // A grey on the cover itself or around it is out of the marker's reach.
        greysElsewhere: [...(cover.classes.join(" ").match(GREY) ?? []), ...(cover.around.match(GREY) ?? [])],
      };
    });
    expect(looks).toEqual([
      { status: "loading", marked: true, white: true, greysInside: [], greysElsewhere: [] },
      { status: "error", marked: true, white: true, greysInside: ["text-zinc-400"], greysElsewhere: [] },
    ]);
  });

  it("the no-video box on the light card carries no dark-surface marker", () => {
    expect(render("REPLACE_ME")).not.toContain("on-dark");
  });
});

// What a course read sends for a lesson whose uploaded video is live and ready, frozen as
// lessonMediaOf makes it (lesson-video-mask.ts), so a write to it would throw.
const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const LESSON_ID = "lesson-7";
// Another lesson, for a VideoEmbed kept across a lesson switch (task 4.2.16a).
const OTHER_LESSON_ID = "lesson-8";
const TITLE = "Week 1: Welcome";
const YOUTUBE_ID = "dQw4w9WgXcQ";
// VideoEmbed's wrapper, and its note region with nothing to say: the real VideoNote without a message (task 4.2.16).
const WRAPPER_OPEN = '<div tabindex="-1">';
const EMPTY_REGION = '<div><p role="status"></p></div>';
// The stand-in's markup for what the first test below hands it, in the wrapper after the empty region.
const UPLOADED_HTML = `${WRAPPER_OPEN}${EMPTY_REGION}<div data-uploaded-video="${LESSON_ID}" data-title="${TITLE}"`
  + ' data-media="{&quot;status&quot;:&quot;ready&quot;,&quot;hasCaptions&quot;:false}" data-on-ended="function"></div></div>';

type EmbedProps = ComponentProps<typeof VideoEmbed>;

/** VideoEmbed for a lesson with the title above and whatever else the test gives. */
const renderLesson = (lesson: Partial<EmbedProps> & Pick<EmbedProps, "youtubeId">): string =>
  renderToStaticMarkup(createElement(VideoEmbed, { title: TITLE, ...lesson }));

describe("VideoEmbed with an uploaded video", () => {
  const uploaded = jest.mocked(UploadedVideo);
  /** The props each render handed the stand-in, in order. */
  const handed = (): readonly UploadedProps[] => uploaded.mock.calls.map(([props]) => props);

  beforeEach(() => {
    uploaded.mockClear();
  });

  it("plays an uploaded video when the lesson has one", () => {
    const onEnded = (): void => undefined;
    // A masked lesson: its youtubeId is the placeholder, and media says its video is ready (fact 3).
    const html = renderLesson({ youtubeId: PLACEHOLDER_VIDEO, lessonId: LESSON_ID, media: MEDIA, onEnded });
    // The stand-in in VideoEmbed's wrapper, after its empty note region (task 4.2.16), and nothing
    // else: no placeholder words, no YouTube frame or link bar.
    expect(html).toBe(UPLOADED_HTML);
    // These five and nothing more: VideoEmbed hands over the lesson and the hook's markReread, and
    // never holds a session, its src or hls.js data (security review F2c part 2, note 6).
    expect(handed()).toStrictEqual([{ lessonId: LESSON_ID, title: TITLE, media: MEDIA, onEnded, onRefused: mockMarkReread }]);
    // The catalog's own object, not a copy: a new one on each render would reach UploadedVideo as a
    // changed video every time (security review F2b, follow-up for 4.2.15).
    expect(handed()[0].media).toBe(MEDIA);
  });

  // Plan task 4.4: an uploaded video isn't on YouTube, so it shows no "Open on YouTube" bar. That
  // holds because the uploaded branch returns before the YouTube branch and its bar. The test above
  // gives the placeholder id, so it would still pass with the uploaded branch below the YouTube one;
  // a real id beside the media would then reach the YouTube branch.
  it("shows no Open on YouTube bar for an uploaded video, even beside a real YouTube id", () => {
    const onEnded = (): void => undefined;
    expect(renderLesson({ youtubeId: YOUTUBE_ID, lessonId: LESSON_ID, media: MEDIA, onEnded })).toBe(UPLOADED_HTML);
  });

  it("a code or reading lesson ignores media", () => {
    // Each has the placeholder id, as a masked lesson does, so only the branches' order keeps the
    // uploaded player away; and each its branch's own mark, so they can't all be the placeholder.
    const lessons: readonly (readonly [lesson: Partial<EmbedProps>, mark: string])[] = [
      [{ format: "code-tutorial", body: "Loops in **Python**" }, "animate-pulse"],
      [{ format: "reading", body: "Read **this** first" }, "<strong"],
      [{ format: "reading", bodyFileUrl: "/api/resources/r1" }, '<iframe src="/api/resources/r1"'],
      [{ format: "reading", resourceUrl: "https://example.com/article" }, "This lesson is a reading, not a video"],
    ];
    const looks = lessons.map(([lesson, mark]) => {
      const plain = renderLesson({ youtubeId: PLACEHOLDER_VIDEO, ...lesson });
      const withMedia = renderLesson({ youtubeId: PLACEHOLDER_VIDEO, ...lesson, lessonId: LESSON_ID, media: MEDIA });
      return { mark, marked: plain.includes(mark), unchanged: withMedia === plain };
    });
    expect(looks).toEqual(lessons.map(([, mark]) => ({ mark, marked: true, unchanged: true })));
    expect(uploaded).not.toHaveBeenCalled();
  });

  it("media without a lesson id falls back to the placeholder", () => {
    // Playback sessions are asked for under the lesson's id, so without one there is nothing to play.
    const looks = [undefined, ""].map((lessonId) =>
      visibleText(renderLesson({ youtubeId: PLACEHOLDER_VIDEO, lessonId, media: MEDIA })));
    expect(looks).toEqual([PLACEHOLDER_WORDS, PLACEHOLDER_WORDS]);
    expect(uploaded).not.toHaveBeenCalled();
  });

  it("a real YouTube id without media keeps the YouTube branch", () => {
    // With the lesson's id, which the learn page passes for every lesson: only media opens the uploaded branch.
    const html = renderLesson({ youtubeId: YOUTUBE_ID, lessonId: LESSON_ID, onEnded: () => undefined });
    expect(html).toBe(render(YOUTUBE_ID));
    expect(html).toContain(`youtube.com/watch?v=${YOUTUBE_ID}`);
    expect(uploaded).not.toHaveBeenCalled();
  });

  // Course reads send media only once its video is ready, so the type knows no other status. Media
  // that says anything else, as a later status might, must leave the lesson as it was.
  it("media that isn't ready changes nothing", () => {
    const notReady = { status: "processing", hasCaptions: false } as unknown as LessonMedia;
    const unchanged = [YOUTUBE_ID, PLACEHOLDER_VIDEO].map((youtubeId) =>
      renderLesson({ youtubeId, lessonId: LESSON_ID, media: notReady }) === render(youtubeId));
    expect(unchanged).toEqual([true, true]);
    expect(uploaded).not.toHaveBeenCalled();
  });
});

/** What one render gave: the element VideoEmbed returned, the hooks it asked for, by kind, and its effects' deps. */
type Render = { readonly element: ReactElement; readonly asked: readonly HookKind[]; readonly deps: readonly (DependencyList | undefined)[] };

/** Renders the same VideoEmbed again, as React does: its hooks go to kept's stand-ins. */
function renderAgain(kept: Kept, props: EmbedProps): Render {
  kept.asked = [];
  kept.effects = [];
  kept.deps = [];
  mockKept = kept;
  try {
    return { element: VideoEmbed(props), asked: kept.asked, deps: kept.deps };
  } finally {
    mockKept = undefined;
  }
}

type AnyProps = { readonly [prop: string]: unknown; readonly children?: ReactNode };
type AnyElement = ReactElement<AnyProps>;

/** An element's own children that are elements, in order. */
function childrenOf(element: ReactElement): readonly AnyElement[] {
  const children: ReactNode = (element.props as AnyProps).children;
  return (Array.isArray(children) ? children : [children]).filter((child): child is AnyElement => isValidElement(child));
}

/** What VideoEmbed's wrapper holds after its note region: the lesson's own element (task 4.2.16). */
function contentOf(element: ReactElement): AnyElement {
  expect([element.type, (element.props as AnyProps).tabIndex]).toEqual(["div", -1]);
  const children = childrenOf(element);
  expect(children.map(({ type }) => type)).toEqual([VideoNote, expect.anything()]);
  return children[1];
}

describe("VideoEmbed across renders", () => {
  // The learn page keys VideoEmbed by the lesson (task 4.2.15), so one instance stays while catalog
  // reloads bring the lesson's media or take it away: an upload turns ready, or the tutor removes the
  // video (D12). React keeps hooks by their order, so a render that asks for more or fewer of them
  // than the one before throws, or drops an effect's cleanup. Each lesson here is masked, as a ready
  // one is, so the YouTube effect finds no id and touches no window when commit runs it.
  const MASKED: EmbedProps = { youtubeId: PLACEHOLDER_VIDEO, title: TITLE, lessonId: LESSON_ID };
  /** A new VideoEmbed on the page, with nothing kept yet. */
  const fresh = (): Kept => ({ cells: [], asked: [], effects: [], deps: [] });
  /** Runs the last render's effects, as React runs them once it commits; after a first render, that is all of them. */
  const commit = (kept: Kept): void => kept.effects.forEach((effect) => { effect(); });

  it("the same VideoEmbed switches between the uploaded player and the placeholder with the same hooks", () => {
    const kept = fresh();
    const [uploaded, placeholder, uploadedAgain] = [MEDIA, undefined, MEDIA]
      .map((media) => renderAgain(kept, { ...MASKED, media }));
    expect([placeholder.asked, uploadedAgain.asked]).toEqual([uploaded.asked, uploaded.asked]);
    // Not the same by being none: the effects are asked for on every branch, even where they do nothing.
    expect(uploaded.asked).toContain("useEffect");
    expect([uploaded.element, uploadedAgain.element].map((element) => contentOf(element).type)).toEqual([UploadedVideo, UploadedVideo]);
    expect(visibleText(renderToStaticMarkup(placeholder.element))).toBe(PLACEHOLDER_WORDS);
  });

  it("each render hands UploadedVideo the newest onEnded", () => {
    const kept = fresh();
    const first = (): void => undefined;
    const second = (): void => undefined;
    const before = renderAgain(kept, { ...MASKED, media: MEDIA, onEnded: first });
    // React runs the first render's effects once it commits it, so VideoEmbed's ref now holds first.
    commit(kept);
    const after = renderAgain(kept, { ...MASKED, media: MEDIA, onEnded: second });
    // The ref catches up only in this render's effect, so the prop has to come straight through: a
    // callback one render old would see the page's state before "Mark as Complete" and undo it.
    expect(contentOf(before.element).props.onEnded).toBe(first);
    expect(contentOf(after.element).props.onEnded).toBe(second);
  });

  // Security review F2c part 3a, note 1 (task 4.2.16a). A mount without the learn page's key keeps
  // one VideoEmbed across lessons, and UploadedVideo keeps its session and video across a new
  // lessonId until its next request: kept, it would play one lesson's video under the next one's
  // title and complete the next lesson at its end. Its own key, the lesson's id, remounts it for
  // each lesson, and a catalog reload never changes that id. The wrapper has no key of its own.
  it("a new lesson id gives the uploaded player a new key", () => {
    const kept = fresh();
    const lessons = [LESSON_ID, OTHER_LESSON_ID, LESSON_ID];
    const keys = lessons.map((lessonId) => {
      const { element } = renderAgain(kept, { ...MASKED, lessonId, media: MEDIA });
      const player = contentOf(element);
      return [element.key, player.type, player.key];
    });
    expect(keys).toEqual(lessons.map((lessonId) => [null, UploadedVideo, lessonId]));
  });
});

describe("VideoEmbed after a refused session", () => {
  // Task 4.2.16 (mock P7; D7, D12 and D16). UploadedVideo calls markReread, its onRefused, once for
  // each refused session, as the lesson is read again; a catalog reload then brings what the lesson
  // is now. Each test sets what the hook knows.
  const REREAD: RereadNote = { reread: true, dismissed: false };
  const DISMISSED: RereadNote = { reread: true, dismissed: true };
  const UPLOADED: Pick<EmbedProps, "youtubeId" | "lessonId" | "media"> = { youtubeId: PLACEHOLDER_VIDEO, lessonId: LESSON_ID, media: MEDIA };
  // A lesson for each of the other branches: the placeholder, YouTube, the three readings and code.
  const PLACEHOLDER: Partial<EmbedProps> = { youtubeId: PLACEHOLDER_VIDEO };
  const YOUTUBE: Partial<EmbedProps> = { youtubeId: YOUTUBE_ID };
  const READING_AND_CODE: readonly Partial<EmbedProps>[] = [
    { format: "reading", body: "Read **this** first" },
    { format: "reading", bodyFileUrl: "/api/resources/r1" },
    { format: "reading", resourceUrl: "https://example.com/article" },
    { format: "code-tutorial", body: "Loops in **Python**" },
  ];
  const OTHER_BRANCHES: readonly Partial<EmbedProps>[] = [PLACEHOLDER, YOUTUBE, ...READING_AND_CODE];
  // The note above a lesson that changed, as the real VideoNote shows it, with its spacing under it.
  const NOTE_HTML = renderToStaticMarkup(
    createElement(VideoNote, { message: PLAYER_WORDS.lessonUpdated, onDismiss: () => undefined, className: "mb-3" }));
  const uploaded = jest.mocked(UploadedVideo);
  const focused = jest.mocked(focusQuietly);

  type NoteProps = ComponentProps<typeof VideoNote>;

  /** Runs act while the hook knows note, then puts its start back. */
  function knowing<T>(note: RereadNote, act: () => T): T {
    mockRereadNote = note;
    try {
      return act();
    } finally {
      mockRereadNote = START;
    }
  }

  /** VideoEmbed for the lesson, with its id, as the learn page renders every lesson; masked unless the lesson says otherwise. */
  const renderOf = (lesson: Partial<EmbedProps>, note: RereadNote = START): string =>
    knowing(note, () => renderLesson({ youtubeId: PLACEHOLDER_VIDEO, lessonId: LESSON_ID, ...lesson }));

  /** A new VideoEmbed on the page, with nothing kept yet. */
  const fresh = (): Kept => ({ cells: [], asked: [], effects: [], deps: [] });

  /** An element's type and key, and its children's: React remounts what changes in any of them. */
  const shapeOf = (element: ReactElement): unknown =>
    [element.type, element.key, childrenOf(element).map((child) => [child.type, child.key])];

  /** The ref React keeps beside an element's props: the markup leaves it out. */
  const refOf = (element: ReactElement): { current: unknown } => (element as unknown as { readonly ref: { current: unknown } }).ref;

  /** Whether React skips an effect: every dep the same as the last render's by Object.is; with no list it never skips. */
  const sameDeps = (before: DependencyList | undefined, after: DependencyList | undefined): boolean =>
    before !== undefined && after !== undefined && before.length === after.length
    && before.every((dep, index) => Object.is(dep, after[index]));

  /** The props VideoEmbed hands its note, the wrapper's first child. */
  function noteOf(element: ReactElement): NoteProps {
    const [note] = childrenOf(element);
    expect(note.type).toBe(VideoNote);
    return note.props as unknown as NoteProps;
  }

  beforeEach(() => {
    [uploaded, focused, mockMarkReread, mockDismiss].forEach((mock) => mock.mockClear());
  });

  // UploadedVideo is still on the page when a re-read changes what the hook knows: the catalog
  // reload comes after. React remounts an element when a type, a key or a place above it changes,
  // and a remounted UploadedVideo asks for a session again (security review F2c part 2, note 1).
  // The markup shows the elements above the stub and their places; the elements show the keys,
  // which the markup leaves out. A note dismissed above another branch before changes nothing.
  // UploadedVideo's own key is the lesson's id, which a re-read leaves as it is (task 4.2.16a).
  it("keeps one wrapper around the uploaded player, so a re-read doesn't remount it", () => {
    const notes: readonly RereadNote[] = [START, REREAD, DISMISSED];
    const above = notes.map((note) => {
      const html = renderOf(UPLOADED, note);
      return html.slice(0, html.indexOf("<div data-uploaded-video"));
    });
    expect(above).toEqual(notes.map(() => `${WRAPPER_OPEN}${EMPTY_REGION}`));
    const kept = fresh();
    const shapes = notes.map((note) => knowing(note, () => shapeOf(renderAgain(kept, { title: TITLE, ...UPLOADED }).element)));
    expect(shapes).toEqual(notes.map(() => ["div", null, [[VideoNote, null], [UploadedVideo, LESSON_ID]]]));
  });

  // A re-read keeps the VideoEmbed the page keyed by the lesson, and the catalog reload can turn the
  // uploaded lesson into a YouTube, reading or code one. React keeps hooks by their order, so a
  // render asking for fewer or more than the one before throws (#300, #310), and nothing above
  // VideoEmbed catches it: the page would fail just where the note should show. So one instance
  // goes through every branch, Dismiss among them: every render asks for the same hooks, the
  // re-read hook exactly once, and gets the same wrapper ref. The stand-in answers every call
  // alike, so only the count shows a second call, whose state the note would read while the
  // refusal marks the first. No commit runs, so the YouTube effect touches no window.
  it("the same VideoEmbed asks for the same hooks through every lesson a re-read can bring", () => {
    const steps: readonly (readonly [lesson: Partial<EmbedProps>, note: RereadNote])[] = [
      [UPLOADED, START],
      [UPLOADED, REREAD],
      [YOUTUBE, REREAD],
      [YOUTUBE, DISMISSED],
      ...READING_AND_CODE.map((lesson) => [lesson, REREAD] as const),
      [PLACEHOLDER, REREAD],
      [UPLOADED, DISMISSED],
    ];
    const kept = fresh();
    const renders = steps.map(([lesson, note]) =>
      knowing(note, () => renderAgain(kept, { title: TITLE, lessonId: LESSON_ID, youtubeId: PLACEHOLDER_VIDEO, ...lesson })));
    const [first] = renders;
    expect(renders.map(({ asked }) => asked)).toEqual(renders.map(() => first.asked));
    expect(first.asked.filter((kind) => kind === "useLessonReread")).toHaveLength(1);
    expect(renders.map(({ element }) => refOf(element) === refOf(first.element))).toEqual(renders.map(() => true));
  });

  // Mock P7 a: the uploaded video was taken off, and the re-read brought a YouTube video.
  it("shows the note above a YouTube video after a re-read", () => {
    expect(renderOf(YOUTUBE, REREAD)).toBe(`${WRAPPER_OPEN}${NOTE_HTML}${renderOf(YOUTUBE)}</div>`);
  });

  // Mock P7 b: a reading, and code too; every reading branch: the markdown, the attached file and the card.
  it("shows the note above reading and code lessons after a re-read", () => {
    expect(READING_AND_CODE.map((lesson) => renderOf(lesson, REREAD)))
      .toEqual(READING_AND_CODE.map((lesson) => `${WRAPPER_OPEN}${NOTE_HTML}${renderOf(lesson)}</div>`));
  });

  // The re-read found no video at all: the placeholder's own words say so, and nothing goes above
  // them. The wrapper stays, its region empty.
  it("no note over the placeholder", () => {
    const html = renderOf(PLACEHOLDER, REREAD);
    expect(html).toBe(`${WRAPPER_OPEN}${EMPTY_REGION}${renderOf(PLACEHOLDER)}</div>`);
    expect(visibleText(html)).toBe(PLACEHOLDER_WORDS);
  });

  // markReread itself, not a function made around it, so onRefused is the hook's one function on every render.
  it("passes markReread as onRefused", () => {
    renderOf(UPLOADED);
    expect(uploaded).toHaveBeenCalledTimes(1);
    expect(uploaded.mock.calls[0][0].onRefused).toBe(mockMarkReread);
  });

  // Task 4.2.16a (4.2.16's review S2): the hook keeps the note's state by lesson, so VideoEmbed asks
  // it about its own lesson on every render, whatever the branch; without a lesson id, about none.
  // Every branch, each lesson with an id of its own, so an id chosen by format, body or branch shows:
  // a reading asked about no lesson would never show the note a re-read brought (P7 b). Since task
  // 4.R-F each call also says whether the uploaded player shows: only lesson-0, the one with media.
  it("VideoEmbed asks useLessonReread about its own lesson id", () => {
    const hook = jest.mocked(useLessonReread);
    hook.mockClear();
    const lessons = [UPLOADED, ...OTHER_BRANCHES].map((lesson, index) => ({ ...lesson, lessonId: `lesson-${index}` }));
    [...lessons, { ...YOUTUBE, lessonId: undefined }].forEach((lesson) => renderOf(lesson));
    expect(hook.mock.calls).toStrictEqual([
      ...lessons.map(({ lessonId }, index) => [lessonId, index === 0]),
      [undefined, false],
    ]);
  });

  // The hook makes markReread and dismiss for the lesson it is asked about (task 4.2.16a), and the
  // stand-in above hands back the same two for every lesson. So here each lesson gets its own, and
  // one VideoEmbed, kept as a mount without the page's key keeps it, goes from lesson to lesson: each
  // render must hand on its own render's functions. Kept in a ref, as VideoEmbed keeps onEnded, the
  // first lesson's would record every later lesson's refusal and Dismiss against the first.
  it("each render hands on the functions the hook made for its own lesson", () => {
    const hook = jest.mocked(useLessonReread);
    const made = new Map<string, Pick<LessonRereadHook, "markReread" | "dismiss">>();
    /** A lesson's own two functions, made when first asked for, named so a failure says whose. */
    const own = (lessonId: string): Pick<LessonRereadHook, "markReread" | "dismiss"> => {
      const functions = made.get(lessonId)
        ?? { markReread: jest.fn().mockName(`markReread of ${lessonId}`), dismiss: jest.fn().mockName(`dismiss of ${lessonId}`) };
      made.set(lessonId, functions);
      return functions;
    };
    /** Whose function VideoEmbed handed on: the name own gave it; any other function is none of the hook's. */
    const whose = (handed: unknown): string => (jest.isMockFunction(handed) ? handed.getMockName() : "none of the hook's");
    const kept = fresh();
    /** One render of the kept VideoEmbed, the hook answering with the functions of the lesson it is asked about. */
    const renderFor = (lesson: Partial<EmbedProps>, note: RereadNote): ReactElement => {
      hook.mockImplementationOnce((lessonId) => ({ ...note, ...own(lessonId ?? "") }));
      return renderAgain(kept, { title: TITLE, youtubeId: PLACEHOLDER_VIDEO, ...lesson }).element;
    };
    const lessons = [LESSON_ID, OTHER_LESSON_ID];
    const refused = lessons.map((lessonId) => contentOf(renderFor({ ...UPLOADED, lessonId }, START)).props.onRefused);
    expect(refused.map(whose)).toEqual(lessons.map((lessonId) => `markReread of ${lessonId}`));
    lessons.forEach((lessonId) => { noteOf(renderFor({ ...YOUTUBE, lessonId }, REREAD)).onDismiss(); });
    expect(lessons.map((lessonId) => jest.mocked(own(lessonId).dismiss).mock.calls)).toEqual([[[]], [[]]]);
  });

  // The button that had focus goes with the note, so focus moves to the wrapper, which holds the
  // lesson (D16). The wrapper's ref gets its element only on a page, so the test puts a stand-in in it.
  it("Dismiss moves focus to the wrapper", () => {
    const { element } = knowing(REREAD, () => renderAgain(fresh(), { title: TITLE, lessonId: LESSON_ID, youtubeId: YOUTUBE_ID }));
    const note = noteOf(element);
    expect(note.message).toBe(PLAYER_WORDS.lessonUpdated);
    const ref = refOf(element);
    expect(ref).toEqual({ current: null });
    const wrapper = { focus: jest.fn() };
    ref.current = wrapper;
    note.onDismiss();
    expect(mockDismiss.mock.calls).toEqual([[]]);
    expect(focused.mock.calls).toEqual([[wrapper]]);
    // The hook hides the note first, then focus moves.
    expect(mockDismiss.mock.invocationCallOrder[0]).toBeLessThan(focused.mock.invocationCallOrder[0]);
  });

  // Nothing new before a re-read, unless UploadedVideo shows: for every other branch a lesson
  // without media takes, no wrapper and no note region.
  it("a lesson with no media and no re-read renders as before", () => {
    const looks = OTHER_BRANCHES.map((lesson) => {
      const html = renderOf(lesson);
      return { wrapper: html.includes(WRAPPER_OPEN), region: html.includes('role="status"') };
    });
    expect(looks).toEqual(OTHER_BRANCHES.map(() => ({ wrapper: false, region: false })));
  });

  // Dismiss hides the note but keeps the wrapper, so the lesson under it keeps its place and React
  // keeps it mounted: a remounted YouTube frame would come back empty, since the effect that fills
  // it doesn't run again.
  it("the wrapper stays after Dismiss, with its region empty, so the lesson under it isn't remounted", () => {
    expect(OTHER_BRANCHES.map((lesson) => renderOf(lesson, DISMISSED)))
      .toEqual(OTHER_BRANCHES.map((lesson) => `${WRAPPER_OPEN}${EMPTY_REGION}${renderOf(lesson)}</div>`));
    const kept = fresh();
    const shapes = [REREAD, DISMISSED].map((note) =>
      knowing(note, () => shapeOf(renderAgain(kept, { title: TITLE, lessonId: LESSON_ID, youtubeId: YOUTUBE_ID }).element)));
    expect(shapes).toEqual([REREAD, DISMISSED].map(() => ["div", null, [[VideoNote, null], ["div", null]]]));
  });

  // Task 4.2.16a (4.2.16a's review S1). In a VideoEmbed kept across lessons, as a mount without the
  // page's key keeps it, the note's state is each lesson's, so the wrapper goes when a lesson that
  // was read again gives way to one that wasn't, and comes back with it. Either way the lesson's
  // markup is new, the YouTube frame's holder with it, and only the YouTube effect fills a holder;
  // React runs it again only when its deps change, so without that the new holder stays a black
  // box with no cover over it. It runs on every lesson switch, even to the same video, so each
  // lesson gets a frame of its own, as the uploaded player is keyed by its lesson, and one lesson's
  // place in the video never carries into the next. Dismiss keeps the holder and the frame playing
  // in it, so there the effect must not run. A was read again; B and C weren't.
  it("a lesson switch runs the YouTube effect again, so a new holder for the frame isn't left empty", () => {
    const [A, B, C] = [LESSON_ID, OTHER_LESSON_ID, "lesson-9"];
    const steps = [[A, REREAD], [A, DISMISSED], [B, START], [C, START], [A, DISMISSED]] as const;
    const kept = fresh();
    const renders = steps.map(([lessonId, note]) =>
      knowing(note, () => renderAgain(kept, { title: TITLE, lessonId, youtubeId: YOUTUBE_ID })));
    /** The deps of the effect that loads the video: the one that names its id. */
    const youTubeDepsOf = ({ deps }: Render): DependencyList | undefined => deps.find((list) => list?.includes(YOUTUBE_ID));
    const changes = renders.slice(1).map((after, index) => ({
      holderNew: !isDeepStrictEqual(shapeOf(renders[index].element), shapeOf(after.element)),
      effectRuns: !sameDeps(youTubeDepsOf(renders[index]), youTubeDepsOf(after)),
    }));
    expect(changes).toEqual([
      { holderNew: false, effectRuns: false },
      { holderNew: true, effectRuns: true },
      { holderNew: false, effectRuns: true },
      { holderNew: true, effectRuns: true },
    ]);
  });
});

const SOURCE = join(__dirname, "..", "..", "src", "components", "lesson", "video-embed.tsx");

const parseSource = (text: string): ts.SourceFile => ts.createSourceFile(SOURCE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Every node under root, root included. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(root, (child) => { children.push(child); });
  return [root, ...children.flatMap(nodesOf)];
}

// React's calls that make or copy an element, key and all: createElement and cloneElement, and jsx,
// jsxs and jsxDEV, which compiled JSX calls with the key as their third argument; and the modules
// compiled JSX takes those three from.
const ELEMENT_CALLS = ["createElement", "cloneElement", "jsx", "jsxs", "jsxDEV"];
const JSX_RUNTIMES = ["react/jsx-runtime", "react/jsx-dev-runtime"];

/**
 * Whether a node names one of React's element calls: as a name, imported or reached through React
 * or a runtime, or as a string; or names a JSX runtime module, however it is loaded.
 * document.createElement alone passes, since it makes DOM nodes, not React elements.
 */
function namesElementCall(node: ts.Node): boolean {
  if (!(ts.isIdentifier(node) || ts.isStringLiteralLike(node))) return false;
  if (ts.isStringLiteralLike(node) && JSX_RUNTIMES.includes(node.text)) return true;
  if (!ELEMENT_CALLS.includes(node.text)) return false;
  const { parent } = node;
  const documents = node.text === "createElement" && ts.isPropertyAccessExpression(parent) && parent.name === node
    && ts.isIdentifier(parent.expression) && parent.expression.text === "document";
  return !documents;
}

/** The file's JSX keys, each as "<tag> key=<value>", and every other way it could give an element a key. */
function keysOf(source: ts.SourceFile): { readonly keys: readonly string[]; readonly otherWays: readonly string[] } {
  const nodes = nodesOf(source);
  const keys = nodes.filter(ts.isJsxAttribute).filter(({ name }) => ts.isIdentifier(name) && name.text === "key")
    .map((attribute) => `${attribute.parent.parent.tagName.getText(source)} key=${attribute.initializer?.getText(source) ?? ""}`);
  // A spread, or an element made or copied by a call, could carry a key past the check above.
  const otherWays = nodes.filter((node) => ts.isJsxSpreadAttribute(node) || namesElementCall(node)).map((node) => node.getText(source));
  return { keys, otherWays };
}

describe("video-embed.tsx's keys", () => {
  // Security review F2c part 3a, note 3 (task 4.2.16a). React keeps key off props, so the props
  // UploadedVideo is handed can't show one, and the elements show only the keys the renders above
  // reach. So the source is parsed, as 4.2.14's test parses uploaded-video.tsx: a key from the
  // media, or one on the wrapper, would remount the player on a catalog reload or a re-read, and
  // each remount asks for a session again (security review F2b, note 1; F2c part 2, note 1).
  it("the only key in video-embed.tsx is the uploaded player's lesson id", () => {
    expect(keysOf(parseSource(readFileSync(SOURCE, "utf8")))).toEqual({ keys: ["UploadedVideo key={lessonId}"], otherWays: [] });
  });

  // The YouTube effect makes its script tag and the frame's holder with document.createElement
  // (video-embed.tsx:54 and 124): DOM nodes, which carry no React key.
  it("the key check lets document.createElement pass", () => {
    const fixture = '<UploadedVideo key={lessonId} lessonId={lessonId} />;\nconst holder = document.createElement("div");';
    expect(keysOf(parseSource(fixture))).toEqual({ keys: ["UploadedVideo key={lessonId}"], otherWays: [] });
  });

  it.each([
    ["a key on the wrapper", "<div key={lessonId} tabIndex={-1} />;", ["div key={lessonId}"], []],
    ["the uploaded player keyed by its media", "<UploadedVideo key={media.status} lessonId={lessonId} />;", ["UploadedVideo key={media.status}"], []],
    ["a spread", "<UploadedVideo {...uploadedProps} />;", [], ["{...uploadedProps}"]],
    ["createElement imported from react", 'import { createElement } from "react";', [], ["createElement"]],
    ["cloneElement imported from react under another name", 'import { cloneElement as copy } from "react";', [], ["cloneElement"]],
    ["React.createElement", "React.createElement(UploadedVideo, { key: media.status });", [], ["createElement"]],
    ["React.cloneElement", "React.cloneElement(content, { key: media.status });", [], ["cloneElement"]],
    ["React's createElement named by a string", 'React["createElement"](UploadedVideo, uploadedProps);', [], ['"createElement"']],
    ["jsx from react/jsx-runtime, its key the third argument", 'import { jsx } from "react/jsx-runtime";\njsx("div", {}, media.status);',
      [], ["jsx", '"react/jsx-runtime"', "jsx"]],
    ["jsxs and jsxDEV through the dev runtime",
      'import * as runtime from "react/jsx-dev-runtime";\nruntime.jsxs("div", {}, media.status);\nruntime.jsxDEV("div", {}, media.status);',
      [], ['"react/jsx-dev-runtime"', "jsxs", "jsxDEV"]],
  ])("the key check sees %s", (_label, fixture, keys, otherWays) => {
    expect(keysOf(parseSource(fixture))).toEqual({ keys, otherWays });
  });
});
