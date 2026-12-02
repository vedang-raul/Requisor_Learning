// Attaching hls.js to the lesson's video element (plan task 4.1). The module gets hls.js's class,
// the element and the playlist URL from its caller, so these tests hand it a stand-in class that
// writes down every call, and an object in place of the element: Jest runs in node, with no DOM.
import type Hls from "hls.js";
import { attachHls, type HlsLibrary } from "@/lib/player/attach-hls";
import { FAKE_VIDEO as video, PLAYLIST_SRC as SRC, destroys, fakeHls } from "./fixtures/fake-hls";

describe("attachHls", () => {
  it("creates hls.js with the player's settings, loads the playlist, then attaches the element", () => {
    const { Hls, steps } = fakeHls();
    const attached = attachHls({ Hls, media: video, src: SRC });
    expect(attached.status).toBe("attached");
    expect(steps).toEqual([["isSupported"], ["new", { enableWorker: false }], ["loadSource", SRC], ["attachMedia", video]]);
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

  // hls.js's own class must fit what attachHls asks for. Types only, so nothing here loads
  // hls.js. Jest transpiles without type checks, so only npx tsc --noEmit -p . checks this line:
  // it fails with TS2322 if hls.js's class stops fitting.
  it("asks only for what hls.js's own class has (checked by tsc)", () => {
    const fits: typeof Hls extends HlsLibrary ? true : never = true;
    expect(fits).toBe(true);
  });
});
