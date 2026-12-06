import { useEffect } from "react";

// Session holds (plan task 3.4): something in this tab that must not be signed out for inactivity
// while it lasts. The recorder holds the session while a take is recording or paused, since the
// take lives only in that tab's memory. The inactivity guard renews the session while any hold is
// taken, and a release counts as activity. Module state is per tab, and nothing runs it on the
// server: effects never run there.

let holds = 0;
let listeners: readonly (() => void)[] = [];

function tell(): void {
  listeners.forEach((listener) => listener());
}

/** Takes a hold and returns its release, which counts once however often it is called. */
export function holdSession(): () => void {
  holds += 1;
  tell();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    tell();
  };
}

/** Whether anything in this tab holds the session. */
export function isSessionHeld(): boolean {
  return holds > 0;
}

/** Calls listener after every hold and release, until the returned stop is called. */
export function subscribeSessionHolds(listener: () => void): () => void {
  // A function of its own for each subscription, so one stop never takes away another
  // subscription of the same listener.
  const own = (): void => listener();
  listeners = [...listeners, own];
  return () => {
    listeners = listeners.filter((each) => each !== own);
  };
}

/** Holds the session while active is true: taken in an effect, released in its cleanup. */
export function useSessionHold(active: boolean): void {
  useEffect(() => (active ? holdSession() : undefined), [active]);
}
