// The lecture video player's loader, called by hand (plan tasks 4.1 and 4.2.8). On a server,
// next/dynamic with ssr: false never calls it, as lazy-hls-player.test.ts checks in a file of its
// own, where nothing else loads the player. Here a stand-in next/dynamic writes down what
// lazy-hls-player.tsx hands it, and the tests call the loader as the browser's next/dynamic does
// when a page first shows the player. The browser fetching the player's chunk, and the App Router's
// own next/dynamic build (next/dist/api/app-dynamic), first run in a browser, in task 4.2's work
// against a ready video and task 4.5's device checks.
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import dynamic from "next/dynamic";
import { HlsPlayer } from "@/components/lesson/hls-player";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";

// The stand-in is made inside the factory: lazy-hls-player.tsx calls dynamic() while its import
// above loads, before a const declared in this file would be set.
jest.mock("next/dynamic", () => ({ __esModule: true, default: jest.fn(() => () => null) }));

// A stand-in, so loading the player never loads hls.js.
jest.mock("hls.js", () => ({ __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

// What lazy-hls-player.tsx handed next/dynamic as it loaded. package.json's Jest settings clear no
// mocks between tests, so the call is still there.
const handed = jest.mocked(dynamic).mock;

/** The loader lazy-hls-player.tsx handed next/dynamic. */
function loader(): () => Promise<unknown> {
  const [call] = handed.calls;
  const handedLoader = call?.[0];
  if (typeof handedLoader !== "function") throw new Error("lazy-hls-player.tsx handed next/dynamic no loader");
  return handedLoader;
}

describe("LazyHlsPlayer, made by a stand-in next/dynamic", () => {
  it("is the component next/dynamic returned, made once, with server rendering off", () => {
    expect(handed.calls).toHaveLength(1);
    expect(handed.calls[0]?.[1]?.ssr).toBe(false);
    expect(LazyHlsPlayer).toBe(handed.results[0]?.value);
  });

  it("has a loader that loads the player component itself, not the module around it", async () => {
    await expect(loader()()).resolves.toBe(HlsPlayer);
  });

  // The container's own status line says the video is loading (D11), so the placeholder the
  // browser shows while the player's chunk loads says nothing, and nothing is announced twice.
  it("the loading placeholder is a black box hidden from screen readers", () => {
    const loading = handed.calls[0]?.[1]?.loading;
    const markup = renderToStaticMarkup(loading?.({ isLoading: true, pastDelay: true, error: null }));
    expect(markup).toBe('<div aria-hidden="true" class="aspect-video w-full bg-black"></div>');
    expect(markup).not.toContain('role="status"');
  });
});
