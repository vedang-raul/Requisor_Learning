// What the recorder's three files share, moved as it was from video-recorder.tsx when 3.3-L10 split it: the
// recorder's phases and its take, the channel the recorder's tab hands a take back to the lesson wizard's tab on, and
// how a length and a size are written. It loads no React, so the teleprompter and the Record tab can take these
// without loading the recorder.

export type Phase = "idle" | "starting" | "ready" | "recording" | "paused" | "review";
export type Recording = { file: File; url: string; seconds: number };

/** The recorder tab hands finished recordings back to the lesson wizard's tab over this channel. */
export const RECORDER_CHANNEL = "requisor-recorder";
export type RecorderMessage = { rid: string; file: File; seconds: number };

export function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
}
export function formatBytes(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
