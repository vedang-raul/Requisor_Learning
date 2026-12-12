// The control bar's quality button and menu, as pure rules (the owner's approved mock of 11 Dec,
// player-controls.html, option B's step 2: P1, P2, P4, P5 and P7, with Q2 and Q5). The button shows
// what Auto plays now, "Auto (720p)", or the size the learner picked, "720p", and is named
// "Quality: " and what it shows; before Auto plays anything (P1), and on the compact bar, which has
// room for no more (P7 a's look: a phone held upright, or any player too narrow for the wide row),
// it reads just "Auto", as since board row FBQ-MID it does on M1's middle bar (Q3). Its menu, under
// the heading "Quality", lists Auto, then the sizes the screen is offered, highest first, by height,
// the one in use checked; the menu has room for what Auto plays, so it says "Auto (1080p)" on a
// phone too. A video with fewer than two sizes has no button, and nor has one Safari's own player
// plays (P7 b), whose controller offers no sizes (quality-port.ts). Every label comes from
// PLAYER_BAR_WORDS. The sizes come in as plain heights, from the port, never as hls.js's levels.
// Nothing here touches the element, the page, hls.js or React. It runs in the browser, Safari 15
// included: no .at or findLast.
import { PLAYER_BAR_WORDS } from "./player-words";
import { isHeight, type QualityChoice } from "./quality-port";

/** What the button and the menu are drawn from: the port's reading, and whether the button's words are short. */
export type QualityMenuInput = {
  /** The sizes the screen is offered, by height, in any order. */
  readonly heights: readonly number[];
  readonly choice: QualityChoice;
  /** The height hls.js plays now, or null before it plays anything. */
  readonly playing: number | null;
  /**
   * Whether the button reads short: on P7 a's phone bar and, since board row FBQ-MID, on M1's middle
   * bar (Q3), the looks the container reads from the player's width (bar-width.ts); not on the wide bar.
   */
  readonly compact: boolean;
};

/** One item in the menu: its key, what picking it chooses, what it reads, and whether it is the choice in use. */
export type QualityItem = { readonly key: string; readonly choice: QualityChoice; readonly label: string; readonly checked: boolean };

/** The quality button and its menu: what the button shows, its name, which a screen reader says, and the menu's items in order. */
export type QualityFacts = { readonly text: string; readonly name: string; readonly items: readonly QualityItem[] };

const AUTO_KEY = "auto";

/** Auto as the menu lists it: with the size it plays now, while it is the choice and plays one. */
const autoLabel = (choice: QualityChoice, playing: number | null): string =>
  (choice === "auto" && playing !== null ? PLAYER_BAR_WORDS.autoPlaying(PLAYER_BAR_WORDS.size(playing)) : PLAYER_BAR_WORDS.auto);

/** The button's text: the size picked, or Auto as the menu lists it, but just "Auto" where its words are short (the middle and phone bars). */
function buttonText(choice: QualityChoice, playing: number | null, compact: boolean): string {
  if (choice !== "auto") return PLAYER_BAR_WORDS.size(choice);
  return compact ? PLAYER_BAR_WORDS.auto : autoLabel(choice, playing);
}

/**
 * The sizes the menu lists, highest first, each once: those offered, and the size picked, which
 * stays until Auto is picked again, even once the screen no longer offers it (after the window
 * moved to a smaller screen), so it shows checked in its place.
 */
function menuSizes(heights: readonly number[], choice: QualityChoice): readonly number[] {
  const sizes = heights.filter(isHeight);
  const listed = choice === "auto" ? sizes : [...sizes, choice];
  return Array.from(new Set(listed)).sort((a, b) => b - a);
}

/**
 * What the quality button and its menu show, or null for no button: with Auto chosen, where fewer
 * than two sizes are offered, since one size is no choice. A size picked always keeps the button,
 * so the learner can pick Auto again. A choice that isn't a height counts as Auto, and a playing
 * height that isn't one as nothing playing yet.
 */
export function qualityFacts({ heights, choice: given, playing: heard, compact }: QualityMenuInput): QualityFacts | null {
  const choice: QualityChoice = isHeight(given) ? given : "auto";
  const playing = isHeight(heard) ? heard : null;
  const sizes = menuSizes(heights, choice);
  if (choice === "auto" && sizes.length < 2) return null;
  const item = (key: string, value: QualityChoice, label: string): QualityItem =>
    Object.freeze({ key, choice: value, label, checked: value === choice });
  const items = [item(AUTO_KEY, "auto", autoLabel(choice, playing)), ...sizes.map((height) => item(String(height), height, PLAYER_BAR_WORDS.size(height)))];
  const text = buttonText(choice, playing, compact);
  return Object.freeze({ text, name: PLAYER_BAR_WORDS.qualityButton(text), items: Object.freeze(items) });
}
