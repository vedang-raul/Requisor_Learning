// The captions menu's work on the video's text tracks (P6 of the owner's approved mock of 11 Dec,
// player-controls.html, option B): which caption track shows, read from the element, and showing one
// language or none ("Off"). A track is named by its language, as the player keys its <track>
// children (hls-player.tsx), and every other track is turned off, a track hls.js made itself too.
// Captions start off, as today: the tracks carry no default, so the browser starts them disabled.
// Jest runs in node, so the text track list is a plain list of stand-ins.
import { showCaptions, showingCaptions, TRACK_EVENTS, type CaptionTrack } from "@/lib/player/bar-captions";

/** Stand-ins for the element's text tracks, in its order, each at the mode given. */
const tracks = (...entries: ReadonlyArray<readonly [language: string, mode: TextTrackMode]>): CaptionTrack[] =>
  entries.map(([language, mode]) => ({ language, mode }));
const modes = (list: readonly CaptionTrack[]): readonly TextTrackMode[] => list.map(({ mode }) => mode);

describe("which captions show", () => {
  it("reads the language of the track that shows, or none while every track is off or hidden", () => {
    expect(showingCaptions(tracks(["en", "disabled"], ["es", "showing"]))).toBe("es");
    expect(showingCaptions(tracks(["en", "disabled"], ["es", "hidden"]))).toBeNull();
    expect(showingCaptions(tracks())).toBeNull();
  });

  it("reads none for a video without a list, as a stand-in element may be", () => {
    expect([showingCaptions(null), showingCaptions(undefined)]).toEqual([null, null]);
  });

  it("listens for a change of mode and for a track coming or going", () => {
    expect([...TRACK_EVENTS]).toEqual(["change", "addtrack", "removetrack"]);
  });
});

describe("showing a language, or none", () => {
  it("shows the track in the language chosen and turns every other off", () => {
    const list = tracks(["en", "showing"], ["es", "disabled"], ["pt-BR", "hidden"]);
    showCaptions(list, "es");
    expect(modes(list)).toEqual(["disabled", "showing", "disabled"]);
  });

  it("Off turns every track off, a hidden one too, which would still load and fire its cues", () => {
    const list = tracks(["en", "showing"], ["es", "hidden"]);
    showCaptions(list, null);
    expect(modes(list)).toEqual(["disabled", "disabled"]);
  });

  it("shows only the first track in a language, so captions never show twice", () => {
    const list = tracks(["en", "disabled"], ["en", "disabled"]);
    showCaptions(list, "en");
    expect(modes(list)).toEqual(["showing", "disabled"]);
  });

  it("a language the video no longer has turns every track off", () => {
    const list = tracks(["en", "showing"]);
    showCaptions(list, "fr");
    expect(modes(list)).toEqual(["disabled"]);
  });

  it("goes on past a track that refuses its mode, and does nothing without a list", () => {
    const refusing = { language: "en", get mode(): TextTrackMode { return "disabled"; }, set mode(_mode: TextTrackMode) { throw new TypeError("refused"); } };
    const list: CaptionTrack[] = [refusing, { language: "es", mode: "disabled" }];
    expect(() => showCaptions(list, "es")).not.toThrow();
    expect(list[1].mode).toBe("showing");
    expect(() => showCaptions(null, "es")).not.toThrow();
  });
});
