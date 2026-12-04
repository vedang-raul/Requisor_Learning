// The settings the lesson player gives hls.js (plan tasks 4.1 and 4.2.8). Only what differs from
// hls.js's defaults is set, so requests keep hls.js's own credential handling.
import { hlsOptions, type HlsPlayerOptions } from "@/lib/player/hls-options";

// The hls.js settings that change how requests are made. Each is a function or a class.
const REQUEST_HOOKS = ["xhrSetup", "fetchSetup", "loader", "pLoader", "fLoader"] as const;

describe("hlsOptions", () => {
  it("keeps transmuxing on the main thread, so no hls.js build can start a blob: worker the page's policy refuses", () => {
    expect(hlsOptions().enableWorker).toBe(false);
  });

  // With autoStartLoad on, hls.js loads about 30 s of video on every page view (D1). Off, nothing
  // past the master playlist loads until the controller calls startLoad on the first play.
  it("turns autoStartLoad off and keeps enableWorker off", () => {
    expect(hlsOptions()).toStrictEqual({ enableWorker: false, autoStartLoad: false });
  });

  it.each(REQUEST_HOOKS)("leaves requests as hls.js makes them: no %s", (hook) => {
    expect(Object.keys(hlsOptions())).not.toContain(hook);
  });

  it("holds no functions, so nothing in it can hook a request", () => {
    expect(Object.values(hlsOptions()).filter((value) => typeof value === "function")).toEqual([]);
  });

  it("sets nothing else, so each new setting comes with a reviewed test", () => {
    expect(Object.keys(hlsOptions()).sort()).toEqual(["autoStartLoad", "enableWorker"]);
  });

  it("hands each player its own copy, since hls.js may write into the settings it is given", () => {
    const first = hlsOptions();
    const second = hlsOptions();
    expect(second).not.toBe(first);
    expect(second).toStrictEqual(first);
  });

  // Types only: Jest transpiles without type checks, so only npx tsc --noEmit -p . checks these
  // lines. They fail if either setting's type widens to boolean, which would let a caller turn
  // the worker or the automatic loading back on without a reviewed change here.
  it("types both settings as false, not boolean (checked by tsc)", () => {
    const workerOff: boolean extends HlsPlayerOptions["enableWorker"] ? never : true = true;
    const autoStartOff: boolean extends HlsPlayerOptions["autoStartLoad"] ? never : true = true;
    expect([workerOff, autoStartOff]).toEqual([true, true]);
  });
});
