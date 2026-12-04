// When the lesson player renews its playback session (plan task 4.2.5, decision D2). The session
// says when its links run out (expiresAt). The time left is counted from the server's clock, read
// from the answer's Date header, so a wrong clock on the learner's computer changes nothing; only
// without that header does the computer's own clock count. The renewal and the expiry are then
// kept on both of the browser's clocks, and either clock reaching one is enough: the monotonic
// clock can stop while the computer sleeps, and the wall clock falls behind when it is set back.

/**
 * What the browser's two clocks read at one moment: wall in epoch milliseconds, as Date.now()
 * gives, and mono in milliseconds on the monotonic clock, as performance.now() gives.
 */
export type ClockReading = { readonly wall: number; readonly mono: number };

/** When the session is due for renewal and when its links run out, on both clocks. */
export type RenewalClock = { readonly due: ClockReading; readonly expires: ClockReading };

const SECOND = 1000;
// The longest token the server issues (PLAYBACK_TTL_SECONDS in src/lib/media/rules.ts). A copy,
// since the player takes nothing from the server's core; renewal.test.ts checks the two agree.
const LONGEST_MS = 900 * SECOND;
// One minute, but never more than half the time left: a fixed minute would meet the shortest
// token, 60 s, and renew at once, in a loop.
const LEAD_MS = 60 * SECOND;
// Timed renewals come at most twice a minute per player, well under the session route's 30 a
// minute. A play after expiry must also wait until isDue (task 4.2.12): a session that arrives with
// no time left is expired at once, and asking on every play would loop (security review F2).
const SOONEST_MS = 30 * SECOND;

// A time left that isn't a number counts as none, so the session renews at the floor, not never.
const heldRemaining = (ms: number): number => (Number.isNaN(ms) ? 0 : Math.min(Math.max(ms, 0), LONGEST_MS));

const later = (at: ClockReading, ms: number): ClockReading => ({ wall: at.wall + ms, mono: at.mono + ms });

const reached = (at: ClockReading, mark: ClockReading): boolean => at.wall >= mark.wall || at.mono >= mark.mono;

/**
 * The time the session has left, from 0 to 900 s: expiresAt less the server's clock (serverNow,
 * from the Date header), or less the computer's wall clock (clientNow) when the header is missing
 * or didn't parse. An expiresAt that doesn't parse has no time left.
 */
export function remainingMs(expiresAt: string, serverNow: number | null, clientNow: number): number {
  const now = serverNow !== null && Number.isFinite(serverNow) ? serverNow : clientNow;
  return heldRemaining(Date.parse(expiresAt) - now);
}

/**
 * How long after the answer to renew: the time left less one minute or half of it, whichever is
 * less, and never sooner than 30 s. The time left is held to 900 s, so never later than 840 s.
 */
export function renewalDelayMs(remaining: number): number {
  const left = heldRemaining(remaining);
  return Math.max(left - Math.min(LEAD_MS, left / 2), SOONEST_MS);
}

/** The renewal and the expiry of a session whose answer arrived at the reading given. */
export function renewalClock(expiresAt: string, serverNow: number | null, at: ClockReading): RenewalClock {
  const remaining = remainingMs(expiresAt, serverNow, at.wall);
  return { due: later(at, renewalDelayMs(remaining)), expires: later(at, remaining) };
}

/** Whether the renewal is due: either clock has reached its time. */
export function isDue(clock: RenewalClock, at: ClockReading): boolean {
  return reached(at, clock.due);
}

/**
 * Whether the links have run out: either clock has reached expiresAt, which ends them, as on the
 * server. With a Date header this can turn true up to a second after the server's own expiry, plus
 * the answer's travel time: the header gives whole seconds, and the time left counts from the
 * answer's arrival. The refusal path (D3) covers that gap; a margin taken off instead would call
 * the links expired early on a fast network.
 */
export function isExpired(clock: RenewalClock, at: ClockReading): boolean {
  return reached(at, clock.expires);
}

/**
 * The clock after a background renewal failed. The current links still work, so the next try
 * comes 30 s on, even past the expiry: if the links run out first, the refusal path asks again.
 */
export function rearmClock(clock: RenewalClock, at: ClockReading): RenewalClock {
  return { ...clock, due: later(at, SOONEST_MS) };
}
