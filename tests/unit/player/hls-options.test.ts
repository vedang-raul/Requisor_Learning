// The settings the lesson player gives hls.js (plan task 4.1). Only what differs from hls.js's
// defaults is set, so requests keep hls.js's own credential handling.
import { hlsOptions } from "@/lib/player/hls-options";

// The hls.js settings that change how requests are made. Each is a function or a class.
const REQUEST_HOOKS = ["xhrSetup", "fetchSetup", "loader", "pLoader", "fLoader"] as const;

describe("hlsOptions", () => {
  it("keeps transmuxing on the main thread, so no hls.js build can start a blob: worker the page's policy refuses", () => {
    expect(hlsOptions().enableWorker).toBe(false);
  });

  it.each(REQUEST_HOOKS)("leaves requests as hls.js makes them: no %s", (hook) => {
    expect(Object.keys(hlsOptions())).not.toContain(hook);
  });

  it("holds no functions, so nothing in it can hook a request", () => {
    expect(Object.values(hlsOptions()).filter((value) => typeof value === "function")).toEqual([]);
  });

  it("sets nothing else, so each new setting comes with a reviewed test", () => {
    expect(hlsOptions()).toStrictEqual({ enableWorker: false });
  });

  it("hands each player its own copy, since hls.js may write into the settings it is given", () => {
    const first = hlsOptions();
    const second = hlsOptions();
    expect(second).not.toBe(first);
    expect(second).toStrictEqual(first);
  });
});
