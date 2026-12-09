// The lesson player's words (plan task 4.2.10, decisions D7 and D11). Every word a learner reads in
// the player comes from player-words.ts. The mock they are quoted from (player.html in the Open
// Design project requisor-lecture-video-player-1201) is outside the repo, so this test holds the
// literals: changing a word means changing it here too, on purpose.
import { PLAYER_WORDS } from "@/lib/player/player-words";

// The mock's words, with the mock's line for each.
const MOCK_WORDS = {
  loading: "Loading video\u2026", // 427
  stillLoading: "Still loading. A slow connection can take a little longer.", // 443
  errors: {
    a: { title: "This video couldn't be played.", detail: "Check your connection, then try again." }, // 506
    b: { title: "Videos aren't available right now.", detail: "Try again later." }, // 517
    c: { title: "Too many tries in a short time.", detail: "Wait a minute, then try again." }, // 528
    d: { title: "You've been signed out.", detail: "Sign in again to keep watching." }, // 539
  },
  tryAgain: "Try again", // 507
  signIn: "Sign in", // 540
  dismiss: "Dismiss", // 568
  // The approved frame's full sentence, not the P5 heading's "This video was updated." (open question 1).
  videoUpdated: "This video was updated, so it starts from the beginning.", // 568
  videoEdited: "The tutor edited this video, so some parts may have moved.", // 603
  lessonUpdated: "This lesson was updated.", // 634
};

const ELLIPSIS = 0x2026;

/** Every word in the module, the error words included. */
const wordsIn = (value: unknown): readonly string[] =>
  typeof value === "string" ? [value] : Object.values(value as Readonly<Record<string, unknown>>).flatMap(wordsIn);

const codePoints = (text: string): readonly number[] => Array.from(text, (char) => char.codePointAt(0) as number);

describe("PLAYER_WORDS", () => {
  it("quotes the mock word for word", () => {
    expect(PLAYER_WORDS).toEqual(MOCK_WORDS);
  });

  // A curly apostrophe or three dots would pass a reader's eye but not a search, and the loading
  // line must match the YouTube player's own (video-embed.tsx:242), which ends in one U+2026.
  it("uses straight apostrophes and one U+2026", () => {
    const words = wordsIn(PLAYER_WORDS);
    expect(words).toHaveLength(16);
    const outsidePrintableAscii = words.flatMap(codePoints).filter((code) => code < 0x20 || code > 0x7e);
    expect(outsidePrintableAscii).toEqual([ELLIPSIS]);
    expect(codePoints(PLAYER_WORDS.loading).at(-1)).toBe(ELLIPSIS);
    expect(words.filter((word) => word.includes("'"))).toEqual([
      PLAYER_WORDS.errors.a.title,
      PLAYER_WORDS.errors.b.title,
      PLAYER_WORDS.errors.d.title,
    ]);
    expect(words.filter((word) => word.includes("..."))).toEqual([]);
  });
});
