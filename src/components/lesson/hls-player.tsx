"use client";

// The player for uploaded lecture videos (plan tasks 4.1 and 4.2.8): a <video> played through
// hls.js, or through Safari's own HLS where hls.js can't run (task 4.3). On a learner's page our
// own control bar takes the place of the browser's controls (PlayerBar; the owner's approved mock
// of 11 Dec, option B, which reverses decision 24 for learners only); the tutor's editors pass no
// bar and keep the browser's own. This is the only file that loads hls.js, and only
// lazy-hls-player.tsx loads this file, through next/dynamic with ssr: false, so hls.js stays out
// of every server bundle and every page's first bundle (tests/unit/player/player-boundary.test.ts).
// Its one effect hands all the work to startHlsPlayer, where Jest can test it without a DOM. The
// container (task 4.2's uploaded-video branch) owns the playback request and the link; the types
// live in src/lib/player, since only the loader may name this file (D14).
// The session's caption files are the video's <track> children (task 5.1d), which the browser's
// own captions menu lists in the editors, and the bar's captions menu for a learner (P6), from the
// same list. None carries default, so captions start off. Each is keyed by its language, so a new
// file in that language keeps the element and the learner's choice, and hls.js, which touches only
// the tracks it makes itself, leaves them alone when it rebuilds. The bar puts the container's
// frame, the whole player, in full screen (P8), where the video fills the bar's box and the picture
// is letterboxed in it, and takes the look the container reads from the player's width: the wide,
// middle or phone bar, and whether the phone bar's buttons wrap (board row FBQ-MID).
// The caption editor (plan task 5.2c) hands two things a learner's page never does: a handle, which
// is then the video's ref, so the editor can read the time, seek and play; and a preview track,
// which is listed alone and on, in place of the session's tracks, so captions never show twice.
import { useEffect, useRef } from "react";
import Hls from "hls.js";
import { PlayerBar, type LearnerBar } from "@/components/lesson/player-bar/player-bar";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import type { SessionCaption } from "@/lib/player/playback-session";
import { startHlsPlayer, usesNativeHls } from "@/lib/player/start-hls-player";

type HlsPlayerProps = {
  /** The playlist and whether to start or carry on (D6). With null, nothing starts. */
  readonly playback: Playback | null;
  /** The one object the container shares with every hls.js instance (D6); passed on, never read here. */
  readonly link: PlayerLink;
  /** The poster's URL with the session's edit (D14), which follows the render, not the version; or none. */
  readonly poster?: string;
  /** The lesson's title, used as the video's accessible name. */
  readonly title: string;
  /** The session's caption tracks, in its order, for the browser's own captions menu (task 5.1d). */
  readonly captions: readonly SessionCaption[];
  /**
   * The caption editor's preview track (task 5.2c). A learner's page never passes it. Once it is
   * passed, the session's tracks are not listed: null lists none, and a track is listed alone and
   * carries default, so the editor's video shows the edits without a visit to the captions menu.
   */
  readonly preview?: SessionCaption | null;
  /**
   * The caption editor's handle on the video (task 5.2c): React writes the element into it, as into
   * any ref, and clears it when the video goes. The effect reads the element from it too.
   */
  readonly videoHandle?: { current: HTMLVideoElement | null };
  /**
   * A learner's page: our control bar in place of the browser's controls, and whether the
   * container's loading or error look covers the picture. The tutor's editors pass none.
   */
  readonly bar?: LearnerBar;
};

// One frozen list, for a preview that isn't ready.
const NO_TRACKS: readonly SessionCaption[] = Object.freeze([]);
const VIDEO_LOOK = "aspect-video w-full bg-black [&:fullscreen]:visible [&:-webkit-full-screen]:visible";
// P8: the whole player in full screen. The video fills the bar's box, which fills the screen, and
// the browser letterboxes the picture in it, whatever the screen's shape.
const FULL_SCREEN_VIDEO_LOOK = "h-full w-full bg-black object-contain [&:fullscreen]:visible [&:-webkit-full-screen]:visible";

/** Whether Safari's own HLS plays the element, asked here for the bar's speeds, since only this file names hls.js. */
const nativeHls = (media: Pick<HTMLMediaElement, "canPlayType">): boolean => usesNativeHls(Hls, media);

export function HlsPlayer({ playback, link, poster, title, captions, preview, videoHandle, bar }: HlsPlayerProps) {
  const ownRef = useRef<HTMLVideoElement>(null);
  // The editor's handle is the video's ref when there is one, so the element reaches it and the effect alike.
  const videoRef = videoHandle ?? ownRef;

  // React runs the returned cleanup, which destroys the player, on unmount and before a new
  // playback request; a new request object rebuilds hls.js on the same element, so full screen
  // and volume stay (D5). The link stays out of the list: it is one object for the player's whole
  // life, and the controller reads its report and renewalDue only at the moment it uses them.
  useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]);
  const tracks = preview === undefined ? captions : preview === null ? NO_TRACKS : [preview];

  // [&:fullscreen]:visible: during an error the box around the video is invisible (D5), and in full
  // screen the video would inherit that and go blank with its controls; this keeps it on show.
  // Safari before 16.4 knows only :-webkit-full-screen, hence the second class: a rule of its own,
  // since a browser drops a whole rule whose selectors include one it doesn't know. autoprefixer
  // can't stand in for it: its prefixed copy of the first rule renames the class to this one. Nor
  // does it rely on the correct copy that Turbopack's Lightning CSS adds for package.json's
  // browserslist. autoprefixer drops a prefixed rule that sits right before its unprefixed form when
  // no listed browser needs the prefix; Safari 15 in that browserslist keeps it even then.
  // With the bar, the video has no controls, and tabIndex -1 keeps it focusable for the container's
  // focus rules (D16) and the bar's keys, out of the tab order the bar's buttons are in.
  const video = (
    <video
      ref={videoRef}
      controls={bar === undefined}
      tabIndex={bar === undefined ? undefined : -1}
      playsInline
      poster={poster}
      aria-label={title}
      className={bar?.fullScreen === true ? FULL_SCREEN_VIDEO_LOOK : VIDEO_LOOK}
    >
      {tracks.map(({ language, label, src }) => (
        <track key={language} kind="captions" srcLang={language} label={label} src={src} default={preview !== undefined} />
      ))}
    </video>
  );
  if (bar === undefined) return video;
  return (
    <PlayerBar
      video={videoRef}
      playback={playback}
      link={link}
      nativeHls={nativeHls}
      covered={bar.covered}
      fullScreen={bar.fullScreen}
      look={bar.look}
      wrap={bar.wrap}
      frame={bar.frame}
      captions={tracks}
    >
      {video}
    </PlayerBar>
  );
}
