import type { AssetTrigger, JobEventKind } from "@/lib/media/state";

// The state diagrams of ARCHITECTURE.md 7.2 (assets) and 7.3 (renders), copied line for line
// on 2026-11-19 (7.3 again on 2026-12-01), with a reader for their edges. docs/media/ is not
// in git, so the tests keep their own copy. When a diagram changes, copy it here again:
// state.test.ts then names each edge the tables lack or add. The asset diagram includes the
// review's awaiting_upload --> rejected edge (K4a): ListParts can show a violation before the
// first part is reported.

export const ASSET_DIAGRAM = `
  [*] --> awaiting_upload: server starts the multipart upload
  awaiting_upload --> uploading: first part reported
  uploading --> uploaded: complete, part list and magic bytes pass
  awaiting_upload --> rejected: cap violated or wrong file type
  uploading --> rejected: cap violated or wrong file type
  uploaded --> processing: transcode submitted
  processing --> ready: first render complete
  processing --> failed: job error or canceled
  processing --> rejected: duration over the cap
  failed --> processing: tutor retries
  ready --> ready: edit render completes
  ready --> quarantined: admin quarantines after a report or takedown request
  quarantined --> ready: admin releases, render still in place
  quarantined --> processing: admin releases after an urgent takedown, new render
  quarantined --> deleting: admin deletes
  awaiting_upload --> deleting: aborted or stale after 3 days
  uploading --> deleting: aborted or stale after 3 days
  ready --> deleting: delete requested
  failed --> deleting: delete requested
  deleting --> deleted: objects removed
  rejected --> [*]
  deleted --> [*]
`;

export const RENDER_DIAGRAM = `
  [*] --> queued: render row inserted
  queued --> submitted: CreateJob returned a job id
  queued --> error: CreateJob refused, or no job id after 10 minutes
  submitted --> complete: COMPLETE, confirmed by GetJob, master playlist found
  submitted --> error: ERROR, an output longer than the duration cap, or outputs that fail the ingest checks
  submitted --> canceled: CANCELED, including quarantine
  complete --> [*]
  error --> [*]
  canceled --> [*]
`;

/** The trigger named after each asset label. A label on two edges has one name. */
export const ASSET_TRIGGER_OF: Readonly<Record<string, AssetTrigger>> = Object.freeze({
  "first part reported": "first_part_reported",
  "complete, part list and magic bytes pass": "complete_checks_pass",
  "cap violated or wrong file type": "cap_violated_or_wrong_file_type",
  "transcode submitted": "transcode_submitted",
  "first render complete": "first_render_complete",
  "job error or canceled": "job_error_or_canceled",
  "duration over the cap": "duration_over_cap",
  "tutor retries": "tutor_retries",
  "edit render completes": "edit_render_completes",
  "admin quarantines after a report or takedown request": "admin_quarantines",
  "admin releases, render still in place": "admin_releases_render_in_place",
  "admin releases after an urgent takedown, new render": "admin_releases_new_render",
  "admin deletes": "admin_deletes",
  "aborted or stale after 3 days": "aborted_or_stale",
  "delete requested": "delete_requested",
  "objects removed": "objects_removed",
});

/** The event named after each render label. */
export const RENDER_EVENT_OF: Readonly<Record<string, JobEventKind>> = Object.freeze({
  "CreateJob returned a job id": "create_job_returned_id",
  "CreateJob refused, or no job id after 10 minutes": "create_job_refused_or_no_id",
  "COMPLETE, confirmed by GetJob, master playlist found": "job_complete_confirmed",
  "ERROR, an output longer than the duration cap, or outputs that fail the ingest checks": "job_error",
  "CANCELED, including quarantine": "job_canceled",
});

/** Where a diagram starts and ends. */
export const ENDPOINT = "[*]";

export type Line = { readonly from: string; readonly to: string; readonly label: string | undefined };
export type Edge<S extends string, T extends string> = { readonly from: S; readonly via: T; readonly to: S };

/** Every line of a diagram: its two ends and its label, if it has one. */
export function linesOf(diagram: string): readonly Line[] {
  return diagram.split("\n").map((line) => line.trim()).filter((line) => line !== "").map((line) => {
    const match = /^(\S+) --> ([^\s:]+)(?:: (.+))?$/.exec(line);
    if (match === null) throw new Error(`Not a diagram line: ${line}`);
    return { from: match[1], to: match[2], label: match[3] };
  });
}

const innerLines = (diagram: string): readonly Line[] =>
  linesOf(diagram).filter((line) => line.from !== ENDPOINT && line.to !== ENDPOINT);

/** The edges between statuses, each with the name given to its label. */
export function edgesOf<S extends string, T extends string>(
  diagram: string,
  nameOf: Readonly<Record<string, T>>,
): readonly Edge<S, T>[] {
  return innerLines(diagram).map((line) => {
    const label = line.label ?? "";
    if (!Object.hasOwn(nameOf, label)) throw new Error(`No name for the label: ${label}`);
    return { from: line.from as S, via: nameOf[label], to: line.to as S };
  });
}

/** The distinct labels on the edges between statuses. */
export const labelsOf = (diagram: string): readonly string[] =>
  [...new Set(innerLines(diagram).map((line) => line.label ?? ""))];

/** Every status the diagram names. */
export const statusesOf = (diagram: string): readonly string[] =>
  [...new Set(linesOf(diagram).flatMap((line) => [line.from, line.to]))].filter((status) => status !== ENDPOINT);

/** The statuses a new row starts in. */
export const startsOf = (diagram: string): readonly string[] =>
  linesOf(diagram).filter((line) => line.from === ENDPOINT).map((line) => line.to);

/** The statuses that end the diagram. */
export const endsOf = (diagram: string): readonly string[] =>
  linesOf(diagram).filter((line) => line.to === ENDPOINT).map((line) => line.from);
