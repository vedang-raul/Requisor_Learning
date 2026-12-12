// The learner's control bar's captions menu, picture in picture and full screen, as the owner's
// approved mock of 11 Dec draws them (player-controls.html, option B): P6 a with the captions menu
// open, P6 b with Spanish chosen, Q3's picture-in-picture button, P7's compact bar on a phone held
// upright, and P8 with the whole player in full screen, the bar over the picture. Each is drawn from
// the real state through barFacts. playerBox is a plain function, so the tests render what it
// returns to markup, as a server would, and read its handlers and refs from the element tree. P7's
// compact bar is drawn from facts.compact, as the container reads the player's width (the board's
// review of step 2; player-bar-compact-view.test.ts), no longer from classes below Tailwind's sm breakpoint.
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { playerBox, type PlayerBoxProps } from "@/components/lesson/player-bar/bar-view";
import type { CaptionChoice } from "@/components/lesson/player-bar/captions-menu";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { BAR_HIDE_AFTER_MS } from "@/lib/player/bar-visibility";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** 7:02 into 41:05, as P6 a draws it. */
const P6: BarReading = Object.freeze({ time: 422, duration: 2465, bufferedEnd: 614, paused: false, volume: 0.7, muted: false, rate: 1 });
/** P8: 26:47 into 41:05. */
const P8: BarReading = Object.freeze({ ...P6, time: 1607, bufferedEnd: 1799 });
// P6's two tracks: the automatic English captions, and a machine translation by its proposed name.
const TRACKS: readonly CaptionChoice[] = [{ language: "en", label: "English" }, { language: "es", label: "Español (translated)" }];

const played = (reading: BarReading, pictureInPicture: boolean, ...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading, speeds: PLAYBACK_SPEEDS, pictureInPicture } as const, { type: "event", event: "play", reading } as const, ...updates,
].reduce(barReducer, initialBarState());

const VIDEO = createElement("video", { "data-stand-in": "video" });
// Changed on purpose: our Play over the poster has a handler of its own (D16), and so does the seek
// bar getting the focus. Changed on purpose again: our Play's keys, the seek bar losing the focus,
// and the box's focus coming and going have theirs. Changed on purpose for step 2: and the quality
// button and menu theirs (player-bar-quality-view.test.ts draws them; here no size is offered).
const HANDLER_NAMES: readonly (keyof BarHandlers)[] = [
  "onKeyDown", "onClick", "onPlay", "onBigPlay", "onBigPlayKey", "onBack", "onForward", "onSeek", "onSeekKey", "onSeekFocus", "onSeekBlur", "onMute",
  "onVolume", "onSpeedButton", "onSpeed", "onCaptionsButton", "onCaptions", "onQualityButton", "onQuality", "onMenuKey", "onPictureInPicture",
  "onFullScreen", "onBarFocus", "onBarBlur", "onBoxFocus", "onBoxBlur",
];
const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });

type DrawnAs = { readonly fullScreen?: boolean; readonly tracks?: readonly CaptionChoice[]; readonly look?: BarLook };

function propsFor(state: BarState, { fullScreen = false, tracks = TRACKS, look = "wide" }: DrawnAs = {}): PlayerBoxProps {
  const handlers = Object.fromEntries(HANDLER_NAMES.map((name) => [name, jest.fn()])) as unknown as BarHandlers;
  // Changed on purpose for step 2: the quality menu has its own refs too.
  const refs = { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() };
  // Changed on purpose for the board's review of step 2: the facts say whether the bar is the compact one, the wide one unless told.
  // Changed on purpose for board row FBQ-MID's view round: they say the bar's look of three, the wide one unless told; P7's compact bar is the phone look.
  return { facts: barFacts(state, false, fullScreen, look), handlers, refs, tracks, children: VIDEO };
}
const markupOf = (props: PlayerBoxProps): string => renderToStaticMarkup(createElement(Fragment, null, playerBox(props)));

const attr = (attrs: string, name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
const classesOf = (attrs: string): readonly string[] => (attr(attrs, "class") ?? "").split(" ");
const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const buttonsIn = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => ({
  name: attr(attrs, "aria-label") ?? textOf(inner), disabled: attrs.includes(' disabled=""'), attrs, inner,
}));
const named = (html: string, name: string) => {
  const found = buttonsIn(html).filter((button) => button.name === name);
  expect(found).toHaveLength(1);
  return found[0];
};
/** The attributes of the first div whose class list holds the class given. */
const divWith = (html: string, cls: string): string => [...html.matchAll(/<div([^>]*)>/g)].map(([, attrs]) => attrs).find((attrs) => classesOf(attrs).includes(cls)) ?? "";

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;
function elementsOf(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsOf);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsOf(node.props.children)];
}
const withProp = (tree: ReactNode, prop: string, value: unknown): AnyElement => {
  const found = elementsOf(tree).filter((element) => element.props[prop] === value);
  expect(found).toHaveLength(1);
  return found[0];
};
const refOf = (element: AnyElement): unknown => (element as unknown as { readonly ref: unknown }).ref;
/** The one button named so: the captions menu carries the button's name too. */
const buttonNamed = (tree: ReactNode, name: string): AnyElement => {
  const found = elementsOf(tree).filter((element) => element.type === "button" && element.props["aria-label"] === name);
  expect(found).toHaveLength(1);
  return found[0];
};

describe("P6: the captions menu", () => {
  const open = markupOf(propsFor(played(P6, true, { type: "menu", menu: "captions" })));
  const items = buttonsIn(open).filter(({ attrs }) => attr(attrs, "role") === "menuitemradio");

  it("a: its button is named Captions, says it opens a menu, and looks open", () => {
    const button = named(open, "Captions");
    expect([attr(button.attrs, "aria-haspopup"), attr(button.attrs, "aria-expanded")]).toEqual(["menu", "true"]);
    expect(classesOf(button.attrs)).toContain("bg-white/[.16]");
    expect(button.inner).toContain("lucide-captions");
  });

  it("a: is a menu named Captions under the heading Captions: Off, then each track by its label, Off ticked while captions are off", () => {
    expect(open).toMatch(/<div role="menu" aria-label="Captions" class="[^"]*"><p aria-hidden="true" class="[^"]*">Captions<\/p>/);
    expect(items.map(({ name }) => name)).toEqual(["Off", "English", "Español (translated)"]);
    expect(items.map(({ attrs }) => attr(attrs, "aria-checked"))).toEqual(["true", "false", "false"]);
    expect(items.map(({ inner }) => inner.includes("<svg"))).toEqual([true, false, false]);
    expect(items.map(({ attrs }) => attr(attrs, "tabindex"))).toEqual(["-1", "-1", "-1"]);
  });

  it("b: with Spanish chosen, the button has the line under it and the menu is closed", () => {
    const html = markupOf(propsFor(played(P6, true, { type: "captions", showing: "es" })));
    const button = named(html, "Captions");
    expect(attr(button.attrs, "aria-expanded")).toBe("false");
    expect(classesOf(button.attrs)).toEqual(expect.arrayContaining(["after:absolute", "after:inset-x-2", "after:bottom-[3px]", "after:h-0.5", "after:bg-white"]));
    expect(html).not.toContain('role="menu"');
    // Off, it has no line.
    expect(classesOf(named(markupOf(propsFor(played(P6, true))), "Captions").attrs)).not.toContain("after:bg-white");
  });

  it("a video without captions has no captions button", () => {
    expect(buttonsIn(markupOf(propsFor(played(P6, true), { tracks: [] }))).some(({ name }) => name === "Captions")).toBe(false);
  });

  it("hands each choice its language, Off null, the button and the keys to their handlers, and the menu's refs", () => {
    const props = propsFor(played(P6, true, { type: "menu", menu: "captions" }));
    const tree = playerBox(props);
    (buttonNamed(tree, "Captions").props.onClick as () => void)();
    elementsOf(tree).filter((element) => element.props.role === "menuitemradio").forEach((item) => (item.props.onClick as () => void)());
    const { onCaptionsButton, onCaptions } = props.handlers as unknown as Record<string, jest.Mock>;
    expect([onCaptionsButton.mock.calls.length, onCaptions.mock.calls]).toEqual([1, [[null], ["en"], ["es"]]]);
    const anchors = elementsOf(tree).filter((element) => element.props.onKeyDown === props.handlers.onMenuKey);
    expect(anchors.map(refOf)).toEqual([props.refs.captions.anchor, props.refs.speed.anchor]);
    expect(refOf(buttonNamed(tree, "Captions"))).toBe(props.refs.captions.button);
    expect(refOf(withProp(tree, "role", "menu"))).toBe(props.refs.captions.menu);
  });
});

describe("Q3: picture in picture", () => {
  it("shows where the browser offers it, after the speed, and waits for the first play, as P1 draws it", () => {
    const html = markupOf(propsFor(played(P6, true)));
    const pip = named(html, "Picture in picture");
    expect([pip.disabled, attr(pip.attrs, "aria-pressed")]).toEqual([false, "false"]);
    expect(html.indexOf('aria-label="Picture in picture"')).toBeGreaterThan(html.indexOf('aria-label="Speed: 1x"'));
    const before = markupOf(propsFor(barReducer(initialBarState(), { type: "attached", reading: { ...P6, paused: true }, speeds: PLAYBACK_SPEEDS, pictureInPicture: true })));
    expect(named(before, "Picture in picture").disabled).toBe(true);
  });

  it("is pressed while the video is in picture in picture, and hands its use to its handler", () => {
    const state = played(P6, true, { type: "event", event: "enterpictureinpicture", reading: P6 });
    expect(attr(named(markupOf(propsFor(state)), "Picture in picture").attrs, "aria-pressed")).toBe("true");
    const props = propsFor(state);
    (withProp(playerBox(props), "aria-label", "Picture in picture").props.onClick as () => void)();
    expect((props.handlers.onPictureInPicture as jest.Mock).mock.calls.length).toBe(1);
  });

  it("is left out where the browser doesn't offer it, as Firefox, which shows its own", () => {
    expect(markupOf(propsFor(played(P6, false)))).not.toContain("Picture in picture");
  });
});

// Changed on purpose for the board's review of step 2: the compact bar is drawn while facts.compact
// says so, from the player's width, where classes below Tailwind's sm breakpoint showed and hid its
// parts before. So the times under the seek bar are drawn on it alone, and the volume and picture in
// picture are left out of it, not hidden, as P7 a draws it: no Mute either.
describe("P7: on a phone held upright", () => {
  const html = markupOf(propsFor(played(P6, true), { look: "phone" }));

  it("is the compact bar: the times under the seek bar, and no volume or picture in picture", () => {
    const times = divWith(html, "justify-between");
    expect(classesOf(times)).toEqual(expect.arrayContaining(["flex", "justify-between"]));
    expect(html.indexOf(times)).toBeLessThan(html.indexOf('aria-label="Pause"'));
    expect(html).not.toMatch(/aria-label="(Picture in picture|Mute|Volume)"/);
    expect(divWith(markupOf(propsFor(played(P6, true))), "justify-between")).toBe("");
  });

  it("keeps play, back, forward, captions, speed and full screen in the row, in P7's order", () => {
    const shown = buttonsIn(html).filter(({ attrs }) => !classesOf(attrs).includes("hidden")).map(({ name }) => name);
    expect(shown).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds", "Captions", "Speed: 1x", "Full screen"]);
  });
});

describe("P8: the whole player in full screen", () => {
  const playing = played(P8, true);
  const html = markupOf(propsFor(playing, { fullScreen: true }));

  it("the player box fills the screen, and the bar sits over the picture's bottom, on a fade to black, with no fixed height", () => {
    expect(html.startsWith('<div tabindex="-1" class="relative h-full w-full focus:outline-none">')).toBe(true);
    const bar = classesOf(divWith(html, "on-dark"));
    expect(bar).toEqual(expect.arrayContaining(["absolute", "inset-x-0", "bottom-0", "z-10", "bg-gradient-to-b", "from-black/0", "to-black/[.84]", "px-5", "pb-2.5", "pt-11"]));
    expect(bar).not.toEqual(expect.arrayContaining(["top-full"]));
    expect(bar.some((cls) => cls.startsWith("h-") || cls.startsWith("sm:h-") || cls === "bg-zinc-950")).toBe(false);
  });

  it("names the full-screen button Exit full screen, with the exit icon, at the end of the row", () => {
    const exit = named(html, "Exit full screen");
    expect(exit.inner).toContain("lucide-minimize");
    expect(buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") !== "menuitemradio").map(({ name }) => name).slice(-1)).toEqual(["Exit full screen"]);
    expect(html).not.toContain('aria-label="Full screen"');
    const page = named(markupOf(propsFor(playing)), "Full screen");
    expect(page.inner).toContain("lucide-maximize");
  });

  // Changed on purpose: the hidden bar fades out by its opacity alone and takes no pointer, but its
  // controls stay in the tab order and before a screen reader. Hidden with visibility, Chrome and
  // Edge dropped a focus a mouse click had left in it to the page, where the player's keys stop, and
  // Tab from the video stepped past it. Keyboard focus coming into it shows it again (onBarFocus),
  // and a focus the mouse left there goes to the video as it hides (noteBarShown, bar-effects.ts).
  it("hides the bar, and the pointer over the picture, 3 seconds after the last activity while the video plays", () => {
    const idle = barReducer(barReducer(playing, { type: "activity", at: 10_000 }), { type: "tick", at: 10_000 + BAR_HIDE_AFTER_MS });
    const hidden = markupOf(propsFor(idle, { fullScreen: true }));
    expect(classesOf(divWith(hidden, "on-dark"))).toEqual(expect.arrayContaining(["pointer-events-none", "opacity-0"]));
    expect(classesOf(divWith(hidden, "on-dark")).filter((cls) => cls === "invisible" || cls.includes("visibility"))).toEqual([]);
    expect(hidden.startsWith('<div tabindex="-1" class="relative h-full w-full focus:outline-none cursor-none">')).toBe(true);
    // Shown, it has neither, and it fades in and out.
    expect(classesOf(divWith(html, "on-dark")).filter((cls) => cls === "opacity-0" || cls === "pointer-events-none")).toEqual([]);
    expect(classesOf(divWith(html, "on-dark"))).toEqual(expect.arrayContaining(["transition-opacity", "duration-300"]));
    // In the page the bar never hides, whatever the time.
    expect(classesOf(divWith(markupOf(propsFor(idle)), "on-dark"))).not.toContain("opacity-0");
  });

  it("hands the focus coming into the bar and leaving it to their handlers, in the page and in full screen", () => {
    for (const fullScreen of [false, true]) {
      const props = propsFor(playing, { fullScreen });
      const bar = elementsOf(playerBox(props)).filter((element) => String(element.props.className).includes("on-dark"));
      expect(bar.map((element) => [element.props.onFocus, element.props.onBlur])).toEqual([[props.handlers.onBarFocus, props.handlers.onBarBlur]]);
    }
  });

  it("the full-screen button hands its use to its handler", () => {
    const props = propsFor(playing, { fullScreen: true });
    (withProp(playerBox(props), "aria-label", "Exit full screen").props.onClick as () => void)();
    expect((props.handlers.onFullScreen as jest.Mock).mock.calls.length).toBe(1);
  });
});

describe("P2 with every button of this step", () => {
  it("draws them left to right as the mock does: pause, back, forward, mute, the time, captions, speed, picture in picture, full screen", () => {
    const html = markupOf(propsFor(played(P6, true)));
    const places = ['aria-label="Pause"', 'aria-label="Back 10 seconds"', 'aria-label="Forward 10 seconds"', 'aria-label="Mute"', "7:02 / 41:05",
      'aria-label="Captions"', 'aria-label="Speed: 1x"', 'aria-label="Picture in picture"', 'aria-label="Full screen"'].map((needle) => html.indexOf(needle));
    expect(places.every((place, index) => place > (index === 0 ? -1 : places[index - 1]))).toBe(true);
  });
});
