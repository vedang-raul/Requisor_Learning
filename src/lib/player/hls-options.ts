// The settings the lesson player gives hls.js (plan task 4.1). Only what differs from hls.js's
// defaults is set.
//
// enableWorker: false keeps transmuxing on the main thread, whichever hls.js build is loaded. The
// ESM build that `import Hls from "hls.js"` resolves to (dist/hls.mjs) inlines no worker, so with
// workerPath unset it would transmux on the main thread anyway. The UMD build (dist/hls.js, what
// require or a deep import such as hls.js/dist/hls.js gets) builds its worker from a blob: URL,
// which the page's worker-src 'self' (src/middleware.ts) refuses. To move transmuxing off the main
// thread later, turn enableWorker back on and set workerPath to a same-origin copy of this pinned
// version's dist/hls.worker.js. Never add blob: to worker-src.
//
// No xhrSetup, fetchSetup or custom loader. hls.js's own requests send cookies to this origin
// only: the key's URL is a relative, same-origin path, so the session cookie goes with it, which
// the key route needs, and the segments' presigned S3 URLs are on another origin, so they go
// without credentials.

/** The hls.js settings the lesson player starts with. */
export type HlsPlayerOptions = { readonly enableWorker: false };

/** A fresh copy for each player, since hls.js may write into the settings object it is given. */
export function hlsOptions(): HlsPlayerOptions {
  return { enableWorker: false };
}
