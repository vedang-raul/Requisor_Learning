// The player's keys (Q4 of the owner's approved mock of 11 Dec, player-controls.html, option B),
// as a pure decision: which action a keydown asks for, and whether to call preventDefault. The bar
// listens on the player's own frame, so the keys work only while the player has focus. A key with
// Ctrl, Alt or Meta held is never taken, so the app's / and Ctrl K search and the assistant's
// Alt+Shift keys stay free, and keys typed into a menu or an input are left to it. Jest runs in
// node, with no DOM, so stand-ins play the elements a key is typed into.
import { barKeyDecision, keyboardFocus, toggledCaptions, type BarAction, type BarKeyPress } from "@/lib/player/bar-keys";

type ElementSpec = {
  readonly tag: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly editable?: boolean;
  /** The roles of the elements around it, nearest first, which closest searches after its own. */
  readonly around?: readonly string[];
  /**
   * Whether the focus on it is the keyboard's, as its matches(":focus-visible") answers; "unknown"
   * throws, as Safari before 15.4 does for a selector it doesn't know. Left out, it has no matches.
   */
  readonly focusVisible?: boolean | "unknown";
};

/** An element's matches, for :focus-visible alone, answering as the spec says. */
function matchesFor(focusVisible: boolean | "unknown") {
  return (selectors: string): boolean => {
    if (focusVisible === "unknown") throw new SyntaxError(`'${selectors}' is not a valid selector`);
    return selectors === ":focus-visible" && focusVisible;
  };
}

/**
 * A stand-in element, with the parts of one the decision may read. Its closest answers as an
 * element's does for a list of [role="..."] selectors: an element when its own role or one around
 * it is among them, else null.
 */
function element({ tag, attributes = {}, editable = false, around = [], focusVisible }: ElementSpec) {
  const roles = [attributes.role, ...around];
  return {
    tagName: tag.toUpperCase(),
    isContentEditable: editable,
    getAttribute: (name: string): string | null => (Object.hasOwn(attributes, name) ? attributes[name] : null),
    closest: (selectors: string): object | null => {
      const wanted = Array.from(selectors.matchAll(/\[role="([^"]+)"\]/g), ([, role]) => role);
      return roles.some((role) => role !== undefined && wanted.includes(role)) ? {} : null;
    },
    ...(focusVisible === undefined ? {} : { matches: matchesFor(focusVisible) }),
  };
}

type PressSettings = {
  readonly target?: unknown;
  readonly shift?: boolean;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  /** Whether the bar noted the focus on the target as the keyboard's when it came: no, unless told. */
  readonly keyboard?: boolean;
};

const FRAME = element({ tag: "div", attributes: { tabindex: "-1" } });

/** A keydown as the browser sends it, typed on the player's frame unless told otherwise. */
function press(key: string, settings: PressSettings = {}): BarKeyPress & { readonly shiftKey: boolean } {
  const { target = FRAME, shift = false, ctrl = false, alt = false, meta = false, repeat = false, defaultPrevented = false } = settings;
  return { key, target, shiftKey: shift, ctrlKey: ctrl, altKey: alt, metaKey: meta, repeat, defaultPrevented };
}

/** The decision for a keydown as press builds it, with the bar's note of whose focus it is. */
const decide = (key: string, settings: PressSettings = {}) => barKeyDecision(press(key, settings), settings.keyboard ?? false);

const taken = (action: BarAction) => ({ action, preventDefault: true });
const LEFT = { action: null, preventDefault: false };
const HELD = { action: null, preventDefault: true };

// Each key the player takes, as the browser names it, and what it asks for (Q4).
const KEYS: ReadonlyArray<readonly [key: string, action: BarAction]> = [
  [" ", "playPause"], ["k", "playPause"],
  ["j", "back"], ["ArrowLeft", "back"],
  ["l", "forward"], ["ArrowRight", "forward"],
  [">", "faster"], ["<", "slower"],
  ["m", "mute"], ["c", "captions"], ["f", "fullScreen"],
];
const MAPPED = KEYS.map(([key]) => key);
const decisions = (keys: readonly string[], settings: PressSettings = {}) => keys.map((key) => decide(key, settings));

describe("barKeyDecision", () => {
  it.each(KEYS)("takes %p for %p, and prevents the browser's own use", (key, action) => {
    expect(decide(key)).toEqual(taken(action));
  });

  // Caps Lock types capitals with no Shift held.
  it("takes the letters in either case, with Shift or without", () => {
    const letters = KEYS.filter(([key]) => /^[a-z]$/.test(key));
    const expected = letters.map(([, action]) => taken(action));
    expect(letters.map(([key]) => decide(key.toUpperCase()))).toEqual(expected);
    expect(letters.map(([key]) => decide(key.toUpperCase(), { shift: true }))).toEqual(expected);
  });

  // On a US keyboard > and < are Shift with . and ,; on others they may need no Shift.
  it("takes > and < with Shift held, and where they need none", () => {
    expect([decide(">", { shift: true }), decide("<", { shift: true })]).toEqual([taken("faster"), taken("slower")]);
    expect([decide(">"), decide("<")]).toEqual([taken("faster"), taken("slower")]);
  });

  it("takes Space and the arrows with Shift held too", () => {
    expect(decisions([" ", "ArrowLeft", "ArrowRight"], { shift: true })).toEqual([taken("playPause"), taken("back"), taken("forward")]);
  });

  it.each(["ctrl", "alt", "meta"] as const)("never takes a key with %s held", (modifier) => {
    expect(decisions(MAPPED, { [modifier]: true })).toEqual(MAPPED.map(() => LEFT));
  });

  // Ctrl K and Cmd K open the app's search, and the assistant's keys are Alt+Shift+A, V, H, S and R.
  it("leaves the app's own keys alone", () => {
    expect([
      decide("k", { ctrl: true }),
      decide("k", { meta: true }),
      decide("/"),
      ...["A", "V", "H", "S", "R"].map((key) => decide(key, { alt: true, shift: true })),
      decide("f", { ctrl: true }),
      decide("<", { ctrl: true, alt: true }),
    ]).toEqual(Array(10).fill(LEFT));
  });

  it("leaves every other key", () => {
    const others = ["a", "z", "Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "0", "5", ".", ",", "?", "Shift", "Control", "Unidentified", "Dead", "", "Spacebar", "kk"];
    expect(decisions(others)).toEqual(others.map(() => LEFT));
  });

  // Chrome sends a keydown with no key when the learner picks an autofill entry.
  it("leaves a keydown that names no key, and never throws", () => {
    const nameless = { target: FRAME, ctrlKey: false, altKey: false, metaKey: false } as unknown as BarKeyPress;
    expect([barKeyDecision(nameless, false), barKeyDecision(nameless, true)]).toEqual([LEFT, LEFT]);
  });

  it("leaves a key something inside the player has already handled", () => {
    expect(decisions(MAPPED, { defaultPrevented: true })).toEqual(MAPPED.map(() => LEFT));
  });

  // Holding J skips on, but holding Space or F would flicker; their repeats still never scroll the page.
  it("repeats a held step, and drops a held toggle's repeats while still preventing them", () => {
    expect(decisions([" ", "k", "m", "c", "f"], { repeat: true })).toEqual(Array(5).fill(HELD));
    expect(decisions(["j", "ArrowLeft", "l", "ArrowRight", ">", "<"], { repeat: true }))
      .toEqual([taken("back"), taken("back"), taken("forward"), taken("forward"), taken("faster"), taken("slower")]);
  });

  describe("where the key is typed", () => {
    const TEXT_FIELDS = [
      element({ tag: "input" }),
      ...["text", "search", "email", "number", "password", "url", "Text"].map((type) => element({ tag: "input", attributes: { type } })),
      element({ tag: "textarea" }),
      element({ tag: "select" }),
      element({ tag: "div", editable: true }),
      ...["textbox", "searchbox", "combobox", "spinbutton"].map((role) => element({ tag: "div", attributes: { role } })),
    ];

    it.each(TEXT_FIELDS.map((target, index) => [index, target] as const))("leaves every key typed into text field %p", (_index, target) => {
      expect(decisions(MAPPED, { target })).toEqual(MAPPED.map(() => LEFT));
    });

    const MENUS = [
      element({ tag: "div", attributes: { role: "menu" } }),
      element({ tag: "div", attributes: { role: "menuitemradio" }, around: ["menu"] }),
      element({ tag: "button", attributes: { role: "menuitemradio" } }),
      element({ tag: "button", around: ["group", "menu"] }),
      element({ tag: "li", attributes: { role: "option" }, around: ["listbox"] }),
      element({ tag: "div", attributes: { role: "radio" }, around: ["radiogroup"] }),
      element({ tag: "button", around: ["menubar"] }),
      element({ tag: "input", attributes: { type: "radio" } }),
      element({ tag: "div", attributes: { role: " MenuItemCheckbox extra" } }),
    ];

    // A menu takes arrows, letters, Space and Escape itself (P3: Escape closes it).
    it.each(MENUS.map((target, index) => [index, target] as const))("leaves every key typed into menu %p", (_index, target) => {
      expect(decisions(MAPPED, { target })).toEqual(MAPPED.map(() => LEFT));
    });

    // The seek bar and the volume slider move with their arrows (P2); the player's other keys still work there.
    it.each([
      ["the seek bar", element({ tag: "div", attributes: { role: "slider", tabindex: "0", "aria-label": "Video position" } })],
      ["a range input", element({ tag: "input", attributes: { type: "range" } })],
    ])("leaves %s its arrows, and takes the player's other keys there", (_name, target) => {
      expect(decisions(["ArrowLeft", "ArrowRight"], { target })).toEqual([LEFT, LEFT]);
      expect(decisions([" ", "k", "j", "l", "m", "f", ">"], { target }))
        .toEqual([taken("playPause"), taken("playPause"), taken("back"), taken("forward"), taken("mute"), taken("fullScreen"), taken("faster")]);
    });

    /** Every kind of button, with the focus on it as the keyboard put it there, or the mouse, or as a browser can't say. */
    const buttons = (focusVisible?: boolean | "unknown") => [
      element({ tag: "button", attributes: { "aria-label": "Back 10 seconds" }, focusVisible }),
      ...["button", "submit", "reset", "checkbox", "image", "file", "color"].map((type) => element({ tag: "input", attributes: { type }, focusVisible })),
      ...["button", "checkbox", "switch"].map((role) => element({ tag: "div", attributes: { role }, focusVisible })),
    ];
    const numbered = (targets: readonly unknown[]) => targets.map((target, index) => [index, target] as const);

    // Changed on purpose (Q4: Space or K plays and pauses while the player has focus): a button keeps
    // its Space only while the keyboard's focus is on it. Space presses the button the keyboard is on,
    // so the player never takes it there as well. Chrome, Edge and Firefox on Windows leave the focus
    // on a button the mouse pressed, and Space there pressed it again: Forward 10 seconds skipped
    // again, Mute unmuted, Full screen left full screen. Changed on purpose again: whose focus it is
    // comes from the bar's note, made as the focus came (keyboardFocus, at onBarFocus), and the
    // decision no longer asks the button at each key. Chrome's :focus-visible matches the button the
    // mouse clicked as soon as any key is pressed (Selectors 4's heuristics), so asked at the key, the
    // button took Space back from the next press on.
    it.each(numbered([...buttons(true), ...buttons(false), ...buttons()]))("leaves button %p its Space while the bar noted the keyboard's focus on it, and takes the player's other keys there", (_index, target) => {
      expect(decide(" ", { target, keyboard: true })).toEqual(LEFT);
      expect(decisions(["k", "ArrowLeft", "ArrowRight", "c", "f", "<"], { target, keyboard: true }))
        .toEqual([taken("playPause"), taken("back"), taken("forward"), taken("captions"), taken("fullScreen"), taken("slower")]);
    });

    it.each(numbered([...buttons(false), ...buttons(true), ...buttons("unknown"), ...buttons()]))("takes Space on button %p when the mouse put the focus there, even once a key has made it match :focus-visible", (_index, target) => {
      expect(decide(" ", { target })).toEqual(taken("playPause"));
      expect(decide(" ", { target, repeat: true })).toEqual(HELD);
    });

    // Safari before 15.4 doesn't know :focus-visible and throws, and a stand-in without matches can't
    // say: the bar's note then counts the focus as the keyboard's, and a button keeps its Space, as before.
    it.each(numbered([...buttons("unknown"), ...buttons()]))("leaves button %p its Space where the browser can't say whose focus it is", (_index, target) => {
      expect(barKeyDecision(press(" ", { target }), keyboardFocus(target))).toEqual(LEFT);
    });

    it.each([
      ["the frame", FRAME],
      ["the video", element({ tag: "video" })],
      ["a link", element({ tag: "a", attributes: { href: "/app/learn/" } })],
      ["a part of an icon", element({ tag: "path" })],
      ["something in a toolbar", element({ tag: "span", around: ["toolbar"] })],
    ])("takes every key typed on %s", (_name, target) => {
      expect(decisions(MAPPED, { target })).toEqual(KEYS.map(([, action]) => taken(action)));
    });

    const NOT_ELEMENTS: ReadonlyArray<readonly [name: string, target: unknown]> = [
      ["no target", null],
      ["an undefined target", undefined],
      ["the document", { nodeName: "#document" }],
      ["a target without closest", { tagName: "DIV", getAttribute: (): null => null }],
      ["a target with a numeric tag", { tagName: 1, getAttribute: (): null => null, closest: (): null => null }],
    ];

    it.each(NOT_ELEMENTS)("takes every key typed on %s, as on the frame", (_name, target) => {
      expect(decisions(MAPPED, { target })).toEqual(KEYS.map(([, action]) => taken(action)));
    });
  });
});

// Asked by the bar's handlers as the focus comes into the bar (onBarFocus), and noted: the note
// keeps the bar shown in full screen only for the keyboard's focus (Q6), and lets a focused button
// keep Space only then (Q4, barKeyDecision's keyboardFocused).
describe("keyboardFocus", () => {
  it("says whether the focus came from the keyboard or a screen reader, as :focus-visible does", () => {
    expect([keyboardFocus(element({ tag: "button", focusVisible: true })), keyboardFocus(element({ tag: "button", focusVisible: false }))]).toEqual([true, false]);
  });

  it("counts every focus where the browser can't say: a selector it doesn't know, no matches, or no element", () => {
    const answers = [element({ tag: "button", focusVisible: "unknown" }), element({ tag: "button" }), null, undefined, 7].map(keyboardFocus);
    expect(answers).toEqual([true, true, true, true, true]);
  });
});

describe("toggledCaptions", () => {
  it("turns captions off while a track shows", () => {
    expect([toggledCaptions("en", null, ["en", "es"]), toggledCaptions("es", "en", ["en", "es"]), toggledCaptions("fr", null, ["en"])])
      .toEqual([null, null, null]);
  });

  it("turns them on in the track chosen last", () => {
    expect(toggledCaptions(null, "es", ["en", "es"])).toBe("es");
  });

  it("turns them on in the first track when none was chosen, or the one chosen is gone", () => {
    expect([toggledCaptions(null, null, ["en", "es"]), toggledCaptions(null, "fr", ["en", "es"])]).toEqual(["en", "en"]);
  });

  it("leaves them off when the video has none", () => {
    expect([toggledCaptions(null, null, []), toggledCaptions(null, "en", [])]).toEqual([null, null]);
  });
});
