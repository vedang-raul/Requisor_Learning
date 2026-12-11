// The trim's inputs (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, its
// frame S3, "A better trim"; the owner took every default that day): handles on the timeline that drag and take the
// arrow keys, typed times with nudges of a tenth of a second, and Set start here and Set end here, which take where
// the video stands. Times are written and read in tenths, "0:05.0", so every small move shows: today's labels round
// to whole seconds, and the first few presses seem to do nothing (S3's notes). Every move goes through edit-cuts.ts's
// own setTrimStart and setTrimEnd, which hold the trim to the video and the start TRIM_GAP_SECONDS before the end, in
// whole milliseconds, and give the very same edit when nothing changes, so the rule is written once and a view can
// compare by identity. What reads text, keys and points takes no edit (formatTenths, parseTime, typedTime,
// handleMove, pointerTime), so the recorder's own trim (board row TK) can use it as it is. Nothing here touches the
// page or the video: the view and the shell do.
import { setTrimEnd, setTrimStart, toWholeMs, TRIM_GAP_SECONDS, type Edit } from "@/lib/video/edit-cuts";

/** Which end of the trim an input moves. */
export type TrimSide = "start" | "end";

/** A nudge's or an arrow key's step, in seconds: a tenth either way, or a whole second with Shift (S3's notes). */
export type TrimStep = -1 | -0.1 | 0.1 | 1;

/** The part of a key press a handle reads; a React or DOM keyboard event fits it. */
export type HandleKey = {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
};

/** What a key does on a handle: a step, or as far as the handle can go, earliest (Home) or latest (End). */
export type HandleMove = TrimStep | "earliest" | "latest";

/** The timeline's box on the page, as getBoundingClientRect gives it: its left edge and its width, in pixels. */
export type TimelineBox = { readonly left: number; readonly width: number };

/** How far a side's handle can go, in seconds: the bounds its slider gives a screen reader. */
export type TrimBounds = { readonly min: number; readonly max: number };

const SECONDS_PER_HOUR = 3600;
// A field after a colon counts minutes or seconds, so it stays under 60: "1:75" is no time.
const UNDER = 60;
// Every field before the last is a whole number. The last may have a dot and a fraction; parseTime wants a digit in it.
const WHOLE_FIELD = /^[0-9]+$/;
const LAST_FIELD = /^([0-9]*)(?:\.([0-9]*))?$/;
const EARLIER_KEYS: readonly string[] = ["ArrowLeft", "ArrowDown"];
const LATER_KEYS: readonly string[] = ["ArrowRight", "ArrowUp"];

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * A time in whole tenths of a second, rounded a half up from its whole milliseconds, the precision every time in an
 * edit keeps (toWholeMs). From there on the numbers are integers, so 146.35 s is 1464 tenths whatever its floating
 * error, and formatTenths, typedTime and typeTrim always agree on what a time shows.
 */
const tenthsOf = (seconds: number): number => Math.round(Math.round(seconds * 1000) / 100);

// A fraction's tenth, rounded a half up on its own first two digits: "25" is 3, "249" is 2, and "95" is 10, a second.
const tenthOfFraction = (fraction: string): number =>
  Number(fraction.charAt(0) || "0") + (Number(fraction.charAt(1) || "0") >= 5 ? 1 : 0);

/**
 * A time as the trim writes it (S3's Words line): minutes, seconds and tenths, "0:05.0" and "2:20.0", with the hours
 * first from an hour on, "1:02:41.0". The tenth is the nearest, a half up (tenthsOf), so 59.95 s reads 1:00.0 and
 * 3599.95 s reads 1:00:00.0. A time below 0, or not a finite number, reads 0:00.0, as editorClock's reads 0:00.
 */
export function formatTenths(seconds: number): string {
  const tenths = Number.isFinite(seconds) ? Math.max(0, tenthsOf(seconds)) : 0;
  const whole = Math.floor(tenths / 10);
  const rest = `${twoDigits(whole % 60)}.${tenths % 10}`;
  const minutes = Math.floor(whole / 60);
  return whole < SECONDS_PER_HOUR ? `${minutes}:${rest}` : `${Math.floor(whole / SECONDS_PER_HOUR)}:${twoDigits(minutes % 60)}:${rest}`;
}

/**
 * What a person types for a time, in seconds to the nearest tenth, rounded a half up on the digits themselves, so no
 * floating error creeps in: "0:05.0", "5", "5.3", "1:05", "01:05.25" (1:05.3) and "1:02:41.0", with the spaces around
 * it trimmed. Up to three fields split by colons, hours, minutes and seconds: the first may be any size, so "75" is
 * 1:15 and "90:00" an hour and a half, and each after a colon is under 60, one digit or two. Only the last has a
 * fraction, and either side of its dot may be empty (".5", "5."). null for anything else: empty, letters, a sign of
 * either kind, "1:75", "1:2:3:4", a comma, a space inside, NaN, Infinity, an exponent, or digits too many to count.
 */
export function parseTime(text: string): number | null {
  const fields = text.trim().split(":");
  const leading = fields.slice(0, -1);
  const last = LAST_FIELD.exec(fields[fields.length - 1]);
  if (fields.length > 3 || last === null || !leading.every((field) => WHOLE_FIELD.test(field))) return null;
  const [, seconds, fraction = ""] = last;
  if (seconds === "" && fraction === "") return null;
  const counts = [...leading, seconds].map(Number);
  if (counts.slice(1).some((count) => count >= UNDER)) return null;
  const tenths = counts.reduce((sum, count) => sum * 60 + count, 0) * 10 + tenthOfFraction(fraction);
  return Number.isFinite(tenths) ? tenths / 10 : null;
}

/**
 * The time a typed text stands for in a video of the duration, or null when the trim refuses it and the box goes back
 * to the last good time (S3's notes): a text parseTime can't read, or a time past the video's end. The video's own end
 * is a legal time even when its length isn't a whole tenth: a time that reads as the end's shown time, as 2:26.4 does
 * for 146.37 s, stands for the exact end, not for a time past it.
 */
export function typedTime(text: string, duration: number): number | null {
  const time = parseTime(text);
  if (time === null) return null;
  const typed = tenthsOf(time);
  const end = tenthsOf(duration);
  if (typed === end) return duration;
  return typed < end ? time : null;
}

/** Where the side stands, in seconds. */
export const trimAt = (edit: Edit, side: TrimSide): number => (side === "start" ? edit.trimStart : edit.trimEnd);

/**
 * Moves the side to a time: a dragged handle's (pointerTime), or where the video stands for Set start here and Set
 * end here, as Mark start and Mark end read it. It is setTrimStart or setTrimEnd itself, so the move is held to the
 * video and TRIM_GAP_SECONDS from the other side, in whole milliseconds, and refused past the 100-part limit; a time
 * that is not a finite number, and a move that changes nothing, give the very same edit.
 */
export const moveTrim = (edit: Edit, side: TrimSide, seconds: number): Edit =>
  (side === "start" ? setTrimStart(edit, seconds) : setTrimEnd(edit, seconds));

/**
 * A nudge or an arrow key: the side moved exactly the step from where it stands, on the tenths or off them (a time Set
 * start here took stays off them), and held as moveTrim holds any move, so a step past the video's end lands on it.
 */
export const nudgeTrim = (edit: Edit, side: TrimSide, step: TrimStep): Edit => moveTrim(edit, side, trimAt(edit, side) + step);

/** Whether the step moves the side at all, so the view can turn its nudge off: exactly when nudgeTrim would change the edit. */
export const canNudgeTrim = (edit: Edit, side: TrimSide, step: TrimStep): boolean => nudgeTrim(edit, side, step) !== edit;

/**
 * How far the side can go with the other side where it stands, as the ARIA multi-thumb slider has each thumb's bounds
 * (the review of 11 Dec): the start from 0 to TRIM_GAP_SECONDS before the end, the end from TRIM_GAP_SECONDS after the
 * start to the video's end, in whole milliseconds, where Home and End take them on any trim at least that long. Each
 * takes in the side's own time, so a trim opened shorter, as a stored version's can be, still stands inside its
 * bounds. The 100-part limit sets no bound: it refuses a move within them.
 */
export function trimBounds(edit: Edit, side: TrimSide): TrimBounds {
  return side === "start"
    ? { min: 0, max: Math.max(edit.trimStart, toWholeMs(edit.trimEnd - TRIM_GAP_SECONDS)) }
    : { min: Math.min(edit.trimEnd, toWholeMs(edit.trimStart + TRIM_GAP_SECONDS)), max: edit.duration };
}

/**
 * A typed time, committed: typedTime's time, moved to as moveTrim moves, so a start typed past the end stops half a
 * second before it. A refused text gives the very same edit, and the view writes the side's time back into the box.
 * So does a time that reads as the side's shown time: the box shows tenths, and an exact time, such as a start at
 * 4.031 s from an earlier version, must not be rounded away, and the edit marked changed, by a box the tutor only
 * passed through.
 */
export function typeTrim(edit: Edit, side: TrimSide, text: string): Edit {
  const time = typedTime(text, edit.duration);
  return time === null || tenthsOf(time) === tenthsOf(trimAt(edit, side)) ? edit : moveTrim(edit, side, time);
}

/**
 * What a key does on a handle, as the ARIA slider pattern has it: ArrowLeft and ArrowDown a tenth earlier, ArrowRight
 * and ArrowUp a tenth later, a whole second with Shift (S3's notes), and Home and End as far as the handle can go, which
 * S3 doesn't draw. null for every other key, and for any key with Ctrl, Alt or Meta, which the browser and the system
 * keep.
 */
export function handleMove({ key, shiftKey, ctrlKey, altKey, metaKey }: HandleKey): HandleMove | null {
  if (ctrlKey || altKey || metaKey) return null;
  if (key === "Home") return "earliest";
  if (key === "End") return "latest";
  if (EARLIER_KEYS.includes(key)) return shiftKey ? -1 : -0.1;
  return LATER_KEYS.includes(key) ? (shiftKey ? 1 : 0.1) : null;
}

/**
 * A key on the side's handle. null when the key is not the handle's (handleMove), so the view leaves it to the browser;
 * otherwise the edit after the move, the very same edit when the holding leaves no room, and the view takes the key
 * either way, so an arrow at the end never scrolls the page. Home and End move toward the video's start and end, held
 * as moveTrim holds any move, so the start's End stops half a second before the end.
 */
export function trimKey(edit: Edit, side: TrimSide, key: HandleKey): Edit | null {
  const move = handleMove(key);
  if (move === null) return null;
  if (move === "earliest") return moveTrim(edit, side, 0);
  return move === "latest" ? moveTrim(edit, side, edit.duration) : nudgeTrim(edit, side, move);
}

/**
 * A point on the timeline as a time: x, the pointer event's clientX, read against the timeline's box from
 * getBoundingClientRect (both in the window's pixels), rounded to the tenth and held to the video. A point whose tenth
 * reaches the end's shown tenth stands for the exact end, as a typed time's does (typedTime), so the far right reads
 * 146.37 s, never the 146.4 its tenth would be, and 146.34 s, never 146.3: an end handle dragged back to the far
 * right leaves a whole video whole. The same time serves a click, which moves the video there, and a dragged handle,
 * which moveTrim then holds. null when the timeline has no width, a number isn't finite, or the length is below 0:
 * the view does nothing then.
 */
export function pointerTime(x: number, box: TimelineBox, duration: number): number | null {
  const share = (x - box.left) / box.width;
  if (!(box.width > 0) || !Number.isFinite(share) || !Number.isFinite(duration) || duration < 0) return null;
  const tenths = tenthsOf(share * duration);
  return tenths >= tenthsOf(duration) ? duration : Math.max(0, tenths / 10);
}
