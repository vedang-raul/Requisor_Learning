// The translation step's memory in this process (FB-LANGS design 3.4), so a status read decides from its own data
// with no S3 read: each source file's character count, which never changes under its id; a backoff of about a
// minute per source file after a start failed from its source read on, so a failing source costs one S3 GET a
// minute, not one per 5-second poll; and an in-flight mark per video and language while a start or restart the
// step scheduled hasn't committed, been refused or failed, since the step's task outlives its read and a tab reads
// every 5 seconds. Each keeps at most 256 entries, the oldest dropped. A mark carries a token: a start that settles
// after its mark lapsed or was dropped never clears a newer start's mark, so one process never has two source reads
// in flight for one language while a mark holds (brief item 6). Another process may make one more, and
// createTranslation's checks refuse its start. The clock is the step's own, so tests can inject one.

/** Each map keeps at most this many entries, the oldest dropped. */
export const TRANSLATE_CACHE_LIMIT = 256;

/** How long a source file stays unread after a start failed from its source read on. */
export const SOURCE_BACKOFF_MS = 60_000;

// The worst case a start or restart in flight can take before it settles (brief item 7 of 12 Dec): the source's
// GET, 3 attempts of a 3 s connection and a 30 s idle socket (s3-client.ts:35-36, plus the SDK's waits between
// attempts, a few seconds at most); a pool connection, 3 s, or 10 s on a serverless host (db.ts:43); and the
// longest start, a restart that writes a video's defaults, 15 statements at the pool's 8 s statement timeout
// (db.ts:48-49). A start that fails backs its source off before its mark settles, so the deferral after it isn't
// counted.
const SOURCE_READ_WORST_MS = 3 * (3_000 + 30_000);
const START_WORST_MS = 10_000 + 15 * 8_000;

/** The longest a start or restart in flight can take before it settles: about 3.8 minutes. */
export const IN_FLIGHT_WORST_MS = SOURCE_READ_WORST_MS + START_WORST_MS;

/**
 * A mark lapses after the worst case rounded up to whole minutes, 4, so a task cut before it settled (risk 6)
 * can't hold its language at translating for longer.
 */
export const IN_FLIGHT_LAPSE_MS = Math.ceil(IN_FLIGHT_WORST_MS / 60_000) * 60_000;

/**
 * The step's clock: the time now in milliseconds, a wait, and a timer that calls its tick every so many milliseconds
 * until the function it gives back stops it (the run renews its lease by it while a slow put runs: review finding K2).
 */
export type StepClock = {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly every: (ms: number, tick: () => void) => () => void;
};

type Mark = { readonly token: number; readonly until: number };

const SYSTEM_CLOCK: StepClock = Object.freeze({
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  every: (ms: number, tick: () => void) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
});

let clock: StepClock = SYSTEM_CLOCK;
let lastToken = 0;
const counts = new Map<string, number>();
const backoffs = new Map<string, number>();
const marks = new Map<string, Mark>();

// A Map keeps its keys in the order they were set: a key set again moves to the newest, and past the limit the
// oldest goes.
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > TRANSLATE_CACHE_LIMIT) map.delete(map.keys().next().value as string);
}

const markKey = (assetId: string, language: string): string => `${assetId} ${language}`;

/** The step's clock: the system's, unless a test injected one. */
export function stepClock(): StepClock {
  return clock;
}

/** The source file's characters as translationChars counted them, or null until a read of that file counted them. */
export function cachedCount(fileId: string): number | null {
  return counts.get(fileId) ?? null;
}

/** Keeps a source file's character count once a read counted it. */
export function keepCount(fileId: string, chars: number): void {
  remember(counts, fileId, chars);
}

/** Whether a start from the source file failed from its source read on less than about a minute ago. */
export function inBackoff(fileId: string): boolean {
  const until = backoffs.get(fileId);
  if (until === undefined) return false;
  if (clock.now() < until) return true;
  backoffs.delete(fileId);
  return false;
}

/** Holds the source file back about a minute after a start from it failed. */
export function backOff(fileId: string): void {
  remember(backoffs, fileId, clock.now() + SOURCE_BACKOFF_MS);
}

/** Whether a start or restart of the video's language that an earlier answer scheduled is still in flight. */
export function isInFlight(assetId: string, language: string): boolean {
  const key = markKey(assetId, language);
  const mark = marks.get(key);
  if (mark === undefined) return false;
  if (clock.now() < mark.until) return true;
  marks.delete(key);
  return false;
}

/** Marks a start or restart of the video's language in flight, before the answer; gives the token its settle needs. */
export function markInFlight(assetId: string, language: string): number {
  lastToken += 1;
  remember(marks, markKey(assetId, language), { token: lastToken, until: clock.now() + IN_FLIGHT_LAPSE_MS });
  return lastToken;
}

/** Clears the mark once its start or restart settled, only while the mark is still the one that start set. */
export function settleInFlight(assetId: string, language: string, token: number): void {
  const key = markKey(assetId, language);
  if (marks.get(key)?.token === token) marks.delete(key);
}

/** Test-only: the clock the step reads and waits by. */
export function useStepClockForTests(next: StepClock): void {
  clock = next;
}

/** Test-only: forgets every count, backoff and mark, as a server restart does, and puts back the system's clock. */
export function resetTranslateCacheForTests(): void {
  counts.clear();
  backoffs.clear();
  marks.clear();
  lastToken = 0;
  clock = SYSTEM_CLOCK;
}
