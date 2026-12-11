// The note under the player, or above a lesson that changed (plan task 4.2.10, decisions D7 and
// D16), from the real component. Jest runs in node, with no DOM, so the markup comes from
// renderToStaticMarkup, which drops event handlers: to fire Dismiss, a test calls the component as
// a function and walks the elements it returns. The look is the mock's (player.html 132-133 and
// 307-308); how screen readers announce it first shows in a browser, in task 4.2.17. In the whole
// player's full screen it sits over the picture instead (the owner's mock of 11 Dec, option B, P8).
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@/components/ui/button";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { PLAYER_WORDS } from "@/lib/player/player-words";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

// React passes a click event to onClick, so a test can pass a stand-in for one.
type Clickable = ReactElement<{ readonly onClick: (event?: unknown) => void }>;

const ignore = (): void => undefined;
const render = (message: string | null, className?: string): string =>
  renderToStaticMarkup(createElement(VideoNote, { message, onDismiss: ignore, className }));
const renderOver = (message: string | null): string => renderToStaticMarkup(createElement(VideoNote, { message, onDismiss: ignore, overPicture: true }));

// The three notes the player shows: P5 under a replaced video, P6 b under one the tutor edited,
// and P7 above a lesson that changed.
const MESSAGES: readonly string[] = [PLAYER_WORDS.videoUpdated, PLAYER_WORDS.videoEdited, PLAYER_WORDS.lessonUpdated];
const NOTE_LOOK = "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm text-zinc-800";
// P8 of the owner's mock of 11 Dec (player-controls.html, option B, .fsnote): over the picture, above
// the bar, 24 px from the left and 100 px from the bottom, at most 640 px wide and never past the
// screen's right edge, in a dark box at 88%, white words, marked for the high-contrast rules.
const OVER_PICTURE_LOOK = "absolute bottom-[100px] left-6 z-10 flex max-w-[min(640px,calc(100%-48px))] items-center gap-2.5"
  + " rounded-[14px] bg-zinc-950/[.88] py-1.5 pl-3.5 pr-1.5 text-sm text-white on-dark";

const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const classesIn = (attributes: string): readonly string[] => /\bclass="([^"]*)"/.exec(attributes)?.[1].split(" ") ?? [];

/** The status element's classes and what it holds. */
function statusOf(html: string): { readonly classes: readonly string[]; readonly inner: string } {
  const found = /<p([^>]*\brole="status"[^>]*)>(.*?)<\/p>/.exec(html);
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

describe("VideoNote", () => {
  // An empty string counts as nothing to say, so a note never shows a lone Dismiss.
  it("renders an empty status element and takes no space without a message", () => {
    for (const message of [null, ""]) {
      expect(render(message, "mt-3")).toBe('<div><p role="status"></p></div>');
    }
  });

  it("shows the message with Dismiss", () => {
    for (const message of MESSAGES) {
      const html = render(message, "mt-3");
      expect(classesIn(/^<div([^>]*)>/.exec(html)?.[1] ?? "").join(" ")).toBe(`${NOTE_LOOK} mt-3`);
      expect(visibleText(html)).toBe(`${message} ${PLAYER_WORDS.dismiss}`);
      expect(statusOf(html)).toEqual({ classes: ["flex-[1_1_140px]"], inner: message });
      const icon = /<svg([^>]*)>/.exec(html)?.[1] ?? "";
      expect(classesIn(icon)).toEqual(["lucide", "lucide-info", "h-4", "w-4", "flex-none", "text-primary"]);
      expect(icon).toContain('aria-hidden="true"');
      const button = /<button([^>]*)>/.exec(html)?.[1] ?? "";
      expect(button).toContain('type="button"');
      expect(classesIn(button)).toEqual(expect.arrayContaining(["text-zinc-700", "hover:bg-zinc-100", "h-8", "ml-auto"]));
      expect(html.split("<button").length - 1).toBe(1);
    }
  });

  it("takes the parent's spacing only while it shows", () => {
    expect(classesIn(/^<div([^>]*)>/.exec(render(PLAYER_WORDS.videoUpdated))?.[1] ?? "").join(" ")).toBe(NOTE_LOOK);
    expect(render(null, "mb-3")).not.toContain("mb-3");
  });

  it("Dismiss sits outside the status element and calls onDismiss", () => {
    const html = render(PLAYER_WORDS.videoUpdated);
    expect(statusOf(html).inner).not.toContain("<button");
    expect(html.indexOf("<button")).toBeGreaterThan(html.indexOf("</p>"));
    const onDismiss = jest.fn();
    const buttons = elementsIn(VideoNote({ message: PLAYER_WORDS.videoUpdated, onDismiss }))
      .filter((element): element is Clickable => element.type === Button);
    expect(buttons).toHaveLength(1);
    // A stand-in for the click event React passes. onDismiss is still called with nothing: the
    // parent hides the note and moves focus (D16), and needs no click event.
    buttons[0].props.onClick({ type: "click" });
    expect(onDismiss.mock.calls).toEqual([[]]);
  });

  // D7: the status element exists from mount, so screen readers announce the message when it
  // arrives. React keeps it because it stays a <p> in the same place, between the icon's and the
  // button's places, which hold their places even while empty. Neither the outer element nor the
  // status element has a key: a key that changed with the message would make React remount them,
  // and a fresh live region that already holds its words is often silent.
  it("keeps one status element in the same place with or without a message, so React never remounts it", () => {
    const places = [null, ...MESSAGES].map((message) => {
      const outer = VideoNote({ message, onDismiss: ignore });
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
    expect(places).toEqual([null, ...MESSAGES].map(() => ["div", null, 3, ["p", null, "status"]]));
  });

  describe("over the picture, in the whole player's full screen (P8)", () => {
    it("draws P8's dark box, with the icon in the theme's colour and Dismiss in white with a light edge", () => {
      for (const message of MESSAGES) {
        const html = renderOver(message);
        expect(classesIn(/^<div([^>]*)>/.exec(html)?.[1] ?? "").join(" ")).toBe(OVER_PICTURE_LOOK);
        expect(visibleText(html)).toBe(`${message} ${PLAYER_WORDS.dismiss}`);
        expect(statusOf(html)).toEqual({ classes: ["flex-[1_1_140px]"], inner: message });
        expect(classesIn(/<svg([^>]*)>/.exec(html)?.[1] ?? "")).toEqual(["lucide", "lucide-info", "h-4", "w-4", "flex-none", "text-primary"]);
        const button = classesIn(/<button([^>]*)>/.exec(html)?.[1] ?? "");
        expect(button).toEqual(expect.arrayContaining(["text-white", "border", "border-white/35", "hover:bg-white/10", "hover:text-white", "h-8", "ml-auto"]));
        expect(button).not.toEqual(expect.arrayContaining(["text-zinc-700"]));
      }
    });

    it("takes no space without a message, and keeps the status element where it is, Dismiss outside it", () => {
      expect([renderOver(null), renderOver("")]).toEqual(['<div><p role="status"></p></div>', '<div><p role="status"></p></div>']);
      const html = renderOver(PLAYER_WORDS.videoEdited);
      expect(html.indexOf("<button")).toBeGreaterThan(html.indexOf("</p>"));
      const onDismiss = jest.fn();
      const [button] = elementsIn(VideoNote({ message: PLAYER_WORDS.videoEdited, onDismiss, overPicture: true }))
        .filter((element): element is Clickable => element.type === Button);
      button.props.onClick({ type: "click" });
      expect(onDismiss.mock.calls).toEqual([[]]);
    });
  });

  it("renders without a word on the console", () => {
    const spies = (["log", "warn", "error"] as const).map((method) => jest.spyOn(console, method).mockImplementation(ignore));
    try {
      [null, ...MESSAGES].forEach((message) => render(message, "mt-3"));
      expect(spies.map((spy) => spy.mock.calls)).toEqual([[], [], []]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
