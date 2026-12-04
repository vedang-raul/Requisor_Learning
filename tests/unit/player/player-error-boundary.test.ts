// The error boundary around the lecture video player (plan task 4.2.11, D9). React calls an error
// boundary's catch methods only while it renders in a browser, never in a server render, and Jest
// runs in node with no DOM. So these tests make the class themselves, call its catch methods with
// what React would pass them, give it the state React would give it, and render what its render()
// returns to HTML, as a server would. React catching a real throw from the player, such as a player
// chunk that failed to load, first happens in a browser, in task 4.2.17's checks.
import * as React from "react";
import {
  createElement,
  type ComponentLifecycle,
  type ErrorInfo,
  type GetDerivedStateFromError,
  type ReactNode,
} from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { PlayerErrorBoundary } from "@/components/lesson/uploaded-video/player-error-boundary";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const FILE = join(__dirname, "..", "..", "..", "src", "components", "lesson", "uploaded-video", "player-error-boundary.tsx");

// A stand-in for LazyHlsPlayer, the one thing the boundary wraps (D9).
const PLAYER = createElement("video", { "aria-label": "Week 1: Welcome" });
const PLAYER_MARKUP = '<video aria-label="Week 1: Welcome"></video>';
const BLACK_BOX = '<div aria-hidden="true" class="aspect-video w-full bg-black"></div>';

const CONSOLE_LEVELS = ["error", "warn", "info", "log", "debug"] as const;
type ConsoleLevel = (typeof CONSOLE_LEVELS)[number];

type BoundaryProps = PlayerErrorBoundary["props"];
type BoundaryState = PlayerErrorBoundary["state"];

// React always passes both catch methods what was thrown, and componentDidCatch where it was thrown
// too. The class declares neither parameter, so the tests reach its methods through React's own
// lifecycle types and pass both, as React does. Calling them bare would hide any code that logs or
// keeps the error only when there is one.
const THROWN = new Error("Loading chunk 123 failed");
const WHERE: ErrorInfo = { componentStack: "\n    at HlsPlayer" };
// React reads the static off the class and calls it unbound, as here.
const deriveStateFromError: GetDerivedStateFromError<BoundaryProps, BoundaryState> =
  PlayerErrorBoundary.getDerivedStateFromError;

/** A boundary as React makes it, around the given children, before anything has thrown. */
const boundaryAround = (children: ReactNode, onCatch: () => void = jest.fn()): PlayerErrorBoundary =>
  new PlayerErrorBoundary({ onCatch, children });

/** The state React gives a boundary once its child throws: getDerivedStateFromError's answer merged in. */
const stateAfterThrow = (boundary: PlayerErrorBoundary): BoundaryState => ({
  ...boundary.state,
  ...deriveStateFromError(THROWN),
});

/** React's call to componentDidCatch, with what was thrown and where. */
function catchThrow(boundary: PlayerErrorBoundary): void {
  const lifecycle: ComponentLifecycle<BoundaryProps, BoundaryState> = boundary;
  lifecycle.componentDidCatch?.(THROWN, WHERE);
}

/** What the boundary's render() returns, written out as HTML. */
const markupOf = (boundary: PlayerErrorBoundary): string => renderToStaticMarkup(boundary.render());

/** Silences every console level, and returns a function that lists the levels written to since. */
function watchConsole(): () => readonly ConsoleLevel[] {
  const spies = CONSOLE_LEVELS.map((level) => [level, jest.spyOn(console, level).mockImplementation(() => undefined)] as const);
  return () => spies.filter(([, spy]) => spy.mock.calls.length > 0).map(([level]) => level);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("PlayerErrorBoundary", () => {
  it("renders its children until something throws", () => {
    const boundary = boundaryAround(PLAYER);
    expect(boundary.state).toStrictEqual({ failed: false });
    expect(boundary.render()).toBe(PLAYER);
    // React's own server render of the element agrees: the player, with nothing around it.
    expect(renderToStaticMarkup(createElement(PlayerErrorBoundary, { onCatch: jest.fn(), children: PLAYER }))).toBe(PLAYER_MARKUP);
    // Once the player throws, React gives the boundary its new state; from then on the player is gone.
    boundary.state = stateAfterThrow(boundary);
    expect(markupOf(boundary)).not.toContain(PLAYER_MARKUP);
  });

  // Strict, so the state holds failed and nothing else: never the error itself.
  it("getDerivedStateFromError marks it failed", () => {
    expect(deriveStateFromError(THROWN)).toStrictEqual({ failed: true });
  });

  // The boundary ignores what React hands it, so it has nothing to log; Next logs the caught error
  // itself (fact 26).
  it("componentDidCatch calls onCatch, and our code logs nothing", () => {
    const written = watchConsole();
    const onCatch = jest.fn();
    const boundary = boundaryAround(PLAYER, onCatch);
    boundary.state = stateAfterThrow(boundary);
    catchThrow(boundary);
    expect(onCatch).toHaveBeenCalledTimes(1);
    // With no arguments: the container learns that the player threw, never what it threw.
    expect(onCatch).toHaveBeenCalledWith();
    expect(markupOf(boundary)).toBe(BLACK_BOX);
    expect(written()).toEqual([]);
  });

  it("the failed state renders a black box hidden from screen readers", () => {
    const boundary = boundaryAround(PLAYER);
    boundary.state = { failed: true };
    expect(markupOf(boundary)).toBe(BLACK_BOX);
  });

  // D9: after a catch, Try again reloads the page, because React keeps a failed chunk load and
  // throws it again on every render. A boundary that reset itself, as react-error-boundary does
  // with resetKeys, would render the player again on the container's next render and catch the same
  // error again. A class only resets through its update lifecycles (getDerivedStateFromProps,
  // componentDidUpdate and the like), and Jest can't run React's update path here, so the test pins
  // that the class has none: render and componentDidCatch are its only methods.
  it("stays failed: it has no way to reset itself", () => {
    expect(Object.getOwnPropertyNames(PlayerErrorBoundary.prototype).sort()).toStrictEqual(["componentDidCatch", "constructor", "render"]);
    expect("getDerivedStateFromProps" in PlayerErrorBoundary).toBe(false);
  });

  // Next requires error boundaries to be Client Components (fact 19). The directive leaves no trace
  // in what the module exports, so the test reads the file.
  it("is a Client Component, as Next requires of an error boundary", () => {
    expect(readFileSync(FILE, "utf8").split(/\r?\n/, 1)[0]).toBe('"use client";');
  });
});
