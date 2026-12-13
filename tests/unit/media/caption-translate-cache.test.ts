// The translation step's memory in this process (FB-LANGS C1, design 3.4): each source file's character count, a
// backoff of about a minute per source file after a failed start, and an in-flight mark per video and language
// while a start or restart the step scheduled has not settled. Each keeps at most 256 entries, the oldest dropped.
// A mark carries a token, so a start that settles after its mark lapsed or was dropped never clears a newer start's
// mark (brief item 6); and it lapses after the worst case a start can take, derived here from the S3 client's and
// the pool's own settings (brief item 7). The clock is injected.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createS3Client } from "@/lib/media/s3-client";
import {
  backOff, cachedCount, IN_FLIGHT_LAPSE_MS, IN_FLIGHT_WORST_MS, inBackoff, isInFlight, keepCount, markInFlight, resetTranslateCacheForTests,
  SOURCE_BACKOFF_MS, settleInFlight, stepClock, TRANSLATE_CACHE_LIMIT, useStepClockForTests,
} from "@/lib/server/media/caption-translate-cache";
import { NEW_FILE, SOURCE_FILE } from "./fixtures/caption-translation";
import { fileIdOf } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { handlerSettings } from "./fixtures/http-handler";
import { ROOT } from "./fixtures/module-graph";
import { ASSET, LIVE_ASSET } from "./fixtures/repository";
import { isolateAwsEnvironment, TEST_CREDENTIALS } from "./fixtures/s3";

isolateAwsEnvironment();

let now = 1_000_000;
beforeEach(() => {
  now = 1_000_000;
  resetTranslateCacheForTests();
  useStepClockForTests({ now: () => now, sleep: async () => undefined, every: () => () => undefined });
});
afterAll(() => resetTranslateCacheForTests());

// The statements the longest start a mark covers runs: a restart that writes a video's defaults first (BEGIN,
// the attempt's asset, the asset's lock, the settings lock, the job read, the defaults, the settings lock again,
// the end on the expired lease, the files, the counts, the characters lock, the day's sum, the insert, taking
// due, COMMIT), as caption-translations.ts's restartTranslation runs them.
const LONGEST_START_STATEMENTS = 15;

describe("the in-flight mark's lapse, derived from the worst case (brief item 7)", () => {
  it("covers the S3 GET's 3 attempts of a 3 s connection and a 30 s idle socket, from the client's own settings", async () => {
    const client = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS });
    const settings = await handlerSettings(client);
    const attempts = await client.config.maxAttempts();
    const read = attempts * (Number(settings.connectionTimeout) + Number(settings.socketTimeout));
    expect(read).toBe(99_000);
    expect(IN_FLIGHT_WORST_MS).toBeGreaterThanOrEqual(read);
  });

  it("covers the pool's longest connection and the longest start's statements at the pool's 8 s statement timeout", () => {
    const pool = readFileSync(join(ROOT, "src", "lib", "server", "db.ts"), "utf8");
    const statementMs = Number(/SET statement_timeout = (\d+)/.exec(pool)?.[1]);
    const connectMs = Math.max(...[...pool.matchAll(/connectionTimeoutMillis: process\.env\.VERCEL \? ([\d_]+) : ([\d_]+)/g)]
      .flatMap((match) => [match[1], match[2]]).map((text) => Number(text.replace(/_/g, ""))));
    expect([statementMs, connectMs]).toEqual([8_000, 10_000]);
    expect(IN_FLIGHT_WORST_MS).toBe(99_000 + connectMs + LONGEST_START_STATEMENTS * statementMs);
  });

  it("is the worst case rounded up to whole minutes: 4 minutes, past the design's first 3", () => {
    expect(IN_FLIGHT_LAPSE_MS).toBe(240_000);
    expect(IN_FLIGHT_LAPSE_MS).toBeGreaterThanOrEqual(IN_FLIGHT_WORST_MS);
    expect(IN_FLIGHT_LAPSE_MS % 60_000).toBe(0);
  });

  it("holds a mark until 4 minutes have passed, by the injected clock, and then lets it lapse", () => {
    markInFlight(ASSET, "es");
    now += IN_FLIGHT_LAPSE_MS - 1;
    expect(isInFlight(ASSET, "es")).toBe(true);
    now += 1;
    expect(isInFlight(ASSET, "es")).toBe(false);
  });
});

describe("in-flight marks", () => {
  it("marks one video and language alone, and its start's settle clears it", () => {
    const token = markInFlight(ASSET, "es");
    expect([isInFlight(ASSET, "es"), isInFlight(ASSET, "en"), isInFlight(LIVE_ASSET, "es")]).toEqual([true, false, false]);
    settleInFlight(ASSET, "es", token);
    expect(isInFlight(ASSET, "es")).toBe(false);
  });

  it("gives each mark a token of its own", () => {
    const first = markInFlight(ASSET, "es");
    settleInFlight(ASSET, "es", first);
    expect(markInFlight(ASSET, "es")).not.toBe(first);
  });

  it("keeps a newer mark when a lapsed start settles late: mark A lapses, a read sets mark B, then A settles (brief item 6)", () => {
    const a = markInFlight(ASSET, "es");
    now += IN_FLIGHT_LAPSE_MS;
    expect(isInFlight(ASSET, "es")).toBe(false);
    const b = markInFlight(ASSET, "es");
    settleInFlight(ASSET, "es", a);
    expect(isInFlight(ASSET, "es")).toBe(true);
    settleInFlight(ASSET, "es", b);
    expect(isInFlight(ASSET, "es")).toBe(false);
  });

  it("does nothing when a start settles after its mark lapsed and no newer one was set", () => {
    const a = markInFlight(ASSET, "es");
    now += IN_FLIGHT_LAPSE_MS;
    expect(isInFlight(ASSET, "es")).toBe(false);
    settleInFlight(ASSET, "es", a);
    expect(isInFlight(ASSET, "es")).toBe(false);
    expect(markInFlight(ASSET, "es")).toBe(a + 1);
  });

  it("keeps a newer mark when a start whose mark was dropped settles late", () => {
    const a = markInFlight(ASSET, "es");
    for (let index = 0; index < TRANSLATE_CACHE_LIMIT; index += 1) markInFlight(fileIdOf(index), "es");
    expect(isInFlight(ASSET, "es")).toBe(false);
    markInFlight(ASSET, "es");
    settleInFlight(ASSET, "es", a);
    expect(isInFlight(ASSET, "es")).toBe(true);
  });

  it("keeps at most 256 marks, the oldest dropped first", () => {
    for (let index = 0; index <= TRANSLATE_CACHE_LIMIT; index += 1) markInFlight(fileIdOf(index), "es");
    expect(isInFlight(fileIdOf(0), "es")).toBe(false);
    expect(isInFlight(fileIdOf(1), "es")).toBe(true);
    expect(isInFlight(fileIdOf(TRANSLATE_CACHE_LIMIT), "es")).toBe(true);
  });
});

describe("character counts", () => {
  it("are kept by source file id, and none is known before a read counted it", () => {
    expect(cachedCount(SOURCE_FILE)).toBeNull();
    keepCount(SOURCE_FILE, 12_345);
    expect([cachedCount(SOURCE_FILE), cachedCount(NEW_FILE)]).toEqual([12_345, null]);
  });

  it("keep at most 256 files, the oldest dropped first, a file counted again moving to the newest", () => {
    keepCount(SOURCE_FILE, 1);
    for (let index = 0; index < TRANSLATE_CACHE_LIMIT - 1; index += 1) keepCount(fileIdOf(index), index);
    keepCount(SOURCE_FILE, 2);
    keepCount(NEW_FILE, 3);
    expect(cachedCount(SOURCE_FILE)).toBe(2);
    expect(cachedCount(fileIdOf(0))).toBeNull();
    expect(cachedCount(NEW_FILE)).toBe(3);
  });

  it("never lapse: a stored file never changes under its id", () => {
    keepCount(SOURCE_FILE, 7);
    now += 365 * 24 * 3_600_000;
    expect(cachedCount(SOURCE_FILE)).toBe(7);
  });
});

describe("the backoff after a failed start", () => {
  it("holds a source file id about a minute, by the injected clock", () => {
    expect(SOURCE_BACKOFF_MS).toBe(60_000);
    backOff(SOURCE_FILE);
    now += SOURCE_BACKOFF_MS - 1;
    expect([inBackoff(SOURCE_FILE), inBackoff(NEW_FILE)]).toEqual([true, false]);
    now += 1;
    expect(inBackoff(SOURCE_FILE)).toBe(false);
  });

  it("starts again from a later failure", () => {
    backOff(SOURCE_FILE);
    now += 30_000;
    backOff(SOURCE_FILE);
    now += 59_999;
    expect(inBackoff(SOURCE_FILE)).toBe(true);
  });

  it("keeps at most 256 file ids, the oldest dropped first", () => {
    for (let index = 0; index <= TRANSLATE_CACHE_LIMIT; index += 1) backOff(fileIdOf(index));
    expect(inBackoff(fileIdOf(0))).toBe(false);
    expect(inBackoff(fileIdOf(1))).toBe(true);
  });
});

describe("the clock and the reset for tests", () => {
  it("hands out the injected clock", async () => {
    expect(stepClock().now()).toBe(now);
    await expect(stepClock().sleep(5_000)).resolves.toBeUndefined();
  });

  it("resets every map and puts back the system clock, whose sleep waits", async () => {
    keepCount(SOURCE_FILE, 1);
    backOff(SOURCE_FILE);
    markInFlight(ASSET, "es");
    resetTranslateCacheForTests();
    expect([cachedCount(SOURCE_FILE), inBackoff(SOURCE_FILE), isInFlight(ASSET, "es")]).toEqual([null, false, false]);
    const before = Date.now();
    expect(Math.abs(stepClock().now() - before)).toBeLessThan(1_000);
    await stepClock().sleep(5);
    expect(Date.now() - before).toBeGreaterThanOrEqual(4);
  });

  // Review finding K2: the run renews its lease by the clock's timer while a slow put runs, and stops it once the put is done.
  it("puts back the system clock, whose timer calls its tick until the function it gave back stops it", async () => {
    resetTranslateCacheForTests();
    let ticks = 0;
    let ticked: () => void = () => undefined;
    const first = new Promise<void>((resolve) => {
      ticked = resolve;
    });
    const stop = stepClock().every(1, () => {
      ticks += 1;
      ticked();
    });
    await first;
    stop();
    const seen = ticks;
    await stepClock().sleep(20);
    expect([seen > 0, ticks]).toEqual([true, seen]);
  });
});
