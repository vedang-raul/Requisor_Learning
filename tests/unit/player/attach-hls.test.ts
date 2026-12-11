// Attaching hls.js to the lesson's video element (plan tasks 4.1 and 4.2.8). The module gets
// hls.js's class, the element and the playlist URL from its caller, so these tests hand it a
// stand-in class that writes down every call, and an object in place of the element: Jest runs in
// node, with no DOM.
import type Hls from "hls.js";
import { attachHls, type HlsLibrary } from "@/lib/player/attach-hls";
import { hlsOptions } from "@/lib/player/hls-options";
import { FAKE_VIDEO as video, PLAYLIST_SRC as SRC, destroys, fakeHls } from "./fixtures/fake-hls";

describe("attachHls", () => {
  // The settings are written out rather than read from hlsOptions(), so a change to them shows here
  // too. With autoStartLoad off, attaching loads the master playlist and nothing more (task 4.2.8).
  it("creates hls.js with the player's settings, loads the playlist, then attaches the element", () => {
    const { Hls, steps } = fakeHls();
    const attached = attachHls({ Hls, media: video, src: SRC });
    expect(attached.status).toBe("attached");
    expect(steps).toEqual([
      ["isSupported"], ["new", { enableWorker: false, autoStartLoad: false }], ["loadSource", SRC], ["attachMedia", video],
    ]);
  });

  it("destroys the player when the cleanup runs, once however often it is called", () => {
    const { Hls, steps } = fakeHls();
    const attached = attachHls({ Hls, media: video, src: SRC });
    if (attached.status !== "attached") throw new Error("expected an attached player");
    expect(destroys(steps)).toBe(0);
    attached.destroy();
    attached.destroy();
    expect(destroys(steps)).toBe(1);
    expect(steps.at(-1)).toEqual(["destroy"]);
  });

  it("says unsupported and creates nothing where hls.js can't play", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    expect(attachHls({ Hls, media: video, src: SRC })).toEqual({ status: "unsupported" });
    expect(steps).toEqual([["isSupported"]]);
  });

  it.each<unknown>(["", "   ", undefined, null])("refuses the playlist URL %p before touching hls.js", (src) => {
    const { Hls, steps } = fakeHls();
    const attach = (): unknown => attachHls({ Hls, media: video, src: src as string });
    expect(attach).toThrow(TypeError);
    expect(attach).toThrow("src must be the playlist's URL");
    expect(steps).toEqual([]);
  });

  it.each(["loadSource", "attachMedia"] as const)("destroys the player and passes the error on when %s throws", (failOn) => {
    const { Hls, steps } = fakeHls({ failOn });
    expect(() => attachHls({ Hls, media: video, src: SRC })).toThrow(`${failOn} failed`);
    expect(destroys(steps)).toBe(1);
    expect(steps.at(-1)).toEqual(["destroy"]);
  });

  it("gives each player its own settings object", () => {
    const { Hls, steps } = fakeHls();
    attachHls({ Hls, media: video, src: SRC });
    attachHls({ Hls, media: video, src: SRC });
    const settings = steps.filter(([step]) => step === "new").map(([, options]) => options);
    expect(settings).toHaveLength(2);
    expect(settings[0]).not.toBe(settings[1]);
  });

  // The wiring here adds one listener, so its place among the calls shows when wire ran.
  it("wires the player before it loads", () => {
    const { Hls, steps, emit } = fakeHls();
    const heard: unknown[] = [];
    const attached = attachHls({
      Hls,
      media: video,
      src: SRC,
      wire: (hls) => hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
        heard.push([event, data]);
      }),
    });
    expect(attached.status).toBe("attached");
    expect(steps).toEqual([["isSupported"], ["new", hlsOptions()], ["on", "hlsManifestParsed"], ["loadSource", SRC], ["attachMedia", video]]);
    // emit fires on the player the fake made last, so hearing it shows wire got the player attachHls made.
    emit("hlsManifestParsed", { levels: [] });
    expect(heard).toEqual([["hlsManifestParsed", { levels: [] }]]);
  });

  // hls.js 1.7.4's destroy() ends with removeAllListeners(), so after the cleanup the wiring hears
  // nothing more. The fake does the same, so later tests can't count on events hls.js never sends.
  it("a destroyed player sends the wiring no more events", () => {
    const { Hls, emit } = fakeHls();
    const heard: unknown[] = [];
    const attached = attachHls({ Hls, media: video, src: SRC, wire: (hls) => hls.on(Hls.Events.ERROR, (event) => heard.push(event)) });
    if (attached.status !== "attached") throw new Error("expected an attached player");
    attached.destroy();
    emit("hlsError", { fatal: true });
    expect(heard).toEqual([]);
  });

  // The controller (task 4.2.7) loads and recovers through the player wire is handed; the fake
  // writes each of those calls down, in order, among the others.
  it("hands the wiring a player whose load and recovery calls are written down", () => {
    const { Hls, steps } = fakeHls();
    attachHls({
      Hls,
      media: video,
      src: SRC,
      wire: (hls) => {
        hls.startLoad(0);
        hls.stopLoad();
        hls.recoverMediaError();
      },
    });
    expect(steps).toEqual([
      ["isSupported"], ["new", hlsOptions()], ["startLoad", 0], ["stopLoad"], ["recoverMediaError"], ["loadSource", SRC], ["attachMedia", video],
    ]);
  });

  // The quality core (after the 10 Dec demo) reads the levels and the bandwidth estimate, and sets
  // the estimate and the cap on Auto (hls-names.test.ts holds hls.js to these). hls.js fills its
  // levels before it sends MANIFEST_PARSED, with the array that event carries, and so does the
  // fake. Each setting is written down, in order, among the other calls; reading writes nothing.
  it("hands the wiring a player whose levels come with the manifest, and whose estimate and cap settings are written down", () => {
    const { Hls, steps, emit } = fakeHls({ estimate: 2_400_000 });
    const levels = [{ width: 640, height: 360 }, { width: 1280, height: 720 }];
    const seen: unknown[] = [];
    attachHls({
      Hls,
      media: video,
      src: SRC,
      wire: (hls) => {
        seen.push(hls.levels, hls.bandwidthEstimate, hls.autoLevelCapping);
        hls.on(Hls.Events.MANIFEST_PARSED, () => seen.push(hls.levels));
        hls.bandwidthEstimate = 3_100_000;
        hls.autoLevelCapping = 1;
        seen.push(hls.bandwidthEstimate, hls.autoLevelCapping);
      },
    });
    emit("hlsManifestParsed", { levels, firstLevel: 0 });
    expect(seen).toEqual([[], 2_400_000, -1, 3_100_000, 1, levels]);
    expect(seen[seen.length - 1]).toBe(levels);
    expect(steps).toEqual([
      ["isSupported"], ["new", hlsOptions()], ["on", "hlsManifestParsed"], ["bandwidthEstimate", 3_100_000], ["autoLevelCapping", 1],
      ["loadSource", SRC], ["attachMedia", video],
    ]);
  });

  // hls.js's bandwidthEstimate is NaN only without an estimator, which hls.js 1.7.4 always has while
  // it lives. The fake answers NaN unless a test gives an estimate, so a carry holds one only where
  // a test means it to.
  it("the fake answers NaN for the estimate unless a test gives one", () => {
    const { Hls } = fakeHls();
    expect(new Hls(hlsOptions()).bandwidthEstimate).toBeNaN();
  });

  // hls.js always sends MANIFEST_PARSED with its levels, so a test that sends one without them is mistaken.
  it("the fake refuses a MANIFEST_PARSED without its levels", () => {
    const { Hls, emit } = fakeHls();
    attachHls({ Hls, media: video, src: SRC });
    expect(() => emit("hlsManifestParsed", undefined)).toThrow("these tests send MANIFEST_PARSED with its levels, as hls.js does");
    expect(() => emit("hlsManifestParsed", { firstLevel: 0 })).toThrow("these tests send MANIFEST_PARSED with its levels, as hls.js does");
  });

  it("destroys the player and rethrows when wiring throws", () => {
    const { Hls, steps } = fakeHls();
    const wire = (): void => {
      throw new Error("wire failed");
    };
    expect(() => attachHls({ Hls, media: video, src: SRC, wire })).toThrow("wire failed");
    expect(steps).toEqual([["isSupported"], ["new", hlsOptions()], ["destroy"]]);
  });

  it("does not wire where hls.js is unsupported", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    const wire = jest.fn();
    expect(attachHls({ Hls, media: video, src: SRC, wire })).toEqual({ status: "unsupported" });
    expect(wire).not.toHaveBeenCalled();
    expect(steps).toEqual([["isSupported"]]);
  });

  // hls.js's own class must fit what attachHls asks for. Types only, so nothing here loads
  // hls.js. Jest transpiles without type checks, so only npx tsc --noEmit -p . checks this line:
  // it fails with TS2322 if hls.js's class stops fitting.
  it("asks only for what hls.js's own class has (checked by tsc)", () => {
    const fits: typeof Hls extends HlsLibrary ? true : never = true;
    expect(fits).toBe(true);
  });
});
