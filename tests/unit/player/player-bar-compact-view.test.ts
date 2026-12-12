// The learner's control bar's compact look (the owner's approved mock of 11 Dec,
// player-controls.html, option B, P7 a): the seek bar, the times under it, then the buttons, with no
// volume and no picture in picture, the menus with closer rows, right on their buttons as drawn and,
// since FB-LANGS D7 (U13 (a)), at the row's right end, and the quality button reading just "Auto". Since the board's review of step 2 the bar draws it from
// facts.compact, which the container reads from the player's own width (bar-width.ts), where the
// window's sm breakpoint chose it in CSS before: so the look follows the flag whatever the window,
// and no class of the bar's carries a breakpoint variant. Since board row FBQ-MID's view round the
// facts say the bar's look of three, wide, middle or phone, and whether the phone bar's buttons
// wrap, in place of compact or not: P7 a's compact bar is the phone look, drawn here as before
// (M1's middle look is player-bar-middle-view.test.ts's, M5 c's wrap player-bar-wrap-view.test.ts's).
// Each bar is drawn from the real state through barFacts; playerBox is a plain function, so the
// tests render what it returns to markup, as a server would.
import * as React from "react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { barHeight, barRoom } from "@/components/lesson/player-bar/bar-room";
import { playerBox, type PlayerBoxProps } from "@/components/lesson/player-bar/bar-view";
import type { CaptionChoice } from "@/components/lesson/player-bar/captions-menu";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarMenu, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** P2 and P7: 3:12 into 41:05. */
const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const TRACKS: readonly CaptionChoice[] = [{ language: "en", label: "English" }];
const VIDEO = createElement("video", { "data-stand-in": "video" });

/** Played at P2's 3:12, offering picture in picture, with P4's laptop's sizes and Auto playing 720p, then the menu given open. */
const played = (menu: BarMenu | null = null): BarState => [
  { type: "attached", reading: P2, speeds: PLAYBACK_SPEEDS, pictureInPicture: true } as const,
  { type: "event", event: "play", reading: P2 } as const,
  { type: "quality", reading: { heights: [720, 360], choice: "auto", playing: 720 } } as const,
  ...(menu === null ? [] : [{ type: "menu", menu } as const]),
].reduce<BarState>((state, change: BarUpdate) => barReducer(state, change), initialBarState());

const handlers = new Proxy({}, { get: () => jest.fn() }) as unknown as BarHandlers;
const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });

// Changed on purpose for FBQ-MID's view round: the bar is drawn in a look of three, and wrapped or not, where it was compact or not.
function markupOf(state: BarState, { look, wrap = false, fullScreen = false }: { readonly look: BarLook; readonly wrap?: boolean; readonly fullScreen?: boolean }): string {
  const props: PlayerBoxProps = {
    facts: barFacts(state, false, fullScreen, look, wrap), handlers, refs: { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() },
    tracks: TRACKS, children: VIDEO,
  };
  return renderToStaticMarkup(createElement(Fragment, null, playerBox(props)));
}

const attr = (attrs: string, name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
const classesOf = (attrs: string): readonly string[] => (attr(attrs, "class") ?? "").split(" ").filter((cls) => cls !== "");
const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const buttonsIn = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => ({
  name: attr(attrs, "aria-label") ?? textOf(inner), attrs,
}));
/** The bar's buttons, menu items left out, by name. */
const barButtonsIn = (html: string): readonly string[] => buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") !== "menuitemradio").map(({ name }) => name);
const itemsIn = (html: string) => buttonsIn(html).filter(({ attrs }) => attr(attrs, "role") === "menuitemradio");
/** The attributes of each tag of the kind given. */
const tagsIn = (html: string, tag: string): readonly string[] => [...html.matchAll(new RegExp(`<${tag}([^>]*)>`, "g"))].map(([, attrs]) => attrs);
const barOf = (html: string): readonly string[] => classesOf(tagsIn(html, "div").find((attrs) => classesOf(attrs).includes("on-dark")) ?? "");
const menuOf = (html: string): readonly string[] => classesOf(tagsIn(html, "div").find((attrs) => attr(attrs, "role") === "menu") ?? "");
/** The div holding the times under the seek bar: the one whose class lays two times out at its ends. */
const phoneTimesIn = (html: string): readonly string[] => tagsIn(html, "div").filter((attrs) => classesOf(attrs).includes("justify-between"));
/** Each menu's anchor's class, in the row's order: the divs holding a menu's button. */
const anchorsIn = (html: string): readonly string[] =>
  tagsIn(html, "div").map((attrs) => attr(attrs, "class") ?? "").filter((cls) => / inline-flex flex-none$/.test(cls));
/** The row of buttons' class: its one h-10 div. */
const rowIn = (html: string): string | null => attr(tagsIn(html, "div").find((attrs) => classesOf(attrs).includes("h-10")) ?? "", "class");

// Changed on purpose for FBQ-MID's view round: P7 a's look is the phone look, as facts.look says.
describe("the compact bar, P7 a's look, while facts.look says the phone bar", () => {
  const html = markupOf(played(), { look: "phone" });

  it("puts the times under the seek bar, before the row, and none in the row", () => {
    expect(phoneTimesIn(html)).toHaveLength(1);
    expect(html).toMatch(/<div class="[^"]*justify-between[^"]*"><span>3:12<\/span><span>41:05<\/span><\/div>/);
    expect(html.indexOf("justify-between")).toBeLessThan(html.indexOf('aria-label="Pause"'));
    expect(html).not.toContain("3:12 / 41:05");
  });

  it("draws P7 a's buttons, in its order: no mute, volume or picture in picture, and the quality button reads just Auto", () => {
    expect(barButtonsIn(html)).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds", "Captions", "Speed: 1x", "Quality: Auto", "Full screen"]);
    expect(html).not.toMatch(/aria-label="(Mute|Volume|Picture in picture)"/);
  });

  // Changed on purpose for FBQ-MID: the bar's height and room are given for each look and the wrap;
  // the phone bar's row fits here, so 76 px, as before.
  it("is 76 px high under the picture, the room the container keeps for it", () => {
    expect(barOf(html)).toContain(barHeight("phone", false));
    expect(barHeight("phone", false)).toBe("h-[76px]");
    expect(barRoom("phone", false)).toBe("pb-[76px]");
  });

  // Changed on purpose for FB-LANGS D7 (U13 (a), the owner's answer of 12 Dec): each menu opened right
  // on its own button (bottom-full, from a relative anchor), so the captions menu, ending at its
  // button, began past the player's left edge with the machine-translated track's name on the
  // narrowest one-row players (player-bar-wrap-view.test.ts, "on the one-row phone bar"). Now each
  // opens at the row's right end, as the wrapped bar's do: its anchor static, the row relative, and
  // the menu bottom-[2.375rem], the buttons' top in the row, so it opens as high as it did.
  it("opens each menu at the row's right end, right on the row, with closer rows, so all six speeds fit over a 16:9 picture", () => {
    for (const menu of ["speed", "captions", "quality"] as const) {
      const open = markupOf(played(menu), { look: "phone" });
      expect(menuOf(open)).toEqual(expect.arrayContaining(["absolute", "bottom-[2.375rem]", "right-0"]));
      expect(menuOf(open).some((cls) => cls === "bottom-full" || cls.startsWith("bottom-[calc"))).toBe(false);
      expect(anchorsIn(open)).toEqual(["static inline-flex flex-none", "static inline-flex flex-none", "static inline-flex flex-none"]);
      expect(rowIn(open)).toBe("relative flex h-10 items-center gap-0.5");
      expect(itemsIn(open).every(({ attrs }) => classesOf(attrs).includes("py-1") && !classesOf(attrs).includes("py-1.5"))).toBe(true);
    }
    // The quality menu still says what Auto plays.
    expect(itemsIn(markupOf(played("quality"), { look: "phone" })).map(({ name }) => name)).toEqual(["Auto (720p)", "720p", "360p"]);
  });
});

// Changed on purpose for FBQ-MID's view round: P2's look is the wide look, as facts.look says.
describe("the wide bar, P2's look, while facts.look says the wide bar", () => {
  const html = markupOf(played(), { look: "wide" });

  it("puts the clock in the row, after the volume, and no times under the seek bar", () => {
    expect(phoneTimesIn(html)).toEqual([]);
    expect(textOf(html)).toBe("10 10 3:12 / 41:05 1x Auto (720p)");
  });

  it("draws P2's buttons, in its order, with mute, the volume and picture in picture", () => {
    expect(barButtonsIn(html)).toEqual([
      "Pause", "Back 10 seconds", "Forward 10 seconds", "Mute", "Captions", "Speed: 1x", "Quality: Auto (720p)", "Picture in picture", "Full screen",
    ]);
    expect(html).toContain('aria-label="Volume"');
  });

  // Changed on purpose for FBQ-MID: the bar's height and room are given for each look and the wrap.
  it("is 64 px high under the picture, the room the container keeps for it", () => {
    expect(barOf(html)).toContain(barHeight("wide", false));
    expect(barOf(html)).not.toContain(barHeight("phone", false));
    expect([barHeight("wide", false), barRoom("wide", false)]).toEqual(["h-16", "pb-16"]);
  });

  it("opens each menu 26 px above its button, with roomier rows", () => {
    for (const menu of ["speed", "captions", "quality"] as const) {
      const open = markupOf(played(menu), { look: "wide" });
      expect(menuOf(open)).toEqual(expect.arrayContaining(["absolute", "bottom-[calc(100%+26px)]", "right-0"]));
      expect(menuOf(open)).not.toContain("bottom-full");
      expect(itemsIn(open).every(({ attrs }) => classesOf(attrs).includes("py-1.5") && !classesOf(attrs).includes("py-1"))).toBe(true);
    }
  });
});

// Changed on purpose for FBQ-MID's view round: the look, one of three, and the wrap decide, where the flag did.
describe("the look alone decides", () => {
  // The window's breakpoints chose the look in CSS before, whatever the player's width: an iPad held
  // upright, 810 px across, got the wide row in a 488 px player. No class of the bar's names one now.
  // Extended for FBQ-MID: in the middle look and on the wrapped phone bar too.
  it("no class of the bar's carries a breakpoint variant, in any look, wrapped or not, menu open or not", () => {
    const looks: ReadonlyArray<readonly [BarLook, boolean]> = [["phone", false], ["phone", true], ["middle", false], ["wide", false]];
    const drawings = looks.flatMap(([look, wrap]) => [null, "speed", "captions", "quality"].map((menu) => markupOf(played(menu as BarMenu | null), { look, wrap })));
    const variants = drawings.flatMap((html) => [...html.matchAll(/class="([^"]*)"/g)].flatMap(([, classes]) => classes.split(" ")))
      .filter((cls) => /^(sm|md|lg|xl|2xl|max-\w+|min-\[[^\]]*\]):/.test(cls));
    expect(variants).toEqual([]);
  });

  // P8 and P7's notes: Android phones keep our bar in full screen, where the player is the screen.
  it("in full screen too: compact over the picture with the times under the seek bar, wide with the clock in the row, neither with a fixed height", () => {
    const [compact, wide] = (["phone", "wide"] as const).map((look) => markupOf(played(), { look, fullScreen: true }));
    expect([phoneTimesIn(compact).length, phoneTimesIn(wide).length]).toEqual([1, 0]);
    expect([barButtonsIn(compact).slice(-2), barButtonsIn(wide).slice(-2)]).toEqual([["Quality: Auto", "Exit full screen"], ["Picture in picture", "Exit full screen"]]);
    expect([barOf(compact), barOf(wide)].map((classes) => classes.filter((cls) => cls.startsWith("h-")))).toEqual([[], []]);
  });

  // Changed on purpose for FBQ-MID's view round: facts.look differs, where facts.compact did.
  it("the same state draws both: only facts.look differs between them, and the quality button's words with it", () => {
    const state = played();
    const [compact, wide] = (["phone", "wide"] as const).map((look) => barFacts(state, false, false, look));
    expect({ ...compact, look: "wide", quality: wide.quality }).toStrictEqual(wide);
    expect([compact.quality?.text, wide.quality?.text]).toEqual(["Auto", "Auto (720p)"]);
  });
});
