// What a lesson save sends for its video, and what step 2's publish row says (plan task 3.2c: plan 3.2's
// "What the save sends for the video" and "The publish gate", 1056-1067, under decision 23; approved U4,
// U5 and U7 in the upload mock). Before a lesson's uploaded video is live, a save from the Upload tab
// keeps what learners see now, its saved YouTube video, text or code; once the video is ready, that
// save switches the lesson to it (the mocks' decision 9). The publish gate counts a ready uploaded video,
// and a first video still on its way doesn't count (decision 2). A chosen Remove, or a confirmed switch to
// another source, has the save send removeVideo, and the video stops counting from then (plan task 3.2d4).
// With lecture video off, every answer is today's. Jest renders no page, so the rules live here: the wizard
// calls lessonVideoSave once per render, and every line that needs the answer reads that one result.
import { playsUploadedVideo, type PictureLesson } from "@/lib/courses/lesson-list-video";
import type { UploadSource } from "@/lib/media/types";
import type { Lesson } from "@/lib/types";
import type { LessonEntry } from "@/lib/uploads/types";
import { isPlaceholder, PLACEHOLDER_VIDEO } from "@/lib/utils";

/** The wizard's step-2 tabs, as the page's VideoMode names them. */
export type VideoTab = "youtube" | "upload" | "edit" | "ai" | "text" | "code";
/**
 * The kind of save the tab makes. AI video fills the link, so it makes link saves; with lecture video on, Record makes
 * upload saves, as the Upload tab does, since its take uploads into the lesson (plan task 3.3a).
 */
export type VideoChoice = "link" | "upload" | "text" | "code";
/** What a save does with the transcript: sends the box's text, keeps the saved one, or clears it. */
export type TranscriptRule = "send" | "keep" | "clear";
/** Which line the Upload tab shows: what learners keep until the video is ready (U4), or that it is ready (U5). */
export type KeptContent = "youtube" | "text" | "ready";

type Format = NonNullable<Lesson["format"]>;

/** The wizard's own fields, which the save sends for the format it picks. */
export type VideoContent = {
  readonly body: string;
  readonly bodyFileUrl: string | undefined;
  readonly starterCode: string;
  readonly language: NonNullable<Lesson["language"]>;
};

/** The lesson as saved, with the order its last save from this form carried: removeVideo means that save removed its uploaded video. */
export type SavedLesson = PictureLesson & Pick<Lesson, "removeVideo">;

export type LessonVideoInput = {
  readonly tab: VideoTab;
  /** Lecture video is on and the uploads provider is ready: the wizard's uploadOn. */
  readonly uploadOn: boolean;
  /**
   * The course can take uploads (the wizard's allowUploads): false in an unsaved AI-draft course, whose Record tab is
   * off with lecture video on (plan task 3.3b), so its save stays a link save and a link typed on the link tab is kept.
   */
  readonly allowUploads: boolean;
  /** The lesson as saved, as the course read gave it or the wizard saved it, or null for one never saved. */
  readonly saved: SavedLesson | null;
  /** The lesson as the uploads provider last read it: a read that answered 200 or 404 sets sentAt, and a 404 sets missing. */
  readonly entry: Pick<LessonEntry, "status" | "sentAt" | "missing"> | null;
  /**
   * Reads sent before this time are set aside: the wizard's open time, or the time its last save went
   * through, as a read from before a save may describe the lesson as it was (a Text save unlinks its upload).
   */
  readonly answeredSince: number;
  /** The YouTube id the link box holds, or null. */
  readonly detectedId: string | null;
  /** A first video is on its way: uploadUnderWay's answer. */
  readonly onItsWay: boolean;
  /**
   * Remove is chosen, or a switch to another source confirmed (plan task 3.2d4): the save removes the lesson's
   * uploaded video, so that video no longer counts (plan 1060, 1065). Ignored with lecture video off.
   */
  readonly remove: boolean;
  readonly content: VideoContent;
};

/**
 * The lesson's fields the save decides; buildLesson spreads them. removeVideo is present, as true, only in a save
 * that removes the video: the course save takes it as an order for that save and drops it (course-catalog.ts:378-379,
 * :394).
 */
export type VideoFields = Pick<Lesson, "format" | "youtubeId" | "body" | "bodyFileUrl" | "starterCode" | "language" | "removeVideo">;

/** A ready uploaded video in the save; the source is null when only the course read has said it is ready. */
export type SaveUpload = { readonly source: UploadSource | null };

export type LessonVideoSave = {
  readonly choice: VideoChoice;
  readonly lesson: VideoFields;
  readonly upload: SaveUpload | null;
  /** Step 2 has content: the publish gate, the tracker's tick and the checklist row. */
  readonly contentOk: boolean;
  readonly transcript: TranscriptRule;
  /** Step 2's publish row; waiting while a first video is on its way to an unmet video save. */
  readonly row: { readonly label: string; readonly waiting: boolean };
  /** The message when publishing is refused for want of content. */
  readonly refusal: string;
  readonly keeps: KeptContent | null;
};

/** The words: U7's labels and messages, and today's for lecture video off. Frozen, so no caller can change them. */
export const LESSON_VIDEO_WORDS = Object.freeze({
  youtube: "YouTube video",
  text: "Text lesson",
  code: "Code tutorial",
  uploaded: "Uploaded video",
  recorded: "Recorded video",
  processing: "Video (still processing)",
  none: "Video or text content",
  waiting: "waiting",
  view: "View",
  refusedOff: "Add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing \u2014 or save it as a draft.",
  refused: "Upload a video, add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing \u2014 or save it as a draft.",
  stillProcessing: "The video is still processing. Save your changes as a draft now, and publish the lesson once the video is ready.",
});

const WORDS = LESSON_VIDEO_WORDS;

const isTextFormat = (format: Lesson["format"]): format is "reading" | "code-tutorial" => format === "reading" || format === "code-tutorial";

/**
 * The kind of save the tab makes. The Upload tab makes upload saves with lecture video on; the Record tab only
 * when the course can take uploads too: with lecture video on, an unsaved AI draft's Record tab is off (plan task
 * 3.3b), so its save stays a link save, and a link typed on the link tab is kept.
 */
function choiceOf(tab: VideoTab, uploadOn: boolean, allowUploads: boolean): VideoChoice {
  if (tab === "text" || tab === "code") return tab;
  if (tab === "upload") return uploadOn ? "upload" : "link";
  return tab === "edit" && uploadOn && allowUploads ? "upload" : "link";
}

/**
 * The lesson's ready uploaded video, with lecture video on only. A status read sent since answeredSince
 * that answered decides, a 404 meaning no video; before one has, the course read does, through 4.4's rule
 * (which reads video lessons only), with the source unknown. One definition, so the lists and the wizard agree.
 * None once the save removes the video (plan task 3.2d4).
 */
function readyUpload({ uploadOn, saved, entry, answeredSince }: Pick<LessonVideoInput, "uploadOn" | "saved" | "entry" | "answeredSince">, remove: boolean): SaveUpload | null {
  if (!uploadOn || remove) return null;
  if (entry !== null && entry.sentAt !== null && entry.sentAt >= answeredSince) {
    // The store clears the status on a 404 (uploads-store.ts:86-87); missing wins over any status beside it all the same.
    const status = entry.missing ? null : entry.status;
    const live = status?.live ?? null;
    return live !== null && live.status === "ready" ? { source: live.source } : null;
  }
  // A form that stayed open after a save that removed the video (its quiz or rubric save failed) holds the saved
  // lesson with removeVideo beside the course read's old media key: that video is gone, so it never counts.
  return saved !== null && saved.removeVideo !== true && playsUploadedVideo(saved) ? { source: null } : null;
}

/**
 * The format and YouTube id. The Upload tab sends the placeholder once the upload is ready, as the video
 * is the lesson's then; before that it sends the lesson as saved, never a link typed since, so learners
 * keep what they have. A video lesson's saved id stands only when it is real.
 */
function formatAndId(choice: VideoChoice, saved: PictureLesson | null, ready: SaveUpload | null, detectedId: string | null, remove: boolean): { readonly format: Format; readonly youtubeId: string } {
  if (choice === "text") return { format: "reading", youtubeId: "" };
  if (choice === "code") return { format: "code-tutorial", youtubeId: "" };
  if (choice === "link") return { format: "video", youtubeId: detectedId ?? PLACEHOLDER_VIDEO };
  if (ready !== null || saved === null) return { format: "video", youtubeId: PLACEHOLDER_VIDEO };
  if (isTextFormat(saved.format)) return { format: saved.format, youtubeId: "" };
  // After a removal the lesson has no video, never the saved YouTube id the upload had replaced (plan 1060).
  return { format: "video", youtubeId: remove || isPlaceholder(saved.youtubeId) ? PLACEHOLDER_VIDEO : saved.youtubeId };
}

/**
 * The other fields, from the wizard, so the tutor's edits are kept, each only for the format the save
 * sends, as buildLesson keyed them: the course save allows a document only for a reading, and starter
 * code and a language only for a code tutorial (course-catalog.ts:361-365). A typed text replaces a document.
 */
function fieldsFor(format: Format, content: VideoContent): Omit<VideoFields, "format" | "youtubeId"> {
  const body = content.body.trim();
  const starterCode = content.starterCode.trim();
  return {
    body: body || undefined,
    bodyFileUrl: format === "reading" && !body ? content.bodyFileUrl : undefined,
    starterCode: format === "code-tutorial" && starterCode ? starterCode : undefined,
    language: format === "code-tutorial" ? content.language : undefined,
  };
}

/** Step 2's content, as the gate counts it: a real id or a ready upload for a video, and text or code as today. */
function hasContent(lesson: VideoFields, upload: SaveUpload | null): boolean {
  if (lesson.format === "video") return !isPlaceholder(lesson.youtubeId) || upload !== null;
  if (lesson.format === "code-tutorial") return Boolean(lesson.body || lesson.starterCode);
  return Boolean(lesson.body || lesson.bodyFileUrl);
}

/**
 * What the save does with the transcript, the one place this rule lives (plan 1061's "only with a real
 * YouTube id" gives way to it). Learners watch a ready upload, so a YouTube transcript would mislead the
 * assistant; the Upload tab has no box, and before go-live its save keeps the saved video, so its
 * transcript too. Text and code saves clear it, as today; a link save sends the box's text. An upload-choice save
 * that removes the video clears it, as the lesson has no video left (plan task 3.2d4).
 */
function transcriptRule(choice: VideoChoice, format: Format, upload: SaveUpload | null, remove: boolean): TranscriptRule {
  if (format !== "video" || upload !== null) return "clear";
  if (choice === "upload") return remove ? "clear" : "keep";
  return "send";
}

/** A met row's label: a ready upload wins over a typed link, because learners watch the upload. */
function metLabel(format: Format, upload: SaveUpload | null): string {
  if (format === "code-tutorial") return WORDS.code;
  if (format === "reading") return WORDS.text;
  if (upload === null) return WORDS.youtube;
  return upload.source === "recording" ? WORDS.recorded : WORDS.uploaded;
}

/**
 * Step 2's publish row and the refusal (U7). The row waits, with the processing message, only for a video
 * save with a first video on its way; a text or code save of a video lesson unlinks its upload
 * (lesson-media.ts:227), so it never waits. Nor does a save that removes the video, which takes the one on its
 * way with it (plan task 3.2d4). With lecture video off, today's words.
 */
function rowAndRefusal(input: LessonVideoInput, format: Format, upload: SaveUpload | null, contentOk: boolean, remove: boolean): Pick<LessonVideoSave, "row" | "refusal"> {
  if (!input.uploadOn) {
    const label = contentOk ? (format === "video" ? WORDS.youtube : WORDS.text) : WORDS.none;
    return { row: { label, waiting: false }, refusal: WORDS.refusedOff };
  }
  const waiting = format === "video" && input.onItsWay && !remove && !contentOk;
  const label = contentOk ? metLabel(format, upload) : waiting ? WORDS.processing : WORDS.none;
  return { row: { label, waiting }, refusal: waiting ? WORDS.stillProcessing : WORDS.refused };
}

/**
 * Which kept line the Upload tab shows, from the lesson as saved, whatever tab the save comes from: a
 * YouTube lesson or a text or code lesson keeps what it has until the video is ready (U4); a text or code
 * lesson's ready video waits for the save that switches it (U5). A YouTube lesson's learners already
 * watch a ready upload, as course reads mask the id, so it gets no line beside one.
 */
function keptContent(uploadOn: boolean, saved: PictureLesson | null, ready: SaveUpload | null): KeptContent | null {
  if (!uploadOn || saved === null) return null;
  const text = isTextFormat(saved.format);
  if (ready !== null) return text ? "ready" : null;
  if (text) return "text";
  return isPlaceholder(saved.youtubeId) ? null : "youtube";
}

/** What a save from the wizard sends for the lesson's video, and what the gate, the row and the tab read from it. */
export function lessonVideoSave(input: LessonVideoInput): LessonVideoSave {
  const remove = input.uploadOn && input.remove;
  const choice = choiceOf(input.tab, input.uploadOn, input.allowUploads);
  const ready = readyUpload(input, remove);
  const head = formatAndId(choice, input.saved, ready, input.detectedId, remove);
  // removeVideo rides only on a save that removes the video, so every other answer is unchanged.
  const lesson: VideoFields = { ...head, ...fieldsFor(head.format, input.content), ...(remove ? { removeVideo: true } : {}) };
  // Only a video save carries the upload: a text or code save is its text.
  const upload = head.format === "video" ? ready : null;
  const contentOk = hasContent(lesson, upload);
  return {
    choice,
    lesson,
    upload,
    contentOk,
    transcript: transcriptRule(choice, head.format, upload, remove),
    ...rowAndRefusal(input, head.format, upload, contentOk, remove),
    keeps: remove ? null : keptContent(input.uploadOn, input.saved, ready),
  };
}

/** The transcript a save stores under its rule, trimmed: the box's text, the saved text, or none. */
export function transcriptToSave(rule: TranscriptRule, typed: string, saved: string): string {
  if (rule === "send") return typed.trim();
  return rule === "keep" ? saved.trim() : "";
}
