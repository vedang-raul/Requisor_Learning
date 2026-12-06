import { isUuid } from "@/lib/media/keys";
import { limitTo } from "@/lib/uploads/lesson-status";
import type { FetchFn } from "@/lib/uploads/types";

// The calls the Upload tab makes on one of its uploads (plan task 3.2d1): Cancel upload's DELETE
// /api/media/uploads/<assetId>/ (uploads/[assetId]/route.ts:59-71). Like the status reader, nothing
// here throws and fetch comes in as an argument. It loads statically into the app shell through the
// controller, so it names none of 3.1's upload modules (uploads-boundary.test.ts): not the part
// uploader, its PUT or its app-call loop, src/lib/media/upload-calls.ts, whose name this file avoids.

/** What the DELETE answered: gone (200), already gone (404), live (409 "live"), signed out (401), or anything else. */
export type DiscardAnswer = "discarded" | "gone" | "live" | "signed_out" | "failed";

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The upload route's path for the asset, with the trailing slash of the app's routes (next.config.mjs
 * trailingSlash). Only a canonical UUID (keys.ts:20) becomes the path segment, so nothing needs encoding;
 * anything else is refused with a TypeError.
 */
export function uploadPath(assetId: string): string {
  if (!isUuid(assetId)) throw new TypeError("assetId must be a canonical lowercase UUID");
  return `/api/media/uploads/${assetId}/`;
}

/** A 409's own code, read from the body's own fields only, so a code on Object's prototype never counts. */
async function conflictCodeOf(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return isFields(body) && Object.hasOwn(body, "code") ? body.code : undefined;
}

/**
 * Asks the route to cancel the upload, with the status reader's options: never from a cache, with the
 * session cookie, never following a redirect, on a signal of its own under limitMs. The route is
 * owner-only and answers another person's upload as a missing one (upload-steps.ts:164-165), so a 404
 * is read as gone. Never throws: a rejected fetch, a body that doesn't read, an id uploadPath refuses
 * (never asked for), an abort and the limit all give failed.
 */
export async function requestDiscard(assetId: string, signal: AbortSignal, fetchFn: FetchFn, limitMs: number): Promise<DiscardAnswer> {
  const limit = limitTo(limitMs, signal);
  try {
    const response = await fetchFn(uploadPath(assetId), {
      method: "DELETE", cache: "no-store", credentials: "same-origin", redirect: "error", signal: limit.signal,
    });
    if (response.status === 200) return "discarded";
    if (response.status === 404) return "gone";
    if (response.status === 401) return "signed_out";
    return response.status === 409 && (await conflictCodeOf(response)) === "live" ? "live" : "failed";
  } catch {
    return "failed";
  } finally {
    limit.release();
  }
}
