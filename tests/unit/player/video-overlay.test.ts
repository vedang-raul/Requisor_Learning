// The player's loading and error overlay (plan task 4.2.10, decisions D5 and D11), from the real
// component. Jest runs in node, with no DOM, so the markup comes from renderToStaticMarkup, which
// writes ' as &#x27; and drops event handlers: to fire one, a test calls the component as a
// function and walks the elements it returns. The look is the mock's (player.html 303-306); how it
// sits over a real poster and how screen readers announce it first show in a browser, in 4.2.17.
// Since task 4.2.10b every loading look is the dimmed one, its words in their pill.
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@/components/ui/button";
import { VideoOverlay, type OverlayView } from "@/components/lesson/uploaded-video/video-overlay";
import type { PlayerError } from "@/lib/player/playback-errors";
import { PLAYER_WORDS } from "@/lib/player/player-words";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

type Handlers = { readonly onTryAgain: () => void; readonly onSignIn: () => void };
// React passes a click event to onClick, so a test can pass a stand-in for one.
type Clickable = ReactElement<{ readonly onClick: (event?: unknown) => void }>;

const NOTHING: OverlayView = { kind: "none" };
const loading = (slow: boolean): OverlayView => ({ kind: "loading", slow });
const failed = (error: PlayerError): OverlayView => ({ kind: "error", error });
const ERRORS: readonly PlayerError[] = ["a", "b", "c", "d"];
const EVERY_VIEW: readonly OverlayView[] = [NOTHING, loading(false), loading(true), ...ERRORS.map(failed)];

const ignore = (): void => undefined;
const QUIET: Handlers = { onTryAgain: ignore, onSignIn: ignore };
const render = (view: OverlayView): string => renderToStaticMarkup(createElement(VideoOverlay, { view, ...QUIET }));

const escaped = (text: string): string => text.replace(/'/g, "&#x27;");
// Every word a viewer can read: tags dropped, the gaps between them collapsed to one space.
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const classesIn = (attributes: string): readonly string[] => /\bclass="([^"]*)"/.exec(attributes)?.[1].split(" ") ?? [];
const outerClasses = (html: string): readonly string[] => classesIn(/^<div([^>]*)>/.exec(html)?.[1] ?? "");
const svgsIn = (html: string): readonly string[] => Array.from(html.matchAll(/<svg([^>]*)>/g), ([, attributes]) => attributes);
const svgClasses = (html: string): readonly (readonly string[])[] => svgsIn(html).map(classesIn);
// Class order means nothing to CSS, so looks are compared as sorted lists.
const sorted = (names: readonly string[]): readonly string[] => [...names].sort();

// The mock's cover (player.html 303-306), under loading and error alike: the whole box, its words
// centred and white, plus on-dark, the marker that keeps its greys light under the high-contrast
// preference (task 4.2.10a). Exact lists, so a dropped class fails a test: without text-white the
// words take the page's dark body colour over black, and without the flex classes they sit top left.
const COVER: readonly string[] = [
  "absolute", "inset-0", "flex", "flex-col", "items-center", "justify-center", "gap-2", "px-6", "py-3", "text-center", "text-white",
  "on-dark",
];
// The loading words sit in a darker pill, padded clear of its edges.
const PILL: readonly string[] = ["rounded-[10px]", "bg-zinc-950/80", "px-3", "py-1.5"];

/** The status element's classes and what it holds. It holds no div, so the first </div> after it closes it. */
function statusOf(html: string): { readonly classes: readonly string[]; readonly inner: string } {
  const found = /<div([^>]*\brole="status"[^>]*)>(.*?)<\/div>/.exec(html);
  expect(found).not.toBeNull();
  const [, attributes, inner] = found as RegExpExecArray;
  return { classes: classesIn(attributes), inner };
}

/** The elements in a tree the component returns, depth first. Nothing renders it, so no handler is dropped. */
function elementsIn(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<{ readonly children?: ReactNode }>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}

const buttonsIn = (view: OverlayView, handlers: Handlers): readonly Clickable[] =>
  elementsIn(VideoOverlay({ view, ...handlers })).filter((element): element is Clickable => element.type === Button);

const LOADING_LINE = `<p class="text-sm">${PLAYER_WORDS.loading}</p>`;
const SLOW_LINE = `<p class="mt-0.5 text-xs text-zinc-400">${PLAYER_WORDS.stillLoading}</p>`;

type ErrorLook = { readonly icon: string; readonly button: string; readonly buttonIcon: string };
// The icon and the button each error shows: Try again for a to c, Sign in for d.
const ERROR_LOOKS: Readonly<Record<PlayerError, ErrorLook>> = {
  a: { icon: "lucide-wifi-off", button: PLAYER_WORDS.tryAgain, buttonIcon: "lucide-rotate-ccw" },
  b: { icon: "lucide-cloud-off", button: PLAYER_WORDS.tryAgain, buttonIcon: "lucide-rotate-ccw" },
  c: { icon: "lucide-hourglass", button: PLAYER_WORDS.tryAgain, buttonIcon: "lucide-rotate-ccw" },
  d: { icon: "lucide-log-in", button: PLAYER_WORDS.signIn, buttonIcon: "lucide-log-in" },
};

describe("VideoOverlay", () => {
  it("renders an empty status element when there is nothing to say", () => {
    expect(render(NOTHING)).toBe('<div class="sr-only"><div role="status"></div></div>');
  });

  it("with nothing to say, nothing covers the video", () => {
    const classes = outerClasses(render(NOTHING));
    expect(classes).toContain("sr-only");
    expect(classes).not.toContain("inset-0");
  });

  // Task 4.2.10b: the frame under the loading words is unknown. It can be a poster, the black box,
  // or a paused frame, after a play on an expired session or a re-read while watching. So every
  // loading look has the wash and the pill: over black both all but vanish, and over a poster or a
  // bright frame they keep the words readable. The view says nothing of a poster, so these two
  // views are every loading render.
  it("the loading words sit in their pill over a dimmed cover, with or without a poster", () => {
    for (const slow of [false, true]) {
      const html = render(loading(slow));
      // The cover with its wash, and pointer events off, so clicks reach the browser's controls under it.
      expect(sorted(outerClasses(html))).toEqual(sorted([...COVER, "pointer-events-none", "bg-zinc-950/60"]));
      expect(svgClasses(html)).toEqual([["lucide", "lucide-loader-circle", "h-7", "w-7", "animate-spin", "text-primary"]]);
      expect(svgsIn(html).every((attributes) => attributes.includes('aria-hidden="true"'))).toBe(true);
      const status = statusOf(html);
      expect(sorted(status.classes)).toEqual(sorted(PILL));
      expect(status.inner).toBe(slow ? LOADING_LINE + SLOW_LINE : LOADING_LINE);
    }
  });

  it("adds the slow line when slow", () => {
    expect(statusOf(render(loading(true))).inner).toBe(LOADING_LINE + SLOW_LINE);
    expect(render(loading(false))).not.toContain(PLAYER_WORDS.stillLoading);
  });

  it("each error shows its icon, its words and one button", () => {
    const shown = ERRORS.map((error) => {
      const html = render(failed(error));
      return {
        error,
        icons: svgClasses(html),
        status: statusOf(html).inner,
        buttons: html.split("<button").length - 1,
        button: visibleText(html.slice(html.indexOf("<button"))),
      };
    });
    expect(shown).toEqual(ERRORS.map((error) => {
      const { title, detail } = PLAYER_WORDS.errors[error];
      const look = ERROR_LOOKS[error];
      return {
        error,
        icons: [["lucide", look.icon, "h-7", "w-7", "text-primary"], ["lucide", look.buttonIcon, "h-3.5", "w-3.5"]],
        status: `<p class="text-sm font-medium">${escaped(title)}</p><p class="mt-0.5 text-xs text-zinc-400">${escaped(detail)}</p>`,
        buttons: 1,
        button: look.button,
      };
    }));
  });

  it("an error covers the whole box in solid black, and its button takes clicks", () => {
    for (const error of ERRORS) {
      const html = render(failed(error));
      // The cover in solid black, with pointer events on and nothing sr-only.
      expect(sorted(outerClasses(html))).toEqual(sorted([...COVER, "bg-zinc-950"]));
      expect(statusOf(html).classes).toEqual([]);
      expect(svgsIn(html).every((attributes) => attributes.includes('aria-hidden="true"'))).toBe(true);
      const button = /<button([^>]*)>/.exec(html)?.[1] ?? "";
      expect(button).toContain('type="button"');
      // A small white button: Button has no variant for dark backgrounds, so the classes override its primary look.
      expect(classesIn(button)).toEqual(expect.arrayContaining(["h-8", "text-xs", "bg-white", "text-zinc-900", "hover:bg-zinc-100"]));
      expect(classesIn(button)).not.toContain("bg-primary");
    }
  });

  // Task 4.2.10a: under the high-contrast preference, globals.css darkens muted greys for a white
  // page, which would turn the slow line and each error's detail dark grey on black. On the cover
  // itself, the outer element, the marker encloses every word of each look that shows, and the rule
  // keeps the greys inside it light (high-contrast-dark-surfaces.test.ts checks the rule).
  it("the overlay's cover carries the dark-surface marker", () => {
    const looks = [loading(false), loading(true), ...ERRORS.map(failed)];
    expect(looks.filter((view) => !outerClasses(render(view)).includes("on-dark"))).toEqual([]);
  });

  it("the button sits outside the status element", () => {
    for (const error of ERRORS) {
      const html = render(failed(error));
      const status = statusOf(html);
      expect(status.inner).not.toContain("<button");
      expect(html.indexOf("<button")).toBeGreaterThan(html.indexOf(status.inner) + status.inner.length);
    }
  });

  it("shows no status code or server detail", () => {
    for (const error of ERRORS) {
      const { title, detail } = PLAYER_WORDS.errors[error];
      // renderToStaticMarkup writes ' as &#x27;, whose digits are no status code, so it is read back first.
      const text = visibleText(render(failed(error))).replace(/&#x27;/g, "'");
      expect(text).toBe(`${title} ${detail} ${ERROR_LOOKS[error].button}`);
      expect(text).not.toMatch(/\d/);
    }
  });

  it("Try again and Sign in call their handlers", () => {
    for (const error of ERRORS) {
      const handlers = { onTryAgain: jest.fn(), onSignIn: jest.fn() };
      const buttons = buttonsIn(failed(error), handlers);
      expect(buttons).toHaveLength(1);
      // A stand-in for the click event React passes. The handler is still called with nothing, so
      // the event never reaches the player's own handlers.
      buttons[0].props.onClick({ type: "click" });
      const [pressed, untouched] = error === "d" ? [handlers.onSignIn, handlers.onTryAgain] : [handlers.onTryAgain, handlers.onSignIn];
      expect(pressed.mock.calls).toEqual([[]]);
      expect(untouched).not.toHaveBeenCalled();
    }
  });

  // D11: screen readers announce a change inside a live region that is already on the page, so the
  // status element must outlive every change of state. React keeps an element of the same type in
  // the same place among its siblings, and an absent icon or button still holds its place. Neither
  // the outer element nor the status element has a key: a key that changed with the state would
  // make React remount them, and a fresh live region that already holds its words is often silent.
  it("keeps one status element in the same place in every state, so React never remounts it", () => {
    const places = EVERY_VIEW.map((view) => {
      const outer = VideoOverlay({ view, ...QUIET });
      const children: ReactNode = outer.props.children;
      const slots: readonly ReactNode[] = Array.isArray(children) ? children : [children];
      const status = slots[1];
      return [
        outer.type,
        outer.key,
        slots.length,
        isValidElement<{ readonly role?: string }>(status) ? [status.type, status.key, status.props.role] : null,
      ];
    });
    expect(places).toEqual(EVERY_VIEW.map(() => ["div", null, 3, ["div", null, "status"]]));
  });

  it("renders every state without a word on the console", () => {
    const spies = (["log", "warn", "error"] as const).map((method) => jest.spyOn(console, method).mockImplementation(ignore));
    try {
      EVERY_VIEW.forEach(render);
      expect(spies.map((spy) => spy.mock.calls)).toEqual([[], [], []]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
