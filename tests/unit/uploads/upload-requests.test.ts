// The calls the Upload tab makes on this tab's own upload (plan task 3.2d1): Cancel upload's DELETE
// /api/media/uploads/<assetId>/ (uploads/[assetId]/route.ts:59-71), which is owner-only and answers
// 200, 404 for an upload that is gone or another person's, 409 "live", or 401. The module takes fetch
// as an argument, so these tests hand it a stand-in that writes down each call, answers as each test
// says and, as fetch does, rejects once its signal aborts. The time limit is a setTimeout, so its tests
// run on Jest's fake timers and count the live ones.
import type { FetchFn } from "@/lib/uploads/types";
import { requestDiscard, uploadPath } from "@/lib/uploads/upload-requests";

const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const PATH = `/api/media/uploads/${ASSET}/`;
const LIMIT_MS = 20_000;

type FetchCall = readonly [url: string, init: RequestInit];

/** A stand-in for fetch that writes down each call and answers with a fresh response; called on an object, it throws, as the window's fetch does. */
function answering(respond: () => Response): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    calls.push([url, init]);
    return Promise.resolve(respond());
  };
  return { fetchFn, calls };
}

/** A stand-in for fetch that never answers, and rejects with its signal's reason once that aborts. */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return new Promise<Response>((_resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  };
  return { fetchFn, calls };
}

/** A 409 whose body is the given value, made in this test's own realm, so a prototype set here is the body's. */
const conflictWith = (body: unknown): Response => ({ status: 409, ok: false, json: () => Promise.resolve(body) }) as unknown as Response;

const discardWith = (respond: () => Response): Promise<string> => requestDiscard(ASSET, new AbortController().signal, answering(respond).fetchFn, LIMIT_MS);

afterEach(() => {
  jest.useRealTimers();
});

describe("Cancel upload's DELETE", () => {
  it("names the upload's path, with the trailing slash, for a canonical id only", () => {
    expect(uploadPath(ASSET)).toBe(PATH);
    // Ids become a path segment, so only the canonical lowercase form gets through (keys.ts:20).
    for (const bad of ["", ASSET.toUpperCase(), `${ASSET}/`, `../${ASSET}`, "constructor", ` ${ASSET}`]) {
      expect(() => uploadPath(bad)).toThrow(TypeError);
    }
  });

  it("sends one DELETE with the status reader's options, on a signal of its own", async () => {
    const { fetchFn, calls } = answering(() => Response.json({ status: "deleting" }));
    const caller = new AbortController();
    await expect(requestDiscard(ASSET, caller.signal, fetchFn, LIMIT_MS)).resolves.toBe("discarded");
    expect(calls).toHaveLength(1);
    const [[url, { signal, ...settings }]] = calls;
    expect(url).toBe(PATH);
    expect(settings).toStrictEqual({ method: "DELETE", cache: "no-store", credentials: "same-origin", redirect: "error" });
    // The request's own signal, so the limit can end it without ending the caller's.
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal === caller.signal).toBe(false);
  });

  it("reads each answer from its own status, and a 409 from its own code", async () => {
    const rows: ReadonlyArray<readonly [label: string, respond: () => Response, answer: string]> = [
      ["200", () => Response.json({ status: "deleting" }), "discarded"],
      ["200 whose body isn't JSON", () => new Response("done", { status: 200 }), "discarded"],
      ["404: already gone, or another person's upload", () => Response.json({ error: "No such upload." }, { status: 404 }), "gone"],
      ["409 live", () => Response.json({ error: "This video is live on a lesson and can't be cancelled.", code: "live" }, { status: 409 }), "live"],
      ["401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), "signed_out"],
      ["409 with another code", () => Response.json({ error: "Conflict.", code: "replaced" }, { status: 409 }), "failed"],
      ["409 with no code", () => Response.json({ error: "Conflict." }, { status: 409 }), "failed"],
      ["409 whose body isn't JSON", () => new Response("live", { status: 409 }), "failed"],
      ["409 whose body is a list", () => Response.json([{ code: "live" }], { status: 409 }), "failed"],
      ["409 whose code is live only on its prototype", () => conflictWith(Object.create({ code: "live" })), "failed"],
      ["409 whose body is null", () => conflictWith(null), "failed"],
      ["500 whose body says live, which only a 409 is read for", () => Response.json({ error: "Conflict.", code: "live" }, { status: 500 }), "failed"],
      ["202, which the route never sends", () => Response.json({ status: "deleting" }, { status: 202 }), "failed"],
      ["400", () => Response.json({ error: "Invalid upload id." }, { status: 400 }), "failed"],
      ["403", () => Response.json({ error: "Forbidden" }, { status: 403 }), "failed"],
      ["429", () => Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "7" } }), "failed"],
      ["500", () => Response.json({ error: "Lecture video is not available right now." }, { status: 500 }), "failed"],
    ];
    const results = await Promise.all(rows.map(async ([label, respond]) => [label, await discardWith(respond)]));
    expect(results).toEqual(rows.map(([label, , answer]) => [label, answer]));
  });

  it("never throws: no answer, a fetch that throws, a body that fails or an id it refuses all give failed", async () => {
    const signal = new AbortController().signal;
    const rejecting: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    const failingBody = (): Response => ({ status: 409, ok: false, json: () => Promise.reject(new TypeError("terminated")) }) as unknown as Response;
    await expect(requestDiscard(ASSET, signal, rejecting, LIMIT_MS)).resolves.toBe("failed");
    await expect(requestDiscard(ASSET, signal, throwing, LIMIT_MS)).resolves.toBe("failed");
    await expect(discardWith(failingBody)).resolves.toBe("failed");
    // An id the path refuses is never asked for.
    const refused = answering(() => Response.json({ status: "deleting" }));
    await expect(requestDiscard("not-a-uuid", signal, refused.fetchFn, LIMIT_MS)).resolves.toBe("failed");
    expect(refused.calls).toHaveLength(0);
  });

  it("gives up after its time limit, and when the caller's signal aborts, leaving no timer", async () => {
    jest.useFakeTimers();
    const slow = unanswered();
    const answers: string[] = [];
    void requestDiscard(ASSET, new AbortController().signal, slow.fetchFn, LIMIT_MS).then((answer) => answers.push(answer));
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect([slow.calls[0][1].signal?.aborted, answers]).toEqual([false, []]);
    await jest.advanceTimersByTimeAsync(1);
    expect([slow.calls[0][1].signal?.aborted, answers, jest.getTimerCount()]).toEqual([true, ["failed"], 0]);
    // The caller's abort ends it at once, its limit with it.
    const caller = new AbortController();
    const held = unanswered();
    const answer = requestDiscard(ASSET, caller.signal, held.fetchFn, LIMIT_MS);
    caller.abort();
    await expect(answer).resolves.toBe("failed");
    expect([held.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // A signal that has aborted already sends a request that is aborted from the start.
    const gone = new AbortController();
    gone.abort();
    const late = unanswered();
    await expect(requestDiscard(ASSET, gone.signal, late.fetchFn, LIMIT_MS)).resolves.toBe("failed");
    expect([late.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // An answer in time takes its limit away.
    const prompt = answering(() => Response.json({ status: "deleting" }));
    await expect(requestDiscard(ASSET, new AbortController().signal, prompt.fetchFn, LIMIT_MS)).resolves.toBe("discarded");
    expect(jest.getTimerCount()).toBe(0);
  });
});
