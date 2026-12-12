// The media_renders rows of the upload route tests' fake database (build 2.5b), kept apart from
// upload-routes.ts so each file stays small. Each statement the parts, complete and renders routes
// run on a render is applied as Postgres would apply it, including media_renders_one_active_idx,
// which refuses a second queued or submitted render for one asset. The claim's 15 seconds are a
// flag on the row, as the asset's stale flag is. Each render has an age instead of a created_at:
// the resend window is read from latestRender's own SQL and held to that age, so the tests follow
// the interval the code states, and the retry's daily quota (build 2.6c) reads the age too. An edit
// render (E1) keeps its kind and its stored cut list, and a complete render its length; the edit's
// own count of versions (E2a) reads the kind and the age. The resend and the retry read the newest
// render's kind and cut list too, so a trimmed take's first version keeps its clips (the TK design's T7).
import type { RenderStatus } from "@/lib/media/types";
import type { Answers, Row } from "./repository";
import type { WorldState } from "./upload-routes";

export type RenderState = {
  readonly id: string;
  readonly assetId: string;
  readonly kind: "transcode" | "edit";
  /** An edit render's cut list, as insertRender stored it; null for a transcode. */
  readonly edit: unknown;
  readonly status: RenderStatus;
  readonly jobId: string | null;
  readonly contentKeyWrapped: Buffer;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  /** Claimed in the last 15 seconds, as markRenderChecked's filter works it out. */
  readonly claimed: boolean;
  /** How long ago the render was made, in milliseconds, for latestRender's resend window and the retry's daily quota. */
  readonly ageMs: number;
  /** The output's length once complete; null before, or when GetJob gave none. */
  readonly durationMs: number | null;
};

/** A substring of each statement the routes run on media_renders, as the fake matches them. */
export const RENDER_SQL = Object.freeze({
  insert: "INSERT INTO media_renders",
  markChecked: "UPDATE media_renders SET checked_at = NOW()",
  markSubmitted: "UPDATE media_renders SET status = 'submitted'",
  move: "UPDATE media_renders SET status = $2",
  latest: "SELECT id, status, job_id, content_key_wrapped",
  lockWithAsset: "SELECT a.id FROM media_assets a JOIN media_renders r",
  counts: "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active",
  // The edit's read of the first version's length.
  sourceLength: "AND kind = 'transcode' AND status = 'complete'",
  // Try again's read of the asset's newest render, and whether the asset plays it (E2a).
  newest: "SELECT r.id, r.kind, r.status, r.edit",
  // The retry's read of the failed first version's kind and stored edit (the TK design's T7).
  retryNewest: "SELECT kind, edit FROM media_renders WHERE asset_id = $1",
});

const ACTIVE: readonly RenderStatus[] = ["queued", "submitted"];
const DAY_MS = 24 * 60 * 60 * 1000;

/** A transcode of the asset, queued, made just now and unclaimed unless the test changes it. */
export const renderState = (id: string, assetId: string, wrapped: Buffer, changes: Partial<RenderState> = {}): RenderState => ({
  id, assetId, kind: "transcode", edit: null, status: "queued", jobId: null, contentKeyWrapped: wrapped, errorCode: null, errorMessage: null,
  claimed: false, ageMs: 0, durationMs: null, ...changes,
});

// latestRender's resendable column: created_at > NOW() - INTERVAL '<n> seconds', so a render exactly
// n seconds old is no longer resendable.
function resendWindowMs(sql: string): number {
  const found = /created_at > NOW\(\) - INTERVAL '(\d+) seconds'\) AS resendable/.exec(sql);
  if (found === null) throw new Error("latestRender's SQL states no resend window");
  return Number(found[1]) * 1000;
}

// kind and edit as latestRender reads them since the recorder's trim (the TK design's T7), so a resend keeps an edit's clips.
const latestRow = (render: RenderState, windowMs: number): Row => ({
  id: render.id, status: render.status, job_id: render.jobId, content_key_wrapped: Buffer.from(render.contentKeyWrapped),
  kind: render.kind, edit: render.edit, resendable: render.status === "queued" && render.jobId === null && render.ageMs < windowMs,
});

// A wait runs until the oldest of the renders counted is 24 hours old, and is 1 when there is none,
// since GREATEST skips the null that MIN gives then.
const waitMs = (counted: readonly RenderState[]): number =>
  (counted.length === 0 ? 1 : Math.max(1, Math.ceil(DAY_MS - Math.max(...counted.map((render) => render.ageMs)))));

// A trimmed take's first version or retry: an edit render whose stored edit is marked origin "take" (the TK design's T6).
const isTakes = (render: RenderState): boolean =>
  typeof render.edit === "object" && render.edit !== null && (render.edit as { readonly origin?: unknown }).origin === "take";

// The clause by which the versions' count leaves a trimmed take's own renders out (the TK design's T8).
const TAKE_LEFT_OUT = "(edit->>'origin') IS DISTINCT FROM 'take'";

// The render counts as Postgres sends them: a COUNT is a bigint, so a string. The retry's are every
// render of the last 24 hours; the versions' are the edit renders among them (E2a), less a trimmed
// take's own only when the statement handed in says (edit->>'origin') IS DISTINCT FROM 'take' (T8).
// So a statement that lost the clause counts them, as Postgres would, and a flow test sees it (TK's
// fix, the server-tests review of 11 Dec: the count left them out whatever the statement said).
function countsRow(renders: readonly RenderState[], sql: string): Row {
  const today = renders.filter((render) => render.ageMs < DAY_MS);
  const leavesTakesOut = sql.includes(TAKE_LEFT_OUT);
  const asked = today.filter((render) => render.kind === "edit" && !(leavesTakesOut && isTakes(render)));
  return {
    active: String(renders.filter((render) => ACTIVE.includes(render.status)).length),
    today: String(today.length),
    retry_ms: waitMs(today),
    versions_today: String(asked.length),
    version_retry_ms: waitMs(asked),
  };
}

/** The statements that read renders. Insertion order stands in for created_at. */
export function renderReaders(now: () => WorldState): Answers {
  const newest = (assetId: unknown): RenderState | undefined => now().renders.filter((render) => render.assetId === assetId).at(-1);
  return [
    [RENDER_SQL.counts, ([assetId], _asked, sql) => [countsRow(now().renders.filter((render) => render.assetId === assetId), sql)]],
    [RENDER_SQL.latest, ([assetId], _asked, sql) => {
      const found = newest(assetId);
      return found ? [latestRow(found, resendWindowMs(sql))] : [];
    }],
    [RENDER_SQL.lockWithAsset, ([assetId, renderId]) =>
      (now().renders.some((render) => render.id === renderId && render.assetId === assetId) ? [{ id: assetId }] : [])],
    // The oldest complete transcode's length, insertion order standing in for created_at; no row when there is none.
    [RENDER_SQL.sourceLength, ([assetId]) => {
      const first = now().renders.find((render) => render.assetId === assetId && render.kind === "transcode" && render.status === "complete");
      return first ? [{ duration_ms: first.durationMs }] : [];
    }],
    // The asset's newest render and whether it is the asset's current one, as IS TRUE makes a null
    // current render false; no row for an asset with no render.
    [RENDER_SQL.newest, ([assetId]) => {
      const found = newest(assetId);
      if (found === undefined) return [];
      const current = now().assets.find((asset) => asset.id === assetId)?.currentRenderId ?? null;
      return [{ id: found.id, kind: found.kind, status: found.status, edit: found.edit, is_current: found.id === current }];
    }],
    // The newest render's kind and stored edit, for the retry; no row for an asset with no render.
    [RENDER_SQL.retryNewest, ([assetId]) => {
      const found = newest(assetId);
      return found === undefined ? [] : [{ kind: found.kind, edit: found.edit }];
    }],
  ];
}

type Change = (update: (state: WorldState) => Partial<WorldState>, rows?: readonly Row[]) => readonly Row[];

function insertedRender(now: () => WorldState, params: readonly unknown[]): RenderState {
  const [id, assetId, kind, edit, status, wrapped] = params;
  if (now().renders.some((render) => render.assetId === assetId && ACTIVE.includes(render.status))) {
    throw Object.assign(new Error("duplicate key value violates unique constraint \"media_renders_one_active_idx\""), { code: "23505" });
  }
  // The cut list arrives as JSON text for the JSONB column, as pg would store it.
  return renderState(String(id), String(assetId), Buffer.from(wrapped as Uint8Array), {
    kind: kind as RenderState["kind"], edit: edit === null ? null : (JSON.parse(String(edit)) as unknown), status: status as RenderStatus,
  });
}

/** The statements that write renders, each replacing the state with a changed copy. */
export function renderWriters(now: () => WorldState, change: Change): Answers {
  const update = (id: unknown, allowed: (render: RenderState) => boolean, changes: Partial<RenderState>): readonly Row[] => {
    const found = now().renders.find((render) => render.id === id && allowed(render));
    if (found === undefined) return [];
    return change((state) => ({ renders: state.renders.map((render) => (render === found ? { ...render, ...changes } : render)) }), [{ id }]);
  };
  return [
    [RENDER_SQL.insert, (params) => {
      const added = insertedRender(now, params);
      return change((state) => ({ renders: [...state.renders, added] }));
    }],
    [RENDER_SQL.markChecked, ([id]) => update(id, (render) => ACTIVE.includes(render.status) && !render.claimed, { claimed: true })],
    [RENDER_SQL.markSubmitted, ([id, jobId]) =>
      update(id, (render) => render.status === "queued" && render.jobId === null, { status: "submitted", jobId: String(jobId) })],
    [RENDER_SQL.move, ([id, to, errorCode, errorMessage, from]) => update(id, (render) => (from as readonly unknown[]).includes(render.status), {
      status: to as RenderStatus, errorCode: errorCode as string, errorMessage: errorMessage as string,
    })],
  ];
}
