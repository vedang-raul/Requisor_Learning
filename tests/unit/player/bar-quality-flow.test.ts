// The quality button from hls.js to the bar's markup, short of React (the owner's approved mock of
// 11 Dec, player-controls.html, option B's step 2: P1, P2, P4, P5 and P7 b, with Q5). The real
// hls.js controller, on fake-hls.ts's hls.js and hls-controller-fixtures.ts's element, plugs into
// the quality hub on the player's link; the bar watches the same link's port, as its effect does
// (watchQuality), keeps what it hears in its reducer, opens its menu and picks through its
// handlers, and draws playerBox. The bar watches the link before the controller starts, as React
// runs the bar's effects before the player's. So these tests follow a pick from the menu to
// hls.js's nextLevel and back to the button's words, and hold the board's note for the menu: none
// of hls.js's Level objects, URLs or level details reach the bar's state, its facts or its markup.
import * as React from "react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { playerBox } from "@/components/lesson/player-bar/bar-view";
import type { HlsLevel } from "@/lib/player/attach-hls";
import { watchQuality } from "@/lib/player/bar-effects";
import { barHandlers, type BarHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, NO_READING, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { startHlsController, type PlayerLink } from "@/lib/player/hls-controller";
import { startNativeController } from "@/lib/player/native-controller";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import { NO_QUALITY, qualityPortOf } from "@/lib/player/quality-port";
import { PLAYLIST_SRC, fakeHls, type Fake, type Step } from "./fixtures/fake-hls";
import { FakeVideo, emitHls, parsedWith, resetting, windowWith } from "./fixtures/hls-controller-fixtures";
import { LECTURE_V1_LEVELS } from "./fixtures/lecture-renditions";
import { FakeNativeVideo } from "./fixtures/native-video";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const LAPTOP_768 = windowWith(1366, 768, 1); // P4
const SCREEN_1080 = windowWith(1920, 1080, 1); // P5
const LECTURE = parsedWith(LECTURE_V1_LEVELS);
// hls.js lists lecture-v1's levels lowest first: 360p, 720p, 1080p.
const [LEVEL_360, LEVEL_720] = [0, 1];

/** A link with no container behind it, shared by the instances on one element, as the player's is. */
const quietLink = (): PlayerLink => ({ carry: null, media: null, report: () => undefined, renewalDue: () => false });

/** Starts an hls.js instance on the element and the link, as the player's effect does, on a fresh fake hls.js. */
function startOn(video: FakeVideo, link: PlayerLink, resume: "start" | "carry"): { readonly fake: Fake; readonly cleanup: (() => void) | undefined } {
  const fake = fakeHls();
  const cleanup = startHlsController({ Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume }, link });
  return { fake, cleanup };
}

/** Each pick that reached hls.js, in order. */
const nextLevels = (steps: readonly Step[]): readonly Step[] => steps.filter(([step]) => step === "nextLevel");

const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });
const VIDEO = createElement("video", { "data-stand-in": "video" });

/**
 * A bar on the link, before the first play: its reducer, fed by watchQuality as its effect feeds
 * it, its handlers for the state now, as each render makes them, and its markup for the state now.
 */
function barOn(link: PlayerLink) {
  let state: BarState = barReducer(initialBarState(), { type: "attached", reading: NO_READING, speeds: PLAYBACK_SPEEDS });
  const dispatch = (change: BarUpdate): void => {
    state = barReducer(state, change);
  };
  const qualityButton = { focus: jest.fn() };
  // Changed on purpose for the board's review of step 2: the bar's effect hands over no window, whose
  // media query said whether the bar was compact; the container now tells it, from the player's width.
  const stop = watchQuality({ port: qualityPortOf(link), dispatch });
  const handlers = (): BarHandlers => barHandlers({
    media: () => null, facts: barFacts(state, false), dispatch, view: () => null, doc: () => null, frame: { current: null }, languages: [],
    menus: {
      speed: { button: { current: null }, menu: { current: null } },
      captions: { button: { current: null }, menu: { current: null } },
      quality: { button: { current: qualityButton }, menu: { current: null } },
    },
    quality: () => qualityPortOf(link),
  });
  const markup = (): string => renderToStaticMarkup(createElement(Fragment, null, playerBox({
    facts: barFacts(state, false), handlers: handlers(), tracks: [], children: VIDEO,
    refs: { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() },
  })));
  return { state: (): BarState => state, handlers, markup, stop, qualityButton };
}

const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** The quality button as a screen reader and the eye meet it, its name and its text, or null without one. */
const qualityButtonIn = (html: string): readonly string[] | null => {
  const found = /<button type="button" aria-haspopup="menu" aria-expanded="(?:true|false)" aria-label="(Quality: [^"]*)"[^>]*>([^<]*)<\/button>/.exec(html);
  return found === null ? null : [found[1], found[2]];
};
/** The open menu's items as the eye reads them, each after a tick when it is checked. */
const menuIn = (html: string): readonly string[] =>
  [...html.matchAll(/<button type="button" role="menuitemradio" aria-checked="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)]
    .map(([, checked, inner]) => (checked === "true" ? `[x] ${textOf(inner)}` : textOf(inner)));

describe("the quality button, from hls.js to the bar", () => {
  // P1's notes: before the first play only the list of sizes is loaded, and the quality reads Auto.
  it("comes once the manifest is parsed, reading Auto, then what Auto plays (P1, P2)", () => {
    const link = quietLink();
    const bar = barOn(link);
    const { fake } = startOn(new FakeVideo("resolve", LAPTOP_768), link, "start");
    expect(qualityButtonIn(bar.markup())).toBeNull();
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    expect(qualityButtonIn(bar.markup())).toEqual(["Quality: Auto", "Auto"]);
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    expect(qualityButtonIn(bar.markup())).toEqual(["Quality: Auto (720p)", "Auto (720p)"]);
  });

  // P4's notes: the list is checked again each time the menu opens, so moving the window to a bigger screen adds 1080p.
  it("opens its menu with the sizes read again: the window moved to a 1920 x 1080 screen adds 1080p (P4, P5)", () => {
    const link = quietLink();
    const bar = barOn(link);
    const video = new FakeVideo("resolve", LAPTOP_768);
    const { fake } = startOn(video, link, "start");
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    bar.handlers().onQualityButton();
    expect([bar.state().menu, menuIn(bar.markup())]).toEqual(["quality", ["[x] Auto (720p)", "720p", "360p"]]);
    bar.handlers().onQualityButton();
    video.ownerDocument = { defaultView: SCREEN_1080 };
    expect(menuIn(bar.markup())).toEqual([]);
    bar.handlers().onQualityButton();
    expect(menuIn(bar.markup())).toEqual(["[x] Auto (720p)", "1080p", "720p", "360p"]);
  });

  // P4's notes: picking 720p or 360p keeps that size until the learner picks Auto again.
  it("a pick plays through hls.js's nextLevel, closes the menu with the focus on its button, and the button shows it; Auto again reads what Auto plays", () => {
    const link = quietLink();
    const bar = barOn(link);
    const { fake } = startOn(new FakeVideo("resolve", LAPTOP_768), link, "start");
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    bar.handlers().onQualityButton();
    bar.handlers().onQuality(360);
    expect(nextLevels(fake.steps)).toEqual([["nextLevel", LEVEL_360]]);
    expect([bar.state().menu, qualityButtonIn(bar.markup()), bar.qualityButton.focus.mock.calls]).toEqual([null, ["Quality: 360p", "360p"], [[{ preventScroll: true }]]]);
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_360 });
    bar.handlers().onQualityButton();
    expect(menuIn(bar.markup())).toEqual(["Auto", "720p", "[x] 360p"]);
    bar.handlers().onQuality("auto");
    expect(nextLevels(fake.steps)).toEqual([["nextLevel", LEVEL_360], ["nextLevel", -1]]);
    expect(qualityButtonIn(bar.markup())).toEqual(["Quality: Auto (360p)", "Auto (360p)"]);
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    expect(qualityButtonIn(bar.markup())).toEqual(["Quality: Auto (720p)", "Auto (720p)"]);
  });

  // P4's notes and Q5: a pick stays through the link's renewals within the video, which reload
  // hls.js, and each new video starts on Auto; the quality is never kept in storage.
  it("keeps a pick through a renewal, the button steady, and a new video goes back to Auto, with no button until its sizes come", () => {
    const link = quietLink();
    const bar = barOn(link);
    const video = new FakeVideo("resolve", LAPTOP_768);
    const first = startOn(video, link, "start");
    emitHls(first.fake, "MANIFEST_PARSED", LECTURE);
    bar.handlers().onQualityButton();
    bar.handlers().onQuality(360);
    first.cleanup?.();
    const renewed = startOn(video, link, "carry");
    expect(qualityButtonIn(bar.markup())).toEqual(["Quality: 360p", "360p"]);
    emitHls(renewed.fake, "MANIFEST_PARSED", LECTURE);
    expect([nextLevels(renewed.fake.steps), qualityButtonIn(bar.markup())]).toEqual([[["nextLevel", LEVEL_360]], ["Quality: 360p", "360p"]]);
    renewed.cleanup?.();
    const replaced = startOn(video, link, "start");
    expect(qualityButtonIn(bar.markup())).toBeNull();
    emitHls(replaced.fake, "MANIFEST_PARSED", LECTURE);
    expect([qualityButtonIn(bar.markup()), nextLevels(replaced.fake.steps)]).toEqual([["Quality: Auto", "Auto"], []]);
  });

  // P7 b: on iPhones below iOS 17.1 Safari's own player picks the size, and plugs nothing into the hub.
  it("Safari's own player offers no sizes, so the bar draws no quality button", () => {
    const link = quietLink();
    const bar = barOn(link);
    startNativeController({ media: new FakeNativeVideo({ answer: "maybe" }).element, playback: { src: PLAYLIST_SRC, resume: "start" }, link });
    expect([bar.state().quality, qualityButtonIn(bar.markup())]).toEqual([NO_QUALITY, null]);
  });

  it("stops hearing the port once the bar's effect is cleaned up", () => {
    const link = quietLink();
    const bar = barOn(link);
    const { fake } = startOn(new FakeVideo("resolve", LAPTOP_768), link, "start");
    bar.stop();
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    expect([bar.state().quality, qualityButtonIn(bar.markup())]).toEqual([NO_QUALITY, null]);
  });
});

describe("the board's note: no Level object, URL or level details in the bar", () => {
  const TOKEN_PATH = "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl";
  // hls.js's Level objects as hls.js 1.7.4 lists them, with the fields that hold the playback
  // token's path and, once the level is loaded, its segments' URLs. The bar may read only sizes.
  const LEVELS_WITH_URLS = LECTURE_V1_LEVELS.map(({ width, height }) => ({
    width,
    height,
    bitrate: height * 4_000,
    name: `${height}p`,
    url: [`${TOKEN_PATH}/master_${height}p.m3u8`],
    uri: `${TOKEN_PATH}/master_${height}p.m3u8`,
    attrs: { RESOLUTION: `${width}x${height}`, URI: `master_${height}p.m3u8` },
    details: { url: `${TOKEN_PATH}/master_${height}p.m3u8`, fragments: [{ url: `https://delivery.example.test/hls/master_${height}p_00001.ts` }] },
  })) as readonly HlsLevel[];

  /** Every value in the state or the facts, down to the leaves, with the key that holds it. */
  const leaves = (value: unknown, key = ""): ReadonlyArray<readonly [key: string, leaf: unknown]> =>
    typeof value === "object" && value !== null ? Object.entries(value).flatMap(([inner, nested]) => leaves(nested, inner)) : [[key, value]];

  it("its state, its facts and its markup hold only plain numbers and words: through the manifest, a switch, a fresh read, a pick and Auto again", () => {
    const link = quietLink();
    const bar = barOn(link);
    const { fake } = startOn(new FakeVideo("resolve", SCREEN_1080), link, "start");
    const seen: Array<{ readonly state: BarState; readonly html: string }> = [];
    const look = (): void => {
      seen.push({ state: bar.state(), html: bar.markup() });
    };
    emitHls(fake, "MANIFEST_PARSED", parsedWith(LEVELS_WITH_URLS));
    look();
    emitHls(fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    look();
    bar.handlers().onQualityButton();
    look();
    bar.handlers().onQuality(360);
    look();
    bar.handlers().onQualityButton();
    bar.handlers().onQuality("auto");
    look();
    expect(seen.map(({ state }) => state.quality.heights)).toEqual(Array(5).fill([1080, 720, 360]));
    expect(Object.keys(bar.state().quality).sort()).toEqual(["choice", "heights", "playing"]);
    const found = seen.flatMap(({ state }) => [...leaves(state), ...leaves(barFacts(state, false))]);
    expect(found.filter(([key]) => /^(url|uri|attrs|details|fragments|bitrate|levels|width)$/.test(key))).toEqual([]);
    expect(found.filter(([, leaf]) => typeof leaf === "string" && /\/api\/|\.m3u8|\.ts\b|https?:|eyJ/.test(leaf))).toEqual([]);
    // The icons' SVG namespace is the one http: URL the bar's markup may hold.
    const withoutSvgNamespace = (html: string): string => html.replace(/ xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, "");
    seen.forEach(({ html }) => expect(withoutSvgNamespace(html)).not.toMatch(/\/api\/|\.m3u8|\.ts\b|https?:|eyJ|master_|delivery/));
  });
});
