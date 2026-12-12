// The learner's control bar as the owner's approved mock of 11 Dec draws it (player-controls.html,
// option B, step 1): P1 before the first play, P2 playing 3:12 into a 41:05 lecture, and P3 with the
// speed menu open at 1.5x, each from the real state through barFacts. playerBox is a plain
// function, not a component, so the tests render what it returns to markup, as a server would, and
// read its handlers and refs from the element tree. The next step drew the captions,
// picture-in-picture and full-screen buttons in the slots it left: their frames (P6, Q3, P7, P8) are
// player-bar-screen-view.test.ts's, and here the video has no captions and no picture in picture, so
// the full-screen button alone joins each list. Step 2's quality button (P4, P5, P7) is
// player-bar-quality-view.test.ts's: here the quality port has offered no sizes, so there is none.
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { barHeight, barRoom } from "@/components/lesson/player-bar/bar-room";
import { playerBox, type PlayerBoxProps } from "@/components/lesson/player-bar/bar-view";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { speedChoices } from "@/lib/player/bar-speeds";
import { barFacts, barReducer, initialBarState, NO_READING, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const after = (...updates: readonly BarUpdate[]): BarState => updates.reduce(barReducer, initialBarState());
const attached = (reading: BarReading, speeds: readonly number[] = PLAYBACK_SPEEDS): BarUpdate => ({ type: "attached", reading, speeds });
const played = (reading: BarReading): BarUpdate => ({ type: "event", event: "play", reading });

/** P1: the poster, before the first play, the volume at 70%. */
const P1_STATE = after(attached({ ...NO_READING, volume: 0.7 }));
const P2_STATE = after(attached(P2), played(P2));
/** P3: 12:48 in, the learner chose 1.5x earlier and opened the menu again. */
const P3_STATE = barReducer(after(attached({ ...P2, time: 768, bufferedEnd: 960, rate: 1.5 }), played({ ...P2, time: 768, bufferedEnd: 960, rate: 1.5 })), { type: "menu", menu: "speed" });

const VIDEO = createElement("video", { "data-stand-in": "video" });
// Changed on purpose: our Play over the poster has a handler of its own, which moves the focus to
// the video (D16), and so does the seek bar getting the focus, which has it say where the video stands.
// Changed on purpose again: our Play hears its own keys too, the seek bar losing the focus lets its
// spoken value follow the video, and the box notes whether it holds the focus (D16).
// Changed on purpose for step 2: the quality button's and the quality menu's handlers join them.
const handlerNames: readonly (keyof BarHandlers)[] = [
  "onKeyDown", "onClick", "onPlay", "onBigPlay", "onBigPlayKey", "onBack", "onForward", "onSeek", "onSeekKey", "onSeekFocus", "onSeekBlur", "onMute",
  "onVolume", "onSpeedButton", "onSpeed", "onMenuKey", "onCaptionsButton", "onCaptions", "onQualityButton", "onQuality", "onPictureInPicture",
  "onFullScreen", "onBarFocus", "onBarBlur", "onBoxFocus", "onBoxBlur",
];
const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });

// Changed on purpose for the next step: each menu has its own refs, and the box takes the video's caption tracks, none here.
// Changed on purpose for step 2: the quality menu has its own refs too.
function propsFor(state: BarState, extra: Partial<PlayerBoxProps> = {}, covered = false): PlayerBoxProps {
  const handlers = Object.fromEntries(handlerNames.map((name) => [name, jest.fn()])) as unknown as BarHandlers;
  const refs = { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() };
  return { facts: barFacts(state, covered), handlers, refs, tracks: [], children: VIDEO, ...extra };
}
const markupOf = (props: PlayerBoxProps): string => renderToStaticMarkup(createElement(Fragment, null, playerBox(props)));

/** An attribute's value in a tag's attributes, or null without it. */
const attr = (attrs: string, name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** Each button: its name, whether it is disabled, and its text. */
const buttonsIn = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => ({
  name: attr(attrs, "aria-label") ?? textOf(inner), disabled: attrs.includes(" disabled=\"\""), attrs, inner,
}));
const inputsIn = (html: string): readonly string[] => [...html.matchAll(/<input([^>]*)\/?>/g)].map(([, attrs]) => attrs);
const inputNamed = (html: string, name: string): string => {
  const found = inputsIn(html).filter((attrs) => attr(attrs, "aria-label") === name);
  expect(found).toHaveLength(1);
  return found[0];
};

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;
/** Every element in the tree playerBox returns, depth first. */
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

describe("P1: before the first play", () => {
  const html = markupOf(propsFor(P1_STATE));

  it("puts our Play button over the poster, after the video and before the bar, with no loading ring", () => {
    const [big] = buttonsIn(html);
    expect([big.name, big.disabled]).toEqual(["Play", false]);
    expect(html.indexOf('data-stand-in="video"')).toBeLessThan(html.indexOf(big.attrs));
    expect(attr(big.attrs, "class")).toContain("rounded-full");
    expect(html).not.toMatch(/animate-spin|role="status"/);
  });

  // Changed on purpose for the next step: full screen comes last, and works before the first play (P1 waits only back, forward, the seek bar and picture in picture).
  it("draws the bar's buttons as P1 does: Play, back and forward waiting, mute, the speed at 1x, and full screen", () => {
    expect(buttonsIn(html).slice(1).map(({ name, disabled }) => [name, disabled])).toEqual([
      ["Play", false], ["Back 10 seconds", true], ["Forward 10 seconds", true], ["Mute", false], ["Speed: 1x", false], ["Full screen", false],
    ]);
  });

  it("reads 0:00, with the seek bar off: drawn, hidden from screen readers, and no slider", () => {
    // Changed on purpose for the board's review of step 2: the wide bar no longer draws the compact
    // bar's times under the seek bar, hidden in CSS (P7's are player-bar-compact-view.test.ts's).
    expect(textOf(html)).toBe("10 10 0:00 1x");
    expect(inputsIn(html).map((attrs) => attr(attrs, "aria-label"))).toEqual(["Volume"]);
    expect(html).not.toContain("Video position");
    expect(html).toMatch(/<div aria-hidden="true" class="[^"]*opacity-45[^"]*">/);
  });

  it("hides our Play while the container's loading or error look covers the picture", () => {
    expect(buttonsIn(markupOf(propsFor(P1_STATE, {}, true))).map(({ name }) => name)).toEqual([
      "Play", "Back 10 seconds", "Forward 10 seconds", "Mute", "Speed: 1x", "Full screen",
    ]);
  });
});

describe("P2: playing", () => {
  const html = markupOf(propsFor(P2_STATE));

  // Changed on purpose for the next step: full screen comes last.
  it("names each control as P2's Words line does, left to right, with nothing waiting", () => {
    expect(buttonsIn(html).map(({ name, disabled }) => [name, disabled])).toEqual([
      ["Pause", false], ["Back 10 seconds", false], ["Forward 10 seconds", false], ["Mute", false], ["Speed: 1x", false], ["Full screen", false],
    ]);
    const mute = buttonsIn(html)[3];
    expect(attr(mute.attrs, "aria-pressed")).toBe("false");
    expect(buttonsIn(html).every(({ attrs }) => attr(attrs, "type") === "button")).toBe(true);
  });

  // Changed on purpose for the board's review of step 2: the two times under the seek bar are the
  // compact bar's alone, drawn only on it (P7 a, player-bar-compact-view.test.ts), not hidden in CSS here.
  it("reads the time as 3:12 / 41:05 in the row, and draws no times under the seek bar", () => {
    expect(textOf(html)).toBe("10 10 3:12 / 41:05 1x");
  });

  it("gives the seek bar the mock's values: whole seconds, and the spoken position", () => {
    const seek = inputNamed(html, "Video position");
    expect(["type", "min", "max", "step", "value", "aria-valuetext"].map((name) => attr(seek, name))).toEqual([
      "range", "0", "2465", "1", "192", "3 minutes 12 seconds of 41 minutes 5 seconds",
    ]);
  });

  // WCAG 2.5.8 asks 24 px for a target, and the 16 px strip was hard to hit on a phone. The seek
  // bar's input is 24 px high, centred on the same 4 px drawn track, 8 px down its 16 px row, with
  // its 12 px thumb in the middle, so the look doesn't change. The volume keeps its 16 px, and no
  // input carries two heights, which Tailwind would order by its own scale.
  it("gives the seek bar a 24 px target centred on its drawn track, and the volume its own 16 px", () => {
    // The markup writes each & of a class as &amp;.
    const classes = (name: string): readonly string[] => (attr(inputNamed(html, name), "class") ?? "").replace(/&amp;/g, "&").split(" ");
    const starting = (name: string, prefix: string): readonly string[] => classes(name).filter((cls) => cls.startsWith(prefix));
    expect([starting("Video position", "h-"), starting("Volume", "h-")]).toEqual([["h-6"], ["h-4"]]);
    expect(classes("Video position")).toEqual(expect.arrayContaining(["absolute", "-top-1", "[&::-webkit-slider-thumb]:h-3"]));
    expect(classes("Video position")).not.toContain("top-0");
    expect([starting("Video position", "[&::-webkit-slider-runnable-track]:h-"), starting("Volume", "[&::-webkit-slider-runnable-track]:h-")])
      .toEqual([["[&::-webkit-slider-runnable-track]:h-6"], ["[&::-webkit-slider-runnable-track]:h-4"]]);
    expect(starting("Video position", "[&::-webkit-slider-thumb]:mt-")).toEqual(["[&::-webkit-slider-thumb]:mt-1.5"]);
  });

  it("draws the loaded part and the watched part at the mock's widths, under the slider", () => {
    expect(html.indexOf('style="width:15.58%"')).toBeGreaterThan(-1);
    expect(html.indexOf('style="width:7.79%"')).toBeGreaterThan(html.indexOf('style="width:15.58%"'));
    expect(html.indexOf('aria-label="Video position"')).toBeGreaterThan(html.indexOf('style="width:7.79%"'));
  });

  it("gives the volume slider 0 to 100 in steps of 5, at 70, with its fill", () => {
    const volume = inputNamed(html, "Volume");
    expect(["type", "min", "max", "step", "value"].map((name) => attr(volume, name))).toEqual(["range", "0", "100", "5", "70"]);
    expect(html).toContain('style="width:70%"');
  });

  it("a muted video's mute button is pressed, and its slider reads 0", () => {
    const muted = markupOf(propsFor(after(attached({ ...P2, muted: true }), played({ ...P2, muted: true }))));
    expect(attr(buttonsIn(muted)[3].attrs, "aria-pressed")).toBe("true");
    expect(attr(inputNamed(muted, "Volume"), "value")).toBe("0");
  });

  // Changed on purpose for the next step: the slots it left now hold the real buttons, where the mock puts them.
  it("puts the captions, picture-in-picture and full-screen buttons where the mock puts them", () => {
    const state = after({ type: "attached", reading: P2, speeds: PLAYBACK_SPEEDS, pictureInPicture: true }, played(P2));
    const drawn = markupOf(propsFor(state, { tracks: [{ language: "en", label: "English" }] }));
    const places = ["3:12 / 41:05", 'aria-label="Captions"', 'aria-label="Speed: 1x"', 'aria-label="Picture in picture"', 'aria-label="Full screen"'].map((needle) => drawn.indexOf(needle));
    expect(places.every((place, index) => place > (index === 0 ? -1 : places[index - 1]))).toBe(true);
    expect(html).not.toMatch(/aria-label="(Captions|Picture in picture)"/);
  });

  it("is drawn on the bar's dark surface, marked for the high-contrast rules, at the room the frame keeps, with no brand hex", () => {
    const bar = /<div class="([^"]*on-dark[^"]*)">/.exec(html)?.[1] ?? "";
    // Changed on purpose for the board's review of step 2: the bar's height and the frame's room follow
    // facts.compact, the player's width, not Tailwind's sm breakpoint; before the frame's width is read,
    // the room is the window's guess. Here the bar is the wide one, 64 px. Changed on purpose for
    // FBQ-MID: the height and the room are given for each look and the phone bar's wrap.
    expect(bar.split(" ")).toEqual(expect.arrayContaining(["absolute", "top-full", "bg-zinc-950", "text-white", barHeight("wide", false)]));
    expect([barRoom("wide", false), barRoom("phone", false), barRoom(null, false)]).toEqual(["pb-16", "pb-[76px]", "pb-[76px] sm:pb-16"]);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    // The focus ring's pin, which read the theme's primary colour here, moved to the next test, changed on purpose to white.
  });

  // Changed on purpose: the focus ring is white on every control, as the bar's marks are. In the
  // theme's primary colour on the bar's zinc-950 (the menus' zinc-900), the presets measured 1.92
  // (navy) to 3.34 (burnt orange), all but Requisor teal under the 3:1 a focus indicator needs
  // (WCAG 1.4.11, 2.4.7), and makeReadable darkens custom colours further; white is 19.9:1. Our Play
  // over the poster sits on the picture, so its ring stands 2 px off it, on black.
  it("shows the keyboard's focus as a white ring on every control and menu item, offset on black on our Play", () => {
    const ringOf = (attrs: string): readonly string[] => (attr(attrs, "class") ?? "").split(" ").filter((cls) => cls.startsWith("focus-visible:ring"));
    const controls = [P1_STATE, P2_STATE, P3_STATE].flatMap((state) => {
      const drawn = markupOf(propsFor(state));
      return [...buttonsIn(drawn).map(({ name, attrs }) => [name, attrs] as const), ...inputsIn(drawn).map((attrs) => [attr(attrs, "aria-label"), attrs] as const)];
    });
    // P1: our Play and six buttons, and the volume; P2: six buttons, the seek bar and the volume; P3: P2's and the six speeds.
    expect(controls).toHaveLength(7 + 1 + 6 + 2 + 12 + 2);
    const [bigPlay, ...rest] = controls;
    expect(ringOf(bigPlay[1])).toEqual(["focus-visible:ring-2", "focus-visible:ring-white", "focus-visible:ring-offset-2", "focus-visible:ring-offset-black"]);
    rest.forEach(([, attrs]) => expect(ringOf(attrs)).toEqual(["focus-visible:ring-2", "focus-visible:ring-white"]));
  });

  it("the player box holds the focus for the keys, and hands its keys and clicks on", () => {
    const props = propsFor(P2_STATE);
    const tree = playerBox(props);
    expect([tree.type, tree.props.tabIndex]).toEqual(["div", -1]);
    // Its ref lets a click in it that closes a menu do nothing more (watchMenu).
    expect((tree as unknown as { ref: unknown }).ref).toBe(props.refs.box);
    expect(tree.props.onKeyDown).toBe(props.handlers.onKeyDown);
    expect(tree.props.onClick).toBe(props.handlers.onClick);
    // D16: it notes whether it holds the focus, for a control that goes with the focus on it.
    expect([tree.props.onFocus, tree.props.onBlur]).toEqual([props.handlers.onBoxFocus, props.handlers.onBoxBlur]);
    expect(markupOf(props).startsWith('<div tabindex="-1" class="relative')).toBe(true);
  });

  it("hands each control's use to its handler", () => {
    const props = propsFor(P2_STATE);
    const tree = playerBox(props);
    const press = (label: string): void => (withProp(tree, "aria-label", label).props.onClick as () => void)();
    ["Pause", "Back 10 seconds", "Forward 10 seconds", "Mute", "Speed: 1x"].forEach(press);
    const { onPlay, onBack, onForward, onMute, onSpeedButton, onSeek, onVolume, onSeekKey } = props.handlers as unknown as Record<string, jest.Mock>;
    expect([onPlay, onBack, onForward, onMute, onSpeedButton].map((handler) => handler.mock.calls.length)).toEqual([1, 1, 1, 1, 1]);
    const seek = withProp(tree, "aria-label", "Video position").props;
    (seek.onChange as (event: unknown) => void)({ currentTarget: { value: "1200" } });
    expect(seek.onKeyDown).toBe(props.handlers.onSeekKey);
    expect(seek.onFocus).toBe(props.handlers.onSeekFocus);
    expect(seek.onBlur).toBe(props.handlers.onSeekBlur);
    (withProp(tree, "aria-label", "Volume").props.onChange as (event: unknown) => void)({ currentTarget: { value: "35" } });
    expect([onSeek.mock.calls, onVolume.mock.calls, onSeekKey.mock.calls.length]).toEqual([[[1200]], [[35]], 0]);
  });

  // Changed on purpose: our Play over the poster goes once the video plays, so its own handler plays
  // and moves the focus to the video (D16); the bar's Play, which stays, keeps onPlay. Changed on
  // purpose again: our Play hears its own keys first, so K on it plays as pressing it does.
  it("our Play over the poster plays through its own handlers, and the bar's Play through onPlay", () => {
    const props = propsFor(P1_STATE);
    const [big, bar] = elementsOf(playerBox(props)).filter((element) => element.props["aria-label"] === "Play");
    (big.props.onClick as () => void)();
    const { onBigPlay, onBigPlayKey, onPlay } = props.handlers as unknown as Record<string, jest.Mock>;
    expect([onBigPlay.mock.calls.length, onPlay.mock.calls.length]).toEqual([1, 0]);
    expect([big.props.onKeyDown, bar.props.onClick, bar.props.onKeyDown]).toEqual([onBigPlayKey, onPlay, undefined]);
  });
});

describe("P3: the speed menu", () => {
  const html = markupOf(propsFor(P3_STATE));
  const items = buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") === "menuitemradio");

  it("its button shows the speed, is named Speed: 1.5x, says it opens a menu, and looks open", () => {
    const button = buttonsIn(html).find(({ name }) => name === "Speed: 1.5x");
    expect(button).toBeDefined();
    expect([textOf(button?.inner ?? ""), attr(button?.attrs ?? "", "aria-haspopup"), attr(button?.attrs ?? "", "aria-expanded")]).toEqual(["1.5x", "menu", "true"]);
    expect(attr(button?.attrs ?? "", "class")).toContain("bg-white/[.16]");
  });

  it("is a menu named Speed under the heading Speed, with the six speeds, the current one ticked and checked", () => {
    expect(html).toMatch(/<div role="menu" aria-label="Speed" class="[^"]*"><p aria-hidden="true" class="[^"]*">Speed<\/p>/);
    expect(items.map(({ name }) => name)).toEqual(["0.75x", "1x", "1.25x", "1.5x", "2x", "3x"]);
    expect(items.map(({ attrs }) => attr(attrs, "aria-checked"))).toEqual(["false", "false", "false", "true", "false", "false"]);
    expect(items.map(({ attrs }) => attr(attrs, "tabindex"))).toEqual(Array(6).fill("-1"));
    expect(items.map(({ inner }) => inner.includes("<svg"))).toEqual([false, false, false, true, false, false]);
  });

  it("while closed, says so and draws no menu", () => {
    const closed = markupOf(propsFor(P2_STATE));
    const button = buttonsIn(closed).find(({ name }) => name === "Speed: 1x");
    expect([attr(button?.attrs ?? "", "aria-haspopup"), attr(button?.attrs ?? "", "aria-expanded")]).toEqual(["menu", "false"]);
    expect(closed).not.toContain('role="menu"');
  });

  it("stops at 2x where the phone's own player plays the video (P7 b)", () => {
    const native = markupOf(propsFor(barReducer(after(attached(P2, speedChoices(true)), played(P2)), { type: "menu", menu: "speed" })));
    expect(buttonsIn(native).filter(({ attrs }) => attr(attrs, "role") === "menuitemradio").map(({ name }) => name)).toEqual(["0.75x", "1x", "1.25x", "1.5x", "2x"]);
  });

  it("a speed off the list shows on the button with none ticked", () => {
    const odd = markupOf(propsFor(barReducer(after(attached({ ...P2, rate: 0.5 }), played({ ...P2, rate: 0.5 })), { type: "menu", menu: "speed" })));
    expect(buttonsIn(odd).some(({ name }) => name === "Speed: 0.5x")).toBe(true);
    expect(odd).not.toContain('aria-checked="true"');
  });

  it("hands each pick its speed, the menu's keys to their handler, and its refs to the anchor, the button and the menu", () => {
    const props = propsFor(P3_STATE);
    const tree = playerBox(props);
    (withProp(tree, "aria-label", "Speed: 1.5x").props.onClick as () => void)();
    elementsOf(tree).filter((element) => element.props.role === "menuitemradio").forEach((item) => (item.props.onClick as () => void)());
    expect((props.handlers.onSpeed as jest.Mock).mock.calls).toEqual(PLAYBACK_SPEEDS.map((speed) => [speed]));
    const anchor = withProp(tree, "onKeyDown", props.handlers.onMenuKey);
    expect((anchor as unknown as { ref: unknown }).ref).toBe(props.refs.speed.anchor);
    expect((withProp(tree, "aria-label", "Speed: 1.5x") as unknown as { ref: unknown }).ref).toBe(props.refs.speed.button);
    expect((withProp(tree, "role", "menu") as unknown as { ref: unknown }).ref).toBe(props.refs.speed.menu);
  });
});
