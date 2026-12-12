// The render reconcile's tests (build 2.6a): the shared pool's statements and the AWS requests on
// one timeline, so a test can check their order and that no request goes out while a transaction is
// open (P15). The database answers as each test sets it up. AWS answers come from a list, in order,
// through the real clients with made-up credentials and a stand-in HTTP handler (rule 16), so
// nothing can reach AWS. Each test file mocks next-auth, the pool and the two client factories
// itself, since jest.mock is hoisted per file, and hands its options holder to setUp.
import type { StaticCredentials } from "@/lib/media/client-options";
import type { ReconcileTarget } from "@/lib/server/media/reconcile";
import { loose } from "./errors";
import { ASSET_ID, RENDER_ID, RENDER_PREFIX, RENDITIONS, masterPlaylist, readPlaylist, variant } from "./hls-playlists";
import { JOB_ID } from "./mediaconvert";
import {
  COURSE, CREATED, LESSON, OWNER, UNI, UPDATED, fakeClient, fold, poolConnect, poolQuery, type Answers, type FakeClient, type Row,
} from "./repository";
import { S3_ERROR_MESSAGE, TEST_CREDENTIALS, capturingHandler, s3ErrorReply, type CannedResponse, type CapturedRequest } from "./s3";

export { ASSET_ID, JOB_ID, RENDER_ID, RENDER_PREFIX, RENDITIONS };

/** The holder each test file's client factory mocks read their options from. */
export type ClientOptionsHolder = { current: { credentials?: StaticCredentials; requestHandler?: unknown } };

/** A substring of each statement the reconcile runs, directly or through the modules it calls. */
export const SQL = Object.freeze({
  markChecked: "UPDATE media_renders SET checked_at = NOW()",
  markSubmitted: "UPDATE media_renders SET status = 'submitted'",
  limit: "INSERT INTO ai_rate_limits",
  retry: "SELECT GREATEST(1, CEIL(",
  lock: "SELECT a.id FROM media_assets a JOIN media_renders r",
  moveRender: "UPDATE media_renders SET status = $2, error_code = $3",
  moveAsset: "UPDATE media_assets SET status = $2, updated_at",
  findRow: "SELECT lesson_id, course_slug, asset_id, pending_asset_id FROM lesson_media",
  lockCourse: "SELECT slug FROM courses WHERE slug = $1 FOR SHARE",
  lockRow: "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE",
  lockAsset: "SELECT status FROM media_assets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
  // go-live's read of the completing render's kind on a ready asset (the TK design's T9).
  renderKind: "SELECT kind FROM media_renders WHERE id = $1 AND asset_id = $2",
  goLiveAsset: "UPDATE media_assets SET status = $2, current_render_id = $3",
  completeRender: "UPDATE media_renders SET status = 'complete'",
  checks: "SELECT EXISTS (SELECT 1 FROM course_lessons l",
  ownerRow: "SELECT id, email, role, university_id, university_status FROM users WHERE id = $1",
  lessonCourse: "SELECT c.owner_user_id, c.university_id FROM course_lessons l JOIN courses c",
  attach: "UPDATE lesson_media SET asset_id = $2",
  audit: "INSERT INTO media_audit",
  transcript: "DELETE FROM lesson_transcripts",
  getAsset: "upload_id, current_render_id, created_at",
});

export const SOURCE_KEY = `dev-test/assets/${ASSET_ID}/source.mp4`;
export const MASTER_KEY = `${RENDER_PREFIX}hls/master.m3u8`;
/** What every frame capture's key starts with, as lectureV1Outputs gives it. */
export const POSTER_PREFIX = `${RENDER_PREFIX}posters/poster.`;
/** Five frame captures, as lecture-v1 writes them; ingest stores the second. */
export const FRAMES: readonly string[] = Object.freeze([0, 1, 2, 3, 4].map((index) => `${POSTER_PREFIX}000000${index}.jpg`));
export const POSTER_KEY = FRAMES[1];

/** One timeline step per AWS request: the service, the method, the bucket and the key or prefix. */
export const GET_JOB = `mc:GET /2017-08-29/jobs/${JOB_ID}`;
export const readOf = (key: string): string => `s3:GET test-delivery ${key}`;
export const LIST_POSTERS = `s3:list test-delivery ${POSTER_PREFIX}`;
export const HEAD_AUDIO = `s3:HEAD test-delivery ${RENDER_PREFIX}audio/audio.m4a`;
export const LIST_RENDER = `s3:list test-delivery ${RENDER_PREFIX}`;
export const DELETE_OUTPUTS = "s3:delete-objects test-delivery";
export const DELETE_ORIGINAL = `s3:DELETE test-originals ${SOURCE_KEY}`;
/** Ingest's reads, in order: the master, each rendition in the master's order, the posters, the audio. */
export const INGEST_READS: readonly string[] = Object.freeze([
  readOf(MASTER_KEY), ...RENDITIONS.map((name) => readOf(`${RENDER_PREFIX}hls/${name}`)), LIST_POSTERS, HEAD_AUDIO,
]);

/** A submitted render whose claim is free, as the status route's reader (2.6b) gives it. */
export const target = (changes: Partial<Record<keyof ReconcileTarget, unknown>> = {}): ReconcileTarget => loose<ReconcileTarget>({
  assetId: ASSET_ID, renderId: RENDER_ID, status: "submitted", jobId: JOB_ID, claimable: true, queuedTooLong: false,
  sourceKey: SOURCE_KEY, ...changes,
});

/** A GetJob reply for the render's job, with any of the job's fields in MediaConvert's JSON spelling. */
export const getJobReply = (status: string, fields: Readonly<Record<string, unknown>> = {}): CannedResponse => ({
  status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id: JOB_ID, status, ...fields } }),
});
/**
 * A COMPLETE job whose HLS group's longest output runs for the given milliseconds. Its settings name the group's
 * type, as a real GetJob reply's do, since getJob reads the length from the HLS group alone (E.R-F, ER1-F6).
 */
export const completeJob = (durationInMs = 180_041): CannedResponse => getJobReply("COMPLETE", {
  settings: { outputGroups: [{ outputGroupSettings: { type: "HLS_GROUP_SETTINGS" } }] },
  outputGroupDetails: [{ outputDetails: [{ durationInMs }, { durationInMs: durationInMs - 41 }] }],
});
/** MediaConvert's refusal, with prose that names the account as AWS's can; never retried. */
export const MC_REFUSED: CannedResponse = {
  status: 400,
  headers: { "content-type": "application/json", "x-amzn-errortype": "BadRequestException" },
  body: JSON.stringify({ message: "arn:aws:iam::111122223333:role/test-mediaconvert can't be passed" }),
};

/** A ranged GetObject's 206 reply holding the whole object. */
export function textReply(text: string | Uint8Array): CannedResponse {
  const size = typeof text === "string" ? Buffer.byteLength(text) : text.byteLength;
  return { status: 206, headers: { "content-length": String(size), "content-range": `bytes 0-${size - 1}/${size}` }, body: text };
}
const xml = (body: string): CannedResponse => ({ status: 200, headers: { "content-type": "application/xml" }, body });
/** One ListObjectsV2 page naming the keys, not truncated. */
export const listReply = (prefix: string, keys: readonly string[]): CannedResponse => xml(
  '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
  + `<Name>test-delivery</Name><Prefix>${prefix}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys>`
  + `<IsTruncated>false</IsTruncated>${keys.map((key) => `<Contents><Key>${key}</Key><Size>100</Size></Contents>`).join("")}`
  + "</ListBucketResult>",
);
/** A quiet DeleteObjects reply, naming the keys S3 could not delete. */
export const deleteReply = (failedKeys: readonly string[] = []): CannedResponse => xml(
  '<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
  + `${failedKeys.map((key) => `<Error><Key>${key}</Key><Code>AccessDenied</Code><Message>${S3_ERROR_MESSAGE}</Message></Error>`).join("")}`
  + "</DeleteResult>",
);
export const FOUND: CannedResponse = { status: 200, headers: { "content-length": "100" } };
export const NOT_FOUND: CannedResponse = { status: 404 };
export const DELETED: CannedResponse = { status: 204 };
export const NO_SUCH_KEY: CannedResponse = s3ErrorReply(404, "NoSuchKey");
export const ACCESS_DENIED: CannedResponse = s3ErrorReply(403, "AccessDenied");
/** The render's outputs as the captured job wrote them, in INGEST_READS' order. */
export const outputReplies = (): readonly CannedResponse[] => [
  textReply(readPlaylist("master.m3u8")),
  ...RENDITIONS.map((name) => textReply(readPlaylist(name))),
  listReply(POSTER_PREFIX, FRAMES),
  FOUND,
];

/** The one rendition a trimmed take's full-length copy writes, its 360p rung (the TK design's T5 and T10). */
export const COPY_RENDITION = "master_360p.m3u8";
/** A copy's ingest reads, in order: its master, its one rendition and the audio. It writes no posters, so none are listed. */
export const COPY_INGEST_READS: readonly string[] = Object.freeze([readOf(MASTER_KEY), readOf(`${RENDER_PREFIX}hls/${COPY_RENDITION}`), HEAD_AUDIO]);
/** A copy's outputs, in COPY_INGEST_READS' order: a master naming the 360p rung alone, that rung, and the M4A. */
export const copyOutputReplies = (): readonly CannedResponse[] => [
  textReply(masterPlaylist(...variant(COPY_RENDITION))), textReply(readPlaylist(COPY_RENDITION)), FOUND,
];

/** The lesson_media row of a lesson whose pending upload is the render's asset. */
export const PENDING_ROW: Row = Object.freeze({ lesson_id: LESSON, course_slug: COURSE, asset_id: null, pending_asset_id: ASSET_ID });

/**
 * The render's asset as getAsset reads it, a whole media_assets row: by default the pending upload,
 * processing with no current render, as for its first transcode or a retry after a failure.
 */
export const assetRow = (changes: Row = {}): Row => Object.freeze({
  id: ASSET_ID, university_id: UNI, owner_user_id: OWNER, kind: "video", status: "processing", source_key: SOURCE_KEY,
  container: "mp4", source: "file", file_name: "lecture.mp4", source_bytes: "52428800", duration_ms: null,
  upload_id: "upload-1", current_render_id: null, created_at: CREATED, updated_at: UPDATED, deleted_at: null, ...changes,
});

export type DbSetup = {
  /** markRenderChecked's answer on each call, in order: true when the claim is won. */
  readonly claims?: readonly boolean[];
  /** Whether the shared limiter finds GetJob over its rate. */
  readonly limited?: boolean;
  /** Whether the render's conditional update finds it where the move starts. */
  readonly renderMoves?: boolean;
  /** The lesson_media row naming the asset; null for an asset no row names, such as a replaced upload. */
  readonly lessonRow?: Row | null;
  /** The asset's row, assetRow() unless given (the pending upload's first version); null for no row. */
  readonly asset?: Row | null;
  /**
   * The completing render's kind, which go-live reads on a ready asset only (the TK design's T9): an edit unless
   * given, as a new version is; a transcode there is a trimmed take's full-length copy. null for no row.
   */
  readonly renderKind?: "transcode" | "edit" | null;
  /**
   * Answers matched before the reconcile's own: statements of the caller's, such as the status
   * route's read (2.6b), or one of the reconcile's answered another way.
   */
  readonly answers?: Answers;
};

const rowsIf = (when: boolean, row: Row): readonly Row[] => (when ? [row] : []);

function answersFor({
  claims = [true], limited = false, renderMoves = true, lessonRow = PENDING_ROW, asset = assetRow(), renderKind = "edit", answers = [],
}: DbSetup): Answers {
  const owner = { id: OWNER, email: "tutor7@example.edu", role: "tutor", university_id: UNI, university_status: "active" };
  return [
    ...answers,
    [SQL.markChecked, (_params, asked) => rowsIf(claims[asked] ?? false, { id: RENDER_ID })],
    [SQL.limit, rowsIf(!limited, { allowed: true, retry_ms: 0 })],
    [SQL.retry, [{ retry_ms: 400 }]],
    [SQL.lock, [{ id: ASSET_ID }]],
    [SQL.moveRender, rowsIf(renderMoves, { id: RENDER_ID })],
    [SQL.moveAsset, [{ id: ASSET_ID }]],
    [SQL.findRow, lessonRow === null ? [] : [lessonRow]],
    [SQL.lockRow, lessonRow === null ? [] : [lessonRow]],
    [SQL.lockAsset, [{ status: "processing" }]],
    [SQL.renderKind, renderKind === null ? [] : [{ kind: renderKind }]],
    [SQL.goLiveAsset, [{ id: ASSET_ID }]],
    [SQL.completeRender, rowsIf(renderMoves, { id: RENDER_ID })],
    [SQL.checks, [{ lesson_in_course: true, same_university: true, owner_user_id: OWNER }]],
    [SQL.ownerRow, [owner]],
    [SQL.lessonCourse, [{ owner_user_id: OWNER, university_id: UNI }]],
    [SQL.getAsset, asset === null ? [] : [asset]],
  ];
}

type HandledRequest = Parameters<ReturnType<typeof capturingHandler>["handler"]["handle"]>[0];

// MediaConvert's JSON body is a Uint8Array subclass whose string methods print an SDK warning; decoding it is quiet.
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

function labelOf(request: HandledRequest): string {
  if (request.hostname.startsWith("mediaconvert.")) return `mc:${request.method} ${request.path}`;
  const bucket = request.hostname.split(".")[0];
  if (request.method === "GET" && Object.hasOwn(request.query, "list-type")) return `s3:list ${bucket} ${String(request.query.prefix)}`;
  if (request.method === "POST" && Object.hasOwn(request.query, "delete")) return `s3:delete-objects ${bucket}`;
  return `s3:${request.method} ${bucket} ${request.path.slice(1)}`;
}

export type Run = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };

/**
 * Sets up the pool and AWS for one test. An Error in the replies is thrown by the HTTP handler in
 * its turn, as a fault below the SDK would be; every other reply goes through capturingHandler.
 */
export function setUp(holder: ClientOptionsHolder, replies: readonly (CannedResponse | Error)[], db: DbSetup = {}): Run {
  const timeline: string[] = [];
  const client = fakeClient(answersFor(db));
  const query = async (sql: string, params?: readonly unknown[]) => {
    timeline.push(fold(sql));
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const queue = [...replies];
  const capture = capturingHandler(...replies.filter((reply): reply is CannedResponse => !(reply instanceof Error)));
  const handle = async (request: HandledRequest) => {
    timeline.push(labelOf(request));
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return capture.handler.handle({ ...request, body: decoded(request.body) });
  };
  holder.current = { credentials: TEST_CREDENTIALS, requestHandler: { handle } };
  return { client, timeline, requests: capture.requests };
}

const KEYS: readonly string[] = Object.values(SQL);

/** The timeline with each statement shortened to the SQL key it holds; BEGIN, COMMIT, ROLLBACK and requests as they are. */
export const steps = (run: Run): readonly string[] =>
  run.timeline.map((step) => KEYS.find((key) => step.includes(key)) ?? step);

/** The parameters of the first statement holding the key. */
export const paramsOf = (run: Run, key: string): readonly unknown[] | undefined =>
  run.client.calls.find((call) => call.sql.includes(key))?.params;

/** The requests sent while a transaction was open: none, when P15 holds. */
export function requestsInTransactions(run: Run): readonly string[] {
  let open = false;
  return run.timeline.filter((step) => {
    if (step === "BEGIN") open = true;
    if (step === "COMMIT" || step === "ROLLBACK") open = false;
    return open && /^(?:mc|s3):/.test(step);
  });
}

/** The account in the test settings' KMS key ARN, which s3Sender names as every bucket's owner. */
export const ACCOUNT = "111122223333";
