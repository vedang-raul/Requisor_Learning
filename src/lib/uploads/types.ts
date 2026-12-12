import type { AutoLanguage } from "@/lib/media/auto-languages";
import type { PartRecord } from "@/lib/media/parts";
import type { EditRequestBody, RenderOutcome } from "@/lib/media/render-request";
import type { TakeTrim } from "@/lib/media/take-trim";
import type { AssetStatus, Container, RenderStatus, UploadSource } from "@/lib/media/types";
import type { StopReason } from "@/lib/media/upload-answers";

// The shapes the uploads provider in the app shell works with (plan task 3.2a): the lesson status
// it reads, the jobs it starts, the uploader it loads on demand, and its store's state and events.
// Types only, so it adds nothing to any chunk. It names neither 3.1's part uploader nor its PUT:
// only run-upload.ts may, so that the uploader stays out of the shell chunk. 3.2d1 adds Retry, which
// sends a stopped upload's parts on from those the server holds, Cancel upload and OK on an end card.
// 3.2d2 adds Try again, which asks the renders route to process a failed video again, and the renders
// the store follows until a read shows them settled. 5.1g adds the live video's id and its caption
// part, which the captions area reads. E2d adds the live video's new version, edited and canEdit, the
// length a video had before a new version this tab saw go live, and Save new version. 5.3d adds each
// caption file's source and the automatic captions' part. 3.2e-F1 adds unreported, the parts S3 holds that
// no call reported, which a stop or an abort keeps so a Retry or a resume reports them rather than sending them again.
// The TK design's T11 adds a take's trim to the job it starts, which complete carries, and T13 whether Edit video waits
// for a trimmed take's full-length copy. Board row FB-LANGS (task D2) adds a translated file's mark and the caption part's
// languages, both optional, so an answer without them reads as before.

/** Where a caption file came from: a tutor's upload or save, or Amazon Transcribe (the status route's CaptionEntry.source, 5.3b). */
export type CaptionSource = "upload" | "transcribe";
/** An automatic caption job's state as the status route words it (5.3b). */
export type AutoCaptionState = "none" | "making" | "made" | "no_speech" | "held" | "failed";
/** The status route's autoCaptions (5.3b's AutoCaptionsBody). canTryAgain is the server's rule: shown only, the route decides. */
export type AutoCaptions = { readonly state: AutoCaptionState; readonly language: string; readonly canTryAgain: boolean };

/**
 * A translated file's mark (board row FB-LANGS, design 3.2): the language it was translated from, any caption language
 * tag; whether it is still the machine's own (false once the tutor saved it in the caption editor); and whether that
 * language's file has changed since. The route marks a translated file only, whatever the translation setting says.
 */
export type CaptionTranslation = { readonly from: string; readonly machine: boolean; readonly stale: boolean };
/** A translation's state as the status route words it (design 3.6's state order). */
export type CaptionLanguageState = "none" | "waiting" | "translating" | "failed";
/**
 * One ticked language but the spoken one, as the route answers it. due: its translation is under way or will start by
 * itself. canTryAgain and noTries pick L5's card: the server's rule, shown only (the route decides).
 */
export type CaptionLanguageTranslation = {
  readonly language: AutoLanguage;
  readonly state: CaptionLanguageState;
  readonly due: boolean;
  readonly canTryAgain: boolean;
  readonly noTries: boolean;
};
/**
 * The live video's caption languages, which the route answers only while translation is on (design 3.6): the spoken
 * language, the ticked ones (the spoken one among them), whether captions in the spoken language come from the video's
 * sound, whether the tutor may change the spoken language, and one entry for each other ticked language.
 */
export type CaptionLanguages = {
  readonly spoken: AutoLanguage;
  readonly ticked: readonly AutoLanguage[];
  readonly fromSound: boolean;
  readonly canChangeSpoken: boolean;
  readonly translations: readonly CaptionLanguageTranslation[];
};

/** One caption file of the lesson's live video, as the lesson status route lists it (its CaptionEntry). */
export type CaptionFile = {
  readonly language: string;
  /** The name learners see in the player's captions menu. */
  readonly label: string;
  readonly cueCount: number;
  readonly updatedAt: string;
  /**
   * The file's version for the live video's current render. The caption editor takes the revision it saves with from
   * the caption GET's own header, never from a status read (5.2c). The captions area sends it only with Translate
   * again, which the route accepts only while it still names the translated file (FB-LANGS, design 3.6).
   */
  readonly revision: string;
  /** Read and kept: the captions area marks an automatic row and words its Remove question by it (5.3d). */
  readonly source: CaptionSource;
  /** A translated file's mark (FB-LANGS). Left out, the file is no translation, as before. */
  readonly translation?: CaptionTranslation;
};

/**
 * The live video's caption part, as the status route answers it (its CaptionPart). All four are null while
 * captions are off, for a video that isn't ready, when the server couldn't list them, and when the list
 * doesn't read (lesson-status.ts): the Upload video tab never depends on it.
 */
export type CaptionPart = {
  /** In the order of their codes. An empty list is a ready video with none. */
  readonly captions: readonly CaptionFile[] | null;
  /** The length in ms an upload's captions are cut at. Null beside a list while an edit is live. */
  readonly captionLengthMs: number | null;
  /** Whether this person may change the captions: the caption route's own rule. Shown only: the route decides. */
  readonly canChangeCaptions: boolean | null;
  /** Null unless captions are automatic, and always with the list. A value that doesn't read is null on its own (lesson-status.ts). */
  readonly autoCaptions: AutoCaptions | null;
  /** Only with the list, while translation is on (FB-LANGS). Left out otherwise, and when it doesn't read: the area then shows today's. */
  readonly captionLanguages?: CaptionLanguages;
};

/**
 * The new version an edit is making of the live video, or one that failed (the status route's liveBody).
 * The route answers it only while its render is not complete: once complete it is the live video itself.
 */
export type NewVersion = {
  readonly renderStatus: Exclude<RenderStatus, "complete">;
  /** The milliseconds the new version keeps. */
  readonly keptMs: number;
  /** When it was asked for. */
  readonly createdAt: string;
};

/** The lesson's live video, as the lesson status route answers it (its liveBody). */
export type LiveVideo = {
  readonly status: AssetStatus;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly durationMs: number | null;
  readonly assetId: string;
  readonly newVersion: NewVersion | null;
  /** Whether the version learners play is an edit. */
  readonly edited: boolean;
  /** Whether this person may edit the video. Shown only: the renders route decides. */
  readonly canEdit: boolean;
  /**
   * Edit video waits: a take trimmed in the recorder is live, and the full-length copy the editor plays is still being
   * made (the TK design's T13). Kept only when the route says true; left out, it doesn't wait, as before (D14).
   */
  readonly editWaits?: true;
} & CaptionPart;

/** The lesson's pending upload, as the lesson status route answers it (its pendingBody). */
export type PendingUpload = {
  readonly assetId: string;
  readonly status: AssetStatus;
  readonly renderStatus: RenderStatus | null;
  readonly error: string | null;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly sizeBytes: number | null;
  readonly uploadedBytes: number;
  readonly createdAt: string;
  readonly expired: boolean;
  readonly mine: boolean;
};

/** GET /api/media/lessons/<lessonId>/'s answer, checked: its fields and nothing else. */
export type LessonStatus = {
  readonly lesson: { readonly title: string; readonly courseTitle: string };
  readonly live: LiveVideo | null;
  readonly pending: PendingUpload | null;
};

/** How one status read ended. waitMs is a 429's Retry-After, or null when it doesn't read. */
export type LessonRead =
  | { readonly kind: "ok"; readonly status: LessonStatus }
  | { readonly kind: "missing" }
  | { readonly kind: "limited"; readonly waitMs: number | null }
  | { readonly kind: "failed" };

/** One upload to start: the lesson, the chosen file, its container and source, and the pending upload it replaces. */
export type StartJob = {
  readonly lessonId: string;
  readonly file: File;
  readonly container: Container;
  readonly source: UploadSource;
  readonly replaces: string | null;
  /**
   * A take's trim from the recorder (the TK design's T11), which complete carries beside its reports, never the create
   * (D1). Left out for a file and for a take not trimmed, so their complete sends exactly { reports }. A Retry runs the
   * kept job again, so it carries the same trim.
   */
  readonly trim?: TakeTrim;
};

/**
 * Why the create call didn't start an upload: the route's status (0 when no answer came), its
 * message, its code, a 429's wait, and the refusal's other fields, such as too_many_uploads'
 * lessons or upload_exists' pending upload (route-gates.ts:39-48).
 */
export type CreateRefusal = {
  readonly httpStatus: number;
  readonly error: string;
  readonly code: string | null;
  readonly retryAfterMs: number | null;
  readonly extra: Readonly<Record<string, unknown>>;
};

/** The create call's answer (uploads/route.ts:119-120). */
export type Created = { readonly assetId: string; readonly partSize: number; readonly maxParts: number; readonly partCount: number };

export type CreateResult = { readonly ok: true; readonly created: Created } | { readonly ok: false; readonly refusal: CreateRefusal };

/**
 * What start answers once the create call has. A null refusal means the uploader didn't load, the
 * lesson id was refused, or the controller was disposed.
 */
export type StartResult = { readonly ok: true; readonly assetId: string } | { readonly ok: false; readonly refusal: CreateRefusal | null };

/**
 * Why an upload stopped. "paused" is a run the wizard paused for a switch to another source (plan task 3.2d4); only
 * the controller makes it, never run-upload.
 */
export type StopWhy = "network" | "signed_out" | "locked" | "paused";

/**
 * How an upload ended, as the provider keeps it. Each end but uploaded carries done, the parts the
 * server is known to hold (3.1's done, sorted and safe to pass back). A stop and a cancel carry
 * unreported as well, 3.1's list of the parts S3 holds that the server isn't known to have, which a
 * Retry or a resume hands back so none is sent again; left out, there are none. reason is null only
 * for a lock another tab holds. No server text: the callers choose the words.
 */
export type RunOutcome =
  | { readonly kind: "uploaded" }
  | {
      readonly kind: "refused";
      readonly reason: StopReason;
      readonly rejectReason: string | null;
      readonly httpStatus: number | null;
      readonly done: readonly PartRecord[];
    }
  | {
      readonly kind: "stopped";
      readonly why: StopWhy;
      readonly reason: StopReason | null;
      readonly retryAfterMs: number | null;
      readonly done: readonly PartRecord[];
      readonly unreported?: readonly PartRecord[];
    }
  | { readonly kind: "canceled"; readonly done: readonly PartRecord[]; readonly unreported?: readonly PartRecord[] };

/** The part of fetch the provider uses: the same shape as 3.1's FetchFn (upload-answers.ts:44), with a copy of its own. */
export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** What the controller hands the uploader for one upload. */
export type RunHooks = {
  readonly fetch: FetchFn;
  readonly signal: AbortSignal;
  readonly locks: LockManager | null;
  readonly onProgress: (uploadedBytes: number) => void;
};

/**
 * run-upload.ts, which the provider loads with import() at the first start. done is the parts the server holds, and
 * unreported the parts S3 holds that the server isn't known to have: [] and [] for a new upload.
 */
export type RunUpload = {
  createUpload(job: StartJob, io: { readonly fetch: FetchFn; readonly signal: AbortSignal }): Promise<CreateResult>;
  sendUpload(
    created: Created, job: StartJob, hooks: RunHooks, done: readonly PartRecord[], unreported: readonly PartRecord[],
  ): Promise<RunOutcome>;
};

/** What the controller reaches the world through; the browser's are browserUploadsDependencies(). */
export type UploadsDependencies = {
  readonly fetch: FetchFn;
  readonly loadRunner: () => Promise<RunUpload>;
  readonly locks: LockManager | null;
};

/** Why an upload ended short of uploaded: an outcome less its done. */
export type UploadFailure =
  | { readonly kind: "refused"; readonly reason: StopReason; readonly rejectReason: string | null; readonly httpStatus: number | null }
  | {
      readonly kind: "stopped";
      readonly why: StopWhy;
      readonly reason: StopReason | null;
      readonly retryAfterMs: number | null;
    };

/**
 * One upload this tab started. done is the parts the server is known to hold: [] until the first run
 * ends, and a Retry keeps its stop's done while it runs. unreported is the parts S3 holds that the
 * server isn't known to have: kept with done when a run stops or is aborted, for a Retry or a resume to
 * hand on, and cleared when a run starts or a Cancel goes through; left out, there are none. Only done
 * counts toward what the server holds. startBytes and startedAt are when the current run began: 0 bytes
 * for a new upload, and for a Retry the bytes of its done and unreported parts, which the run counts from
 * its first report, while uploadedBytes starts from done's alone.
 */
export type UploadEntry = {
  readonly assetId: string;
  readonly lessonId: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly source: UploadSource;
  readonly state: "sending" | "uploaded" | "stopped" | "refused" | "canceled";
  readonly uploadedBytes: number;
  readonly startBytes: number;
  readonly failure: UploadFailure | null;
  readonly done: readonly PartRecord[];
  readonly unreported?: readonly PartRecord[];
  readonly startedAt: number;
  readonly uploadedAt: number | null;
};

/** A new version of the lesson's live video that this tab saw go live (frame E4's Done): the length the video had before it. */
export type WentLive = { readonly beforeMs: number };

/** What the provider knows of a lesson. sentAt is when the last read that answered 200 or 404 was sent. */
export type LessonEntry = {
  readonly status: LessonStatus | null;
  readonly sentAt: number | null;
  readonly nextReadAt: number;
  readonly missing: boolean;
  /**
   * From the read that showed the live video's new version gone live, until a read shows the video changed
   * again. An entry that saw no switch has no such key: it is never null or undefined.
   */
  readonly wentLive?: WentLive;
};

/**
 * A render this tab asked for (Try again's, or a new version) that the store follows: the lesson it is for, and when
 * the route answered that it started.
 */
export type FollowedRender = { readonly lessonId: string; readonly requestedAt: number };

/**
 * The store's state: uploads by asset id, lessons and watcher counts by lesson id, the end of a 429's pause,
 * and the renders this tab asked for (Try again's, or a new version), by asset id, until a read since shows each settled.
 */
export type UploadsState = {
  readonly uploads: Readonly<Record<string, UploadEntry>>;
  readonly lessons: Readonly<Record<string, LessonEntry>>;
  readonly watching: Readonly<Record<string, number>>;
  readonly pausedUntil: number;
  readonly renders: Readonly<Record<string, FollowedRender>>;
};

/** What changes the store, told apart by type. Times are Date.now() milliseconds. */
export type UploadsEvent =
  | {
      readonly type: "started";
      readonly upload: Pick<UploadEntry, "assetId" | "lessonId" | "fileName" | "sizeBytes" | "source">;
      readonly at: number;
    }
  | { readonly type: "progressed"; readonly assetId: string; readonly uploadedBytes: number }
  | { readonly type: "finished"; readonly assetId: string; readonly outcome: RunOutcome; readonly at: number }
  | { readonly type: "watched"; readonly lessonId: string }
  | { readonly type: "unwatched"; readonly lessonId: string }
  | {
      readonly type: "read";
      readonly lessonId: string;
      readonly sentAt: number;
      readonly at: number;
      readonly result: { readonly kind: "ok"; readonly status: LessonStatus } | { readonly kind: "missing" };
    }
  | { readonly type: "read_failed"; readonly lessonId: string; readonly at: number }
  | { readonly type: "limited"; readonly at: number; readonly waitMs: number | null }
  /** Retry: a stopped upload sends again from the parts the server holds. */
  | { readonly type: "restarted"; readonly assetId: string; readonly at: number }
  /** Cancel upload's DELETE went through: the upload, held here or not, is gone, so its lesson is read at once. */
  | { readonly type: "discarded"; readonly assetId: string; readonly lessonId: string; readonly at: number }
  /** OK on an end card. */
  | { readonly type: "dismissed"; readonly assetId: string }
  /** The lesson is read at once. */
  | { readonly type: "due"; readonly lessonId: string; readonly at: number }
  /** A render this tab asked for (Try again's, or a new version) went through: it is followed from now, and its lesson read at once. */
  | { readonly type: "render_requested"; readonly assetId: string; readonly lessonId: string; readonly at: number };

/** What Cancel upload's DELETE came to: the upload is gone, or it is live, the session ended, or no answer said either. */
export type DiscardResult = "discarded" | "live" | "signed_out" | "failed";

/**
 * What the provider hands its context. Each function is made once, so callers may list them in effect
 * deps. retry answers whether a run started; discard sends the DELETE first and stops the upload only
 * once it went through; dismiss drops an end card; retryRender is Try again on a failed video or on the
 * live video's failed new version; makeVersion asks for a new version of the live video from its kept
 * parts (plan task E2d). pause stops a lesson's sending uploads with no DELETE and keeps each one's job;
 * resume carries them on (plan task 3.2d4).
 */
export type UploadsController = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => UploadsState;
  readonly start: (job: StartJob) => Promise<StartResult>;
  readonly watchLesson: (lessonId: string) => () => void;
  readonly retry: (assetId: string) => boolean;
  readonly discard: (assetId: string, lessonId: string) => Promise<DiscardResult>;
  readonly dismiss: (assetId: string) => void;
  readonly retryRender: (assetId: string, lessonId: string) => Promise<RenderOutcome>;
  readonly makeVersion: (assetId: string, lessonId: string, body: EditRequestBody) => Promise<RenderOutcome>;
  readonly pause: (lessonId: string) => void;
  readonly resume: (lessonId: string) => void;
  readonly dispose: () => void;
};
