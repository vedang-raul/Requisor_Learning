// The full-length copy's job (the TK design's T10): a take the recorder trimmed goes live on an edit render, so the
// lesson status read asks for its copy, a transcode of the whole take that the editor plays and automatic captions
// hear. This makes the copy's render id and a content key wrapped for that id alone (decision 18), queues the copy in
// one transaction (copy-render.ts), and only once that has committed (P15) sends the render's CreateJob, with copy:
// true and no kept spans, so lecture-v1 writes the 360p rung and the M4A alone, at the cap clip (T5). A refused copy
// sends nothing. go-live.ts later stores the copy without moving the asset (T9).
import { randomUUID } from "node:crypto";
import { newContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { db } from "@/lib/server/db";
import { queueCopy, type CopyRefusal } from "./copy-render";
import { startRenderJob, type RenderJobOutcome, type RenderJobPool } from "./render-jobs";
import type { MediaSettings } from "./settings";

/** The copy queued and its job's outcome, as startRenderJob gives it; or why no copy was queued. */
export type CopyStart =
  | { readonly ok: true; readonly outcome: RenderJobOutcome }
  | { readonly ok: false; readonly refused: CopyRefusal };

function checkSettings(settings: unknown): asserts settings is MediaSettings {
  const fields = settings as { readonly media?: unknown; readonly wrapSecrets?: unknown } | null;
  const fits = typeof fields === "object" && fields !== null && typeof fields.media === "object" && fields.media !== null
    && Array.isArray(fields.wrapSecrets);
  if (!fits) throw new TypeError("settings must be the media settings, with media and wrapSecrets");
}

/**
 * Queues the asset's full-length copy and starts its job. Throws on bad settings or a bad asset id before any
 * statement, and passes on any fault in the transaction or the job's start, for the caller to log.
 */
export async function startCopy(settings: MediaSettings, assetId: string, pool: RenderJobPool = db): Promise<CopyStart> {
  checkSettings(settings);
  const renderId = randomUUID();
  const contentKey = newContentKey();
  const queued = await queueCopy(assetId, { renderId, contentKeyWrapped: wrapContentKey(contentKey, settings.wrapSecrets, renderId) }, pool);
  if (!queued.ok) return queued;
  const job = { assetId, renderId, sourceKey: queued.sourceKey, contentKey, copy: true } as const;
  return { ok: true, outcome: await startRenderJob(settings.media, job, "lesson_status", pool) };
}
