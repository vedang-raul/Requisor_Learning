// The lecture video player's markup (plan task 4.1), from the real component. Jest runs in node,
// with no DOM, so this renders it to HTML as a server would, where effects never run:
// hls-player-effect.test.ts runs the effect by hand, start-hls-player.test.ts tests what it starts,
// and player-boundary.test.ts holds it to its form. React running the effect, and real playback,
// first happen in a browser, in task 4.2's work against a ready video and task 4.5's device checks.
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Hls from "hls.js";
import { HlsPlayer } from "@/components/lesson/hls-player";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

// A stand-in, so loading the component never loads hls.js, with calls that show.
jest.mock("hls.js", () => ({ __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const mockedHls = Hls as unknown as jest.Mock & { readonly isSupported: jest.Mock };
const render = (): string => renderToStaticMarkup(createElement(HlsPlayer, { src: PLAYLIST_SRC, title: "Week 1: Welcome" }));

describe("HlsPlayer", () => {
  it("renders a video with the browser's own controls, played inline, named by the lesson's title", () => {
    expect(render()).toBe('<video controls="" playsinline="" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black"></video>');
  });

  it("leaves hls.js alone until a browser runs the effect", () => {
    render();
    expect(mockedHls).not.toHaveBeenCalled();
    expect(mockedHls.isSupported).not.toHaveBeenCalled();
  });
});
