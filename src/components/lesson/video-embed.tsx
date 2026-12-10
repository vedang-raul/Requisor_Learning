"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import dynamic from "next/dynamic";
import { extractYouTubeId, isPlaceholder } from "@/lib/utils";
import type { Lesson } from "@/lib/types";
import { ExternalLink, FileText, Loader2, MonitorPlay } from "lucide-react";
import { LessonMarkdown } from "@/components/ui/lesson-markdown";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { useLessonReread } from "@/components/lesson/uploaded-video/use-lesson-reread";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { rereadNoteShown, type LessonView } from "@/lib/player/lesson-reread";
import { focusQuietly } from "@/lib/player/page-actions";
import { PLAYER_WORDS } from "@/lib/player/player-words";

// CodeMirror touches the DOM at mount time — load it client-only.
const CodePlayground = dynamic(
  () => import("@/components/lesson/code-playground").then((m) => m.CodePlayground),
  { ssr: false, loading: () => <div className="glass h-64 w-full animate-pulse rounded-2xl" /> }
);
/* ── YouTube IFrame API globals ─────────────────────────────────────── */
declare global {
  interface Window {
    YT: {
      Player: new (el: HTMLElement, opts: YTPlayerOptions) => YTPlayerInstance;
      PlayerState: { ENDED: number; PLAYING: number; PAUSED: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}
interface YTPlayerOptions {
  videoId: string;
  width?: string;
  height?: string;
  playerVars?: Record<string, number | string>;
  events?: {
    onReady?: () => void;
    onError?: (e: { data: number }) => void;
    onStateChange?: (e: { data: number }) => void;
  };
}
interface YTPlayerInstance {
  destroy(): void;
}

/** Queue of callbacks waiting for the YT IFrame API to load. */
const _ytQueue: Array<() => void> = [];

function onYTReady(cb: () => void) {
  if (typeof window === "undefined") return;
  if (window.YT?.Player) { cb(); return; }
  _ytQueue.push(cb);
  if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  }
  const prev = window.onYouTubeIframeAPIReady;
  window.onYouTubeIframeAPIReady = () => {
    prev?.();
    _ytQueue.splice(0).forEach((fn) => fn());
  };
}

/* ── Component ────────────────────────────────────────────────────────── */
export function VideoEmbed({
  youtubeId,
  title,
  format = "video",
  body,
  bodyFileUrl,
  starterCode,
  language,
  resourceUrl,
  onEnded,
  media,
  lessonId,
}: {
  youtubeId: string;
  title: string;
  format?: "video" | "reading" | "code-tutorial";
  resourceUrl?: string;
  body?: string;
  bodyFileUrl?: string;
  /** "code-tutorial" lessons only: starter code for the "Try it Yourself" editor. */
  starterCode?: string;
  /** "code-tutorial" lessons only: which runtime powers the editor. Defaults to "python". */
  language?: "python" | "javascript";
  /** Called when the video, an uploaded one or a YouTube one, reaches the end. */
  onEnded?: () => void;
  /** The lesson's uploaded video, present once it is ready to play. */
  media?: Lesson["media"];
  /** The lesson whose playback sessions an uploaded video asks for. */
  lessonId?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const [playerStatus, setPlayerStatus] = useState<"loading" | "ready" | "error">("loading");
  const [playerErrorCode, setPlayerErrorCode] = useState<number | null>(null);
  const normalizedVideoId = extractYouTubeId(youtubeId);
  // Keep onEnded in a ref so the effect doesn't need it as a dependency
  // (avoids destroying/recreating the player when the callback identity changes).
  const onEndedRef = useRef(onEnded);
  useEffect(() => { onEndedRef.current = onEnded; }, [onEnded]);

  // The YouTube frame, made in containerRef's div. It runs again for each lesson too, though it
  // reads no lesson id: in a VideoEmbed kept across lessons, the note's state is each lesson's, so
  // a switch can add or drop withNote's wrapper, which mounts a new, empty div that only this
  // effect fills (task 4.2.16a, from 4.2.16a's review S1). The learn page keys VideoEmbed by the
  // lesson, so there lessonId never changes.
  useEffect(() => {
    if (format !== "video" || !normalizedVideoId) return;
    let cancelled = false;
    setPlayerStatus("loading");
    setPlayerErrorCode(null);
    const timeout = window.setTimeout(() => {
      if (!cancelled) setPlayerStatus("error");
    }, 10_000);

    onYTReady(() => {
      if (cancelled || !containerRef.current) return;
      // Clear any previous player DOM
      containerRef.current.innerHTML = "";
      const div = document.createElement("div");
      containerRef.current.appendChild(div);

      playerRef.current = new window.YT.Player(div, {
        videoId: normalizedVideoId,
        width: "100%",
        height: "100%",
        playerVars: {
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          enablejsapi: 1,
          // YouTube error 153 occurs when an IFrame API client does not
          // identify its parent origin. This is especially common behind
          // hosted preview proxies, where relying on the Referer is brittle.
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            window.clearTimeout(timeout);
            if (!cancelled) setPlayerStatus("ready");
          },
          onError: (event) => {
            window.clearTimeout(timeout);
            if (!cancelled) {
              console.warn("YouTube player error", { videoId: normalizedVideoId, code: event.data });
              setPlayerErrorCode(event.data);
              setPlayerStatus("error");
            }
          },
          onStateChange: (e) => {
            if (e.data === window.YT.PlayerState.ENDED) {
              onEndedRef.current?.();
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      playerRef.current?.destroy();
      playerRef.current = null;
    };
  }, [normalizedVideoId, format, lessonId]);

  // P7, "This lesson was updated.", after a refused session (task 4.2.16; D7, D12, D16), or once a
  // catalog reload took the uploaded video off the lesson (task 4.R-F). Asked for here with the other
  // hooks, before any branch returns, so every render asks for the same ones; about this lesson, so a
  // VideoEmbed kept across lessons keeps each one's note to it (task 4.2.16a). showsUploaded is the
  // uploaded branch's own test, worked out here: that branch comes after the code and reading ones,
  // so media beside those never counts as the player.
  const showsUploaded = format !== "code-tutorial" && format !== "reading" && media?.status === "ready" && Boolean(lessonId);
  const { reread, dismissed, markReread, dismiss } = useLessonReread(lessonId, showsUploaded);
  const wrapper = useRef<HTMLDivElement>(null);

  /**
   * The lesson's own markup, in a wrapper with the note's region above it whenever the uploaded
   * player shows or the lesson was read again; otherwise as it is. The uploaded player has the
   * wrapper from the start, so the re-read its refusal starts changes nothing above it, and React
   * never remounts it, which would ask for a session again (security review F2c part 2, note 1).
   * After a re-read, including a reload that took the uploaded player off, the wrapper the player
   * had stays while that lesson shows, through Dismiss too, so the lesson under the note isn't
   * remounted either: a remounted YouTube frame would come back empty. Where a mount keeps
   * VideoEmbed across lessons, a lesson switch can add or drop the wrapper, and the
   * YouTube effect, which runs again for each lesson, fills the new frame. The region is always in
   * the wrapper, so screen readers announce the note when it comes (D7); it shows only where
   * rereadNoteShown says. Dismiss hides it and moves focus to the wrapper, since the button that had
   * focus goes (D16).
   */
  const withNote = (view: LessonView, content: ReactElement): ReactElement => {
    if (view !== "uploaded" && !reread) return content;
    const onDismiss = (): void => {
      dismiss();
      focusQuietly(wrapper.current);
    };
    return (
      <div ref={wrapper} tabIndex={-1}>
        <VideoNote message={rereadNoteShown(view, { reread, dismissed }) ? PLAYER_WORDS.lessonUpdated : null} onDismiss={onDismiss} className="mb-3" />
        {content}
      </div>
    );
  };

  if (format === "code-tutorial") {
    return withNote("code", (
      <div className="space-y-4">
        {body?.trim() && (
          <div className="glass w-full rounded-2xl p-6">
            <LessonMarkdown content={body} />
          </div>
        )}
        <CodePlayground language={language ?? "python"} starterCode={starterCode} />
      </div>
    ));
  }

  if (format === "reading" && body?.trim()) {
    return withNote("reading", (
      <div className="glass w-full rounded-2xl p-6">
        <LessonMarkdown content={body} />
      </div>
    ));
  }

  /* Reading lesson — viewable attached PDF/TXT, rendered inline */
  if (format === "reading" && bodyFileUrl) {
    return withNote("reading", (
      <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-soft">
        <iframe src={bodyFileUrl} title={title} className="h-[70vh] w-full" />
        <a
          href={bodyFileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="focus-ring flex items-center justify-center gap-1.5 border-t border-zinc-100 bg-zinc-50 px-4 py-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100"
        >
          Open in a new tab <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
    ));
  }

  /* Reading lesson */
  if (format === "reading") {
    return withNote("reading", (
      <div className="glass flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl text-center">
        <div className="rounded-2xl bg-primary/15 p-4">
          <FileText className="h-10 w-10 text-primary" />
        </div>
        <p className="text-sm font-medium text-zinc-800">This lesson is a reading, not a video</p>
        <p className="max-w-sm px-6 text-xs leading-relaxed text-zinc-500">
          Open the source below and work through it — mark the lesson complete once you&apos;re done.
        </p>
        {resourceUrl && (
          <a
            href={resourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-ring inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white transition hover:bg-secondary"
          >
            Open article <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    ));
  }

  /* Uploaded lecture video */
  // A ready one comes with the placeholder id (lesson-video-mask.ts), so this goes before the
  // placeholder. media goes through as the catalog holds it: a copy would be a new object on each
  // render, which UploadedVideo takes for a changed video, so any render would end a re-read early
  // (security review F2b, follow-up for 4.2.15). Its test is showsUploaded, worked out above the
  // hooks (task 4.R-F), so the hook and this branch can't disagree; media and lessonId are named
  // again only for the types. A branch added above this one must leave its format out of it too.
  if (showsUploaded && media && lessonId) {
    // Keyed by the lesson, so a lesson switch remounts the player wherever VideoEmbed is mounted,
    // not only where the page keys it; a lesson id never changes on a catalog reload, so no reload
    // remounts it (security review F2c part 3a, note 1; F2b, note 1). The wrapper has no key.
    return withNote("uploaded", <UploadedVideo key={lessonId} lessonId={lessonId} title={title} media={media} onEnded={onEnded} onRefused={markReread} />);
  }

  /* Placeholder — video not yet uploaded */
  if (isPlaceholder(youtubeId) || !normalizedVideoId) {
    return withNote("placeholder", (
      <div className="glass flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl text-center">
        <div className="rounded-2xl bg-primary/15 p-4">
          <MonitorPlay className="h-10 w-10 text-primary" />
        </div>
        <p className="text-sm font-medium text-zinc-800">Video coming soon</p>
        <p className="max-w-sm px-6 text-xs leading-relaxed text-zinc-500">
          This lesson doesn&apos;t have a video yet.
        </p>
      </div>
    ));
  }

  /* Real YouTube video — YT IFrame API manages the iframe inside the div */
  return withNote("youtube", (
    <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft">
      <div className="relative aspect-video w-full">
        <div ref={containerRef} className="h-full w-full" />
        {/* on-dark keeps the grey line light under the high-contrast preference (globals.css). */}
        {playerStatus !== "ready" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-zinc-950 px-6 text-center text-white on-dark">
            {playerStatus === "loading" ? (
              <>
                <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden="true" />
                <p className="text-sm">Loading video…</p>
              </>
            ) : (
              <>
                <MonitorPlay className="h-8 w-8 text-primary" aria-hidden="true" />
                <p className="text-sm font-medium">This video could not be embedded.</p>
                <p className="text-xs text-zinc-400">
                  {playerErrorCode === 101 || playerErrorCode === 150
                    ? "The video owner has disabled playback on other websites."
                    : "Try opening it on YouTube below, or ask the tutor to check the video link."}
                </p>
              </>
            )}
          </div>
        )}
      </div>
      <a
        href={`https://www.youtube.com/watch?v=${normalizedVideoId}`}
        target="_blank"
        rel="noopener noreferrer"
        className="focus-ring flex items-center justify-center gap-1.5 border-t border-white/10 bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white transition hover:bg-zinc-900"
      >
        Open {title} on YouTube <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </div>
  ));
}
