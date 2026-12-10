// The inactivity guard's rules (plan tasks 3.4 and 3.4-L3), apart from React and the browser so
// node tests can drive them with fake timers. The guard in the app shell (inactivity-guard.tsx)
// hands in the clock, the timers, localStorage, next-auth's session read and sign-out, and the
// session holds.
// - An hour with no input signs out. next-auth tells the other tabs, so one tab's hour ends the
//   session in all of them.
// - While this tab is busy, sending an upload or held (the recorder, while it records or pauses,
//   or keeps a stopped take not yet uploaded with lecture video on; the caption editor and the
//   lesson video editor, while they have unsaved work), it renews the session at once and every
//   KEEP_ALIVE_MS, since no API call renews it: only next-auth's own session read does. Each
//   renewal stamps the time in storage the other tabs read, so they wait too.
// - A busy tab keeps the session only while input is recent: a paused or stopped take, or unsaved
//   work, for PAUSED_HOLD_MS after the last input, a recording or an upload for LONG_HOLD_MS. Past
//   its limit the tab reads and stamps nothing more, so the usual hour runs from its last renewal,
//   and a computer left alone is signed out within the limit and an hour, unless the tab is shown
//   or hidden meanwhile, which starts the hour again. Input before that sign-out starts the
//   renewals again at once.
// - Input is activity(): the tab's mouse, keys, scroll and touch, and a press reported from the
//   recorder's floating window. The tab being shown or hidden is visibility(): it starts the hour
//   again, as input does, but it is no input for a limit, since a display that turns off, or a
//   session that locks, shows or hides the tab with nobody there.
// - The end of busy inside its limit counts as activity, here and through its stamp in the other
//   tabs. It doesn't renew, so the session keeps what is left of its last renewal, 50 to 60
//   minutes. The end of a spell that had passed its limit is not activity.

/** An hour with no input signs out. */
export const TIMEOUT_MS = 60 * 60 * 1000;

/**
 * How often a busy tab renews the session: six times in its hour (auth.ts's maxAge). After the
 * last good renewal, four failed ones in a row still leave a fifth try inside the hour.
 */
export const KEEP_ALIVE_MS = 10 * 60 * 1000;

/**
 * How long after the last input a paused take's hold keeps the session. A pause is a break, so it
 * gets an hour more than an idle tab does and no more: left alone, a paused take is signed out
 * within 2 hours of the last input, unless the tab is shown or hidden meanwhile, which starts the
 * hour again.
 */
export const PAUSED_HOLD_MS = 60 * 60 * 1000;

/**
 * How long after the last input a recording's hold, or an upload this tab is sending, keeps the
 * session: the longest lecture, 4 hours, and half an hour more, so one press of Start covers a
 * whole lecture. Left alone, it is signed out within 5 hours 30 minutes of the last input, unless
 * the tab is shown or hidden meanwhile, which starts the hour again. No hold gets more than this,
 * whatever it asks for. The 4 hours are MAX_DURATION_SECONDS in src/lib/media/rules.ts, written
 * out here because the app shell would otherwise load the media rules on every page;
 * inactivity-limits.test.ts holds the two together.
 */
export const LONG_HOLD_MS = 4.5 * 60 * 60 * 1000;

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
  /** The longest limit among the holds taken, in milliseconds, or null when there is none. */
  holdLimit(): number | null;
};

export type GuardController = {
  /**
   * Input, in this tab or reported from a window it opened: the hour starts again, a limit is
   * counted from now, and a hold or an upload that had passed its limit keeps the session again.
   */
  activity(): void;
  /**
   * The tab was shown or hidden: the hour starts again, as before. It is not input: a hold's
   * limit does not move, and nothing is renewed.
   */
  visibility(): void;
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
  // Only activity() moves the last input on. A renewal, the start of a busy spell and its end
  // never do, so a chain of uploads, or a hold taken with no press, can't add up to more than one
  // limit. A renewal tick only pulls it back to now, after a clock set back.
  let lastInput = lastActivity;
  let uploading = false;
  let holdLimit: number | null = null;
  let idleTimer: Timer | null = null;
  // Set exactly while this tab is keeping the session.
  let renewTimer: Timer | null = null;
  let disposed = false;

  // How long after the last input this tab may keep the session, or null when nothing asks it to.
  // An upload has the long limit. A hold has its own, and never more than the long one.
  function limit(): number | null {
    if (uploading) return LONG_HOLD_MS;
    return holdLimit === null ? null : Math.min(holdLimit, LONG_HOLD_MS);
  }

  // Whether something asks for the session and the last input is inside its limit. The limit is
  // tested by itself too: after a clock set back the time since the last input is below zero,
  // and so below a limit of zero or less, and NaN is never above zero.
  function within(now: number): boolean {
    const ms = limit();
    return ms !== null && ms > 0 && now - lastInput < ms;
  }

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

  // The limit is checked here, at the renewals the tab wakes for anyway, so the last renewal comes
  // in the KEEP_ALIVE_MS before the limit and no timer is added.
  function onRenewalDue(): void {
    renewTimer = null;
    if (disposed) return;
    const now = deps.now();
    // A clock set back can leave the last input after now. Counted from now instead, it puts off
    // the limit by one limit at most.
    lastInput = Math.min(lastInput, now);
    if (within(now)) renew();
    else lapse();
  }

  function armIdle(ms: number): void {
    idleTimer = deps.setTimer(onIdle, ms);
  }

  // One idle timer at a time: activity only moves lastActivity, and the timer re-arms itself for
  // whatever is left of the hour, so a burst of input costs no timers.
  function onIdle(): void {
    idleTimer = null;
    if (disposed) return;
    if (renewTimer !== null) {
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
      // No timer is left either way: the next input, the tab shown or hidden, or the end of a busy
      // spell inside its limit starts a new hour.
    }
  }

  // Past its limit the tab has stopped renewing, and it writes nothing: no session read, no stamp,
  // and the last activity is left where the last renewal put it, or the tab's last show or hide
  // after that. While the tab kept the session the idle timer was armed a whole hour at a time,
  // so it is armed again here for exactly what is left of the hour. If the hour has passed
  // already, as after the computer slept, onIdle signs out now.
  function lapse(): void {
    idleTimer = cleared(idleTimer);
    onIdle();
  }

  // The end of busy inside its limit counts as activity, here and through the stamp in the other
  // tabs. Like activity(), it arms a new hour when none is pending, as after a sign-out that left
  // the page.
  function endBusy(): void {
    renewTimer = cleared(renewTimer);
    lastActivity = deps.now();
    stamp();
    if (idleTimer === null) armIdle(TIMEOUT_MS);
  }

  // After the upload flag or the holds changed. wasWithin is from before the change: the renewal
  // timer stays set for up to KEEP_ALIVE_MS after a limit passes, so a tab that was still keeping
  // the session may have been past its limit already.
  function follow(now: number, wasWithin: boolean): void {
    if (within(now)) {
      if (renewTimer === null) renew();
      return;
    }
    if (renewTimer === null) return;
    // Only the end of a spell inside its limit is activity. Otherwise something still asks with a
    // limit that has passed, or the spell had passed its limit before it ended.
    if (limit() === null && wasWithin) {
      endBusy();
      return;
    }
    renewTimer = cleared(renewTimer);
    lapse();
  }

  function onHolds(): void {
    if (disposed) return;
    const now = deps.now();
    const wasWithin = within(now);
    holdLimit = deps.holdLimit();
    follow(now, wasWithin);
  }

  const unsubscribe = deps.subscribeHolds(onHolds);
  holdLimit = deps.holdLimit();
  armIdle(TIMEOUT_MS);
  if (within(deps.now())) renew();

  return {
    activity() {
      if (disposed) return;
      const now = deps.now();
      lastActivity = now;
      lastInput = now;
      if (idleTimer === null) armIdle(TIMEOUT_MS);
      // A hold or an upload past its limit keeps the session again from this input on. While the
      // tab is keeping it already, input reads nothing: a session read for every mouse move would
      // be a flood.
      if (renewTimer === null && within(now)) renew();
    },
    visibility() {
      if (disposed) return;
      lastActivity = deps.now();
      if (idleTimer === null) armIdle(TIMEOUT_MS);
    },
    setUploading(sending) {
      if (disposed) return;
      const now = deps.now();
      const wasWithin = within(now);
      uploading = sending;
      follow(now, wasWithin);
    },
    dispose() {
      disposed = true;
      idleTimer = cleared(idleTimer);
      renewTimer = cleared(renewTimer);
      unsubscribe();
    },
  };
}
