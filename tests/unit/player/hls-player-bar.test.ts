// The lecture video player for a learner (the owner's approved mock of 11 Dec, player-controls.html,
// option B, which reverses decision 24 for learners only): the video loses the browser's controls
// and sits in our control bar's box (player-bar.tsx), out of the tab order but focusable, so the
// container's focus rules (D16) still reach it. The tutor's editors pass no bar and keep the
// browser's own controls, as hls-player.test.ts pins. Jest runs in node, so the player renders as a
// server would, where no effect runs, and the bar's native rule is called by hand.
import * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Hls from "hls.js";
import { HlsPlayer } from "@/components/lesson/hls-player";
import { PlayerBar } from "@/components/lesson/player-bar/player-bar";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import { HLS_TYPE } from "@/lib/player/native-controller";
import type { SessionCaption } from "@/lib/player/playback-session";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

// A stand-in, so loading the component never loads hls.js, with calls that show.
jest.mock("hls.js", () => ({ __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const mockedHls = Hls as unknown as jest.Mock & { readonly isSupported: jest.Mock };
type Props = React.ComponentProps<typeof HlsPlayer>;

const PLAYBACK: Playback = { src: PLAYLIST_SRC, resume: "start" };
const LINK: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
const POSTER = "/api/media/lessons/lesson-1/poster/?v=a1b2c3d4e5f60718";
const CAPTIONS: readonly SessionCaption[] = [
  { language: "pt-BR", label: "Portugues", src: "/api/media/lessons/lesson-1/captions/pt-BR/?v=fedcba9876543210" },
  { language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef" },
];
// Changed on purpose for the next step (P8): the bar also hears whether the whole player is in full screen, and gets the frame to put there.
// Changed on purpose for the board's review of step 2: and whether it is the compact one, by the player's width.
// Changed on purpose for FBQ-MID: its look of three, and whether the phone bar's buttons wrap.
const FRAME_REF = { current: null };
const BAR: NonNullable<Props["bar"]> = { covered: false, fullScreen: false, look: "wide", wrap: false, frame: FRAME_REF };
const LEARNER: Props = { playback: PLAYBACK, link: LINK, poster: POSTER, title: "Week 1: Welcome", captions: [], bar: BAR };
const VIDEO_CLASS = "aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible";
// P8: in the whole player's full screen the video fills the player box, and the browser letterboxes the picture in it.
const FULL_SCREEN_VIDEO_CLASS = "h-full w-full bg-black object-contain [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible";

const render = (props: Props): string => renderToStaticMarkup(createElement(HlsPlayer, props));
const playButtons = (html: string): number => (html.match(/<button type="button" aria-label="Play"/g) ?? []).length;

/** Calls the player as a function inside a server render, so its hooks run, and keeps the element it returns. */
function probe(props: Props): ReactElement<React.ComponentProps<typeof PlayerBar>> {
  let made: ReactElement | undefined;
  const Probe = (): ReactElement => {
    made = HlsPlayer(props) as ReactElement;
    return made;
  };
  renderToStaticMarkup(createElement(Probe));
  if (made === undefined) throw new Error("the probe never rendered the player");
  return made as ReactElement<React.ComponentProps<typeof PlayerBar>>;
}

beforeEach(() => mockedHls.isSupported.mockClear());

describe("HlsPlayer on a learner's page", () => {
  it("has no browser controls: the video sits first in our bar's box, focusable but out of the tab order", () => {
    const html = render(LEARNER);
    expect(html.startsWith('<div tabindex="-1" class="relative')).toBe(true);
    expect(html).toContain(`<video tabindex="-1" playsinline="" poster="${POSTER}" aria-label="Week 1: Welcome" class="${VIDEO_CLASS}"></video>`);
    expect(html).not.toMatch(/<video[^>]*\scontrols/);
  });

  it("draws P1 before the first play: our Play over the poster, the bar's own Play, and 0:00", () => {
    const html = render(LEARNER);
    expect(playButtons(html)).toBe(2);
    expect(html).toContain('aria-label="Speed: 1x"');
    expect(html).toContain(">0:00<");
    expect(html).not.toContain("animate-spin");
  });

  it("leaves our Play out while the container's look covers the picture", () => {
    expect(playButtons(render({ ...LEARNER, bar: { ...BAR, covered: true } }))).toBe(1);
  });

  it("keeps the session's caption tracks inside the video, none on by default", () => {
    const html = render({ ...LEARNER, captions: CAPTIONS });
    expect(html).toContain('<track kind="captions" srcLang="pt-BR" label="Portugues"');
    expect(html).toContain('<track kind="captions" srcLang="en" label="English"');
    expect(html).not.toMatch(/<track[^>]*default/);
  });

  it("hands the bar the video's own ref, the playback, the link and whether the picture is covered", () => {
    const bar = probe({ ...LEARNER, bar: { ...BAR, covered: true } });
    expect(bar.type).toBe(PlayerBar);
    const video = bar.props.children as ReactElement & { readonly ref: unknown };
    expect(video.type).toBe("video");
    expect(bar.props.video).toBe(video.ref);
    expect(bar.props.video).toStrictEqual({ current: null });
    expect([bar.props.playback, bar.props.link, bar.props.covered]).toEqual([PLAYBACK, LINK, true]);
    expect(bar.props.playback).toBe(PLAYBACK);
    expect(bar.props.link).toBe(LINK);
  });

  it("hands the bar whether the whole player is in full screen, the frame to put there, and the caption tracks it lists", () => {
    const bar = probe({ ...LEARNER, captions: CAPTIONS, bar: { ...BAR, fullScreen: true } });
    expect([bar.props.fullScreen, bar.props.frame, bar.props.captions]).toEqual([true, FRAME_REF, CAPTIONS]);
    expect(bar.props.frame).toBe(FRAME_REF);
    expect(bar.props.captions).toBe(CAPTIONS);
    expect(probe(LEARNER).props.fullScreen).toBe(false);
  });

  // The board's review of step 2: the container reads the player's width from its frame, and the
  // bar is the compact one, P7 a's look, while the player is too narrow for the wide row. Changed on
  // purpose for FBQ-MID: the bar is handed its look of three and whether the phone bar wraps, which it
  // draws; the middle look and the wrap are drawn by the view round, so only the phone and wide looks
  // are drawn here.
  it("hands the bar its look and whether it wraps, as the container read them from the player's width, and the bar draws the phone and wide looks", () => {
    const told = [BAR, { ...BAR, look: "middle" as const }, { ...BAR, look: "phone" as const, wrap: true }].map((bar) => probe({ ...LEARNER, bar }).props);
    expect(told.map(({ look, wrap }) => [look, wrap])).toEqual([["wide", false], ["middle", false], ["phone", true]]);
    const [wide, phone] = (["wide", "phone"] as const).map((look) => render({ ...LEARNER, bar: { ...BAR, look } }));
    expect([wide.includes('aria-label="Volume"'), phone.includes('aria-label="Volume"')]).toEqual([true, false]);
  });

  it("in the whole player's full screen the video fills the player box, the picture letterboxed in it (P8)", () => {
    const html = render({ ...LEARNER, bar: { ...BAR, fullScreen: true } });
    expect(html).toContain(`aria-label="Week 1: Welcome" class="${FULL_SCREEN_VIDEO_CLASS}"`);
    expect(html.startsWith('<div tabindex="-1" class="relative h-full w-full')).toBe(true);
    expect(html).toContain('aria-label="Exit full screen"');
  });

  it("the bar's native rule asks hls.js first, and the element only where hls.js can't run", () => {
    const { nativeHls } = probe(LEARNER).props;
    const element = { canPlayType: jest.fn((): CanPlayTypeResult => "maybe") };
    expect(nativeHls(element)).toBe(false);
    expect(element.canPlayType).not.toHaveBeenCalled();
    mockedHls.isSupported.mockReturnValueOnce(false);
    expect(nativeHls(element)).toBe(true);
    expect(element.canPlayType.mock.calls).toEqual([[HLS_TYPE]]);
  });

  it("asks hls.js nothing while it renders: only a browser's effects do", () => {
    render(LEARNER);
    expect(mockedHls).not.toHaveBeenCalled();
    expect(mockedHls.isSupported).not.toHaveBeenCalled();
  });
});

describe("HlsPlayer in the tutor's editors, which pass no bar", () => {
  it.each([
    ["the editing preview", {}],
    ["the caption editor", { preview: null, videoHandle: { current: null } }],
  ])("%s keeps the browser's own controls and no bar of ours", (_label, extra) => {
    const html = render({ ...LEARNER, bar: undefined, ...extra });
    expect(html.startsWith(`<video controls="" playsinline="" poster="${POSTER}"`)).toBe(true);
    expect(html).not.toMatch(/tabindex|aria-label="Speed|aria-label="Play"/);
  });
});
