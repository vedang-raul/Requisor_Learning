import type { PartRecord } from "@/lib/media/parts";
import type { AssetStatus, Container, RenderStatus, UploadSource } from "@/lib/media/types";
import type { StopReason } from "@/lib/media/upload-answers";

// The shapes the uploads provider in the app shell works with (plan task 3.2a): the lesson status
// it reads, the jobs it starts, the uploader it loads on demand, and its store's state and events.
// Types only, so it adds nothing to any chunk. It names neither 3.1's part uploader nor its PUT:
// only run-upload.ts may, so that the uploader stays out of the shell chunk.

/** The lesson's live video, as the lesson status route answers it (route.ts:105). */
export type LiveVideo = {
  readonly status: AssetStatus;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly durationMs: number | null;
};

/** The lesson's pending upload, as the lesson status route answers it (route.ts:110-116). */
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
 * How an upload ended, as the provider keeps it. Each end but uploaded carries done, the parts the
 * server is known to hold (3.1's done, sorted and safe to pass back). reason is null only for a
 * lock another tab holds. No server text: the callers choose the words.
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
      readonly why: "network" | "signed_out" | "locked";
      readonly reason: StopReason | null;
      readonly retryAfterMs: number | null;
      readonly done: readonly PartRecord[];
    }
  | { readonly kind: "canceled"; readonly done: readonly PartRecord[] };

/** The part of fetch the provider uses: the same shape as 3.1's FetchFn (upload-answers.ts:44), with a copy of its own. */
export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** What the controller hands the uploader for one upload. */
export type RunHooks = {
  readonly fetch: FetchFn;
  readonly signal: AbortSignal;
  readonly locks: LockManager | null;
  readonly onProgress: (uploadedBytes: number) => void;
};

/** run-upload.ts, which the provider loads with import() at the first start. */
export type RunUpload = {
  createUpload(job: StartJob, io: { readonly fetch: FetchFn; readonly signal: AbortSignal }): Promise<CreateResult>;
  sendUpload(created: Created, job: StartJob, hooks: RunHooks): Promise<RunOutcome>;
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
      readonly why: "network" | "signed_out" | "locked";
      readonly reason: StopReason | null;
      readonly retryAfterMs: number | null;
    };

/** One upload this tab started. done stays [] until the run ends. */
export type UploadEntry = {
  readonly assetId: string;
  readonly lessonId: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly source: UploadSource;
  readonly state: "sending" | "uploaded" | "stopped" | "refused" | "canceled";
  readonly uploadedBytes: number;
  readonly failure: UploadFailure | null;
  readonly done: readonly PartRecord[];
  readonly startedAt: number;
  readonly uploadedAt: number | null;
};

/** What the provider knows of a lesson. sentAt is when the last read that answered 200 or 404 was sent. */
export type LessonEntry = {
  readonly status: LessonStatus | null;
  readonly sentAt: number | null;
  readonly nextReadAt: number;
  readonly missing: boolean;
};

/** The store's state: uploads by asset id, lessons and watcher counts by lesson id, and the end of a 429's pause. */
export type UploadsState = {
  readonly uploads: Readonly<Record<string, UploadEntry>>;
  readonly lessons: Readonly<Record<string, LessonEntry>>;
  readonly watching: Readonly<Record<string, number>>;
  readonly pausedUntil: number;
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
  | { readonly type: "limited"; readonly at: number; readonly waitMs: number | null };

/** What the provider hands its context. Each function is made once, so callers may list them in effect deps. */
export type UploadsController = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => UploadsState;
  readonly start: (job: StartJob) => Promise<StartResult>;
  readonly watchLesson: (lessonId: string) => () => void;
  readonly dispose: () => void;
};
