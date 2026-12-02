import { allowsOrigin, type HeaderReader, listsName } from "./smoke-hls";

// The smoke run's plain HTTP calls (plan task 1.13): presigned URLs fetched from Node, sent with
// the app's Origin where a browser would send one, so S3 answers with its CORS headers.

/** The app's dev origin, the first one the buckets' CORS rules name. */
export const SMOKE_ORIGIN = "http://localhost:3000";

/** fetch as the run calls it. Node's own fetch fits, and so does a test's stand-in. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Calls fetch with a deadline, so a stalled request fails its step instead of hanging the run. */
export const fetchWithin = (fetch: Fetch, url: string, init: RequestInit, ms: number): Promise<Response> =>
  fetch(url, { ...init, signal: AbortSignal.timeout(ms) });

/** Drops a reply's body unread, so its connection is freed. */
export async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** True when a reply lets the app's origin read its ETag, which the browser reports for each part. */
export const exposesEtag = (headers: HeaderReader): boolean =>
  allowsOrigin(headers, SMOKE_ORIGIN) && listsName(headers, "access-control-expose-headers", "ETag");
