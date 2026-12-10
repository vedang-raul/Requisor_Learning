// "This lesson was updated." above a lesson that a catalog reload took the uploaded video off (plan
// task 4.R-F, from 4.R's U1; mock P7, D7 and D12). The reload comes on a return to the tab after
// 30 s or on the data-changed event (store.tsx), and can swap the view before any session is
// refused, so UploadedVideo's markReread never comes. VideoEmbed tells useLessonReread on every
// render whether its uploaded player shows, and the hook keeps which lesson's has shown, deciding
// during render, so the wrapper and the note come in the first render after the change: an effect
// would bring the wrapper a render late and remount the YouTube holder after the effect that fills
// it. video-embed.test.ts stands the hook in and is near 800 lines, so these cases, with the real
// hook, live here. Jest runs in node, with no DOM, and the tests call VideoEmbed as a plain function,
// as React renders one instance again and again, so React's hooks are stand-ins that keep each
// hook's value by its place in the order. As in React, a state set during a render makes the
// stand-in render the component again at once, before anything commits, and 25 such renders in a
// row throw. Effects are written down and never run, so the YouTube effect touches no window.
// UploadedVideo is a stand-in, as in video-embed.test.ts; what it does is uploaded-video.test.ts's.
import * as React from "react";
import {
  createElement, isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { VideoEmbed } from "@/components/lesson/video-embed";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

/** What React keeps for one hook between renders: a state's value, a ref, or a callback and its deps. */
type Cell = { value: unknown; deps?: DependencyList };

// What React keeps for one VideoEmbed, set only while a test renders it: its hooks' cells by their
// place in the order, the place the next hook takes, this render's effects' deps in order, and
// whether a state was set during the render. While it is unset, every hook is React's own.
type Kept = { readonly cells: Cell[]; next: number; effects: (DependencyList | undefined)[]; setDuringRender: boolean };
let mockKept: Kept | undefined;

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  /** The cell at this hook's place in the order, made on the first render, as React makes it. */
  const cellAt = (kept: Kept, make: () => Cell): Cell => (kept.cells[kept.next++] ??= make());
  /** Whether React keeps a callback: it compares each dependency with Object.is. */
  const sameDeps = (before: DependencyList | undefined, after: DependencyList): boolean =>
    before !== undefined && before.length === after.length && before.every((dep, index) => Object.is(dep, after[index]));
  return {
    ...actual,
    useState: (initial: unknown) => {
      const kept = mockKept;
      if (kept === undefined) return actual.useState(initial);
      const cell = cellAt(kept, () => ({ value: initial }));
      // Set while this VideoEmbed renders, a state makes React render it again at once, whatever the
      // value; set later, from a handler, it waits for the next render, which a test asks for.
      const set = (next: unknown): void => {
        cell.value = typeof next === "function" ? (next as (state: unknown) => unknown)(cell.value) : next;
        if (mockKept === kept) kept.setDuringRender = true;
      };
      return [cell.value, set];
    },
    useRef: (initial: unknown) => (mockKept === undefined ? actual.useRef(initial) : cellAt(mockKept, () => ({ value: { current: initial } })).value),
    useCallback: (callback: () => void, deps: DependencyList) => {
      if (mockKept === undefined) return actual.useCallback(callback, deps);
      const cell = cellAt(mockKept, () => ({ value: callback, deps }));
      if (!sameDeps(cell.deps, deps)) Object.assign(cell, { value: callback, deps });
      return cell.value;
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
      if (mockKept === undefined) return actual.useEffect(effect, deps);
      cellAt(mockKept, () => ({ value: undefined }));
      mockKept.effects.push(deps);
    },
  };
});

// UploadedVideo's stand-in: the lesson it plays, so the markup says which branch rendered.
jest.mock("@/components/lesson/uploaded-video/uploaded-video", () => {
  const { createElement: make } = jest.requireActual<typeof import("react")>("react");
  return { UploadedVideo: (props: { readonly lessonId: string }) => make("div", { "data-uploaded-video": props.lessonId }) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

type EmbedProps = ComponentProps<typeof VideoEmbed>;
type NoteProps = ComponentProps<typeof VideoNote>;
type AnyProps = { readonly [prop: string]: unknown; readonly children?: ReactNode };
type AnyElement = ReactElement<AnyProps>;

/** What one render gave React to commit: the element, and its effects' deps in order. */
type Render = { readonly element: ReactElement; readonly effects: readonly (DependencyList | undefined)[] };

// React's limit on renders in a row from states set during render (RE_RENDER_LIMIT).
const RE_RENDER_LIMIT = 25;

/** A new VideoEmbed on the page, with nothing kept yet. */
const fresh = (): Kept => ({ cells: [], next: 0, effects: [], setDuringRender: false });

/** Renders the kept VideoEmbed again, as React does: again at once after each state set during the render. */
function renderAgain(kept: Kept, props: EmbedProps): Render {
  mockKept = kept;
  try {
    for (let pass = 1; pass <= RE_RENDER_LIMIT; pass += 1) {
      Object.assign(kept, { next: 0, effects: [], setDuringRender: false });
      const element = VideoEmbed(props);
      if (!kept.setDuringRender) return { element, effects: kept.effects };
    }
    throw new Error("Too many re-renders: a state set during render never settled");
  } finally {
    mockKept = undefined;
  }
}

/** The lesson's markup on a page that has just opened it, with nothing to say about it. */
const freshMarkup = (lesson: EmbedProps): string => renderToStaticMarkup(createElement(VideoEmbed, lesson));

/** The kept VideoEmbed's markup after the first lesson, then the second: the first render after the change. */
function markupAfter(before: EmbedProps, after: EmbedProps): string {
  const kept = fresh();
  renderAgain(kept, before);
  return renderToStaticMarkup(renderAgain(kept, after).element);
}

/** An element's own children that are elements, in order. */
function childrenOf(element: ReactElement): readonly AnyElement[] {
  const children: ReactNode = (element.props as AnyProps).children;
  return (Array.isArray(children) ? children : [children]).filter((child): child is AnyElement => isValidElement(child));
}

/** An element's type and key, and its children's: React remounts what changes in any of them. */
const shapeOf = (element: ReactElement): unknown =>
  [element.type, element.key, childrenOf(element).map((child) => [child.type, child.key])];

/** The ref React keeps beside an element's props: the markup leaves it out. */
const refOf = (element: ReactElement): unknown => (element as unknown as { readonly ref: unknown }).ref;

/** The props VideoEmbed hands its note, the wrapper's first child. */
function noteOf(element: ReactElement): NoteProps {
  const [note] = childrenOf(element);
  expect(note.type).toBe(VideoNote);
  return note.props as unknown as NoteProps;
}

/** The deps of the effect that loads the YouTube video: the one that names the lesson. */
const youTubeDepsOf = ({ effects }: Render): DependencyList | undefined => effects.find((deps) => deps?.includes(LESSON_ID));

// What a course read sends for a lesson whose uploaded video is live and ready, frozen as
// lessonMediaOf makes it (lesson-video-mask.ts).
const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const LESSON_ID = "lesson-7";
const TITLE = "Week 1: Welcome";
// VideoEmbed's wrapper, and its note region with nothing to say: the real VideoNote without a message.
const WRAPPER_OPEN = '<div tabindex="-1">';
const EMPTY_REGION = '<div><p role="status"></p></div>';
// The note above a lesson that changed, as the real VideoNote shows it, with its spacing under it.
const NOTE_HTML = renderToStaticMarkup(
  createElement(VideoNote, { message: PLAYER_WORDS.lessonUpdated, onDismiss: () => undefined, className: "mb-3" }));

// The lesson while its uploaded video is live: masked, with ready media (lesson-video-mask.ts).
const UPLOADED: EmbedProps = { title: TITLE, lessonId: LESSON_ID, youtubeId: PLACEHOLDER_VIDEO, media: MEDIA };
// What a reload can bring once the tutor takes the video off: a YouTube id, a reading in each of its
// three branches, or code, each without media, as a course read sends a lesson with no live video;
// or the placeholder, when the lesson has nothing else.
const YOUTUBE: EmbedProps = { title: TITLE, lessonId: LESSON_ID, youtubeId: "dQw4w9WgXcQ" };
const READING: EmbedProps = { title: TITLE, lessonId: LESSON_ID, youtubeId: PLACEHOLDER_VIDEO, format: "reading", body: "Read **this** first" };
const CODE: EmbedProps = { title: TITLE, lessonId: LESSON_ID, youtubeId: PLACEHOLDER_VIDEO, format: "code-tutorial", body: "Loops in **Python**" };
const READINGS_AND_CODE: readonly EmbedProps[] = [
  READING,
  { ...READING, body: undefined, bodyFileUrl: "/api/resources/r1" },
  { ...READING, body: undefined, resourceUrl: "https://example.com/article" },
  CODE,
];
const PLACEHOLDER: EmbedProps = { title: TITLE, lessonId: LESSON_ID, youtubeId: PLACEHOLDER_VIDEO };

describe("VideoEmbed after a catalog reload took the uploaded video off", () => {
  // Mock P7 a and b, with no refusal before: the same VideoEmbed, kept as the page keeps it, shows
  // the note above what the lesson is now, in the very render the reload brings it.
  it("a lesson whose ready media turns into a YouTube id, or into reading, shows the note above it on the first render after the change", () => {
    const changes = [YOUTUBE, ...READINGS_AND_CODE];
    expect(changes.map((lesson) => markupAfter(UPLOADED, lesson)))
      .toEqual(changes.map((lesson) => `${WRAPPER_OPEN}${NOTE_HTML}${freshMarkup(lesson)}</div>`));
  });

  // The placeholder's own words already say the video is gone (NOTED_VIEWS, lesson-reread.ts), so
  // nothing goes above them. The wrapper stays, its region empty, as after a refused session.
  it("the placeholder gets no note", () => {
    expect(markupAfter(UPLOADED, PLACEHOLDER)).toBe(`${WRAPPER_OPEN}${EMPTY_REGION}${freshMarkup(PLACEHOLDER)}</div>`);
  });

  // React keeps an element whose type, key and place stay, so the wrapper and its note region stay
  // on the page and only the lesson inside changes. The YouTube effect's deps change with the id the
  // reload brought, so React runs it once this render commits, and it fills the holder inside the
  // wrapper that stays. Dismiss hides the note and keeps the wrapper and the frame: the effect's
  // deps stay, so it doesn't run again, and a holder already filled is never remounted empty.
  it("the wrapper is the same element across the change", () => {
    const kept = fresh();
    const before = renderAgain(kept, UPLOADED);
    const after = renderAgain(kept, YOUTUBE);
    expect([before, after].map(({ element }) => shapeOf(element))).toEqual([
      ["div", null, [[VideoNote, null], [UploadedVideo, LESSON_ID]]],
      ["div", null, [[VideoNote, null], ["div", null]]],
    ]);
    expect(refOf(after.element)).toBe(refOf(before.element));
    expect([youTubeDepsOf(before), youTubeDepsOf(after)]).toEqual([[null, "video", LESSON_ID], [YOUTUBE.youtubeId, "video", LESSON_ID]]);
    expect(noteOf(after.element).message).toBe(PLAYER_WORDS.lessonUpdated);
    noteOf(after.element).onDismiss();
    const dismissed = renderAgain(kept, YOUTUBE);
    expect(shapeOf(dismissed.element)).toEqual(shapeOf(after.element));
    expect(refOf(dismissed.element)).toBe(refOf(before.element));
    expect([noteOf(dismissed.element).message, youTubeDepsOf(dismissed)]).toEqual([null, youTubeDepsOf(after)]);
  });

  // After Dismiss, a reload brings the video back and a later one takes it off again: the lesson
  // changed again, so the note shows again in the first render after, as P5's does for each new
  // version. The player's return shows nothing above it, as on a page that has just opened it.
  it("after Dismiss, the video back and off again shows the note again", () => {
    const kept = fresh();
    renderAgain(kept, UPLOADED);
    noteOf(renderAgain(kept, YOUTUBE).element).onDismiss();
    expect(noteOf(renderAgain(kept, YOUTUBE).element).message).toBeNull();
    const back = renderAgain(kept, UPLOADED);
    const again = renderAgain(kept, READING);
    expect([back, again].map(({ element }) => renderToStaticMarkup(element)))
      .toEqual([freshMarkup(UPLOADED), `${WRAPPER_OPEN}${NOTE_HTML}${freshMarkup(READING)}</div>`]);
  });

  // Only a lesson whose uploaded player showed reads as changed. Code and reading lessons ignore
  // media (video-embed.test.ts pins it for one render), since the uploaded branch comes after theirs,
  // so media beside them never counts as the player; nor does media without a lesson id, which falls
  // back to the placeholder. Nor does a lesson that changes without ever having had the player.
  it("a lesson whose uploaded player never showed changes without the wrapper", () => {
    const steps: readonly (readonly [before: EmbedProps, after: EmbedProps])[] = [
      [{ ...READING, media: MEDIA }, READING],
      [{ ...CODE, media: MEDIA }, CODE],
      [{ ...UPLOADED, lessonId: "" }, { ...PLACEHOLDER, lessonId: "" }],
      [YOUTUBE, READING],
    ];
    expect(steps.map(([before, after]) => markupAfter(before, after))).toEqual(steps.map(([, after]) => freshMarkup(after)));
  });
});
