// xhrPutPart (plan task 3.1): one part's PUT to its presigned URL through XMLHttpRequest, which
// reports upload progress, as fetch can't. Node has no XHR, so these tests drive a stand-in that
// writes down what it was told to do and fires the events a real one fires.
import { type PutAnswer, xhrPutPart } from "@/lib/media/part-put";
import { loose } from "./fixtures/errors";

const URL_1 = "https://test-originals.s3.us-east-2.amazonaws.com/dev-test/assets/x/source.webm?partNumber=1&X-Amz-Signature=ab12";

/** A browser's XMLHttpRequest, as far as one PUT goes. */
class FakeXhr {
  readonly upload: { onprogress: ((event: { readonly loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  withCredentials = false;
  status = 0;
  readonly calls: unknown[][] = [];
  private etag: string | null = null;

  open(...args: unknown[]): void {
    this.calls.push(["open", ...args]);
  }

  send(...args: unknown[]): void {
    this.calls.push(["send", ...args]);
  }

  setRequestHeader(...args: unknown[]): void {
    this.calls.push(["setRequestHeader", ...args]);
  }

  getResponseHeader(name: string): string | null {
    return name.toLowerCase() === "etag" ? this.etag : null;
  }

  abort(): void {
    this.calls.push(["abort"]);
    this.onabort?.();
  }

  /** S3's answer arriving. */
  answer(status: number, etag: string | null): void {
    this.status = status;
    this.etag = etag;
    this.onload?.();
  }
}

/** One PUT through a fresh stand-in, with what it was given and how it ended. */
function putOne(signal: AbortSignal = new AbortController().signal) {
  const made: FakeXhr[] = [];
  const sent: number[] = [];
  const body = new Blob(["part"]);
  const put = xhrPutPart(() => {
    const xhr = new FakeXhr();
    made.push(xhr);
    return loose<XMLHttpRequest>(xhr);
  });
  const answer = put(URL_1, body, (bytes) => sent.push(bytes), signal);
  return { made, xhr: (): FakeXhr => made[0], sent, body, answer };
}

describe("xhrPutPart", () => {
  it("no headers and no credentials", async () => {
    const { xhr, body, answer } = putOne();
    expect(xhr().calls).toEqual([["open", "PUT", URL_1], ["send", body]]);
    // The very slice it was given: a sliced Blob's type is empty, so no Content-Type goes out.
    expect(xhr().calls[1][1]).toBe(body);
    expect(xhr().withCredentials).toBe(false);
    xhr().answer(200, '"etag-1"');
    await answer;
    expect(xhr().withCredentials).toBe(false);
    expect(xhr().calls.filter(([name]) => name === "setRequestHeader")).toEqual([]);
  });

  it("status and ETag", async () => {
    const stored = putOne();
    stored.xhr().answer(200, '"9b2cf535f27731c974343645a3985328"');
    await expect(stored.answer).resolves.toEqual({ kind: "answered", status: 200, etag: '"9b2cf535f27731c974343645a3985328"' });
    const refused = putOne();
    refused.xhr().answer(403, null);
    await expect(refused.answer).resolves.toEqual({ kind: "answered", status: 403, etag: null });
  });

  it("bytes sent", async () => {
    const { xhr, sent, answer } = putOne();
    for (const loaded of [0, 65_536, 1_048_576, 5_242_880]) xhr().upload.onprogress?.({ loaded });
    expect(sent).toEqual([0, 65_536, 1_048_576, 5_242_880]);
    xhr().answer(200, '"etag-1"');
    await answer;
  });

  it("failed on an error or a timeout", async () => {
    const offline = putOne();
    offline.xhr().onerror?.();
    await expect(offline.answer).resolves.toEqual({ kind: "failed" });
    const slow = putOne();
    slow.xhr().ontimeout?.();
    await expect(slow.answer).resolves.toEqual({ kind: "failed" });
  });

  it("abort, including an already-aborted signal", async () => {
    const caller = new AbortController();
    const running = putOne(caller.signal);
    caller.abort();
    expect(running.xhr().calls.map(([name]) => name)).toEqual(["open", "send", "abort"]);
    await expect(running.answer).resolves.toEqual({ kind: "aborted" });
    // Already aborted: no request is made at all.
    const early = putOne(caller.signal);
    expect(early.made).toEqual([]);
    await expect(early.answer).resolves.toEqual({ kind: "aborted" });
  });

  it("no listener left", async () => {
    const endings: readonly (readonly [string, (xhr: FakeXhr) => void, PutAnswer])[] = [
      ["load", (xhr) => xhr.answer(204, '"etag-1"'), { kind: "answered", status: 204, etag: '"etag-1"' }],
      ["error", (xhr) => xhr.onerror?.(), { kind: "failed" }],
      ["timeout", (xhr) => xhr.ontimeout?.(), { kind: "failed" }],
      ["abort", (xhr) => xhr.abort(), { kind: "aborted" }],
    ];
    for (const [, end, result] of endings) {
      const caller = new AbortController();
      const added = jest.spyOn(caller.signal, "addEventListener");
      const removed = jest.spyOn(caller.signal, "removeEventListener");
      const { xhr, answer } = putOne(caller.signal);
      end(xhr());
      // It settles once: a later event, or the caller aborting afterwards, changes nothing.
      xhr().onerror?.();
      caller.abort();
      await expect(answer).resolves.toEqual(result);
      expect(added.mock.calls).toStrictEqual([["abort", expect.any(Function)]]);
      expect(removed.mock.calls).toStrictEqual([["abort", added.mock.calls[0][1]]]);
      expect(xhr().calls.filter(([name]) => name === "abort").length).toBe(result.kind === "aborted" ? 1 : 0);
    }
  });
});
