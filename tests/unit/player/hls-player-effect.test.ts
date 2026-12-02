// The lecture video player's one effect, run by hand (plan task 4.1). Jest runs in node, with no
// DOM, and a server render runs no effect, so a stand-in useEffect writes down each effect and its
// dependency list, and the tests call the effect themselves, as React does once the video is on
// the page. The rest of React stays real, so react-dom/server still renders. What startHlsPlayer
// then does is start-hls-player.test.ts's, and hls-player.test.ts renders the component with
// React's own useEffect. React running the effect and its cleanup, and real playback, first happen
// in a browser, in task 4.2's work against a ready video and task 4.5's device checks.
import * as React from "react";
import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Hls from "hls.js";
import { HlsPlayer } from "@/components/lesson/hls-player";
import { startHlsPlayer } from "@/lib/player/start-hls-player";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };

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

/** Renders the player as a server would, with its markup and the effects it asked for on the way. */
function render(): { readonly markup: string; readonly effects: readonly AskedEffect[] } {
  const before = mockEffects.length;
  const markup = renderToStaticMarkup(createElement(HlsPlayer, { src: PLAYLIST_SRC, title: "Week 1: Welcome" }));
  return { markup, effects: mockEffects.slice(before) };
}

/** The one effect a render asks for. */
function onlyEffect(): AskedEffect {
  const { effects } = render();
  expect(effects).toHaveLength(1);
  const [effect] = effects;
  return effect;
}

beforeEach(() => {
  started.mockClear();
});

describe("HlsPlayer, with its effect run by hand", () => {
  it("leaves the markup as it is and asks for one effect, run again only for a new src", () => {
    const { markup, effects } = render();
    expect(markup).toBe('<video controls="" playsinline="" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black"></video>');
    expect(effects.map(({ deps }) => deps)).toEqual([[PLAYLIST_SRC]]);
  });

  it("starts the player only when the effect runs, with hls.js, the video's element and the src", () => {
    const { effect } = onlyEffect();
    expect(started).not.toHaveBeenCalled();
    effect();
    // A server render attaches no ref, so the video's element is still null here.
    expect(started.mock.calls).toEqual([[Hls, null, PLAYLIST_SRC]]);
  });

  it("hands React startHlsPlayer's cleanup, which React runs on unmount and before a new src", () => {
    expect(onlyEffect().effect()).toBe(mockCleanup);
  });
});
