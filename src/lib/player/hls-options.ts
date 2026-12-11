// The settings the lesson player gives hls.js (plan tasks 4.1 and 4.2.8). Only what differs from
// hls.js's defaults is set.
//
// autoStartLoad: false keeps hls.js from loading the video on its own (D1). Attaching then loads
// the master playlist and nothing past it until the controller (hls-controller.ts) calls
// startLoad: on the first play in start mode, or from the carried position once the manifest is
// parsed in carry mode (hls.js src/loader/playlist-loader.ts:386-400 and
// src/controller/base-stream-controller.ts:336-347). Left on, every page view would load about
// 30 s of video before the learner pressed play (maxBufferLength, src/config.ts:456).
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
//
// No abrEwmaDefaultEstimate either, though a renewal's new instance starts from the estimate the
// last one carried (the quality core, after the 10 Dec demo). That estimate differs per instance,
// and hls.js is made from hlsOptions() alone, the same for every instance
// (player-no-logging.test.ts), so hls-controller.ts sets it through hls.js's bandwidthEstimate,
// which writes abrEwmaDefaultEstimate, once the manifest is parsed.

/** The hls.js settings the lesson player starts with, both typed false so neither turns back on unseen. */
export type HlsPlayerOptions = { readonly enableWorker: false; readonly autoStartLoad: false };

/** A fresh copy for each player, since hls.js may write into the settings object it is given. */
export function hlsOptions(): HlsPlayerOptions {
  return { enableWorker: false, autoStartLoad: false };
}
