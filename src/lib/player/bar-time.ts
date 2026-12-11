// The control bar's time, as the owner's approved mock draws it (player-controls.html, option B,
// 11 Dec): the clock under the picture, "3:12 / 41:05", which reads 0:00 before the first play
// (P1), and the seek bar's spoken value, its aria-valuetext, "3 minutes 12 seconds of 41 minutes 5
// seconds" (P2's Words line). The clock is the app's own (formatClock in transcript.ts: m:ss, and
// h:mm:ss from an hour on), as the upload, version and caption words read it. Both round down to
// the whole second, so the clock and the seek bar always name the same one. A length the bar can't
// know, NaN before the metadata is in, or Infinity for a stream with no end, shows no length: the
// position stands alone. The spoken value's words, its units and the "of" between the two times,
// are player-words.ts's, as every word the player shows is. Nothing here touches the element or
// React.
import { formatClock } from "@/lib/courses/transcript";
import { PLAYER_BAR_WORDS } from "./player-words";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

/** Whether a duration is a length the bar shows: a finite number of seconds above 0. */
const isLength = (duration: number): boolean => Number.isFinite(duration) && duration > 0;

/**
 * The position, kept within the length, so the bar never shows a time past the end. A position that
 * isn't a finite number counts as 0, as skipTarget's does (playback-choices.ts).
 */
const within = (position: number, length: number): number => Math.min(Number.isFinite(position) ? position : 0, length);

/**
 * Seconds as the bar's clock shows them: "0:00", "3:12", "41:05", "1:02:41", with hours only from
 * an hour on. Rounded down to the whole second. Anything but a finite number reads 0:00, and so
 * does a time before 0.
 */
export function clockTime(seconds: number): string {
  return formatClock(Number.isFinite(seconds) ? seconds : 0);
}

/** The clock on the bar: "3:12 / 41:05", or the position alone while the length is unknown, as 0:00 before the first play (P1). */
export function timeReadout(position: number, duration: number): string {
  return isLength(duration) ? `${clockTime(within(position, duration))} / ${clockTime(duration)}` : clockTime(position);
}

const { counted, positionOf } = PLAYER_BAR_WORDS;

/**
 * Seconds as a screen reader says them (P2's Words line): "3 minutes 12 seconds", "1 hour 2 minutes
 * 41 seconds", "1 minute". A part that is 0 is left out, so 3605 seconds is "1 hour 5 seconds",
 * except at the start itself, which is "0 seconds". Rounded down to the whole second, as the clock
 * is, and anything but a finite number, or a time before 0, is 0 seconds.
 */
export function spokenTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(Math.floor(seconds), 0) : 0;
  if (whole === 0) return counted("second", 0);
  const hours = Math.floor(whole / SECONDS_PER_HOUR);
  const minutes = Math.floor((whole % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const rest = whole % SECONDS_PER_MINUTE;
  return [
    ...(hours > 0 ? [counted("hour", hours)] : []),
    ...(minutes > 0 ? [counted("minute", minutes)] : []),
    ...(rest > 0 ? [counted("second", rest)] : []),
  ].join(" ");
}

/**
 * The seek bar's spoken value, its aria-valuetext (P2): "3 minutes 12 seconds of 41 minutes 5
 * seconds", or the position alone while the length is unknown.
 */
export function spokenPosition(position: number, duration: number): string {
  return isLength(duration) ? positionOf(spokenTime(within(position, duration)), spokenTime(duration)) : spokenTime(position);
}
