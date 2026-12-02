// Starting hls.js from the lesson player's effect (plan task 4.1). hls-player.tsx's effect is
// useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src]), held to that form by
// player-boundary.test.ts, so what it does on mount, on a new src and on unmount is tested here,
// with attach-hls.test.ts's stand-in: Jest runs in node, with no DOM.
import { startHlsPlayer } from "@/lib/player/start-hls-player";
import { FAKE_VIDEO, PLAYLIST_SRC, destroys, fakeHls } from "./fixtures/fake-hls";

describe("startHlsPlayer", () => {
  it("starts nothing and hands React no cleanup while the video element isn't there", () => {
    const { Hls, steps } = fakeHls();
    expect(startHlsPlayer(Hls, null, PLAYLIST_SRC)).toBeUndefined();
    expect(steps).toEqual([]);
  });

  it("attaches hls.js and hands React a cleanup that destroys the player, once however often it runs", () => {
    const { Hls, steps } = fakeHls();
    const cleanup = startHlsPlayer(Hls, FAKE_VIDEO, PLAYLIST_SRC);
    expect(steps).toEqual([["isSupported"], ["new", { enableWorker: false }], ["loadSource", PLAYLIST_SRC], ["attachMedia", FAKE_VIDEO]]);
    expect(cleanup).toBeInstanceOf(Function);
    expect(destroys(steps)).toBe(0);
    cleanup?.();
    cleanup?.();
    expect(destroys(steps)).toBe(1);
  });

  it("destroys the old player before a new src starts the next, as React runs the cleanup first", () => {
    const { Hls, steps } = fakeHls();
    const next = `${PLAYLIST_SRC}?session=2`;
    const first = startHlsPlayer(Hls, FAKE_VIDEO, PLAYLIST_SRC);
    first?.();
    startHlsPlayer(Hls, FAKE_VIDEO, next);
    const order = steps.filter(([step]) => step === "loadSource" || step === "destroy");
    expect(order).toEqual([["loadSource", PLAYLIST_SRC], ["destroy"], ["loadSource", next]]);
  });

  it("starts nothing and hands React no cleanup where hls.js can't play", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    expect(startHlsPlayer(Hls, FAKE_VIDEO, PLAYLIST_SRC)).toBeUndefined();
    expect(steps).toEqual([["isSupported"]]);
  });

  it("passes an attach error on, with the half-made player already destroyed", () => {
    const { Hls, steps } = fakeHls({ failOn: "attachMedia" });
    expect(() => startHlsPlayer(Hls, FAKE_VIDEO, PLAYLIST_SRC)).toThrow("attachMedia failed");
    expect(destroys(steps)).toBe(1);
  });
});
