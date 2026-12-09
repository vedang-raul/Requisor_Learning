import {
  captionVtt,
  checkCaptionCues,
  readCaptionCues,
  type CaptionCue,
  type CueProblem,
  type CueProblemCode,
} from "@/lib/media/caption-cues";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";

// The checks on a caption file a tutor uploads (plan task 5.1a), before the caption route keeps
// it. It reads, checks and writes through the core's cue module, which the caption editor (5.2)
// shares, and never through parseVtt or cuesToVtt (src/lib/video/video-edit.ts), whose patterns
// backtrack on a long line and whose writer leaves &, < and > raw. It lives on the app side
// because it gives each refusal its words and its code, where the core gives its own problem
// codes only, and because a core file outside profiles/ may not read lecture-v1's clip margin.
//
// What it cleans and drops: the reader takes WebVTT or SRT with a byte order mark and any line
// ends, skips the header, NOTE, STYLE and REGION blocks, identifiers and cue settings, drops tags,
// decodes numeric references and eight named ones (amp, lt, gt, nbsp, lrm, rlm, quot, apos),
// removes control characters, folds whitespace, and drops a cue left with no words. Any other
// named reference, such as &eacute;, stays as typed, and the written file shows it as typed. Here
// a cue whose own end isn't after its own start, and any other cue that starts at or after the
// video's end, is left out, each kind under its own count, and every other cue is cut to end by
// the video's end. The check then holds the rest to 20,000 cues of at most 500 characters and
// 1 MiB of WebVTT, sorted by start, then end. A file that is refused gets words and, beside them,
// a code that the caption screens act on (task 5.1f).
//
// Cue text never runs script: a browser draws WebVTT cue text as text, and the file written here
// holds no tag, since captionVtt escapes every <.

/**
 * Which refusal a refused file got. The caption route answers it beside the words, so a screen
 * shows its own card by the code and never reads the words (task 5.1f). Each is a member of
 * route-gates.ts's RefusalCode.
 */
export type CaptionFileCode =
  | "caption_not_utf8" | "caption_no_cues" | "caption_none_inside" | "caption_too_many_cues" | "caption_long_text" | "caption_too_large";

/** A file that passed: the WebVTT to keep, its cue count, and the cues the cut left out, each kind counted apart. */
export type CleanedCaption = {
  readonly kind: "ok";
  readonly vtt: string;
  readonly cueCount: number;
  /** Cues that start at or after the video's end and have an end after their start. */
  readonly leftOutAfterEnd: number;
  /** Cues whose own end isn't after their own start, wherever they start. */
  readonly leftOutNoLength: number;
};

/** What cleanCaptionText gives: the cleaned file, or the words and the code that say why not. */
export type CaptionText = CleanedCaption | { readonly kind: "refused"; readonly error: string; readonly code: CaptionFileCode };

// Lengths come out a little off the clip they were cut to, so lecture-v1.ts refuses an output only
// when it runs more than 500 ms past its cap (OVER_CAP_TOLERANCE_MS there, which it doesn't
// export). The bound allows the same slack.
const OUTPUT_SLACK_MS = 500;
// The furthest a live video reaches in its original time, whatever cap it was rendered under: a
// render's input is clipped, and an edit's last kept span ends, at most the clip margin past the
// highest cap; then the slack. Not the MEDIA_MAX_DURATION_SECONDS setting, which can be lowered
// after a render and would then cut off a longer video's last captions.
const LONGEST_VIDEO_MS = (MAX_DURATION_SECONDS + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000 + OUTPUT_SLACK_MS;

// The browser reads the chosen file as UTF-8 and puts this character for each byte it can't read.
const REPLACEMENT_CHARACTER = "\ufffd";

// A refusal's words, and beside them the code the caption route answers (task 5.1f). The words are
// an API message that no screen shows: a caption screen picks its own card by the code.
type Refusal = { readonly error: string; readonly code: CaptionFileCode };

const NOT_UTF8: Refusal = Object.freeze({ error: "That file isn't UTF-8 text. Save it as UTF-8 and try again.", code: "caption_not_utf8" });
// The old video editor's words for the same file (src/components/tutor/video-editor.tsx).
const NO_CUES: Refusal = Object.freeze({ error: "That file has no captions in it. Use a .vtt or .srt subtitle file.", code: "caption_no_cues" });
// For a file whose every cue starts at or after the video's end or has no length.
const NONE_INSIDE: Refusal = Object.freeze({
  error: "None of that file's captions can show during this video. Check the file's times, and that it is for this video.",
  code: "caption_none_inside",
});

// The refusal for each code the cue check gives. A record over every code, so a code added to
// caption-cues.ts must be placed here. Null marks a code that no file can cause once it is read
// and cut.
const REFUSALS: Readonly<Record<CueProblemCode, Refusal | null>> = Object.freeze({
  not_a_list: null,
  no_cues: null,
  too_many: { error: "That file has more than 20,000 captions. Remove some and try again.", code: "caption_too_many_cues" },
  not_a_cue: null,
  bad_start: null,
  bad_end: null,
  past_the_end: null,
  empty_text: null,
  long_text: { error: "A caption in that file is over 500 characters. Shorten it and try again.", code: "caption_long_text" },
  too_large: { error: "The captions in that file come to over 1 MiB. Remove some and try again.", code: "caption_too_large" },
});

const refused = ({ error, code }: Refusal): CaptionText => ({ kind: "refused", error, code });

// Whole milliseconds, as the cue check counts them. The reader gives whole milliseconds over 1000,
// but many don't come back whole (1.001 * 1000 is 1000.9999999999999), so the rounding is needed.
const msOf = (seconds: number): number => Math.round(seconds * 1000);

/** Where the cut puts one cue: kept, with its end cut to the bound, or left out, and which kind. */
type Placed = CaptionCue | "no_length" | "after_end";

// In whole milliseconds. A cue whose own end isn't after its own start has no length, wherever it
// starts: its times are wrong in the file itself, whatever video it is for. Any other cue that
// starts at or after the bound starts after the video ends: the file is probably for a longer
// video. Every other cue is kept, cut to end by the bound. The same cues are kept as when one test
// did all of this; the two kinds are only told apart (the captions mock's Q2).
function placeOf(cue: CaptionCue, boundMs: number): Placed {
  const startMs = msOf(cue.start);
  const endMs = msOf(cue.end);
  if (endMs <= startMs) return "no_length";
  if (startMs >= boundMs) return "after_end";
  return { start: startMs / 1000, end: Math.min(endMs, boundMs) / 1000, text: cue.text };
}

type Cut = { readonly kept: readonly CaptionCue[]; readonly noLength: number; readonly afterEnd: number };

function cutTo(cues: readonly CaptionCue[], boundMs: number): Cut {
  const placed = cues.map((cue) => placeOf(cue, boundMs));
  return {
    kept: placed.filter((one): one is CaptionCue => typeof one !== "string"),
    noLength: placed.filter((one) => one === "no_length").length,
    afterEnd: placed.filter((one) => one === "after_end").length,
  };
}

// The refusal for what the check found. Once a file is read and cut, only too_many, long_text and
// too_large can come, so any other code is a bug here: it throws rather than tell the tutor
// something false about their file.
function refusalOf(problems: readonly CueProblem[]): Refusal {
  const faults = problems.map(({ code }) => code).filter((code) => REFUSALS[code] === null);
  const refusal = problems.length > 0 ? REFUSALS[problems[0].code] : null;
  if (faults.length > 0 || refusal === null) {
    throw new Error(`the cue check refused the cut cues for a reason no file can cause: ${faults.join(", ") || "none given"}`);
  }
  return refusal;
}

/**
 * Checks and cleans a caption file a tutor uploads, as the browser read it, against boundMs, the
 * video's length in milliseconds (captionBoundMs). Gives the WebVTT to keep, its cue count, and
 * how many cues were left out, in two counts: those that start at or after the video's end, and
 * those with no length; or the words and the code that say why the file is refused. Throws a
 * TypeError for text that isn't text or a boundMs that isn't a positive whole number, and an Error
 * if the cue check finds a problem no file can cause once read and cut, which would be a bug here.
 */
export function cleanCaptionText(text: string, boundMs: number): CaptionText {
  if (typeof text !== "string") throw new TypeError("text must be text");
  // Bounds come from duration_ms, an INT, or captionBoundMs. Below 2^51 ms every time comes back
  // whole from seconds; far above, the cue check could find a cut end past the bound, and this throws.
  if (!Number.isSafeInteger(boundMs) || boundMs <= 0) {
    throw new TypeError("boundMs must be a positive whole number of milliseconds");
  }
  if (text.includes(REPLACEMENT_CHARACTER)) return refused(NOT_UTF8);
  const cues = readCaptionCues(text);
  if (cues.length === 0) return refused(NO_CUES);
  const cut = cutTo(cues, boundMs);
  if (cut.kept.length === 0) return refused(NONE_INSIDE);
  const check = checkCaptionCues(cut.kept, boundMs);
  if (!check.ok) return refused(refusalOf(check.problems));
  return { kind: "ok", vtt: captionVtt(check.cues), cueCount: check.cues.length, leftOutAfterEnd: cut.afterEnd, leftOutNoLength: cut.noLength };
}

/**
 * The bound to cut a video's captions at: its length in milliseconds when that is a positive whole
 * number, and otherwise the furthest a live video can reach, 14,401,500 ms. Pass the length in the
 * time the file's cues are in: once an edit is live, media_assets.duration_ms holds the edit's
 * length (go-live.ts), not the original's, which render-edit.ts reads from the first complete
 * transcode.
 */
export function captionBoundMs(durationMs: number | null): number {
  return durationMs !== null && Number.isSafeInteger(durationMs) && durationMs > 0 ? durationMs : LONGEST_VIDEO_MS;
}
