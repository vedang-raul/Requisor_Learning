// The caption editor's side of the lesson video (plan task 5.2c): the file the preview track plays,
// the Blob URL it plays from, and how the editor reads the video's time and plays from a caption.
// Everything the browser gives comes in as an argument, so node tests drive it. It runs in the
// browser, Safari 15 included: no lookbehind, and none of .at, findLast, toSorted, Object.hasOwn or
// isWellFormed.
import { captionVtt, cleanCueText } from "@/lib/media/caption-cues";

/** A row as the preview reads it. A time is in seconds of the video, or null while its field doesn't read. */
export type PreviewRow = { readonly start: number | null; readonly end: number | null; readonly text: string };

// Whole milliseconds of 0 or more, or null: captionVtt throws on anything else. NaN and the
// infinities fail the same test.
function msOf(seconds: number | null): number | null {
  if (seconds === null) return null;
  const ms = Math.round(seconds * 1000);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

type ShowableRow = PreviewRow & { readonly start: number; readonly end: number };

// A browser can show a row whose two times read, whose end comes after its start, and which has words.
function showable(row: PreviewRow): row is ShowableRow {
  const start = msOf(row.start);
  const end = msOf(row.end);
  return start !== null && end !== null && end > start && cleanCueText(row.text) !== "";
}

/**
 * The preview track's file: the rows a browser can show, in the order given, written by captionVtt
 * as a save writes them, so the words are cleaned and escaped the same way. A row whose time is
 * still being typed is left out rather than thrown on. Overlaps stay, and so does a caption that
 * runs past the video's end: the video simply ends.
 */
export function previewVtt(rows: readonly PreviewRow[]): string {
  return captionVtt(rows.filter(showable).map(({ start, end, text }) => ({ start, end, text })));
}

/** Makes a URL for a file and gives one back: the browser's object URLs, or stand-ins. */
export type PreviewUrls = { readonly make: (vtt: string) => string; readonly revoke: (url: string) => void };

/** The browser's object URLs. Called only inside an effect, so a server render makes no URL. */
export function browserUrls(): PreviewUrls {
  return {
    make: (vtt) => URL.createObjectURL(new Blob([vtt], { type: "text/vtt" })),
    revoke: (url) => URL.revokeObjectURL(url),
  };
}

export type PreviewInput = { readonly vtt: string; readonly urls: PreviewUrls; readonly show: (url: string) => void };

/**
 * Makes the file's URL and shows it. The cleanup gives exactly that URL back, and React runs it
 * before the next file's effect and when the editor closes, so one URL is held at a time.
 */
export function startPreview({ vtt, urls, show }: PreviewInput): () => void {
  const url = urls.make(vtt);
  show(url);
  return () => urls.revoke(url);
}

/** What the editor reads and does on the video: the page's video fits, and so does a stand-in. */
export type EditorVideoElement = Pick<HTMLMediaElement, "currentTime" | "readyState" | "paused" | "play">;

/** How often the playhead is read: timeupdate gives about this at best. */
export const PLAYHEAD_MS = 250;

/**
 * A reader of the video's time, with a memory of its own. An element that holds nothing yet reads
 * 0 whatever the truth (before the first play, and while the player renews its link), so that 0
 * says nothing. When the renewed player has its first data, the element reads 0 for a moment before
 * hls.js moves it back to where it carried on, so one 0 straight after a later time is held back
 * once: a real move to 0 shows one tick late.
 */
export function playheadReader(): (video: EditorVideoElement | null) => number | null {
  let last: number | null = null;
  let held = false;
  return (video) => {
    if (video === null) return null;
    const time = video.currentTime;
    if (!(Number.isFinite(time) && time >= 0)) return null;
    if (time === 0 && video.readyState === 0) return null;
    if (time === 0 && last !== null && last > 0 && !held) {
      held = true;
      return null;
    }
    held = false;
    last = time;
    return time;
  };
}

/** The window's setInterval and clearInterval fit every and stop; each is called bare, as the window's own must be. */
export type PlayheadInput<Id> = {
  readonly video: () => EditorVideoElement | null;
  readonly read: (video: EditorVideoElement | null) => number | null;
  readonly every: (run: () => void, ms: number) => Id;
  readonly stop: (id: Id) => void;
  readonly onTime: (seconds: number) => void;
};

/**
 * Reads the playhead four times a second and passes on only a changed reading, so a paused video
 * costs nothing. The video is asked for at every tick, so one that Try again mounted anew is followed.
 */
export function watchPlayhead<Id>({ video, read, every, stop, onTime }: PlayheadInput<Id>): () => void {
  let sent: number | null = null;
  const id = every(() => {
    const seconds = read(video());
    if (seconds === null || seconds === sent) return;
    sent = seconds;
    onTime(seconds);
  }, PLAYHEAD_MS);
  return () => stop(id);
}

/**
 * Plays the video from a caption's start: the time first, then play. A refused play is swallowed,
 * and the video stays where it was put. Nothing for no video, or for a time that is not a number of
 * 0 or more, as a start still being typed has.
 */
export function playFrom(video: EditorVideoElement | null, seconds: number | null): void {
  if (video === null || seconds === null || !(Number.isFinite(seconds) && seconds >= 0)) return;
  video.currentTime = seconds;
  void video.play().catch(() => undefined);
}
