// Signing a media playlist's keys in chunks that yield (plan task 2.9, Phase 1 review M4). At the
// 4-hour cap a playlist holds 2,400 segments, and signing them all at once held the event loop for
// about 240 ms. These tests stand in for the plan's "timing check at the cap" without a clock: they
// pin where the signer yields, the order it signs in and that it signs each key once.
import { SIGN_CHUNK_SIZE, signInChunks } from "@/lib/server/media/sign-in-chunks";
import { isRefusalOf, loose } from "./fixtures/errors";

const CAP_SEGMENTS = 2400; // 4 hours of 6-second segments

const keysOf = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => `dev-test/hls/master_720p_${String(index + 1).padStart(5, "0")}.ts`);

const urlOf = (key: string): string => `https://test-delivery.example/${key}?signed`;

type Recorder = {
  readonly events: readonly string[];
  readonly sign: jest.Mock<Promise<string>, [string]>;
  readonly yieldFn: jest.Mock<Promise<void>, []>;
  readonly mostAtOnce: () => number;
};

// Records each signing and each yield in the order they happen, and how many signings ran at once.
function recorder(): Recorder {
  const events: string[] = [];
  let running = 0;
  let most = 0;
  const sign = jest.fn(async (key: string): Promise<string> => {
    running += 1;
    most = Math.max(most, running);
    events.push(key);
    await Promise.resolve();
    running -= 1;
    return urlOf(key);
  });
  const yieldFn = jest.fn(async (): Promise<void> => {
    events.push("yield");
  });
  return { events, sign, yieldFn, mostAtOnce: () => most };
}

// For each yield, how many keys were signed before it.
const signedBeforeEachYield = (events: readonly string[]): readonly number[] =>
  events.flatMap((event, index) => (event === "yield" ? [events.slice(0, index).filter((seen) => seen !== "yield").length] : []));

const rejectionOf = (call: () => Promise<unknown>): Promise<unknown> => call().catch((error: unknown) => error);

describe("signInChunks", () => {
  it("signs 200 keys between two yields", () => {
    expect(SIGN_CHUNK_SIZE).toBe(200);
  });

  it("at the cap, yields between every chunk of 200 and nowhere else: 11 yields for 2,400 keys", async () => {
    const keys = keysOf(CAP_SEGMENTS);
    const { events, sign, yieldFn } = recorder();
    await signInChunks(keys, sign, yieldFn);
    expect(yieldFn).toHaveBeenCalledTimes(11);
    expect(signedBeforeEachYield(events)).toEqual([200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200]);
  });

  it("at the cap, signs every key exactly once, one at a time, in the playlist's order", async () => {
    const keys = keysOf(CAP_SEGMENTS);
    const { sign, yieldFn, mostAtOnce } = recorder();
    const lookup = await signInChunks(keys, sign, yieldFn);
    expect(sign.mock.calls.map(([key]) => key)).toEqual(keys);
    expect(mostAtOnce()).toBe(1);
    expect(keys.every((key) => lookup(key) === urlOf(key))).toBe(true);
  });

  it.each([
    [0, 0],
    [1, 0],
    [200, 0],
    [201, 1],
    [400, 1],
    [401, 2],
  ])("yields only between chunks: %i keys, %i yields", async (count, yields) => {
    const { sign, yieldFn } = recorder();
    await signInChunks(keysOf(count), sign, yieldFn);
    expect(sign).toHaveBeenCalledTimes(count);
    expect(yieldFn).toHaveBeenCalledTimes(yields);
  });

  it("stops at the first refusal and rejects with it, signing nothing after it", async () => {
    const keys = keysOf(CAP_SEGMENTS);
    const refusal = new Error("presign refused");
    const { sign, yieldFn } = recorder();
    sign.mockImplementation(async (key: string) => {
      if (key === keys[249]) throw refusal;
      return urlOf(key);
    });
    expect(await rejectionOf(() => signInChunks(keys, sign, yieldFn))).toBe(refusal);
    expect(sign).toHaveBeenCalledTimes(250);
    expect(yieldFn).toHaveBeenCalledTimes(1);
  });

  it("stops when a yield fails, signing nothing after it", async () => {
    const failure = new Error("yield failed");
    const { sign, yieldFn } = recorder();
    yieldFn.mockRejectedValueOnce(failure);
    expect(await rejectionOf(() => signInChunks(keysOf(CAP_SEGMENTS), sign, yieldFn))).toBe(failure);
    expect(sign).toHaveBeenCalledTimes(200);
  });

  it("signs a repeated key once, in the order of its first appearance", async () => {
    const [first, second] = keysOf(2);
    const { sign, yieldFn } = recorder();
    const lookup = await signInChunks([first, second, first], sign, yieldFn);
    expect(sign.mock.calls.map(([key]) => key)).toEqual([first, second]);
    expect(lookup(first)).toBe(urlOf(first));
  });

  it("gives a lookup that refuses a key it did not sign, without repeating the key", async () => {
    const { sign, yieldFn } = recorder();
    const lookup = await signInChunks(keysOf(3), sign, yieldFn);
    const stranger = "dev-test/hls/someone-elses-secret-name.ts";
    let thrown: unknown;
    try {
      lookup(stranger);
    } catch (error) {
      thrown = error;
    }
    expect(isRefusalOf(thrown, "key")).toBe(true);
    expect((thrown as Error).message).not.toContain(stranger);
  });

  it("yields with setImmediate when given no yield function", async () => {
    const immediate = jest.spyOn(global, "setImmediate");
    try {
      const { sign } = recorder();
      const lookup = await signInChunks(keysOf(SIGN_CHUNK_SIZE + 1), sign);
      expect(immediate).toHaveBeenCalledTimes(1);
      expect(lookup(keysOf(SIGN_CHUNK_SIZE + 1)[SIGN_CHUNK_SIZE])).toBe(urlOf(keysOf(SIGN_CHUNK_SIZE + 1)[SIGN_CHUNK_SIZE]));
    } finally {
      immediate.mockRestore();
    }
  });

  it("refuses a URL that is not text, naming sign", async () => {
    const sign = jest.fn(async () => loose<string>(undefined));
    expect(isRefusalOf(await rejectionOf(() => signInChunks(keysOf(1), sign)), "sign")).toBe(true);
  });

  it.each([
    ["keys", "dev-test/a.ts", undefined],
    ["keys", [1], undefined],
    ["keys", null, undefined],
    ["yieldFn", keysOf(1), null],
    ["yieldFn", keysOf(1), "setImmediate"],
  ])("refuses a bad %s before signing anything", async (field, keys, yieldFn) => {
    const { sign } = recorder();
    const call = () => signInChunks(loose<readonly string[]>(keys), sign, loose<() => Promise<void>>(yieldFn));
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(sign).not.toHaveBeenCalled();
  });

  it("refuses a sign that is not a function", async () => {
    const call = () => signInChunks(keysOf(1), loose<(key: string) => Promise<string>>("presignGet"));
    expect(isRefusalOf(await rejectionOf(call), "sign")).toBe(true);
  });
});
