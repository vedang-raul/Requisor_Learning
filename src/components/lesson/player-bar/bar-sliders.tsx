// The control bar's two sliders and its phone clock (the owner's approved mock of 11 Dec,
// player-controls.html, option B): the seek bar, "Video position", with its loaded and watched
// fills under it and its spoken value (P2), drawn off before the first play (P1), and the volume
// slider (P2). Both are the browser's own range inputs over the mock's fills, so a keyboard, a
// screen reader, iPhone's VoiceOver included, and touch work them as any slider; the seek bar's
// arrows are its handler's, which moves 10 s as J and L do. On the compact bar, P7 a's look, the
// times sit under the seek bar and the volume is left out: on a phone its own buttons set it (P7).
// Since the board's review of step 2, the facts say which bar it is, from the player's own width,
// and since board row FBQ-MID which of three looks: the middle bar (M1) keeps Mute and the volume
// slider, and the clock in the row, as the wide bar does, and only the phone bar has the times under
// the seek bar. Which looks draw Mute and the volume is lookDraws's (bar-width.ts), as the focus rule
// reads it (noteLook). Plain functions, no hooks, so the tests render them as they are. No "use
// client": only the bar's client component renders them, and they take function props.
import type { ReactElement } from "react";
import { Volume2, VolumeX } from "lucide-react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import type { BarFacts } from "@/lib/player/bar-state";
import { lookDraws } from "@/lib/player/bar-width";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { FOCUS_RING, ICON, ICON_BUTTON } from "./bar-look";

// The seek bar: a 16 px row, 4 px in from the bar's sides; a 4 px track 6 px down it, white at 28%,
// the loaded part at 55% and the watched part white, and a 12 px white thumb ringed in the bar's
// black. The input reaches 6 px past each end, so its thumb's middle sits on the watched part's end,
// and 4 px above and below the row: 24 px high, the target WCAG 2.5.8 asks, centred on the track,
// with the thumb 6 px down it, so the look stays the row's. The two sliders share the rest of their
// look, and each sets its own height, so no input carries two. Every class is written out whole, as
// Tailwind finds only those.
const SEEK = "relative mx-1 h-4 flex-none";
const TRACK = "absolute inset-x-0 top-1.5 h-1 rounded bg-white/[.28]";
const LOADED = "absolute inset-y-0 left-0 rounded bg-white/55";
const WATCHED = "absolute inset-y-0 left-0 rounded bg-white";
const THUMB_OFF = "absolute left-0 top-0.5 -ml-1.5 h-3 w-3 rounded-full bg-white shadow-[0_0_0_2px_rgba(9,9,11,.6)]";
const RANGE = `m-0 cursor-pointer appearance-none bg-transparent ${FOCUS_RING} [&::-moz-range-track]:bg-transparent`;
const SEEK_INPUT = `absolute -left-1.5 -top-1 h-6 w-[calc(100%+12px)] ${RANGE} [&::-webkit-slider-runnable-track]:h-6`
  + " [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0"
  + " [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-[0_0_0_2px_rgba(9,9,11,.6)]"
  + " [&::-webkit-slider-thumb]:mt-1.5 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none"
  + " [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_0_2px_rgba(9,9,11,.6)]";
// The volume: a 56 px track with a white fill and, as the mock draws it, no thumb to see.
const VOLUME = "inline-flex flex-none items-center";
const VOLUME_BOX = "relative ml-0.5 mr-2 h-4 w-14";
const VOLUME_INPUT = `absolute inset-0 h-4 w-full ${RANGE} [&::-webkit-slider-runnable-track]:h-4`
  + " [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-transparent"
  + " [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-transparent";
// P7: the position and the length under the seek bar, on the phone bar.
const PHONE_TIMES = "-mt-0.5 mx-1 flex justify-between text-[11px] font-medium leading-[14px] tabular-nums text-zinc-200";

/**
 * The seek bar: off before the first play and while the length is unknown (P1), else the slider over
 * its fills (P2). While it has the focus its spoken value stays put as the video plays (bar-state.ts),
 * having said where the video stands as the focus came; without the focus it follows the video.
 */
export function seekBar({ seek }: BarFacts, { onSeek, onSeekKey, onSeekFocus, onSeekBlur }: BarHandlers): ReactElement {
  if (seek === null) {
    return (
      <div aria-hidden="true" className={`${SEEK} opacity-45`}>
        <span className={TRACK} />
        <span className={THUMB_OFF} />
      </div>
    );
  }
  return (
    <div className={SEEK}>
      <span aria-hidden="true" className={TRACK}>
        <span className={LOADED} style={{ width: seek.buffered }} />
        <span className={WATCHED} style={{ width: seek.played }} />
      </span>
      <input
        type="range"
        aria-label={PLAYER_BAR_WORDS.position}
        min={0}
        max={seek.max}
        step={1}
        value={seek.value}
        aria-valuetext={seek.valueText}
        onChange={(event) => onSeek(Number(event.currentTarget.value))}
        onKeyDown={onSeekKey}
        onFocus={onSeekFocus}
        onBlur={onSeekBlur}
        className={SEEK_INPUT}
      />
    </div>
  );
}

/** P7: the position and the length under the seek bar, on the phone bar alone; "0:00" and nothing before the first play. */
export function phoneTimes({ position, length, look }: BarFacts): ReactElement | null {
  if (look !== "phone") return null;
  return (
    <div className={PHONE_TIMES}>
      <span>{position}</span>
      <span>{length}</span>
    </div>
  );
}

/** Mute, pressed while muted, and the volume slider (P2), together where the look draws them (lookDraws): on the wide and middle bars, not the phone bar (P7 a). */
export function volumeControl({ muted, volume, look }: BarFacts, { onMute, onVolume }: BarHandlers): ReactElement | null {
  if (!lookDraws(look, "volume")) return null;
  const Icon = muted ? VolumeX : Volume2;
  return (
    <span className={VOLUME}>
      <button type="button" aria-label={PLAYER_BAR_WORDS.mute} aria-pressed={muted} onClick={onMute} className={ICON_BUTTON}>
        <Icon className={ICON} aria-hidden="true" />
      </button>
      <span className={VOLUME_BOX}>
        <span aria-hidden="true" className={TRACK}>
          <span className={WATCHED} style={{ width: `${volume}%` }} />
        </span>
        <input
          type="range"
          aria-label={PLAYER_BAR_WORDS.volume}
          min={0}
          max={100}
          step={5}
          value={volume}
          onChange={(event) => onVolume(Number(event.currentTarget.value))}
          className={VOLUME_INPUT}
        />
      </span>
    </span>
  );
}
