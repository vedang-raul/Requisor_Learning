// The captions menu's work on the video's text tracks (P6 of the owner's approved mock of 11 Dec,
// player-controls.html, option B): which caption track shows, read from the element, so the menu
// ticks what the learner sees even when the browser turned a track on by itself, and showing one
// language or none ("Off"). A track is named by its language, as the player keys its <track>
// children (hls-player.tsx), so the choice stays through every renewal, which keeps the element.
// Every other track is turned off, one hls.js made itself too, so captions never show twice; off is
// "disabled", since a "hidden" track still loads and fires its cues. Captions start off, as today:
// the tracks carry no default. It runs in the browser, Safari 15 included: no .at or findLast.

/** A text track as the menu reads and sets it. A TextTrack fits it. */
export type CaptionTrack = { readonly language: string; mode: TextTrackMode };

/** The element's text tracks, as TextTrackList gives them: a length and an index. */
export type CaptionTracks = { readonly length: number; readonly [index: number]: CaptionTrack };

/** The text track list's events that can change which track shows: a mode set, and a track that comes or goes. */
export const TRACK_EVENTS = Object.freeze(["change", "addtrack", "removetrack"] as const);

const listOf = (tracks: CaptionTracks): readonly CaptionTrack[] => Array.from({ length: tracks.length }, (_, index) => tracks[index]);

/** The language of the track that shows, or null: captions off. A video without a list shows none. */
export function showingCaptions(tracks: CaptionTracks | null | undefined): string | null {
  if (tracks === null || tracks === undefined) return null;
  const showing = listOf(tracks).find(({ mode }) => mode === "showing");
  return showing === undefined ? null : showing.language;
}

/** Sets a track's mode; a track that refuses it is left as it is. */
function setMode(track: CaptionTrack, mode: TextTrackMode): void {
  try {
    track.mode = mode;
  } catch {
    // Refused: the next change event reads what the track says.
  }
}

/**
 * Shows the first track in the language given and turns every other off, or turns them all off for
 * null (Off). A language the video no longer has turns them all off too. Never throws.
 */
export function showCaptions(tracks: CaptionTracks | null | undefined, language: string | null): void {
  if (tracks === null || tracks === undefined) return;
  const list = listOf(tracks);
  const chosen = language === null ? -1 : list.findIndex((track) => track.language === language);
  list.forEach((track, index) => setMode(track, index === chosen ? "showing" : "disabled"));
}
