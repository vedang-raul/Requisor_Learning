// A lesson's picture in the three lesson lists (plan task 4.4; the 4.0 mock's lists.html L1 and L2),
// from the real component. Jest runs in node, with no DOM, so the markup comes from
// renderToStaticMarkup, which drops event handlers: to fire a poster's onError, a test calls the
// component as a function, as video-note.test.ts does. Its one useState goes to a stand-in, so a
// test can set the failed poster a render starts with and see what onError records. This file has
// no JSX, so every element, the lists' tiles included, is made with createElement.
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LessonPicture } from "@/components/course/lesson-picture";
import type { PictureLesson } from "@/lib/courses/lesson-list-video";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { PLACEHOLDER_VIDEO, youTubeThumb } from "@/lib/utils";

// The state a render starts with: the component's own start while this is null, else the failed
// poster a test sets. The setter is watched, so a test sees what a poster's onError records; so is
// the stand-in, so a test sees that every render calls it, one with no picture included.
let mockFailedPoster: string | null = null;
const mockSetFailedPoster = jest.fn();
const mockUseState = jest.fn((initial: unknown) => [mockFailedPoster ?? initial, mockSetFailedPoster]);
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  // Looked up when called, not when the factory runs, which is before mockUseState is set.
  return { ...actual, useState: (initial: unknown) => mockUseState(initial) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const ID = "intro-course-lesson-1";
const OTHER_ID = "intro-course-lesson-2";
const OWN = "/api/resources/0123456789abcdef0123456789abcdef";
const YOUTUBE_ID = "dQw4w9WgXcQ";
const POSTER = `/api/media/lessons/${ID}/poster/`;
const OTHER_POSTER = `/api/media/lessons/${OTHER_ID}/poster/`;
const READY: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
// The course and admin lists' look, and the tutor's, which comes with a title: two, so a look of the
// component's own can't pass for the one it is given.
const LOOK = "h-full w-full object-cover";
const TUTOR_LOOK = "h-8 w-14 shrink-0 rounded-md object-cover ring-1 ring-zinc-200";
const TITLE = "Video lesson";
// A list's own tile, standing in for the pages' icon tiles.
const TILE = createElement("div", { className: "tile" }, createElement("span", null, "icon"));

/** A video lesson with no video yet, as a course read gives it, with the test's changes. */
const lesson = (changes: Partial<PictureLesson> = {}): PictureLesson => ({ id: ID, youtubeId: PLACEHOLDER_VIDEO, ...changes });
const OWN_LESSON = lesson({ thumbnailUrl: OWN });
const POSTER_LESSON = lesson({ media: READY });
const YOUTUBE_LESSON = lesson({ youtubeId: YOUTUBE_ID });

type PictureProps = Parameters<typeof LessonPicture>[0];
/** What the component returned, read as the img or Fragment it may be. */
type Drawn = ReactElement<{ readonly src?: string; readonly onError?: () => void; readonly children?: ReactNode }>;

const render = (props: PictureProps): string => renderToStaticMarkup(createElement(LessonPicture, props));
/** One render called as a plain function, as React calls the component, so no handler is dropped. */
const draw = (props: PictureProps): Drawn => LessonPicture(props) as Drawn;

/** A lone img tag's attributes as name=value, sorted, so their order doesn't count; null for other markup. */
function imgAttributes(html: string): readonly string[] | null {
  const found = /^<img((?:\s+[a-z-]+="[^"]*")*)\s*\/>$/.exec(html);
  return found === null ? null : [...found[1].matchAll(/([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => `${name}=${value}`).sort();
}

afterEach(() => {
  mockFailedPoster = null;
  mockSetFailedPoster.mockClear();
  mockUseState.mockClear();
});

describe("LessonPicture", () => {
  it("draws each picture as today's lists do: a lazy, unlabelled image", () => {
    const pictures: readonly (readonly [PictureLesson, string])[] = [[OWN_LESSON, OWN], [POSTER_LESSON, POSTER], [YOUTUBE_LESSON, youTubeThumb(YOUTUBE_ID)]];
    const got = pictures.flatMap(([given]) => [
      imgAttributes(render({ lesson: given, className: LOOK, fallback: TILE })),
      imgAttributes(render({ lesson: given, className: TUTOR_LOOK, fallback: TILE, title: TITLE })),
    ]);
    const want = pictures.flatMap(([, src]) => [
      ["alt=", `class=${LOOK}`, "loading=lazy", `src=${src}`].sort(),
      ["alt=", `class=${TUTOR_LOOK}`, "loading=lazy", `src=${src}`, `title=${TITLE}`].sort(),
    ]);
    expect(got).toEqual(want);
  });

  it("shows the list's own tile when the lesson has no picture", () => {
    const lessons = [lesson({ format: "reading", youtubeId: "" }), lesson({ format: "code-tutorial", youtubeId: "" }), lesson()];
    const tile = renderToStaticMarkup(TILE);
    expect(lessons.map((given) => render({ lesson: given, className: LOOK, fallback: TILE, title: TITLE }))).toEqual(lessons.map(() => tile));
    // Its useState comes before any return, so each of these renders called it once, from null.
    expect(mockUseState.mock.calls).toEqual(lessons.map(() => [null]));
  });

  it("a poster that fails to load gives way to the list's tile, and only that poster", () => {
    const poster = draw({ lesson: POSTER_LESSON, className: LOOK, fallback: TILE });
    expect([poster.type, poster.props.src, typeof poster.props.onError]).toEqual(["img", POSTER, "function"]);
    poster.props.onError?.();
    expect(mockSetFailedPoster.mock.calls).toEqual([[POSTER]]);

    // The next render starts with that poster recorded as failed.
    mockFailedPoster = POSTER;
    const failed = draw({ lesson: POSTER_LESSON, className: LOOK, fallback: TILE });
    expect(isValidElement(failed) && failed.type === Fragment).toBe(true);
    expect(failed.props.children).toBe(TILE);
    // A row React reuses for another lesson keeps the state, but that lesson's poster isn't the one that failed.
    const other = draw({ lesson: lesson({ id: OTHER_ID, media: READY }), className: LOOK, fallback: TILE });
    expect([other.type, other.props.src]).toEqual(["img", OTHER_POSTER]);
  });

  // The props hold an onError key either way, so the check is on its value, not the key.
  it("the tutor's own picture and YouTube's keep today's behaviour when they fail", () => {
    const [own, youtube] = [OWN_LESSON, YOUTUBE_LESSON].map((given) => draw({ lesson: given, className: LOOK, fallback: TILE }));
    expect([own.type, own.props.src, youtube.type, youtube.props.src]).toEqual(["img", OWN, "img", youTubeThumb(YOUTUBE_ID)]);
    expect(own.props.onError).toBeUndefined();
    expect(youtube.props.onError).toBeUndefined();
  });
});
