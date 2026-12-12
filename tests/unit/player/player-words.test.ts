// The lesson player's words (plan task 4.2.10, decisions D7 and D11). Every word a learner reads in
// the player comes from player-words.ts. The mock they are quoted from (player.html in the Open
// Design project requisor-lecture-video-player-1201) is outside the repo, so this test holds the
// literals: changing a word means changing it here too, on purpose.
import { speedLabel } from "@/lib/player/bar-speeds";
import { SKIP_SECONDS } from "@/lib/player/playback-choices";
import { PLAYER_BAR_WORDS, PLAYER_WORDS } from "@/lib/player/player-words";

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

// The control bar's words (the owner's approved mock of 11 Dec: player-controls.html in the Open
// Design project requisor-feedback-1211, option B), as P1 to P8 list them, with the frame and the
// mock's line for each. Since B's second step they include the quality button's and its menu's
// (P1, P2, P4, P5 and P7 a), which the owner approved as proposed. There is no "Unmute": the Mute
// button reports its state with aria-pressed.
const MOCK_BAR_WORDS = {
  play: "Play", // P1, 562
  pause: "Pause", // P2, 611
  back: "Back 10 seconds", // P2, 611
  forward: "Forward 10 seconds", // P2, 611
  mute: "Mute", // P2, 611
  volume: "Volume", // P2, 611
  speed: "Speed", // P3, the menu's heading, 651
  captions: "Captions", // P2, 611, and P6, the menu's heading, 729
  captionsOff: "Off", // P6, 729
  english: "English", // P6, 729
  pictureInPicture: "Picture in picture", // P2, 611
  fullScreen: "Full screen", // P2, 611
  exitFullScreen: "Exit full screen", // P8, 794
  position: "Video position", // P2, 611
  quality: "Quality", // P4, the menu's heading, 675
  auto: "Auto", // P1, the button before the video starts, 562; P7 a, the button on a phone, 756
};

describe("PLAYER_BAR_WORDS", () => {
  // Changed on purpose: the seek bar's spoken value's words live here too, as functions, and since
  // B's second step so do the quality button's name and the sizes' patterns.
  it("quotes the mock word for word", () => {
    const { speedButton, counted, positionOf, qualityButton, autoPlaying, size, ...words } = PLAYER_BAR_WORDS;
    expect(words).toEqual(MOCK_BAR_WORDS);
    expect([speedButton, counted, positionOf, qualityButton, autoPlaying, size].map((word) => typeof word)).toEqual(Array(6).fill("function"));
  });

  // P2 and P4 show what Auto plays as "Auto (720p)", 611 and 675, P5 as "Auto (1080p)", 715; P4
  // lists the sizes as "720p" and "360p", 675, and P5 adds "1080p", 715. Each is named by its height.
  it("names each size by its height, and Auto with the size it plays", () => {
    expect([1080, 720, 360].map((height) => PLAYER_BAR_WORDS.size(height))).toEqual(["1080p", "720p", "360p"]);
    expect([PLAYER_BAR_WORDS.autoPlaying("720p"), PLAYER_BAR_WORDS.autoPlaying(PLAYER_BAR_WORDS.size(1080))]).toEqual(["Auto (720p)", "Auto (1080p)"]);
  });

  // P2 and P4 name the button "Quality: Auto (720p)", 611 and 675, P5 "Quality: Auto (1080p)", 715,
  // and P1 and P7 a "Quality: Auto", 562 and 756, each with the text the button shows. A size the
  // learner picked names it the same way, with the size the button shows.
  it("names the quality button with the text it shows", () => {
    expect(["Auto (720p)", "Auto (1080p)", "Auto", "360p"].map((text) => PLAYER_BAR_WORDS.qualityButton(text)))
      .toEqual(["Quality: Auto (720p)", "Quality: Auto (1080p)", "Quality: Auto", "Quality: 360p"]);
  });

  // P2's Words line says the seek bar's value as "3 minutes 12 seconds of 41 minutes 5 seconds", 611.
  // Its units, in the singular for exactly 1, and its joiner live here with every other word the
  // player shows, so a change of wording is one edit; bar-time.ts puts them together.
  it("counts each unit of a spoken time, in the singular for exactly 1", () => {
    expect([0, 1, 2, 12].map((count) => PLAYER_BAR_WORDS.counted("second", count))).toEqual(["0 seconds", "1 second", "2 seconds", "12 seconds"]);
    expect([1, 41].map((count) => PLAYER_BAR_WORDS.counted("minute", count))).toEqual(["1 minute", "41 minutes"]);
    expect([1, 2].map((count) => PLAYER_BAR_WORDS.counted("hour", count))).toEqual(["1 hour", "2 hours"]);
  });

  it("joins the seek bar's position to the length", () => {
    expect(PLAYER_BAR_WORDS.positionOf("3 minutes 12 seconds", "41 minutes 5 seconds")).toBe("3 minutes 12 seconds of 41 minutes 5 seconds");
  });

  // P2 names the button "Speed: 1x" and P3 "Speed: 1.5x", each with the speed the button shows.
  it("names the speed button with the speed it shows", () => {
    expect([PLAYER_BAR_WORDS.speedButton("1x"), PLAYER_BAR_WORDS.speedButton("1.5x")]).toEqual(["Speed: 1x", "Speed: 1.5x"]);
    expect([1, 1.5, 3].map((speed) => PLAYER_BAR_WORDS.speedButton(speedLabel(speed)))).toEqual(["Speed: 1x", "Speed: 1.5x", "Speed: 3x"]);
  });

  it("names the skips as far as they go", () => {
    expect([PLAYER_BAR_WORDS.back, PLAYER_BAR_WORDS.forward]).toEqual([`Back ${SKIP_SECONDS} seconds`, `Forward ${SKIP_SECONDS} seconds`]);
  });

  // Changed on purpose: the spoken time's units and joiner are checked too, and since B's second
  // step the quality words, which step 1 held out ("names neither Unmute nor the quality"), are
  // counted in and must be the five P1, P2, P4 and P5 draw, so no other quality word slips in.
  it("uses only printable ASCII, with no apostrophe, names no Unmute, and names the quality only with its own words", () => {
    const units = (["hour", "minute", "second"] as const).flatMap((unit) => [1, 2].map((count) => PLAYER_BAR_WORDS.counted(unit, count)));
    const quality = [PLAYER_BAR_WORDS.qualityButton("Auto (720p)"), PLAYER_BAR_WORDS.autoPlaying("720p"), PLAYER_BAR_WORDS.size(720)];
    const words = [
      ...wordsIn(PLAYER_BAR_WORDS), PLAYER_BAR_WORDS.speedButton("1x"), ...units, PLAYER_BAR_WORDS.positionOf("1 second", "2 hours"), ...quality,
    ];
    expect(words).toHaveLength(27);
    expect(words.flatMap(codePoints).filter((code) => code < 0x20 || code > 0x7e)).toEqual([]);
    expect(words.filter((word) => /'|unmute/i.test(word))).toEqual([]);
    expect(words.filter((word) => /quality|auto|\dp$/i.test(word))).toEqual(["Quality", "Auto", "Quality: Auto (720p)", "Auto (720p)", "720p"]);
  });
});
