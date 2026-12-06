// The inactivity guard's rules (plan task 3.4), apart from React and the browser so node tests can
// drive them with fake timers. The guard in the app shell (inactivity-guard.tsx) hands in the
// clock, the timers, localStorage, next-auth's session read and sign-out, and the session holds.
// - An hour with no input signs out. next-auth tells the other tabs, so one tab's hour ends the
//   session in all of them.
// - While this tab is busy, sending an upload or held (the recorder, while it records or pauses),
//   it renews the session at once and every KEEP_ALIVE_MS, since no API call renews it: only
//   next-auth's own session read does. Each renewal stamps the time in storage the other tabs read,
//   so they wait too.
// - The end of busy counts as activity, here and through its stamp in the other tabs. It doesn't
//   renew, so the session keeps what is left of its last renewal, 50 to 60 minutes.

/** An hour with no input signs out. */
export const TIMEOUT_MS = 60 * 60 * 1000;

/**
 * How often a busy tab renews the session: six times in its hour (auth.ts's maxAge). After the
 * last good renewal, four failed ones in a row still leave a fifth try inside the hour.
 */
export const KEEP_ALIVE_MS = 10 * 60 * 1000;

/**
 * Where a busy tab stamps the time, as Date.now() digits. It needs no account in its name: it
 * holds no user data, and the browser keeps one session cookie for all its tabs.
 */
export const BUSY_KEY = "requisor-session-busy-at";

type Timer = ReturnType<typeof setTimeout>;

/** What the controller reaches the world through; the browser's are the guard's. */
export type GuardDependencies = {
  now(): number;
  setTimer(run: () => void, ms: number): Timer;
  clearTimer(timer: Timer): void;
  readShared(): string | null;
  writeShared(value: string): void;
  refresh(): void;
  signOut(): void;
  subscribeHolds(listener: () => void): () => void;
  isHeld(): boolean;
};

export type GuardController = {
  /** Input in this tab: the hour starts again. */
  activity(): void;
  /** Whether this tab is sending an upload. */
  setUploading(sending: boolean): void;
  /** Stops both timers and the holds subscription. Every later call does nothing. */
  dispose(): void;
};

// Whole digits only, so " 1", "1e3" or "0x1" never read as a time; 15 at most stays exact.
const STAMP = /^\d{1,15}$/;

/**
 * Another tab's stamp as a time, or null unless it is 1 to 15 digits and no later than now, so a
 * bad value can't put off a sign-out.
 */
export function readBusyStamp(value: string | null, now: number): number | null {
  if (value === null || !STAMP.test(value)) return null;
  const stamp = Number(value);
  return stamp <= now ? stamp : null;
}

/** The guard's rules over the given dependencies, starting now. Closure state only. */
export function createInactivityGuard(deps: GuardDependencies): GuardController {
  let lastActivity = deps.now();
  let uploading = false;
  let held = false;
  let idleTimer: Timer | null = null;
  let renewTimer: Timer | null = null;
  let disposed = false;

  const busy = (): boolean => uploading || held;

  function cleared(timer: Timer | null): null {
    if (timer !== null) deps.clearTimer(timer);
    return null;
  }

  // Each browser call has a try/catch of its own, so one that throws (storage in a private mode,
  // say) changes nothing else.
  function stamp(): void {
    try {
      deps.writeShared(String(deps.now()));
    } catch {
      // The other tabs then just don't wait.
    }
  }

  function otherTabsStamp(now: number): number | null {
    try {
      return readBusyStamp(deps.readShared(), now);
    } catch {
      return null;
    }
  }

  function renew(): void {
    try {
      deps.refresh();
    } catch {
      // The next renewal tries again.
    }
    stamp();
    lastActivity = deps.now();
    renewTimer = deps.setTimer(onRenewalDue, KEEP_ALIVE_MS);
  }

  function onRenewalDue(): void {
    if (!disposed) renew();
  }

  function armIdle(ms: number): void {
    idleTimer = deps.setTimer(onIdle, ms);
  }

  // One idle timer at a time: activity only moves lastActivity, and the timer re-arms itself for
  // whatever is left of the hour, so a burst of input costs no timers.
  function onIdle(): void {
    idleTimer = null;
    if (disposed) return;
    if (busy()) {
      armIdle(TIMEOUT_MS);
      return;
    }
    const now = deps.now();
    // A clock set back can leave the last activity after now. Counted from now instead, it puts off
    // the sign-out by an hour at most.
    lastActivity = Math.min(lastActivity, now);
    const due = Math.max(lastActivity, otherTabsStamp(now) ?? lastActivity) + TIMEOUT_MS;
    if (now < due) {
      armIdle(due - now);
      return;
    }
    try {
      deps.signOut();
    } catch {
      // No timer is left either way: the next input, or the end of a busy spell, starts a new hour.
    }
  }

  // The end of busy counts as activity, here and through the stamp in the other tabs. Like
  // activity(), it arms a new hour when none is pending, as after a sign-out that left the page.
  function endBusy(): void {
    renewTimer = cleared(renewTimer);
    lastActivity = deps.now();
    stamp();
    if (idleTimer === null) armIdle(TIMEOUT_MS);
  }

  function followBusy(wasBusy: boolean): void {
    const isBusy = busy();
    if (isBusy === wasBusy) return;
    if (isBusy) renew();
    else endBusy();
  }

  function onHolds(): void {
    if (disposed) return;
    const wasBusy = busy();
    held = deps.isHeld();
    followBusy(wasBusy);
  }

  const unsubscribe = deps.subscribeHolds(onHolds);
  held = deps.isHeld();
  armIdle(TIMEOUT_MS);
  if (held) renew();

  return {
    activity() {
      if (disposed) return;
      lastActivity = deps.now();
      if (idleTimer === null) armIdle(TIMEOUT_MS);
    },
    setUploading(sending) {
      if (disposed) return;
      const wasBusy = busy();
      uploading = sending;
      followBusy(wasBusy);
    },
    dispose() {
      disposed = true;
      idleTimer = cleared(idleTimer);
      renewTimer = cleared(renewTimer);
      unsubscribe();
    },
  };
}
