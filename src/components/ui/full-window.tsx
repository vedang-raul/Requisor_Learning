"use client";

// The full-window surfaces the lesson form opens draw into the page's body: the lesson video editor, the caption editor
// and the blank panel it shows while its code loads, and the Record tab's older editor. In place they sat in the lesson
// list, a framer-motion layout list: while it re-lays out (the tab coming back, a data change) its transform becomes the
// containing block of every position: fixed box inside it, and the editor shrank into the list for up to a second
// (browser pass ER1-F1, 10 Dec). The university theme is CSS variables on :root and the font is the body's, so the body
// keeps both, and React events still bubble through the React tree. While one is open the page behind it does not
// scroll (ER1-F2). As the body's last child it comes after the whole page in the Tab order, so focus moves into it as
// it opens and back to the control that opened it as it closes (E.R-F part 2, finding R2; the first half of 5.2c-L4).
import { Component, createElement, createRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

// How many surfaces are open, and the page's own overflow from before the first of them: the page stays locked until
// the last one closes, whichever that is, and then gets its own value back.
let openSurfaces = 0;
let pageOverflow = "";

/** Locks the page's scroll while a full-window surface is open. The call it returns unlocks it, once however often it runs. */
export function lockPageScroll(): () => void {
  const { style } = document.documentElement;
  if (openSurfaces === 0) pageOverflow = style.overflow;
  openSurfaces += 1;
  style.overflow = "hidden";
  let locked = true;
  return () => {
    if (!locked) return;
    locked = false;
    openSurfaces -= 1;
    if (openSurfaces === 0) style.overflow = pageOverflow;
  };
}

// The controls Tab can reach: a button, a link, a form field, or anything given a tabindex.
const CONTROLS = "button, a[href], input, select, textarea, [tabindex]";

/**
 * Moves focus into a full-window surface as it opens, onto the first control in it that Tab reaches, and gives back the
 * call that returns focus as it closes. A control out of the Tab order (a negative tabindex) or hidden from screen
 * readers (aria-hidden, on it or around it) is passed over, and so is one the browser won't focus, as a disabled or a
 * hidden one: the next is tried. With none, focus stays where it is, as on the caption editor's loading panel. setTimer
 * is the page's setTimeout, for the second look described below.
 */
export function focusInto(surface: Element, page: Document, setTimer: (run: () => void, ms: number) => unknown): () => void {
  const opener = page.activeElement as HTMLElement | null;
  for (const control of surface.querySelectorAll<HTMLElement>(CONTROLS)) {
    if (control.tabIndex < 0 || control.closest('[aria-hidden="true"]') !== null) continue;
    control.focus();
    if (page.activeElement === control) break;
  }
  // Back to the element that had focus before, while it is still in the page. One that can't take focus leaves it as it
  // falls.
  const back = (): void => {
    if (opener?.isConnected) opener.focus();
  };
  const fromBody = (): void => {
    if (page.activeElement === page.body) back();
  };
  // At once from inside the surface or from the body, where focus falls. From anywhere else, once more after the timers
  // already set, and then only from the body: the leave question's box has focus as the surface closes, and its own
  // zero-delay timer, set before, takes the box away and focuses the control it kept, gone with the surface, so focus
  // falls to the body. Focus the person moved on purpose is still off the body then, and is never taken from there.
  return () => {
    const now = page.activeElement;
    if (now === page.body || surface.contains(now)) back();
    else setTimer(fromBody, 0);
  };
}

/**
 * Its children in the page's body, with the page's scroll locked and focus moved in while it is open (focusInto). With
 * no body to draw into (a server render, or a test in node) they draw in place. The body is the same element for the
 * page's whole life, so every render chooses the same place and the subtree never moves or remounts. A class, so it
 * asks React for no hook: the shells' tests stand in for React's hooks and read each one asked for. React mounts and
 * unmounts it once each, so a re-render never moves focus. Open one only in the browser, after a tutor's action, as
 * every surface here opens: one open in a server render would draw in place there but in the body on the browser's
 * first render, which hydration can't match.
 */
export class FullWindow extends Component<{ readonly children: ReactNode }> {
  // Its wrapper in the body, with no box of its own (every surface inside is position: fixed): React sets it before
  // componentDidMount, and focusInto searches it.
  private readonly surface = createRef<HTMLDivElement>();
  // What opening it changed, undone as it closes. componentDidMount sets both, and React unmounts only what it mounted.
  private unlock!: () => void;
  private focusBack!: () => void;

  componentDidMount(): void {
    const surface = this.surface.current;
    this.unlock = lockPageScroll();
    // Drawn in place, with no body, it has no wrapper and no focus to move.
    this.focusBack = surface === null ? () => undefined : focusInto(surface, document, setTimeout);
  }

  componentWillUnmount(): void {
    this.unlock();
    this.focusBack();
  }

  render(): ReactNode {
    const { children } = this.props;
    const body = typeof document === "undefined" ? null : document.body;
    return body ? createPortal(createElement("div", { ref: this.surface, className: "contents" }, children), body) : children;
  }
}
