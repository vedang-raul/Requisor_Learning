// The player's keys (Q4 of the owner's approved mock, player-controls.html, option B, 11 Dec), as a
// pure decision: which action a keydown asks for, and whether to call preventDefault.
//  - Space or K: play and pause
//  - J or ArrowLeft: back 10 s; L or ArrowRight: forward 10 s
//  - > or <, Shift with . or , on a US keyboard: faster or slower
//  - M: mute; C: captions on or off (toggledCaptions); F: full screen
// The bar listens on the player's own frame, so the keys work only while the player has focus
// (WCAG 2.1.4), and a key with Ctrl, Alt or Meta held is never taken, so the app's / and Ctrl K
// search (topbar.tsx) and the assistant's Alt+Shift keys (ai-assistant.tsx) stay free. Keys typed
// into a text field or a menu are left to it, and so are a slider's arrows, which move it, and a
// button's Space, which presses it, so no key acts twice. So is a key something inside the player
// has already handled. A button keeps Space only while the keyboard's focus is on it: Chrome, Edge
// and Firefox on Windows leave the focus on a button the mouse pressed, and Space there plays and
// pauses rather than pressing it again. Whose focus it is, the caller says, as the bar noted it when
// the focus came (keyboardFocus, at onBarFocus): asked at the key, Chrome's :focus-visible would
// match the button the mouse clicked as soon as any key is pressed (Selectors 4's heuristics), and
// hand Space back to it from the next press on. Letters count in either case, so Shift and Caps
// Lock change nothing; they are read as typed, so a keyboard typing no Latin letters has only Space,
// the arrows, > and <. Holding a key repeats a step, never a toggle: a toggle's repeats are dropped
// but still prevented, so holding Space never scrolls the page. Safari 15 is a target
// (package.json's browserslist), so no Object.hasOwn or .at.
import type { SpeedStep } from "./bar-speeds";

/** What a key asks the player to do. faster and slower are steppedSpeed's steps (bar-speeds.ts). */
export type BarAction = "playPause" | "back" | "forward" | SpeedStep | "mute" | "captions" | "fullScreen";

/** The action a keydown asks for, or none, and whether to call its preventDefault. */
export type BarKeyDecision = { readonly action: BarAction | null; readonly preventDefault: boolean };

/** The parts of a keydown the decision reads. A KeyboardEvent fits it, and React's too. */
export type BarKeyPress = {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  /** The element the key was typed into: the event's target. */
  readonly target?: unknown;
};

const LEAVE: BarKeyDecision = Object.freeze({ action: null, preventDefault: false });
const HELD: BarKeyDecision = Object.freeze({ action: null, preventDefault: true });

// Each key by the name the browser gives it, a letter in lower case.
const KEY_ACTIONS: ReadonlyMap<string, BarAction> = new Map<string, BarAction>([
  [" ", "playPause"], ["k", "playPause"],
  ["j", "back"], ["ArrowLeft", "back"],
  ["l", "forward"], ["ArrowRight", "forward"],
  [">", "faster"], ["<", "slower"],
  ["m", "mute"], ["c", "captions"], ["f", "fullScreen"],
]);

/** The actions a held key repeats: the steps. */
const REPEATED: ReadonlySet<BarAction> = new Set<BarAction>(["back", "forward", "faster", "slower"]);

/**
 * What a key's target keeps for itself: every key, typed into a text field or a menu; a slider's
 * arrows; a button's Space; or nothing.
 */
type TargetKind = "text" | "menu" | "slider" | "button" | "other";

// Roles that take typed text, and the inputs pressed with Space as a button is; every other input
// takes typed text, as an input of an unknown type does.
const TEXT_ROLES: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const PRESSED_INPUTS: ReadonlySet<string> = new Set(["button", "checkbox", "color", "file", "image", "reset", "submit"]);
const BUTTON_ROLES: ReadonlySet<string> = new Set(["button", "checkbox", "switch"]);
// A menu's items and the containers whose items take arrows, letters and Space themselves. The
// selector finds the target's own container, or one around it.
const MENU_ROLES: ReadonlySet<string> = new Set([
  "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "listbox", "option", "radiogroup", "radio",
]);
const MENU_SELECTOR = '[role="menu"], [role="menubar"], [role="listbox"], [role="radiogroup"]';
const SLIDER_KEYS: ReadonlySet<string> = new Set(["ArrowLeft", "ArrowRight"]);

/** The parts of an element the decision reads. An HTMLElement fits it. */
type KeyTarget = {
  readonly tagName: string;
  readonly isContentEditable?: unknown;
  getAttribute(name: string): string | null;
  closest(selectors: string): unknown;
};

function isKeyTarget(target: unknown): target is KeyTarget {
  if (typeof target !== "object" || target === null) return false;
  const { tagName, getAttribute, closest } = target as Partial<KeyTarget>;
  return typeof tagName === "string" && typeof getAttribute === "function" && typeof closest === "function";
}

/** An attribute's first word, in lower case, as browsers read a role: "" without one. */
const firstWord = (value: string | null): string => (value ?? "").trim().split(/\s+/)[0].toLowerCase();

/** What the target is, for the keys it keeps. Anything but an element, as the document, keeps none. */
function targetKind(target: unknown): TargetKind {
  if (!isKeyTarget(target)) return "other";
  const tag = target.tagName.toLowerCase();
  const role = firstWord(target.getAttribute("role"));
  const type = tag === "input" ? firstWord(target.getAttribute("type")) : "";
  if (target.isContentEditable === true || tag === "textarea" || tag === "select" || TEXT_ROLES.has(role)) return "text";
  if (MENU_ROLES.has(role) || type === "radio" || target.closest(MENU_SELECTOR)) return "menu";
  if (role === "slider" || type === "range") return "slider";
  if (tag === "input") return PRESSED_INPUTS.has(type) ? "button" : "text";
  return tag === "button" || BUTTON_ROLES.has(role) ? "button" : "other";
}

/**
 * Whether focus that came to the element came from the keyboard or a screen reader, as
 * :focus-visible says as the focus comes: Chrome, Edge and Firefox on Windows leave the focus on a
 * button the mouse pressed, without it. A browser that doesn't know the selector, Safari before
 * 15.4, throws: there every focus counts, and so does one on anything that can't say. The bar's
 * handlers ask it as the focus comes into the bar (onBarFocus) and note the answer: only this focus
 * keeps the bar shown in full screen, since counting a click's would keep the bar over the picture
 * for good after a click on Full screen, and only on it does a button keep Space (barKeyDecision).
 */
export function keyboardFocus(target: unknown): boolean {
  const matches = (target as { readonly matches?: unknown } | null | undefined)?.matches;
  if (typeof matches !== "function") return true;
  try {
    return matches.call(target, ":focus-visible") === true;
  } catch {
    return true;
  }
}

/** Whether the target keeps the key for itself. A button keeps Space only while the keyboard's focus is on it. */
function keptByTarget(key: string, kind: TargetKind, keyboardFocused: boolean): boolean {
  if (kind === "text" || kind === "menu") return true;
  if (kind === "slider") return SLIDER_KEYS.has(key);
  return kind === "button" && key === " " && keyboardFocused;
}

/**
 * What the player does with a keydown on its frame: the action, with preventDefault, so Space and
 * the arrows never scroll the page; or nothing, with the key left to the page, its target or the
 * browser. A keydown that names no key, as Chrome sends when an autofill entry is picked, is left.
 * keyboardFocused says whether the focus on the target came from the keyboard or a screen reader,
 * as noted when it came (the bar's keyboardInBar): a focused button keeps its Space only then.
 */
export function barKeyDecision(press: BarKeyPress, keyboardFocused: boolean): BarKeyDecision {
  if (typeof press.key !== "string" || press.defaultPrevented === true) return LEAVE;
  if (press.ctrlKey || press.altKey || press.metaKey) return LEAVE;
  const action = KEY_ACTIONS.get(press.key.length === 1 ? press.key.toLowerCase() : press.key);
  if (action === undefined || keptByTarget(press.key, targetKind(press.target), keyboardFocused)) return LEAVE;
  if (press.repeat === true && !REPEATED.has(action)) return HELD;
  return { action, preventDefault: true };
}

/**
 * The captions C turns on or off: off while a track shows; otherwise the track the learner chose
 * last, while the video still has it, else its first, or none when it has none. A track is named by
 * its language, as the player keys its tracks (hls-player.tsx), and null is off.
 */
export function toggledCaptions(showing: string | null, lastChosen: string | null, languages: readonly string[]): string | null {
  if (showing !== null) return null;
  if (lastChosen !== null && languages.includes(lastChosen)) return lastChosen;
  return languages.length > 0 ? languages[0] : null;
}
