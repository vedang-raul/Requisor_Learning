"use client";

// The lesson wizard's Record tab, moved as it was from video-recorder.tsx when 3.3-L10 split it: the launcher that
// opens the recorder in its own tab, the box the wizard hands it for the lesson's recording, and the optional tidy-up
// for a recording the recorder's tab hands back. It loads neither the recorder nor its teleprompter.
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Camera, Download, ExternalLink, Scissors, Wand2, Youtube } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clock, formatBytes, RECORDER_CHANNEL, type Recording, type RecorderMessage } from "@/components/tutor/recorder-shared";
import { VideoEditStudio } from "@/components/tutor/video-edit-studio";
import { VideoEditor, type EditorSource } from "@/components/tutor/video-editor";
import { lessonBriefKey, type LessonBrief } from "@/lib/video/teleprompter";

/** The recorder's link as the launcher writes it: where it goes, and what tells the wizard it was opened. */
export type RecorderLink = { readonly href: string; readonly onOpen: (() => void) | undefined };

/**
 * The wizard's Record tab: opens the recorder in its own tab, and offers the optional tidy-up for what comes back. With
 * lecture video on, the wizard hands it the lesson's id: the link names the lesson, opening it tells the wizard, and the
 * YouTube steps go, as the take uploads from the recorder's tab (plan task 3.3a). The wizard also hands it a box for the
 * lesson's recording, which it draws in the launcher's place (plan task 3.3b).
 */
export function RecordStudio({
  lessonTitle, courseSlug, jobId, onJobChange, onReadyToLink, onVideoPosted, lessonDescription = "", lessonSection = "", lessonMinutes = null, courseTitle = "", aiNote = "",
  lessonId, savedYoutube, onOpen, box,
}: {
  lessonTitle: string;
  courseSlug: string;
  /** Step 1 of the wizard, passed on so the recorder can draft a teleprompter script from it. */
  lessonDescription?: string;
  lessonSection?: string;
  lessonMinutes?: number | null;
  courseTitle?: string;
  /** The wizard's note for the AI, which starts the recorder's script note. */
  aiNote?: string;
  /** A tidy-up job in progress; kept by the wizard so returning to this step resumes it. */
  jobId: number | null;
  onJobChange: (id: number | null) => void;
  onReadyToLink: () => void;
  onVideoPosted: (videoId: string) => void;
  /** The wizard's lesson id, with lecture video on and uploads allowed: the recorder uploads its take into it. */
  lessonId?: string;
  /** The lesson as saved has a YouTube video, so the recorder asks U6 m before a take replaces it. */
  savedYoutube?: boolean;
  /** Called as the recorder opens from its link, so the wizard can save a never-saved lesson as a draft meanwhile. */
  onOpen?: () => void;
  /** What to draw in the launcher's place, given the recorder's link. Null or undefined leaves the launcher; anything else takes its place, so false or "" would leave it bare. It runs after a return, so it calls no hooks. */
  box?: (link: RecorderLink) => ReactNode;
}) {
  // Links this tab to the recorder tab it opens.
  const [sessionId] = useState(() => Math.random().toString(36).slice(2) + Date.now().toString(36));
  const [received, setReceived] = useState<Recording | null>(null);
  // null = launcher. Otherwise the tidy-up panel, optionally seeded with a recording.
  const [tidy, setTidy] = useState<{ file: File | null; seconds: number | null } | null>(jobId ? { file: null, seconds: null } : null);
  // The editor (trim, cuts, titles) covers the page while it is open.
  const [editing, setEditing] = useState<EditorSource | null>(null);
  // Tidy-up needs the editing service; where it isn't available, the buttons for it are left out.
  const [tidyAvailable, setTidyAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/tutor/video-edits")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { config?: { configured?: boolean; demo?: boolean } } | null) => { if (!cancelled) setTidyAvailable(Boolean(data?.config?.configured || data?.config?.demo)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const editor = editing ? <VideoEditor source={editing} onClose={() => setEditing(null)} /> : null;

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(RECORDER_CHANNEL);
    channel.onmessage = (event: MessageEvent<RecorderMessage>) => {
      const data = event.data;
      if (!data || data.rid !== sessionId || !(data.file instanceof Blob)) return;
      setReceived({ file: data.file, url: URL.createObjectURL(data.file), seconds: Number(data.seconds) || 0 });
    };
    return () => channel.close();
  }, [sessionId]);
  useEffect(() => () => { if (received) URL.revokeObjectURL(received.url); }, [received]);

  // The recorder opens in another tab; leave it the lesson's details (same browser only, nothing is sent anywhere).
  useEffect(() => {
    const brief: LessonBrief = { title: lessonTitle.trim(), description: lessonDescription.trim(), courseTitle: courseTitle.trim(), section: lessonSection.trim(), lessonMinutes, notes: aiNote.trim(), savedYoutube: savedYoutube === true };
    try { window.localStorage.setItem(lessonBriefKey(sessionId), JSON.stringify(brief)); } catch { /* storage unavailable: the recorder falls back to the title */ }
  }, [sessionId, lessonTitle, lessonDescription, lessonSection, lessonMinutes, courseTitle, aiNote, savedYoutube]);
  useEffect(() => () => { try { window.localStorage.removeItem(lessonBriefKey(sessionId)); } catch { /* nothing to clear */ } }, [sessionId]);

  // With lecture video on, the link names the lesson, for the recorder to find and upload its take into.
  const lessonParam = lessonId === undefined ? "" : `&lesson=${encodeURIComponent(lessonId)}`;
  const recorderHref = `/app/tutor/record/?rid=${sessionId}&title=${encodeURIComponent(lessonTitle.trim().slice(0, 120))}${lessonParam}`;

  if (tidy) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={() => setTidy(null)} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />Back to recording
        </button>
        <VideoEditStudio
          lessonTitle={lessonTitle} courseSlug={courseSlug} jobId={jobId} onJobChange={onJobChange}
          onReadyToLink={onReadyToLink} onVideoPosted={onVideoPosted}
          presetFile={tidy.file} presetSeconds={tidy.seconds}
          onEdit={(video) => setEditing({ ...video, title: lessonTitle })}
        />
        {editor}
      </div>
    );
  }

  // The lesson's recording, the tab's off state or its card, when the wizard hands a box over: after every hook above.
  const shown = box === undefined ? null : box({ href: recorderHref, onOpen });

  return (
    <div className="space-y-3">
      {shown ?? (
        <div className="space-y-3 rounded-xl border border-border bg-white p-4">
          <p className="text-sm text-zinc-600">
            Record your lesson in a full-screen recorder that opens in a new tab: just you on camera, or your screen with you in a corner bubble.
            You can add a teleprompter script there too, or have AI draft one from this lesson&apos;s title and description.
          </p>
          <a
            href={recorderHref} target="_blank" rel="opener" onClick={onOpen}
            className="focus-ring inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90"
          >
            <Camera className="h-4 w-4" />{received ? "Record again" : "Open the recorder"}<ExternalLink className="h-3.5 w-3.5 opacity-80" />
          </a>
          {lessonId === undefined && (
            <>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-600">
                <li>Record, then download the video from the recorder.</li>
                <li>Upload it to your YouTube channel (public or unlisted).</li>
                <li>Come back here and paste its YouTube link.</li>
              </ol>
              <Button type="button" size="sm" variant="outline" onClick={onReadyToLink}><Youtube className="h-4 w-4" />Paste the YouTube link</Button>
            </>
          )}
        </div>
      )}

      {received && (
        <div role="status" className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <p className="font-semibold">Recording received <span className="font-normal">· {clock(received.seconds)} · {formatBytes(received.file.size)}</span></p>
          <div className="flex flex-wrap items-center gap-2">
            <a href={received.url} download={received.file.name} className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 text-xs font-medium text-emerald-900 hover:bg-emerald-100"><Download className="h-3.5 w-3.5" />Download</a>
            {tidyAvailable && <Button type="button" size="sm" variant="outline" onClick={() => setTidy({ file: received.file, seconds: received.seconds })}><Wand2 className="h-3.5 w-3.5" />Tidy it up first (optional)</Button>}
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ file: received.file, title: lessonTitle })}><Scissors className="h-3.5 w-3.5" />Trim &amp; add titles</Button>
            <span className="w-full text-xs">{tidyAvailable ? "Tidy-up cleans the audio and cuts long pauses. Trim & add titles opens a simple editor; you can do it after tidy-up too." : "Trim & add titles opens a simple editor: trim the ends, cut pauses, add a title card and captions."}</span>
          </div>
        </div>
      )}

      {tidyAvailable && <p className="text-xs text-zinc-500">
        Already have a video file?{" "}
        <button type="button" onClick={() => setTidy({ file: null, seconds: null })} className="font-medium text-primary hover:underline">Tidy it up</button>
        {" "}(cut long pauses, even out the audio) before uploading to YouTube.
      </p>}
      {editor}
    </div>
  );
}
