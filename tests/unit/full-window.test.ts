// FullWindow (task E.R-F, browser pass ER1-F1 and ER1-F2, 10 Dec): the full-window surfaces the lesson form opens draw
// into the page's body, out of the lesson list, whose framer-motion layout transform became their containing block and
// shrank the video editor into the list for up to a second; and the page behind one does not scroll while it is open.
// As the body's last child a surface comes after the whole page in the Tab order, so focus moves into it as it opens and
// back to the control that opened it as it closes (E.R-F part 2, the round's finding R2).
// Node has no DOM, so a stand-in document is put on the global object and taken away again, createPortal is a stand-in
// whose target the tests read, and FullWindow's lifecycle runs by hand as React runs it in a browser: a render, the
// wrapper's ref set to a stand-in element, componentDidMount, any later renders, then componentWillUnmount. A stand-in
// element takes focus as a browser's does: only while it is in the page, enabled and drawn. A stand-in timer runs what
// it was handed only when a test says, in the order it was set, as a browser runs timers of one delay.
// The Record tab's older editor needs a browser and every test stands in for it, so its source is read with typescript.
import { join } from "node:path";
import * as React from "react";
import { createElement, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { functionNamed, importedNames, parsePage, statementsOf, tagged } from "./fixtures/page-ast";
import { FullWindow, focusInto, lockPageScroll } from "@/components/ui/full-window";

// The hooks the shells' tests stand in for (lesson-video-editor*.test.ts, caption-editor.test.ts), each named here as it
// is asked for and then run as React's own. FullWindow asks for none, or those tests would see it among the editor's.
// Named mock* so Jest lets the factory below use it.
const mockAsked: string[] = [];

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  const watched = (name: "useEffect" | "useMemo" | "useReducer" | "useRef" | "useState") => (...args: unknown[]): unknown => {
    mockAsked.push(name);
    return (actual[name] as (...args: unknown[]) => unknown)(...args);
  };
  return {
    ...actual,
    useEffect: watched("useEffect"), useMemo: watched("useMemo"), useReducer: watched("useReducer"), useRef: watched("useRef"), useState: watched("useState"),
  };
});

jest.mock("react-dom", () => ({ ...jest.requireActual<typeof import("react-dom")>("react-dom"), createPortal: jest.fn(() => null) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const OLDER_EDITOR = join(__dirname, "..", "..", "src", "components", "tutor", "video-editor.tsx");
// What FullWindow asks the page: the controls Tab can reach, and whether one is hidden from screen readers. A stand-in
// can't read a selector, so it answers these two only, spelled as they are here.
const CONTROLS = "button, a[href], input, select, textarea, [tabindex]";
const ARIA_HIDDEN = '[aria-hidden="true"]';

/** A stand-in page: a body to draw into, the root element whose overflow the lock sets, and the element with focus. */
type Page = {
  readonly body: { readonly nodeName: string };
  readonly documentElement: { readonly style: { overflow: string } };
  activeElement: unknown;
};
const pageWith = (overflow: string): Page => {
  const body = { nodeName: "BODY" };
  return { body, documentElement: { style: { overflow } }, activeElement: body };
};

/** A stand-in element: a control in a surface, or the button that opened one. */
type Stand = {
  readonly name: string;
  readonly tabIndex: number;
  isConnected: boolean;
  disabled: boolean;
  readonly focus: jest.Mock;
  readonly closest: (selector: string) => unknown;
};
/** How a stand-in is drawn: out of the Tab order, disabled, hidden, or hidden from screen readers, on it or around it. */
type Look = { readonly tabIndex?: number; readonly disabled?: boolean; readonly hidden?: boolean; readonly ariaHidden?: "on it" | "around it" };
const ARIA_HIDDEN_GROUP = { name: "an aria-hidden group" };

function elementOn(page: Page, name: string, look: Look = {}): Stand {
  const element: Stand = {
    name,
    tabIndex: look.tabIndex ?? 0,
    isConnected: true,
    disabled: look.disabled ?? false,
    // A browser focuses an element only while it is in the page, enabled and drawn.
    focus: jest.fn(() => {
      if (element.isConnected && !element.disabled && look.hidden !== true) page.activeElement = element;
    }),
    // The nearest aria-hidden element: itself, a group around it, or none. Asked anything else, a stand-in finds nothing.
    closest: (selector) => {
      if (selector !== ARIA_HIDDEN || look.ariaHidden === undefined) return null;
      return look.ariaHidden === "on it" ? element : ARIA_HIDDEN_GROUP;
    },
  };
  return element;
}

/** A stand-in surface: FullWindow's wrapper in the body, holding these controls in order. */
type Root = { readonly querySelectorAll: jest.Mock; readonly contains: (node: unknown) => boolean };
function rootOf(...controls: Stand[]): Root {
  const root: Root = {
    querySelectorAll: jest.fn((selector: string) => (selector === CONTROLS ? controls : [])),
    contains: (node) => node === root || controls.some((control) => control === node),
  };
  return root;
}

/** A stand-in for setTimeout: it keeps each call and its delay, and runs the calls in order when a test says. */
type Timers = { readonly setTimer: (run: () => void, ms: number) => void; readonly delays: number[]; readonly run: () => void };
function timers(): Timers {
  const waiting: (() => void)[] = [];
  const delays: number[] = [];
  return {
    setTimer: (run, ms) => {
      waiting.push(run);
      delays.push(ms);
    },
    delays,
    run: () => waiting.splice(0).forEach((call) => call()),
  };
}

const asElement = (root: Root): Element => root as unknown as Element;
const asDocument = (page: Page): Document => page as unknown as Document;
/** Who has focus, by name: a stand-in's own, or the body's. */
const named = (node: unknown): string => {
  const { name, nodeName } = (node ?? {}) as { readonly name?: string; readonly nodeName?: string };
  return name ?? nodeName ?? "";
};

/** Runs act with the stand-in on the global object as its document, then takes it away again: node has none. */
function withDocument<T>(standIn: object, act: () => T): T {
  Object.defineProperty(globalThis, "document", { configurable: true, value: standIn });
  try {
    return act();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
}

const DIALOG = createElement("div", { role: "dialog" }, "Edit captions");
const PANEL = createElement("div", { "aria-hidden": "true", className: "fixed inset-0 z-[100] !mt-0 bg-background" });
const drawn = (): string => renderToStaticMarkup(createElement(FullWindow, null, DIALOG));

/** The element the last render handed createPortal: FullWindow's wrapper. */
function lastWrapper(): ReactElement {
  const calls = jest.mocked(createPortal).mock.calls;
  return calls[calls.length - 1][0] as ReactElement;
}
/** The ref FullWindow gives its wrapper, which React sets to the wrapper's element. */
const refOf = (wrapper: ReactElement): { current: unknown } => (wrapper as unknown as { readonly ref: { current: unknown } }).ref;

/** Opens a surface as React does in a browser: its first render, its wrapper's ref set to the element, componentDidMount. */
function mount(page: Page, root: Root, children: ReactNode = DIALOG): FullWindow {
  const surface = new FullWindow({ children });
  withDocument(page, () => {
    surface.render();
    refOf(lastWrapper()).current = root;
    surface.componentDidMount();
  });
  return surface;
}
const unmount = (page: Page, surface: FullWindow): void => withDocument(page, () => surface.componentWillUnmount());

beforeEach(() => {
  jest.mocked(createPortal).mockClear();
  mockAsked.length = 0;
});

describe("FullWindow: out of the lesson list, into the page's body (ER1-F1)", () => {
  it("with a document, its children go to the page's body through createPortal in a wrapper with no box, and nothing draws in place", () => {
    const page = pageWith("");
    const markup = withDocument(page, drawn);
    const calls = jest.mocked(createPortal).mock.calls;
    const wrapper = calls[0]?.[0] as ReactElement;
    // display: contents, since every surface inside is position: fixed; and the children themselves, not a copy.
    const held = (wrapper.props as { readonly children?: unknown }).children === DIALOG;
    expect([markup, calls.length, renderToStaticMarkup(wrapper), held, calls[0]?.[1] === page.body])
      .toEqual(["", 1, '<div class="contents"><div role="dialog">Edit captions</div></div>', true, true]);
  });

  it("without a document, as in a server render or a test in node, its children draw in place", () => {
    expect(typeof document).toBe("undefined");
    expect([drawn(), jest.mocked(createPortal).mock.calls]).toEqual(['<div role="dialog">Edit captions</div>', []]);
  });

  it("with a document that has no body, such as a test's stand-in, its children draw in place", () => {
    expect([withDocument({ nodeName: "#document" }, drawn), jest.mocked(createPortal).mock.calls]).toEqual(['<div role="dialog">Edit captions</div>', []]);
  });

  it("asks React for no hook, in the body or in place, so the shells' tests, which stand in for React's hooks, never see it", () => {
    withDocument(pageWith(""), drawn);
    drawn();
    expect(mockAsked).toEqual([]);
  });
});

describe("lockPageScroll: the page behind a full-window surface does not scroll (ER1-F2)", () => {
  it("sets the page's overflow to hidden, and its unlock gives the page its own value back", () => {
    const page = pageWith("scroll");
    const unlock = withDocument(page, lockPageScroll);
    const locked = page.documentElement.style.overflow;
    unlock();
    expect([locked, page.documentElement.style.overflow]).toEqual(["hidden", "scroll"]);
  });

  it("with two open at once the page stays locked until the last one closes, whichever closes first, then gets its own value back", () => {
    for (const first of [0, 1]) {
      const page = pageWith("auto");
      const unlocks = withDocument(page, () => [lockPageScroll(), lockPageScroll()]);
      unlocks[first]();
      const between = page.documentElement.style.overflow;
      unlocks[1 - first]();
      expect([first, between, page.documentElement.style.overflow]).toEqual([first, "hidden", "auto"]);
    }
  });

  it("an unlock that runs twice counts once", () => {
    const page = pageWith("");
    const [first, second] = withDocument(page, () => [lockPageScroll(), lockPageScroll()]);
    first();
    first();
    const between = page.documentElement.style.overflow;
    second();
    expect([between, page.documentElement.style.overflow]).toEqual(["hidden", ""]);
  });
});

describe("focusInto: focus moves into a full-window surface as it opens (E.R-F part 2, finding R2)", () => {
  it("focus goes to the first control in it that Tab reaches, of the buttons, links, form fields and tabindexes it holds", () => {
    const page = pageWith("");
    page.activeElement = elementOn(page, "Edit video");
    const [close, play] = [elementOn(page, "Close"), elementOn(page, "Play")];
    const root = rootOf(close, play);
    focusInto(asElement(root), asDocument(page), jest.fn());
    expect([named(page.activeElement), root.querySelectorAll.mock.calls, play.focus.mock.calls.length]).toEqual(["Close", [[CONTROLS]], 0]);
  });

  it("passes over a control that is disabled, hidden, out of the Tab order (tabindex -1) or aria-hidden, on it or around it", () => {
    const page = pageWith("");
    page.activeElement = elementOn(page, "Edit video");
    const passedOver = [
      elementOn(page, "disabled", { disabled: true }),
      elementOn(page, "hidden", { hidden: true }),
      elementOn(page, "tabindex -1", { tabIndex: -1 }),
      elementOn(page, "aria-hidden", { ariaHidden: "on it" }),
      elementOn(page, "in an aria-hidden group", { ariaHidden: "around it" }),
    ];
    focusInto(asElement(rootOf(...passedOver, elementOn(page, "Close"))), asDocument(page), jest.fn());
    expect(named(page.activeElement)).toBe("Close");
  });

  it("with no control Tab reaches, as on the caption editor's aria-hidden loading panel, focus stays where it is", () => {
    const page = pageWith("");
    page.activeElement = elementOn(page, "Edit captions");
    focusInto(asElement(rootOf()), asDocument(page), jest.fn());
    focusInto(asElement(rootOf(elementOn(page, "tabindex -1", { tabIndex: -1 }), elementOn(page, "disabled", { disabled: true }))), asDocument(page), jest.fn());
    expect(named(page.activeElement)).toBe("Edit captions");
  });
});

describe("the call focusInto gives back: focus goes back as the surface closes (E.R-F part 2, finding R2)", () => {
  /** A surface opened from Edit video, focus on its Close as focusInto left it, the call that closes it, and its timers. */
  function opened(): { readonly page: Page; readonly opener: Stand; readonly back: () => void; readonly later: Timers } {
    const page = pageWith("");
    const opener = elementOn(page, "Edit video");
    page.activeElement = opener;
    const later = timers();
    const back = focusInto(asElement(rootOf(elementOn(page, "Close"), elementOn(page, "Play"))), asDocument(page), later.setTimer);
    return { page, opener, back, later };
  }

  it("from inside the surface, focus goes back to the control that opened it at once, with no second look", () => {
    const { page, back, later } = opened();
    const inside = named(page.activeElement);
    back();
    expect([inside, named(page.activeElement), later.delays]).toEqual(["Close", "Edit video", []]);
  });

  it("from the body, where focus falls when the control that had it goes away, focus goes back too", () => {
    const { page, back } = opened();
    page.activeElement = page.body;
    back();
    expect(named(page.activeElement)).toBe("Edit video");
  });

  it("from anywhere else, where the person moved it on purpose, focus stays, and still stays at a second look once the timers set before have run", () => {
    const { page, opener, back, later } = opened();
    elementOn(page, "a field in the page behind").focus();
    back();
    later.run();
    expect([named(page.activeElement), opener.focus.mock.calls.length, later.delays]).toEqual(["a field in the page behind", 0, [0]]);
  });

  it("from a box the surface opened, as the leave question's: once the box has gone and focus has fallen to the body, focus goes back to the control that opened it", () => {
    const { page, back, later } = opened();
    // askConfirm keeps the control that has focus, Close, and its box's Leave button takes focus.
    const close = page.activeElement as Stand;
    const leave = elementOn(page, "Leave");
    leave.focus();
    // Leave answered, the box sets its timer first: it goes, focus falls to the body, and it focuses the control it kept.
    later.setTimer(() => {
      leave.isConnected = false;
      page.activeElement = page.body;
      close.focus();
    }, 0);
    // Then the surface closes in the same click, with focus still on Leave, and React takes it out of the page.
    back();
    close.isConnected = false;
    const asItCloses = named(page.activeElement);
    later.run();
    expect([asItCloses, named(page.activeElement), later.delays]).toEqual(["Leave", "Edit video", [0, 0]]);
  });

  it("with the control that opened it gone from the page, focus is left as it falls and nothing is focused instead", () => {
    const { page, opener, back } = opened();
    opener.isConnected = false;
    back();
    expect([named(page.activeElement), opener.focus.mock.calls.length]).toEqual(["Close", 0]);
  });

  it("with the control that opened it unable to take focus, as Edit video while a version is made, focus is left as it falls", () => {
    const { page, opener, back } = opened();
    opener.disabled = true;
    back();
    expect(named(page.activeElement)).toBe("Close");
  });

  it("with nothing focused as it opened, closing it moves nothing", () => {
    const page = pageWith("");
    page.activeElement = null;
    const back = focusInto(asElement(rootOf(elementOn(page, "Close"))), asDocument(page), jest.fn());
    back();
    expect(named(page.activeElement)).toBe("Close");
  });
});

describe("FullWindow's opening and closing, as React runs them in a browser (ER1-F2; E.R-F part 2, finding R2)", () => {
  // FullWindow hands focusInto the page's own setTimeout: Jest's stand-in here, which runs timers of one delay in the
  // order they were set, as a browser does.
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("opening it locks the page's scroll and moves focus in; closing it unlocks the page and gives focus back", () => {
    const page = pageWith("scroll");
    page.activeElement = elementOn(page, "Edit video");
    const surface = mount(page, rootOf(elementOn(page, "Close")));
    const open = [page.documentElement.style.overflow, named(page.activeElement)];
    unmount(page, surface);
    expect([open, [page.documentElement.style.overflow, named(page.activeElement)]]).toEqual([["hidden", "Close"], ["scroll", "Edit video"]]);
  });

  it("a re-render of an open surface moves focus no more: its wrapper keeps one ref, and only its opening moves focus", () => {
    const page = pageWith("");
    page.activeElement = elementOn(page, "Edit video");
    const [close, play] = [elementOn(page, "Close"), elementOn(page, "Play")];
    const surface = mount(page, rootOf(close, play));
    const ref = refOf(lastWrapper());
    play.focus();
    // React re-renders an open surface as its parent does: render, then componentDidUpdate where there is one.
    const sameRef = [1, 2].map(() => withDocument(page, () => {
      surface.render();
      surface.componentDidUpdate?.(surface.props, surface.state);
      return refOf(lastWrapper()) === ref;
    }));
    const focused = [named(page.activeElement), close.focus.mock.calls.length];
    unmount(page, surface);
    expect([sameRef, focused, named(page.activeElement)]).toEqual([[true, true], ["Play", 1], "Edit video"]);
  });

  it("the loading panel, then the caption editor it gives way to: focus ends in the editor, and goes back to Edit captions as it closes", () => {
    const page = pageWith("auto");
    page.activeElement = elementOn(page, "Edit captions");
    // The panel is aria-hidden and holds no control, so focus stays on Edit captions under it.
    const panel = mount(page, rootOf(), PANEL);
    const underPanel = named(page.activeElement);
    // React swaps them in one commit: the panel closes first, then the editor opens.
    unmount(page, panel);
    const editor = mount(page, rootOf(elementOn(page, "Close"), elementOn(page, "Add a caption")));
    // The panel closed with focus on Edit captions, outside it, so it looks once more after the timers set before: by
    // then focus is in the editor, not on the body, and stays there.
    jest.advanceTimersByTime(0);
    const inEditor = [named(page.activeElement), page.documentElement.style.overflow];
    unmount(page, editor);
    expect([underPanel, inEditor, named(page.activeElement), page.documentElement.style.overflow])
      .toEqual(["Edit captions", ["Close", "hidden"], "Edit captions", "auto"]);
  });

  it("closing it through the leave question, whose box has focus as React takes the surface away, gives focus back to Edit video once the box has gone", () => {
    const page = pageWith("");
    page.activeElement = elementOn(page, "Edit video");
    const close = elementOn(page, "Close");
    const surface = mount(page, rootOf(close));
    // Escape with a cut made: askConfirm keeps the control with focus, Close, and its box's Leave button takes focus.
    const leave = elementOn(page, "Leave");
    leave.focus();
    // Enter on Leave: askConfirm sets a zero-delay timer that takes its box away, so focus falls to the body, and then
    // focuses the control it kept. In the same click the editor closes with focus still on Leave, and React removes it.
    setTimeout(() => {
      leave.isConnected = false;
      page.activeElement = page.body;
      close.focus();
    }, 0);
    unmount(page, surface);
    close.isConnected = false;
    const asItCloses = named(page.activeElement);
    jest.advanceTimersByTime(0);
    expect([asItCloses, named(page.activeElement)]).toEqual(["Leave", "Edit video"]);
  });

  it("with a document that has no body it draws in place: opening it still locks the page's scroll but moves no focus", () => {
    const opener = { name: "Edit video", focus: jest.fn() };
    const page = { nodeName: "#document", documentElement: { style: { overflow: "auto" } }, activeElement: opener };
    const surface = new FullWindow({ children: DIALOG });
    const inPlace = withDocument(page, () => surface.render());
    withDocument(page, () => surface.componentDidMount());
    const locked = page.documentElement.style.overflow;
    withDocument(page, () => surface.componentWillUnmount());
    expect([inPlace === DIALOG, locked, page.documentElement.style.overflow, named(page.activeElement), opener.focus.mock.calls.length, jest.mocked(createPortal).mock.calls.length])
      .toEqual([true, "hidden", "auto", "Edit video", 0, 0]);
  });
});

describe("the Record tab's older editor (video-editor.tsx), which the lesson form opens too", () => {
  it("draws its dialog through FullWindow, as VideoEditor's whole return, and its scroll stays its own", () => {
    const source = parsePage(OLDER_EDITOR);
    const statements = statementsOf(functionNamed(source, source, "VideoEditor"), source);
    const [dialog, returned] = statements.slice(-2);
    // The return's first 120 characters: all of it when it is right, and a short failure when it is not.
    expect([
      dialog.startsWith('const dialog = ( <div role="dialog" aria-label="Edit your video" className="fixed inset-0 z-[100] overflow-y-auto overscroll-contain bg-background text-zinc-900">'),
      returned.slice(0, 120),
    ]).toEqual([true, "return <FullWindow>{dialog}</FullWindow>;"]);
    expect([importedNames(source, "@/components/ui/full-window"), tagged(source, source, "FullWindow").length]).toEqual([["FullWindow"], 1]);
  });
});
