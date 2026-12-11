// The lecture video player's markup (plan tasks 4.1, 4.2.8 and 5.1d), from the real component, as
// the tutor's editors render it, with no bar: the browser's own controls. A learner's page passes a
// bar since the owner's mock of 11 Dec (option B), and hls-player-bar.test.ts pins that player.
// Jest runs in node, with no DOM, so this renders it to HTML as a server would, where effects never
// run: hls-player-effect.test.ts runs the effect by hand, start-hls-player.test.ts tests what it
// starts, and player-boundary.test.ts holds it to its form. React running the effect, and real
// playback, first happen in a browser, in task 4.2's work against a ready video and task 4.5's
// device checks.
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Hls from "hls.js";
import { HlsPlayer } from "@/components/lesson/hls-player";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import type { SessionCaption } from "@/lib/player/playback-session";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

// A stand-in, so loading the component never loads hls.js, with calls that show.
jest.mock("hls.js", () => ({ __esModule: true, default: Object.assign(jest.fn(), { isSupported: jest.fn(() => true) }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const mockedHls = Hls as unknown as jest.Mock & { readonly isSupported: jest.Mock };

const PLAYBACK: Playback = { src: PLAYLIST_SRC, resume: "start" };
// A server render runs no effect, so nothing here reaches the link.
const LINK: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
// A poster as posterUrl (page-actions.ts) builds it: the poster route's path and the session's edit,
// which follows the render, not the version (task 4.R-F).
const POSTER = "/api/media/lessons/lesson-1/poster/?v=a1b2c3d4e5f60718";

const render = (poster?: string, playback: Playback | null = PLAYBACK, captions: readonly SessionCaption[] = []): string =>
  renderToStaticMarkup(createElement(HlsPlayer, { playback, link: LINK, poster, title: "Week 1: Welcome", captions }));

/** The video's classes, with the &amp; React writes for each & read back. */
const videoClasses = (markup: string): readonly string[] =>
  (/ class="([^"]*)"/.exec(markup)?.[1] ?? "").replace(/&amp;/g, "&").split(" ");

// Task 5.2c: the caption editor's preview track, a Blob URL of the edits as typed, and the session's
// two tracks it stands in for. The video's opening tag is the one the 5.1d case writes.
const SESSION_TRACKS: readonly SessionCaption[] = [
  { language: "pt-BR", label: "Portugues", src: "/api/media/lessons/lesson-1/captions/pt-BR/?v=fedcba9876543210" },
  { language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef" },
];
const PREVIEW: SessionCaption = { language: "en", label: "English", src: "blob:http://localhost:3000/0b0e5d4c-7a1f-4a57-9c1e-2f6d3b8a9c10" };
const VIDEO_OPEN = `<video controls="" playsinline="" poster="${POSTER}" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible">`;

/** The editor's player: the session's two tracks, and the preview given. */
const renderPreview = (preview: SessionCaption | null): string => renderToStaticMarkup(createElement(HlsPlayer, {
  playback: PLAYBACK, link: LINK, poster: POSTER, title: "Week 1: Welcome", captions: SESSION_TRACKS, preview,
}));

describe("HlsPlayer", () => {
  it("renders a video with the browser's own controls, played inline, named by the lesson's title", () => {
    expect(render()).toBe(
      '<video controls="" playsinline="" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible"></video>',
    );
  });

  it("renders the video with the poster and the lesson's title", () => {
    expect(render(POSTER)).toBe(
      `<video controls="" playsinline="" poster="${POSTER}" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible"></video>`,
    );
  });

  // posterUrl gives undefined for a lesson without a poster; the video then shows its black
  // background until it plays.
  it("renders no poster attribute without one", () => {
    expect(render()).not.toMatch(/\sposter=/);
    expect(render(undefined)).not.toMatch(/\sposter=/);
  });

  // During an error the box around the video is invisible (D5), and visibility passes down even in
  // full screen, where only the video shows. Without this variant, an error would blank the video
  // and its controls there; with it, the learner can still leave full screen.
  it("keeps the video visible in full screen", () => {
    expect(videoClasses(render(POSTER))).toContain("[&:fullscreen]:visible");
  });

  // Safari before 16.4 knows only the prefixed :-webkit-full-screen (plan task 4.2.8b). Each selector
  // is a class of its own, so each becomes a rule of its own: a browser drops a whole rule whose
  // selector list holds a pseudo-class it doesn't know.
  it("the lesson video stays visible in Safari's prefixed full screen too", () => {
    expect(videoClasses(render(POSTER))).toEqual(expect.arrayContaining(["[&:fullscreen]:visible", "[&:-webkit-full-screen]:visible"]));
  });

  // The container passes a null request in every error and while it reads the lesson again, and
  // that is when the class above matters: the video must stay, since unmounting it would take the
  // learner out of full screen (D5).
  it("keeps the same video, poster and full-screen class when the request is null", () => {
    expect(render(POSTER, null)).toBe(
      `<video controls="" playsinline="" poster="${POSTER}" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible"></video>`,
    );
  });

  // Task 5.1d: the session's caption files, which the browser lists in its own captions menu. None
  // carries default, so captions start off until the learner picks one.
  it("lists each caption file as a captions track, in order, none on by default", () => {
    const captions: readonly SessionCaption[] = [
      { language: "pt-BR", label: "Portugues", src: "/api/media/lessons/lesson-1/captions/pt-BR/?v=fedcba9876543210" },
      { language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef" },
    ];
    const video = `<video controls="" playsinline="" poster="${POSTER}" aria-label="Week 1: Welcome" class="aspect-video w-full bg-black [&amp;:fullscreen]:visible [&amp;:-webkit-full-screen]:visible">`;
    const markup = render(POSTER, PLAYBACK, captions);
    expect(markup).toBe(
      `${video}<track kind="captions" srcLang="pt-BR" label="Portugues" src="/api/media/lessons/lesson-1/captions/pt-BR/?v=fedcba9876543210"/>`
      + '<track kind="captions" srcLang="en" label="English" src="/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef"/></video>',
    );
    expect(markup).not.toMatch(/\sdefault/);
    // With none, nothing goes inside the video.
    expect(render(POSTER, PLAYBACK, [])).toBe(`${video}</video>`);
  });

  // Task 5.2c: one track in the menu, so captions never show twice and two languages never show at
  // once, and default, so the edits show without a visit to the captions menu.
  it("the editor's preview is listed alone and on, in place of the session's tracks", () => {
    const markup = renderPreview(PREVIEW);
    expect(markup).toBe(
      `${VIDEO_OPEN}<track kind="captions" srcLang="en" label="English" src="blob:http://localhost:3000/0b0e5d4c-7a1f-4a57-9c1e-2f6d3b8a9c10" default=""/></video>`,
    );
    SESSION_TRACKS.forEach(({ src }) => expect(markup).not.toContain(src));
  });

  it("while the preview isn't ready no track is listed, the session's included", () => {
    expect(renderPreview(null)).toBe(`${VIDEO_OPEN}</video>`);
  });

  it("leaves hls.js alone until a browser runs the effect", () => {
    render(POSTER);
    expect(mockedHls).not.toHaveBeenCalled();
    expect(mockedHls.isSupported).not.toHaveBeenCalled();
  });
});
