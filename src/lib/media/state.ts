import type { AssetStatus, RenderStatus } from "./types";

// The asset and render state machines of ARCHITECTURE.md 7.2 and 7.3, edge for edge. Each
// trigger and event is named after its label in the diagram. The functions are pure: they
// say where a status may go, and the repository makes the move with one conditional update,
//   UPDATE ... SET status = $to WHERE id = $1 AND status = ANY($from) RETURNING ...
// where no row returned means another instance moved first, so the caller stops.

/** What happens to an asset. Each is named after its label in ARCHITECTURE.md 7.2. */
export type AssetTrigger =
  | "first_part_reported" // first part reported
  | "complete_checks_pass" // complete, part list and magic bytes pass
  | "cap_violated_or_wrong_file_type" // cap violated or wrong file type
  | "transcode_submitted" // transcode submitted
  | "first_render_complete" // first render complete
  | "job_error_or_canceled" // job error or canceled
  | "duration_over_cap" // duration over the cap
  | "tutor_retries" // tutor retries
  | "edit_render_completes" // edit render completes
  | "admin_quarantines" // admin quarantines after a report or takedown request
  | "admin_releases_render_in_place" // admin releases, render still in place
  | "admin_releases_new_render" // admin releases after an urgent takedown, new render
  | "admin_deletes" // admin deletes
  | "aborted_or_stale" // aborted or stale after 3 days
  | "delete_requested" // delete requested
  | "objects_removed"; // objects removed

/**
 * What happens to a render's job. Each is named after its label in ARCHITECTURE.md 7.3. The
 * caller ignores an event whose job id differs from the render's stored job_id.
 */
export type JobEventKind =
  | "create_job_returned_id" // CreateJob returned a job id
  | "create_job_refused_or_no_id" // CreateJob refused, or no job id after 10 minutes
  | "job_complete_confirmed" // COMPLETE, confirmed by GetJob, master playlist found
  | "job_error" // ERROR, an output longer than the duration cap, or outputs that fail the ingest checks
  | "job_canceled"; // CANCELED, including quarantine

/** One trigger's edges: the statuses it may leave, and the one status it leads to. */
export type Transition<S extends string> = { readonly from: readonly S[]; readonly to: S };

const transition = <S extends string>(from: readonly S[], to: S): Transition<S> =>
  Object.freeze({ from: Object.freeze([...from]), to });

// Typed as records, so the compiler insists on one entry for every trigger and no other.
const ASSET_EDGES: Record<AssetTrigger, Transition<AssetStatus>> = {
  first_part_reported: transition(["awaiting_upload"], "uploading"),
  complete_checks_pass: transition(["uploading"], "uploaded"),
  // From awaiting_upload too: ListParts can show a violation before part 1 is reported.
  cap_violated_or_wrong_file_type: transition(["awaiting_upload", "uploading"], "rejected"),
  transcode_submitted: transition(["uploaded"], "processing"),
  first_render_complete: transition(["processing"], "ready"),
  job_error_or_canceled: transition(["processing"], "failed"),
  duration_over_cap: transition(["processing"], "rejected"),
  tutor_retries: transition(["failed"], "processing"),
  // Only current_render_id and duration_ms change when an edit render completes.
  edit_render_completes: transition(["ready"], "ready"),
  admin_quarantines: transition(["ready"], "quarantined"),
  admin_releases_render_in_place: transition(["quarantined"], "ready"),
  admin_releases_new_render: transition(["quarantined"], "processing"),
  admin_deletes: transition(["quarantined"], "deleting"),
  aborted_or_stale: transition(["awaiting_upload", "uploading"], "deleting"),
  delete_requested: transition(["ready", "failed"], "deleting"),
  objects_removed: transition(["deleting"], "deleted"),
};

const RENDER_EDGES: Record<JobEventKind, Transition<RenderStatus>> = {
  create_job_returned_id: transition(["queued"], "submitted"),
  create_job_refused_or_no_id: transition(["queued"], "error"),
  job_complete_confirmed: transition(["submitted"], "complete"),
  job_error: transition(["submitted"], "error"),
  job_canceled: transition(["submitted"], "canceled"),
};

/** Every asset edge of ARCHITECTURE.md 7.2, by trigger. Frozen all the way down. */
export const ASSET_TRANSITIONS: Readonly<Record<AssetTrigger, Transition<AssetStatus>>> = Object.freeze(ASSET_EDGES);

/** Every render edge of ARCHITECTURE.md 7.3, by event. Frozen all the way down. */
export const RENDER_TRANSITIONS: Readonly<Record<JobEventKind, Transition<RenderStatus>>> = Object.freeze(RENDER_EDGES);

/** A new asset row starts here, when the server starts the multipart upload. */
export const INITIAL_ASSET_STATUS = "awaiting_upload" satisfies AssetStatus;

/** A new render row starts here. */
export const INITIAL_RENDER_STATUS = "queued" satisfies RenderStatus;

/** Asset statuses that never change again. */
export const TERMINAL_ASSET_STATUSES: readonly AssetStatus[] = Object.freeze(["rejected", "deleted"]);

/** Render statuses that never change again: states only move forward. */
export const TERMINAL_RENDER_STATUSES: readonly RenderStatus[] = Object.freeze(["complete", "error", "canceled"]);

// Records, so the compiler insists that every member of each union is listed.
const ASSET_STATUSES: Readonly<Record<AssetStatus, true>> = {
  awaiting_upload: true,
  uploading: true,
  uploaded: true,
  processing: true,
  ready: true,
  failed: true,
  rejected: true,
  quarantined: true,
  deleting: true,
  deleted: true,
};
const RENDER_STATUSES: Readonly<Record<RenderStatus, true>> = {
  queued: true,
  submitted: true,
  complete: true,
  error: true,
  canceled: true,
};

// Own keys only, so names such as "constructor" or "__proto__" are never mistaken for entries.
const isKeyOf = <K extends string>(record: Readonly<Record<K, unknown>>, value: unknown): value is K =>
  typeof value === "string" && Object.hasOwn(record, value);

/** True for one of the ten asset statuses of ARCHITECTURE.md 7.2, such as a value read from a row. */
export function isAssetStatus(value: unknown): value is AssetStatus {
  return isKeyOf(ASSET_STATUSES, value);
}

/** True for one of the five render statuses of ARCHITECTURE.md 7.3. */
export function isRenderStatus(value: unknown): value is RenderStatus {
  return isKeyOf(RENDER_STATUSES, value);
}

const follow = <S extends string>(edge: Transition<S>, current: S): S | null =>
  edge.from.includes(current) ? edge.to : null;

/**
 * The status an asset moves to when `trigger` happens while it is `current`, or null when
 * the diagram has no such edge, which means: change nothing. Throws a TypeError for a status
 * or trigger it does not know.
 */
export function nextAssetStatus(current: AssetStatus, trigger: AssetTrigger): AssetStatus | null {
  if (!isAssetStatus(current)) throw new TypeError("current must be an asset status");
  if (!isKeyOf(ASSET_TRANSITIONS, trigger)) throw new TypeError("trigger must be an asset trigger");
  return follow(ASSET_TRANSITIONS[trigger], current);
}

/**
 * The status a render moves to when `event` happens while it is `current`, or null when the
 * diagram has no such edge. Throws a TypeError for a status or event it does not know.
 */
export function nextRenderStatus(current: RenderStatus, event: JobEventKind): RenderStatus | null {
  if (!isRenderStatus(current)) throw new TypeError("current must be a render status");
  if (!isKeyOf(RENDER_TRANSITIONS, event)) throw new TypeError("event must be a job event kind");
  return follow(RENDER_TRANSITIONS[event], current);
}
