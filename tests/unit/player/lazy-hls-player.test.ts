// The player's loader on a server (plan tasks 4.1 and 4.2.8). With ssr: false, next/dynamic renders
// only the loading placeholder there and never calls the loader, so neither the player nor hls.js
// loads; lazy-hls-player-loader.test.ts calls the loader by hand. Jest loads next/dynamic's pages
// build; the App Router's own build (next/dist/api/app-dynamic, which Next swaps in when it
// bundles) and the browser's fetch of the player's chunk first run in a browser, in task 4.2's work
// against a ready video and task 4.5's device checks.
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import dynamic from "next/dynamic";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

// Each stand-in notes when it loads, which happens only if something calls the loader.
const mockLoaded: string[] = [];
jest.mock("@/components/lesson/hls-player", () => {
  mockLoaded.push("the player");
  return jest.requireActual("@/components/lesson/hls-player");
});
jest.mock("hls.js", () => {
  mockLoaded.push("hls.js");
  return { __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const PLAYBACK: Playback = { src: PLAYLIST_SRC, resume: "start" };
const LINK: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
const render = (): string => renderToStaticMarkup(createElement(LazyHlsPlayer, { playback: PLAYBACK, link: LINK, title: "Week 1: Welcome", captions: [] }));

describe("LazyHlsPlayer on a server", () => {
  // On a server only the placeholder renders. The container's own status line says the video is
  // loading (D11), so the placeholder says nothing and nothing is announced twice.
  it("the loading placeholder is a black box hidden from screen readers", () => {
    const markup = render();
    expect(markup).toBe('<div aria-hidden="true" class="aspect-video w-full bg-black"></div>');
    expect(markup).not.toContain('role="status"');
  });

  it("never loads the player or hls.js", async () => {
    render();
    await settle();
    expect(mockLoaded).toEqual([]);
  });

  it("would see a loader run where server rendering is left on (the check itself)", async () => {
    const loader = jest.fn((): Promise<() => null> => new Promise(() => undefined));
    const Loaded = dynamic(loader, { loading: () => null });
    renderToStaticMarkup(createElement(Loaded));
    await settle();
    expect(loader).toHaveBeenCalled();
  });
});
