// The browser's checks on a chosen video, before anything is saved or sent (plan task 3.2b1, decision
// 9; the upload mock's U6 a to c), and the two caps the tutor pages get from the server's settings. The
// server checks everything again: these only spare a tutor an upload the server would refuse, so they
// never refuse what it would take. It names none of 3.1's upload modules, so the Upload tab's checks
// load without the uploader.
import type { Container } from "@/lib/media/types";

/** The server's two caps for a lecture video, as the tutor pages get them (decision 11). */
export type LectureVideoLimits = { readonly maxUploadBytes: number; readonly maxDurationSeconds: number };

/** What the checks read of a chosen file. */
export type ChosenFile = { readonly name: string; readonly type: string; readonly size: number };

export type FileRefusal = { readonly kind: "not_video" } | { readonly kind: "too_big"; readonly sizeBytes: number };
export type LengthRefusal = { readonly kind: "too_long"; readonly seconds: number };
export type VideoRefusal = FileRefusal | LengthRefusal;

// Maps rather than objects, so a name such as "x.constructor" finds nothing on the prototype.
const BY_EXTENSION: ReadonlyMap<string, Container> = new Map([["mp4", "mp4"], ["mov", "mov"], ["webm", "webm"], ["mkv", "mkv"]]);
const BY_TYPE: ReadonlyMap<string, Container> = new Map([["video/mp4", "mp4"], ["video/quicktime", "mov"], ["video/webm", "webm"], ["video/x-matroska", "mkv"]]);

/**
 * The container a file names: its last extension first, in any case, then its type. The server's sniff
 * compares families only, so a name the type disagrees with still uploads; a name or type that names
 * no MP4, MOV, WebM or MKV file (.m4v and .avi included) gives null.
 */
export function containerOf(name: string, type: string): Container | null {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return BY_EXTENSION.get(extension) ?? BY_TYPE.get(type) ?? null;
}

/** Why a chosen file can't be uploaded, or null: an empty file or one that names no video container, then one over the size cap. Exactly the cap is allowed. */
export function fileRefusal(file: ChosenFile, limits: LectureVideoLimits): FileRefusal | null {
  if (file.size === 0 || containerOf(file.name, file.type) === null) return { kind: "not_video" };
  return file.size > limits.maxUploadBytes ? { kind: "too_big", sizeBytes: file.size } : null;
}

/**
 * How far past the duration cap a stated length may go. The server clips its input a second past the
 * cap and refuses an output only more than 500 ms past it (OVER_CAP_TOLERANCE_MS in
 * src/lib/media/profiles/lecture-v1.ts, which it doesn't export), so the browser allows the same.
 */
export const LENGTH_TOLERANCE_SECONDS = 0.5;

/**
 * Why a file's stated length is refused, or null. A length the file doesn't state goes through: the
 * server clips the video a second past the cap and refuses it after processing if it runs over (overCap
 * in src/lib/server/media/reconcile.ts). It never trims a video to the cap.
 */
export function lengthRefusal(seconds: number | null, limits: LectureVideoLimits): LengthRefusal | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return seconds > limits.maxDurationSeconds + LENGTH_TOLERANCE_SECONDS ? { kind: "too_long", seconds } : null;
}

/** How long the length read waits for the file's metadata before it gives up. */
export const READ_LENGTH_LIMIT_MS = 5000;

type ReadEvent = "loadedmetadata" | "error";

/** The parts of a video element the length read uses. */
export type MetadataVideo = {
  preload: string;
  muted: boolean;
  src: string;
  readonly duration: number;
  addEventListener(type: ReadEvent, listener: () => void): void;
  removeEventListener(type: ReadEvent, listener: () => void): void;
};

/** What the length read needs from the browser, so a test can stand in for it. */
export type ReadSecondsDeps = {
  readonly createVideo: () => MetadataVideo;
  readonly createUrl: (file: Blob) => string;
  readonly revokeUrl: (url: string) => void;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
};

// Looked up at each call, so the page's own globals are the ones used.
const BROWSER: ReadSecondsDeps = {
  createVideo: () => document.createElement("video"),
  createUrl: (file) => URL.createObjectURL(file),
  revokeUrl: (url) => URL.revokeObjectURL(url),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * The length a file states in its metadata, in seconds, or null when it states none (Infinity or NaN),
 * the element can't read it, or nothing comes within READ_LENGTH_LIMIT_MS. Only the metadata is
 * loaded, muted. However the read ends, it lets the file go: both listeners removed, the time limit
 * cleared, src emptied (after the listeners, so emptying it can't count as an error) and the object
 * URL revoked.
 */
export function readVideoSeconds(file: Blob, deps: ReadSecondsDeps = BROWSER): Promise<number | null> {
  return new Promise((resolve) => {
    const video = deps.createVideo();
    const url = deps.createUrl(file);
    // Set once, below: the time limit's run and finish need each other.
    let timer: unknown;
    const finish = (seconds: number | null): void => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      deps.clearTimer(timer);
      video.src = "";
      deps.revokeUrl(url);
      resolve(seconds);
    };
    const onLoaded = (): void => finish(Number.isFinite(video.duration) ? video.duration : null);
    const onError = (): void => finish(null);
    video.preload = "metadata";
    video.muted = true;
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
    timer = deps.setTimer(() => finish(null), READ_LENGTH_LIMIT_MS);
    video.src = url;
  });
}
