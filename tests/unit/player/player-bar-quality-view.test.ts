// The learner's control bar's quality button and menu, as the owner's approved mock of 11 Dec draws
// them (player-controls.html, option B's step 2): P4 with the menu open on a 1366 x 768 laptop, P5
// on a 1920 x 1080 screen, P7 a's compact bar on a phone held upright, P7 b where the phone's own
// player plays the video, P1 before the first play, P2's order and P8 in full screen. Each is drawn
// from the real state through barFacts, with the sizes lecture-v1's own ladder offers each screen
// (fixtures/lecture-renditions.ts) through the port's mapping, offeredHeights. playerBox is a plain
// function, so the tests render what it returns to markup, as a server would, and read its handlers
// and refs from the element tree. The speed and captions menus beside it are drawn as before.
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { playerBox, type PlayerBoxProps } from "@/components/lesson/player-bar/bar-view";
import type { CaptionChoice } from "@/components/lesson/player-bar/captions-menu";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { speedChoices } from "@/lib/player/bar-speeds";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { offeredHeights } from "@/lib/player/hls-quality";
import { PLAYBACK_SPEEDS, screenPixels, type ScreenView } from "@/lib/player/playback-choices";
import type { QualityChoice } from "@/lib/player/quality-port";
import { EDITOR_LEVELS, LECTURE_V1_LEVELS, LOWEST_LEVEL_ALONE } from "./fixtures/lecture-renditions";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** P2: 3:12 into 41:05. */
const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const view = (width: number, height: number, devicePixelRatio: number): ScreenView => ({ screen: { width, height }, devicePixelRatio });
const LAPTOP_768 = view(1366, 768, 1); // P4
const SCREEN_1080 = view(1920, 1080, 1); // P5
const SCALED_1080 = view(1536, 864, 1.25); // P5's note: a 1920 x 1080 laptop set to 125%
const PHONE = view(390, 844, 3); // P7 a: 1170 x 2532 real pixels

/** The sizes a ladder offers the screen, by height, as the port hands them to the bar. */
const offeredOn = (screen: ScreenView, levels = LECTURE_V1_LEVELS): readonly number[] => offeredHeights(levels, screenPixels(screen));
const quality = (heights: readonly number[], choice: QualityChoice = "auto", playing: number | null = null): BarUpdate =>
  ({ type: "quality", reading: { heights, choice, playing } });
const OPEN: BarUpdate = { type: "menu", menu: "quality" };

/** Played, at P2's 3:12, offering picture in picture and the speeds given, then the updates given. */
const playedWith = (speeds: readonly number[], ...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading: P2, speeds, pictureInPicture: true } as const,
  { type: "event", event: "play", reading: P2 } as const,
  ...updates,
].reduce(barReducer, initialBarState());
const played = (...updates: readonly BarUpdate[]): BarState => playedWith(PLAYBACK_SPEEDS, ...updates);
/** P4's laptop, with Auto playing 720p. */
const P4_HEARD = quality(offeredOn(LAPTOP_768), "auto", 720);

const VIDEO = createElement("video", { "data-stand-in": "video" });
const TRACKS: readonly CaptionChoice[] = [{ language: "en", label: "English" }];
const HANDLER_NAMES: readonly (keyof BarHandlers)[] = [
  "onKeyDown", "onClick", "onPlay", "onBigPlay", "onBigPlayKey", "onBack", "onForward", "onSeek", "onSeekKey", "onSeekFocus", "onSeekBlur", "onMute",
  "onVolume", "onSpeedButton", "onSpeed", "onCaptionsButton", "onCaptions", "onQualityButton", "onQuality", "onMenuKey", "onPictureInPicture",
  "onFullScreen", "onBarFocus", "onBarBlur", "onBoxFocus", "onBoxBlur",
];
const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });

type DrawnAs = { readonly fullScreen?: boolean; readonly tracks?: readonly CaptionChoice[]; readonly look?: BarLook };

// Changed on purpose for the board's review of step 2: barFacts is told whether the bar is the compact
// one, as the container reads the player's width, where an update from the window's media query told the state.
// Changed on purpose for board row FBQ-MID's view round: it is told the bar's look of three, the wide
// one unless told; P7 a's compact bar is the phone look (M1's middle bar: player-bar-middle-view.test.ts).
function propsFor(state: BarState, { fullScreen = false, tracks = TRACKS, look = "wide" }: DrawnAs = {}): PlayerBoxProps {
  const handlers = Object.fromEntries(HANDLER_NAMES.map((name) => [name, jest.fn()])) as unknown as BarHandlers;
  const refs = { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() };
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
const menuItemsIn = (html: string) => buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") === "menuitemradio");
/** The bar's buttons, menu items left out, by name. */
const barButtonsIn = (html: string): readonly string[] => buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") !== "menuitemradio").map(({ name }) => name);

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;
function elementsOf(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsOf);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsOf(node.props.children)];
}
const refOf = (element: AnyElement): unknown => (element as unknown as { readonly ref: unknown }).ref;
const buttonNamed = (tree: ReactNode, name: string): AnyElement => {
  const found = elementsOf(tree).filter((element) => element.type === "button" && element.props["aria-label"] === name);
  expect(found).toHaveLength(1);
  return found[0];
};

describe("P4: the quality menu on a 1366 x 768 laptop", () => {
  const html = markupOf(propsFor(played(P4_HEARD, OPEN)));
  const items = menuItemsIn(html);

  it("its button shows what Auto plays, is named Quality: Auto (720p), says it opens a menu, and looks open", () => {
    const button = named(html, "Quality: Auto (720p)");
    expect([textOf(button.inner), attr(button.attrs, "aria-haspopup"), attr(button.attrs, "aria-expanded"), button.disabled]).toEqual(["Auto (720p)", "menu", "true", false]);
    expect(classesOf(button.attrs)).toEqual(expect.arrayContaining(["bg-white/[.16]", "h-9", "min-w-9", "px-2", "text-[13px]", "font-semibold"]));
  });

  it("is a menu named Quality under the heading Quality: Auto (720p), then 720p and 360p, Auto ticked and checked, and no 1080p", () => {
    expect(html).toMatch(/<div role="menu" aria-label="Quality" class="[^"]*"><p aria-hidden="true" class="[^"]*">Quality<\/p>/);
    expect(items.map(({ name }) => name)).toEqual(["Auto (720p)", "720p", "360p"]);
    expect(items.map(({ attrs }) => attr(attrs, "aria-checked"))).toEqual(["true", "false", "false"]);
    expect(items.map(({ inner }) => inner.includes("<svg"))).toEqual([true, false, false]);
    expect(items.map(({ attrs }) => attr(attrs, "tabindex"))).toEqual(["-1", "-1", "-1"]);
    expect(html).not.toContain("1080p");
  });

  it("opens over the picture from its button, in the look the speed and captions menus share, the only menu open", () => {
    const menuLook = (markup: string): string | undefined => /<div role="menu" aria-label="[^"]*" class="([^"]*)">/.exec(markup)?.[1];
    expect(menuLook(html)).toBe(menuLook(markupOf(propsFor(played(P4_HEARD, { type: "menu", menu: "speed" })))));
    expect(html.match(/role="menu"/g)).toHaveLength(1);
    expect(html).toMatch(/<div class="relative inline-flex flex-none"><button type="button" aria-haspopup="menu" aria-expanded="true" aria-label="Quality: Auto \(720p\)"/);
  });

  it("while closed, says so and draws no menu", () => {
    const closed = markupOf(propsFor(played(P4_HEARD)));
    expect(attr(named(closed, "Quality: Auto (720p)").attrs, "aria-expanded")).toBe("false");
    expect(classesOf(named(closed, "Quality: Auto (720p)").attrs)).not.toContain("bg-white/[.16]");
    expect(closed).not.toContain('role="menu"');
  });
});

describe("P5: the quality menu on a 1920 x 1080 screen", () => {
  // The list counts the screen's real pixels, so the same screen set to 125% gets 1080p too.
  it("offers 1080p: Auto (1080p), then 1080p, 720p and 360p, and the same at 125%", () => {
    const [plain, scaled] = [SCREEN_1080, SCALED_1080].map((screen) => markupOf(propsFor(played(quality(offeredOn(screen), "auto", 1080), OPEN))));
    expect(textOf(named(plain, "Quality: Auto (1080p)").inner)).toBe("Auto (1080p)");
    expect(menuItemsIn(plain).map(({ name, attrs }) => [name, attr(attrs, "aria-checked")])).toEqual([
      ["Auto (1080p)", "true"], ["1080p", "false"], ["720p", "false"], ["360p", "false"],
    ]);
    expect(scaled).toBe(plain);
  });
});

describe("P7: on a phone held upright", () => {
  const heard = quality(offeredOn(PHONE), "auto", 1080);

  // Changed on purpose for the board's review of step 2: the compact bar leaves the mute button out,
  // where its wrapper was hidden in CSS below Tailwind's sm breakpoint, so the row is P7 a's exactly.
  // Changed on purpose again for the verify of that fix: the filter read each button's own class
  // alone, so it listed Mute as shown while its wrapper was hidden, and would leave out a button
  // hidden by its own class. Now every button in the markup counts, and nothing in it is hidden.
  it("a: the compact bar's button reads just Auto, named Quality: Auto, and stays in the row between the speed and full screen", () => {
    const html = markupOf(propsFor(played(heard), { look: "phone" }));
    const button = named(html, "Quality: Auto");
    expect([textOf(button.inner), attr(button.attrs, "aria-expanded")]).toEqual(["Auto", "false"]);
    expect(barButtonsIn(html)).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds", "Captions", "Speed: 1x", "Quality: Auto", "Full screen"]);
    expect([...html.matchAll(/ class="([^"]*)"/g)].map(([, classes]) => classes).filter((classes) => classes.split(" ").includes("hidden"))).toEqual([]);
  });

  it("a: its menu still says Auto (1080p), and offers 1080p, 720p and 360p", () => {
    const html = markupOf(propsFor(played(heard, OPEN), { look: "phone" }));
    expect(menuItemsIn(html).map(({ name }) => name)).toEqual(["Auto (1080p)", "1080p", "720p", "360p"]);
    expect(attr(named(html, "Quality: Auto").attrs, "aria-expanded")).toBe("true");
  });

  // b: Safari's own player picks the size, and the native controller offers the port no sizes.
  // Changed on purpose for the board's review of step 2: the compact bar leaves out mute and picture
  // in picture, where CSS hid them before, so the row is P7 b's exactly.
  it("b: where the phone's own player plays the video, there is no quality button, and the speeds stop at 2x", () => {
    const html = markupOf(propsFor(playedWith(speedChoices(true), { type: "menu", menu: "speed" }), { look: "phone" }));
    expect(html).not.toContain("Quality");
    expect(barButtonsIn(html)).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds", "Captions", "Speed: 1x", "Full screen"]);
    expect(menuItemsIn(html).map(({ name }) => name)).toEqual(["0.75x", "1x", "1.25x", "1.5x", "2x"]);
  });
});

describe("a video with only one size", () => {
  // P4's notes: a video with only one size has no quality button. The editing preview's one copy is unsized.
  it("has no quality button: lecture-v1's lowest size alone, or an unsized copy", () => {
    const drawn = [LOWEST_LEVEL_ALONE, EDITOR_LEVELS].map((levels) => markupOf(propsFor(played(quality(offeredOn(SCREEN_1080, levels), "auto", 360)))));
    expect(drawn.map((html) => html.includes("Quality"))).toEqual([false, false]);
  });

  it("nor is there one before the port knows the sizes", () => {
    expect(markupOf(propsFor(played()))).not.toContain("Quality");
  });
});

describe("where the mock puts the button", () => {
  it("P1: before the first play it reads Auto, named Quality: Auto, and works, after the speed and before full screen", () => {
    const state = [{ type: "attached", reading: { ...P2, time: 0, paused: true }, speeds: PLAYBACK_SPEEDS } as const, quality(offeredOn(LAPTOP_768))].reduce(barReducer, initialBarState());
    const html = markupOf(propsFor(state, { tracks: [] }));
    expect([textOf(named(html, "Quality: Auto").inner), named(html, "Quality: Auto").disabled]).toEqual(["Auto", false]);
    expect(barButtonsIn(html).slice(1)).toEqual(["Play", "Back 10 seconds", "Forward 10 seconds", "Mute", "Speed: 1x", "Quality: Auto", "Full screen"]);
  });

  it("P2: left to right, captions, the speed, the quality, picture in picture and full screen", () => {
    const html = markupOf(propsFor(played(P4_HEARD)));
    const places = ["3:12 / 41:05", 'aria-label="Captions"', 'aria-label="Speed: 1x"', 'aria-label="Quality: Auto (720p)"', 'aria-label="Picture in picture"', 'aria-label="Full screen"']
      .map((needle) => html.indexOf(needle));
    expect(places.every((place, index) => place > (index === 0 ? -1 : places[index - 1]))).toBe(true);
  });

  it("P8: in full screen the same bar, so the same button, after the speed and before Exit full screen", () => {
    const html = markupOf(propsFor(played(P4_HEARD), { fullScreen: true }));
    expect(barButtonsIn(html).slice(-4)).toEqual(["Speed: 1x", "Quality: Auto (720p)", "Picture in picture", "Exit full screen"]);
  });
});

describe("a size picked, and Auto again", () => {
  // P4's notes: picking 720p or 360p keeps that size until the learner picks Auto again.
  it("the button shows the size picked, named Quality: 720p, and the menu checks it, with Auto plain", () => {
    const html = markupOf(propsFor(played(quality(offeredOn(LAPTOP_768), 720, 720), OPEN)));
    expect(textOf(named(html, "Quality: 720p").inner)).toBe("720p");
    expect(menuItemsIn(html).map(({ name, attrs }) => [name, attr(attrs, "aria-checked")])).toEqual([["Auto", "false"], ["720p", "true"], ["360p", "false"]]);
  });

  it("Auto picked again reads what Auto plays once more", () => {
    const html = markupOf(propsFor(played(quality(offeredOn(LAPTOP_768), 360, 360), quality(offeredOn(LAPTOP_768), "auto", 720))));
    expect(textOf(named(html, "Quality: Auto (720p)").inner)).toBe("Auto (720p)");
    expect(html).not.toContain('aria-label="Quality: 360p"');
  });
});

describe("its handlers and refs", () => {
  it("hands its button to onQualityButton, each pick its choice, the menu's keys to onMenuKey, and its refs to the anchor, the button and the menu", () => {
    const props = propsFor(played(quality(offeredOn(SCREEN_1080), "auto", 1080), OPEN));
    const tree = playerBox(props);
    (buttonNamed(tree, "Quality: Auto (1080p)").props.onClick as () => void)();
    elementsOf(tree).filter((element) => element.props.role === "menuitemradio").forEach((item) => (item.props.onClick as () => void)());
    const { onQualityButton, onQuality, onSpeedButton, onSpeed } = props.handlers as unknown as Record<string, jest.Mock>;
    expect([onQualityButton.mock.calls.length, onQuality.mock.calls]).toEqual([1, [["auto"], [1080], [720], [360]]]);
    expect([onSpeedButton.mock.calls.length, onSpeed.mock.calls.length]).toEqual([0, 0]);
    const anchors = elementsOf(tree).filter((element) => element.props.onKeyDown === props.handlers.onMenuKey);
    expect(anchors.map(refOf)).toEqual([props.refs.captions.anchor, props.refs.speed.anchor, props.refs.quality.anchor]);
    expect(refOf(buttonNamed(tree, "Quality: Auto (1080p)"))).toBe(props.refs.quality.button);
    expect(refOf(elementsOf(tree).filter((element) => element.props.role === "menu")[0])).toBe(props.refs.quality.menu);
  });
});

describe("the speed and captions menus beside it", () => {
  /** The markup with the closed quality button's anchor taken out. */
  const withoutQuality = (html: string): string =>
    html.replace(/<div class="relative inline-flex flex-none"><button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Quality: [^"]*"[^>]*>[^<]*<\/button><\/div>/, "");

  it("draws the rest of the bar exactly as before: with a menu open or none, the bar less the quality button is the bar without it", () => {
    const pairs = [[], [{ type: "menu", menu: "speed" } as const], [{ type: "menu", menu: "captions" } as const]].map((open) => [
      markupOf(propsFor(played(P4_HEARD, ...open))), markupOf(propsFor(played(...open))),
    ]);
    pairs.forEach(([withIt, without]) => {
      expect(withIt).toContain('aria-label="Quality: Auto (720p)"');
      expect(withoutQuality(withIt)).toBe(without);
    });
  });

  it("the speed menu still lists the six speeds, and the captions menu Off and the tracks, each the only menu open", () => {
    const speed = markupOf(propsFor(played(P4_HEARD, { type: "menu", menu: "speed" })));
    expect([menuItemsIn(speed).map(({ name }) => name), speed.match(/role="menu"/g)?.length]).toEqual([["0.75x", "1x", "1.25x", "1.5x", "2x", "3x"], 1]);
    const captions = markupOf(propsFor(played(P4_HEARD, { type: "menu", menu: "captions" })));
    expect([menuItemsIn(captions).map(({ name }) => name), captions.match(/role="menu"/g)?.length]).toEqual([["Off", "English"], 1]);
  });
});

describe("its look", () => {
  // bar-look.ts: white marks and a white focus ring on the bar's black, the same on every
  // university's colours, where the theme's primary would fall under 3:1 for most presets.
  it("shows the keyboard's focus as a white ring on its button and each item, with no brand hex", () => {
    const html = markupOf(propsFor(played(P4_HEARD, OPEN)));
    const ringOf = (attrs: string): readonly string[] => classesOf(attrs).filter((cls) => cls.startsWith("focus-visible:ring"));
    const controls = [named(html, "Quality: Auto (720p)"), ...menuItemsIn(html)];
    expect(controls).toHaveLength(4);
    controls.forEach(({ attrs }) => expect(ringOf(attrs)).toEqual(["focus-visible:ring-2", "focus-visible:ring-white"]));
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
  });
});
