import { useEffect } from "react";

// Session holds (plan tasks 3.4 and 3.4-L3): something in this tab that must not be signed out for
// inactivity while it lasts. The recorder holds the session while a take is recording or paused,
// and, with lecture video on, from Stop until the take is uploaded (3.R's F1), since the take
// lives only in that tab's memory. The caption editor and the lesson video editor hold it too
// (PAUSED_HOLD_MS) while they have unsaved work.
// - Each hold has a limit: how long after the last input it may keep the session. The inactivity
//   guard renews the session while a hold is taken and the last input is inside the longest limit
//   taken, and a release inside that limit counts as activity. Past it the guard lets the hold go,
//   so a take left alone doesn't keep an unattended computer signed in.
// - Input is the mouse, keys, scroll and touch the guard hears in the tab (not the tab being shown
//   or hidden), and what is reported here from a window the tab cannot hear. The recorder's
//   floating window is one: its buttons are drawn into another document, so a press on them never
//   reaches the tab's own listeners.
// Module state is per tab, and nothing runs it on the server: effects never run there.

type Hold = { readonly limitMs: number };
type Listener = () => void;

let holds: readonly Hold[] = [];
let holdListeners: readonly Listener[] = [];
let inputListeners: readonly Listener[] = [];

function tell(listeners: readonly Listener[]): void {
  listeners.forEach((listener) => listener());
}

/**
 * Takes a hold that keeps the session for limitMs after the last input, and returns its release,
 * which counts once however often it is called. A limit that is not a positive, finite number is
 * a programming error: it throws before anything changes.
 */
export function holdSession(limitMs: number): () => void {
  // Number.isFinite turns nothing into a number, so a number's digits in a string are refused too.
  if (!Number.isFinite(limitMs) || limitMs <= 0) {
    throw new TypeError("A session hold's limit must be a positive, finite number of milliseconds.");
  }
  // An object of its own for each hold: two holds of one limit are the same number, and a release
  // must take away its own hold only.
  const hold: Hold = { limitMs };
  holds = [...holds, hold];
  tell(holdListeners);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = holds.filter((each) => each !== hold);
    tell(holdListeners);
  };
}

/** The longest limit among the holds taken in this tab, or null when there is none. */
export function sessionHoldLimit(): number | null {
  return holds.length === 0 ? null : Math.max(...holds.map((hold) => hold.limitMs));
}

/** Calls listener after every hold and release, until the returned stop is called. */
export function subscribeSessionHolds(listener: () => void): () => void {
  // A function of its own for each subscription, so one stop never takes away another
  // subscription of the same listener.
  const own = (): void => listener();
  holdListeners = [...holdListeners, own];
  return () => {
    holdListeners = holdListeners.filter((each) => each !== own);
  };
}

/**
 * Holds the session while limitMs is a number, for that long after the last input: taken in an
 * effect, released in its cleanup. A changed limit releases the old hold and takes a new one.
 */
export function useSessionHold(limitMs: number | null): void {
  useEffect(() => (limitMs === null ? undefined : holdSession(limitMs)), [limitMs]);
}

/** Tells every input subscriber that someone pressed something in a window the tab cannot hear. */
export function reportSessionInput(): void {
  tell(inputListeners);
}

/** Calls listener at every reported input, until the returned stop is called. */
export function subscribeSessionInput(listener: () => void): () => void {
  // A function of its own for each subscription, as in subscribeSessionHolds.
  const own = (): void => listener();
  inputListeners = [...inputListeners, own];
  return () => {
    inputListeners = inputListeners.filter((each) => each !== own);
  };
}

// A press is a deliberate act, and nothing on the page fires one by itself. Mouse moves and
// scrolls are left out: a script that scrolls by itself in that window is not someone there.
const PRESSES = ["mousedown", "keydown", "touchstart"] as const;

/**
 * Counts every press in the given window as input: a mouse button, a key or a touch. It is for a
 * window this tab opened, and it removes nothing: the listeners live and die with that window.
 */
export function watchSessionInput(target: Pick<Window, "addEventListener">): void {
  PRESSES.forEach((press) => target.addEventListener(press, reportSessionInput, { passive: true }));
}
