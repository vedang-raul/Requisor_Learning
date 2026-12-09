// The full-length copy of a video (plan task 5.3a): the oldest complete transcode, whose audio
// automatic captions read, so caption files stay in the original's time. render-edit.ts measures
// the original and editor-media.ts plays the editor by the same copy, and tests here keep the three rules one.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QueryClient } from "@/lib/server/media/authorization";
import { fullLengthCopy } from "@/lib/server/media/full-length-copy";
import { isRefusalOf, loose } from "./fixtures/errors";
import { ASSET, fakeClient, fold, poolAnswers, poolQuery, RENDER, rejectionOf, resetPool, statementsOf } from "./fixtures/repository";
import { CAPTION_JOB_SQL } from "./fixtures/transcribe";

beforeEach(resetPool);

const { copy: COPY } = CAPTION_JOB_SQL;
const ROOT = join(__dirname, "..", "..", "..");
const COPY_RULE = "FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete' ORDER BY created_at, id LIMIT 1";

describe("fullLengthCopy", () => {
  it("gives the oldest complete transcode's id and length", async () => {
    const client = fakeClient([[COPY, [{ id: RENDER, duration_ms: 761000 }]]]);
    const copy = await fullLengthCopy(ASSET, client);
    expect(copy).toStrictEqual({ renderId: RENDER, durationMs: 761000 });
    expect(Object.isFrozen(copy)).toBe(true);
    expect(statementsOf(client)).toEqual([COPY]);
    expect(client.calls[0]?.params).toEqual([ASSET]);
  });

  it("gives null for an asset with no complete transcode", async () => {
    expect(await fullLengthCopy(ASSET, fakeClient([[COPY, []]]))).toBeNull();
  });

  it("keeps an unknown length as null", async () => {
    expect(await fullLengthCopy(ASSET, fakeClient([[COPY, [{ id: RENDER, duration_ms: null }]]])))
      .toStrictEqual({ renderId: RENDER, durationMs: null });
  });

  it("uses the shared pool when no client is given", async () => {
    const pool = poolAnswers([[COPY, [{ id: RENDER, duration_ms: 5 }]]]);
    expect(await fullLengthCopy(ASSET)).toStrictEqual({ renderId: RENDER, durationMs: 5 });
    expect(pool.calls).toEqual([{ sql: COPY, params: [ASSET] }]);
  });

  // render-edit.ts's FIRST_LENGTH_SQL measures the original by this copy; reading another copy's
  // audio would put caption files out of the original's time.
  it("picks the copy by render-edit.ts's own rule", async () => {
    expect(fold(readFileSync(join(ROOT, "src", "lib", "server", "media", "render-edit.ts"), "utf8"))).toContain(COPY_RULE);
    const client = fakeClient([[COPY, []]]);
    await fullLengthCopy(ASSET, client);
    expect(statementsOf(client)[0]).toContain(COPY_RULE);
  });

  // editor-media.ts plays this copy in the video editor (E2b): a third rule would let the editor's
  // length, the edit's bound and the captions' time drift apart.
  it("matches the copy editor-media.ts plays in the editor", () => {
    const editorMedia = fold(readFileSync(join(ROOT, "src", "lib", "server", "media", "editor-media.ts"), "utf8"));
    expect(editorMedia).toContain("AND kind = 'transcode' AND status = 'complete' ORDER BY created_at, id LIMIT 1");
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => fullLengthCopy("x"), "assetId"],
    ["an uppercase asset id", () => fullLengthCopy(ASSET.toUpperCase()), "assetId"],
    ["a client without query", () => fullLengthCopy(ASSET, loose<QueryClient>({})), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Readonly<Record<string, unknown>>, string]>([
    ["an id that isn't one", { id: "x", duration_ms: 761000 }, "id"],
    ["a negative length", { id: RENDER, duration_ms: -1 }, "duration_ms"],
    ["a length that isn't whole", { id: RENDER, duration_ms: "761000.5" }, "duration_ms"],
  ])("refuses a damaged row: %s", async (_label, row, column) => {
    expect(isRefusalOf(await rejectionOf(() => fullLengthCopy(ASSET, fakeClient([[COPY, [row]]]))), column)).toBe(true);
  });
});
