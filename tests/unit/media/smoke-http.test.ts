import { discardBody, exposesEtag, fetchWithin, SMOKE_ORIGIN } from "../../smoke/smoke-http";

// The smoke run's HTTP helpers (plan task 1.13): the origin it acts as, fetch with a deadline,
// dropping a reply's body, and whether a part reply lets the app read its ETag.

describe("SMOKE_ORIGIN", () => {
  it("is the app's dev origin, the first one the buckets' CORS rules name", () => {
    expect(SMOKE_ORIGIN).toBe("http://localhost:3000");
  });
});

describe("fetchWithin", () => {
  it("passes the request through with a signal that ends it after the given time", async () => {
    const seen: { readonly url: string; readonly init: RequestInit }[] = [];
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      seen.push({ url, init });
      return new Response("ok");
    };
    const reply = await fetchWithin(fetch, "https://example.invalid/x", { method: "PUT", headers: { origin: SMOKE_ORIGIN } }, 5);
    expect(await reply.text()).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://example.invalid/x");
    expect(seen[0].init).toMatchObject({ method: "PUT", headers: { origin: SMOKE_ORIGIN } });
    const signal = seen[0].init.signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).name).toBe("TimeoutError");
  });
});

describe("discardBody", () => {
  it("cancels a reply's body unread", async () => {
    const reply = new Response("a body nobody reads");
    await discardBody(reply);
    expect(reply.bodyUsed).toBe(true);
  });

  it("does nothing for a reply without a body", async () => {
    await expect(discardBody(new Response(null, { status: 204 }))).resolves.toBeUndefined();
  });

  it("ignores a body that something else is already reading", async () => {
    const reply = new Response("locked");
    reply.body?.getReader();
    await expect(discardBody(reply)).resolves.toBeUndefined();
  });
});

describe("exposesEtag", () => {
  it("is true when the reply lets the app's origin read ETag", () => {
    expect(exposesEtag(new Headers({ "access-control-allow-origin": SMOKE_ORIGIN, "access-control-expose-headers": "ETag" }))).toBe(true);
    expect(exposesEtag(new Headers({ "access-control-allow-origin": "*", "access-control-expose-headers": "x-amz-request-id, etag" })))
      .toBe(true);
  });

  it.each([
    ["no CORS headers", {}],
    ["another origin", { "access-control-allow-origin": "http://localhost:5000", "access-control-expose-headers": "ETag" }],
    ["ETag not exposed", { "access-control-allow-origin": SMOKE_ORIGIN, "access-control-expose-headers": "Content-Length" }],
  ])("is false with %s", (_label, headers) => {
    expect(exposesEtag(new Headers(headers))).toBe(false);
  });
});
