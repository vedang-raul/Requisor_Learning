// The lecture video player's one effect, run by hand (plan tasks 4.1 and 4.2.8). Jest runs in
// node, with no DOM, and a server render runs no effect, so a stand-in useEffect writes down each
// effect and its dependency list, and the tests call the effect themselves, as React does once the
// video is on the page. The rest of React stays real, so react-dom/server still renders. What
// startHlsPlayer then does is start-hls-player.test.ts's, and hls-player.test.ts renders the
// component with React's own useEffect. React running the effect and its cleanup, and real
// playback, first happen in a browser, in task 4.2's work against a ready video and task 4.5's
// device checks.
import * as React from "react";
import { createElement, type ComponentProps, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Hls from "hls.js";
import { HlsPlayer } from "@/components/lesson/hls-player";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import { startHlsPlayer } from "@/lib/player/start-hls-player";
import { FAKE_VIDEO, PLAYLIST_SRC } from "./fixtures/fake-hls";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
/** The element a component returns, with the ref React keeps beside its props. */
type VideoElement = React.ReactElement & { readonly ref: unknown };

// Each effect the component asks React for, in order.
const mockEffects: AskedEffect[] = [];
jest.mock("react", () => ({
  ...jest.requireActual<typeof import("react")>("react"),
  useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
    mockEffects.push({ effect, deps });
  },
}));

// A stand-in for startHlsPlayer, so the tests see what the effect hands it and what it hands back.
const mockCleanup = (): void => undefined;
jest.mock("@/lib/player/start-hls-player", () => ({ startHlsPlayer: jest.fn(() => mockCleanup) }));

// A stand-in, so loading the component never loads hls.js.
jest.mock("hls.js", () => ({ __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const started = jest.mocked(startHlsPlayer);

type Props = ComponentProps<typeof HlsPlayer>;
const PLAYBACK: Playback = { src: PLAYLIST_SRC, resume: "start" };
const LINK: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
const PROPS: Props = { playback: PLAYBACK, link: LINK, title: "Week 1: Welcome", captions: [] };
// Two caption tracks as the session lists them (task 5.1d).
const CAPTIONS: Props["captions"] = [
  { language: "pt-BR", label: "Portugues", src: "/api/media/lessons/lesson-1/captions/pt-BR/?v=fedcba9876543210" },
  { language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef" },
];
// The caption editor's preview track (task 5.2c): a Blob URL of the edits as typed.
const PREVIEW: Props["captions"][number] = { language: "en", label: "English", src: "blob:http://localhost:3000/0b0e5d4c-7a1f-4a57-9c1e-2f6d3b8a9c10" };

/** Renders the player as a server would, with its markup and the effects it asked for on the way. */
function render(props: Props = PROPS): { readonly markup: string; readonly effects: readonly AskedEffect[] } {
  const before = mockEffects.length;
  const markup = renderToStaticMarkup(createElement(HlsPlayer, props));
  return { markup, effects: mockEffects.slice(before) };
}

/** The one effect a render asks for. */
function onlyEffect(props: Props = PROPS): AskedEffect {
  const { effects } = render(props);
  expect(effects).toHaveLength(1);
  const [effect] = effects;
  return effect;
}

/**
 * Calls the player as a function inside a server render, so its hooks still run, and keeps the
 * element it returns, with the ref and the key the markup leaves out.
 */
function probe(props: Props = PROPS): { readonly video: VideoElement; readonly effect: EffectCallback } {
  let video: VideoElement | undefined;
  const Probe = (): React.ReactElement => {
    video = HlsPlayer(props) as VideoElement;
    return video;
  };
  const before = mockEffects.length;
  renderToStaticMarkup(createElement(Probe));
  const effects = mockEffects.slice(before);
  expect(effects).toHaveLength(1);
  if (video === undefined) throw new Error("the probe never rendered the player");
  return { video, effect: effects[0].effect };
}

/** Whether React would run the effect again on the next render: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

beforeEach(() => {
  started.mockClear();
});

describe("HlsPlayer, with its effect run by hand", () => {
  it("leaves the markup as it is and asks for one effect, run again only for a new playback request", () => {
    const { markup, effects } = render();
    expect(markup).toBe(
      '<video controls="" playsinline="" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible"></video>',
    );
    expect(effects).toHaveLength(1);
    const first = onlyEffect().deps;
    // A new link, poster, title or caption list leaves hls.js playing.
    const sameRequest = {
      ...PROPS, link: { ...LINK }, poster: "/api/media/lessons/lesson-1/poster/?v=0123456789abcdef", title: "Week 2", captions: CAPTIONS,
    };
    expect(rerunsFor(first, onlyEffect(sameRequest).deps)).toBe(false);
    // A new request object starts a new hls.js instance on the same element, even for the same src (D5).
    expect(rerunsFor(first, onlyEffect({ ...PROPS, playback: { ...PLAYBACK } }).deps)).toBe(true);
  });

  // toStrictEqual, since toEqual matches a missing item to an undefined one: it would take deps of
  // [playback, poster], or a fifth argument, while PROPS has no poster.
  it("runs startHlsPlayer(Hls, video, playback, link) with deps [playback]", () => {
    const { effect, deps } = onlyEffect();
    expect(deps).toStrictEqual([PLAYBACK]);
    expect(deps?.[0]).toBe(PLAYBACK);
    expect(started).not.toHaveBeenCalled();
    effect();
    // A server render attaches no ref, so the video's element is still null here.
    expect(started.mock.calls).toStrictEqual([[Hls, null, PLAYBACK, LINK]]);
    const [[, , playback, link]] = started.mock.calls;
    expect(playback).toBe(PLAYBACK);
    expect(link).toBe(LINK);
  });

  // The markup leaves out ref and key, and a server render attaches no element, so this test holds
  // the element the player returns and attaches a stand-in to its ref, as React does in a browser.
  it("hands startHlsPlayer the element React attaches to the video, which no key remounts", () => {
    const { video, effect } = probe();
    expect(video.type).toBe("video");
    // A key that followed the request would remount the video for each new one, which takes the
    // learner out of full screen (D5).
    expect(video.key).toBeNull();
    const ref = video.ref as { current: unknown };
    expect(ref).toStrictEqual({ current: null });
    ref.current = FAKE_VIDEO;
    effect();
    expect(started.mock.calls).toStrictEqual([[Hls, FAKE_VIDEO, PLAYBACK, LINK]]);
  });

  // Task 5.2c: the caption editor's handle is the video's ref, so React writes the element into the
  // editor's own object, and the one effect reads it from there too.
  it("uses the editor's handle as the video's ref, and starts the player on the element in it", () => {
    const handle: { current: HTMLVideoElement | null } = { current: null };
    const { video, effect } = probe({ ...PROPS, videoHandle: handle });
    expect(video.ref).toBe(handle);
    expect(video.key).toBeNull();
    handle.current = FAKE_VIDEO;
    effect();
    expect(started.mock.calls).toStrictEqual([[Hls, FAKE_VIDEO, PLAYBACK, LINK]]);
  });

  // A new preview file comes with each keystroke: it must never rebuild hls.js.
  it("a handle, a preview or a new preview file restarts nothing", () => {
    const learner = onlyEffect().deps;
    const handle: { current: HTMLVideoElement | null } = { current: null };
    const editors: readonly Props[] = [
      { ...PROPS, videoHandle: handle, preview: null },
      { ...PROPS, videoHandle: handle, preview: PREVIEW },
      { ...PROPS, videoHandle: handle, preview: { ...PREVIEW, src: "blob:http://localhost:3000/5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b" } },
    ];
    editors.forEach((props) => {
      const { deps } = onlyEffect(props);
      expect(deps).toStrictEqual([PLAYBACK]);
      expect(rerunsFor(learner, deps)).toBe(false);
    });
  });

  it("keys the preview track by its language, so a new file keeps the element", () => {
    const keysOf = ({ props }: VideoElement): readonly unknown[] => (props.children as React.ReactElement[]).map((child) => child.key);
    expect(keysOf(probe({ ...PROPS, captions: CAPTIONS, preview: PREVIEW }).video)).toEqual(["en"]);
    const newFile = { ...PREVIEW, src: "blob:http://localhost:3000/5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b" };
    expect(keysOf(probe({ ...PROPS, captions: CAPTIONS, preview: newFile }).video)).toEqual(["en"]);
  });

  // Task 5.1d. Keyed by its language, a track keeps its element when a new file comes under that
  // language, so the browser keeps the learner's choice and loads the new cues. A key from the src
  // would make a new element, and one from the place in the list would hand it another track's.
  it("keys each caption track by its language, in order, and keeps the keys when a file changes", () => {
    const keysOf = ({ props }: VideoElement): readonly unknown[] => (props.children as React.ReactElement[]).map((child) => child.key);
    const { video } = probe({ ...PROPS, captions: CAPTIONS });
    expect(keysOf(video)).toEqual(["pt-BR", "en"]);
    const newFile = [{ ...CAPTIONS[0], src: "/api/media/lessons/lesson-1/captions/pt-BR/?v=00112233445566ab" }, CAPTIONS[1]];
    expect(keysOf(probe({ ...PROPS, captions: newFile }).video)).toEqual(["pt-BR", "en"]);
    expect(video.key).toBeNull();
  });

  // The container passes a null request in every error and while it reads the lesson again. The
  // video stays (hls-player.test.ts), so its effect must stay too: React needs the same hooks on
  // every render, and startHlsPlayer starts nothing for a null request (start-hls-player.test.ts).
  it("asks for the same one effect with a null request, and hands startHlsPlayer the null", () => {
    const { effect, deps } = onlyEffect({ ...PROPS, playback: null });
    expect(deps).toStrictEqual([null]);
    effect();
    expect(started.mock.calls).toStrictEqual([[Hls, null, null, LINK]]);
  });

  it("hands React startHlsPlayer's cleanup, which React runs on unmount and before a new playback request", () => {
    expect(onlyEffect().effect()).toBe(mockCleanup);
  });
});
