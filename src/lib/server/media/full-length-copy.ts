// The full-length copy of a video (plan task 5.3a): the render whose audio automatic captions read.
// One read, no AWS call and nothing from the AWS SDK (repository-boundary.test.ts), so a caption job
// transaction can run it under its asset's lock.
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, countOrNull, uuidOf } from "./fields";

/** The copy's render and its length in milliseconds, null while unknown. */
export type FullLengthCopy = { readonly renderId: string; readonly durationMs: number | null };

// The oldest complete transcode: the copy render-edit.ts measures the original by (FIRST_LENGTH_SQL)
// and editor-media.ts plays in the editor, and the one whose audio automatic captions read, so caption
// files stay in the original's time. full-length-copy.test.ts pins the three to one rule. A take the
// recorder trimmed goes live on an edit, so it has none until the copy the lesson status read queues
// for it completes (copy-render.ts, the TK design's T10); its automatic captions wait until then.
const COPY_SQL = `SELECT id, duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete'
  ORDER BY created_at, id LIMIT 1`;

/** The asset's full-length copy, or null when it has no complete transcode. */
export async function fullLengthCopy(assetId: string, client: QueryClient = db): Promise<FullLengthCopy | null> {
  checkClient(client);
  const { rows } = await client.query(COPY_SQL, [uuidOf("assetId", assetId)]);
  if (rows.length === 0) return null;
  return Object.freeze({ renderId: uuidOf("id", rows[0].id), durationMs: countOrNull("duration_ms", rows[0].duration_ms) });
}
