jest.mock("next-auth/jwt", () => ({
  getToken: jest.fn(),
}));

import { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { middleware } from "@/middleware";
import { TEST_MEDIA_ENV } from "./media/fixtures/config";
import { isolateAwsEnvironment } from "./media/fixtures/s3";

const mockedGetToken = getToken as jest.Mock;
const originalEnv = process.env;

function request(path: string) {
  return new NextRequest(`https://learning.example${path}`);
}

beforeEach(() => {
  jest.resetAllMocks();
  process.env = { ...originalEnv };
});

afterEach(() => { process.env = originalEnv; });

describe("Python worker security policy", () => {
  it("restricts JavaScript eval permission to its worker response", async () => {
    const worker = await middleware(request("/js-worker.js"));
    expect(worker.headers.get("Content-Security-Policy")).toContain("'unsafe-eval'");
    expect(worker.headers.get("Content-Security-Policy")).not.toContain("cdn.jsdelivr.net");
    const page = await middleware(request("/"));
    expect(page.headers.get("Content-Security-Policy")).not.toContain("'unsafe-eval'");
  });
  it("allows the pinned runtime CDN and WebAssembly only on the worker response", async () => {
    const response = await middleware(request("/pyodide-worker.js"));
    const policy = response.headers.get("Content-Security-Policy")!;
    expect(policy).toContain("https://cdn.jsdelivr.net");
    expect(policy).toContain("'wasm-unsafe-eval'");
    expect(policy).not.toContain("'unsafe-eval'");
    const page = await middleware(request("/"));
    expect(page.headers.get("Content-Security-Policy")).not.toContain("cdn.jsdelivr.net");
    expect(page.headers.get("Content-Security-Policy")).not.toContain("'wasm-unsafe-eval'");
  });
});

describe("public login origin", () => {
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: "production", NEXTAUTH_URL: "https://learning.requisor.io" };
  });

  it("redirects Alma login to the configured origin, without caching", async () => {
    const response = await middleware(new NextRequest("https://alma.requisor.io/login/tutors-login/?callbackUrl=%2Fapp%2Ftutor%2F"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://learning.requisor.io/login/tutors-login/?callbackUrl=%2Fapp%2Ftutor%2F");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("uses the proxy's public host without looping on the callback domain", async () => {
    const response = await middleware(new NextRequest("http://localhost:5000/login/learners-login/", {
      headers: { "x-forwarded-host": "learning.requisor.io", host: "localhost:5000" },
    }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("content-security-policy")).toContain("'strict-dynamic'");
  });

  it("redirects an alias forwarded by the proxy to the configured origin", async () => {
    const response = await middleware(new NextRequest("http://localhost:5000/login/learners-login/", {
      headers: { "x-forwarded-host": "alma.requisor.io", host: "localhost:5000" },
    }));
    expect(response.headers.get("location")).toBe("https://learning.requisor.io/login/learners-login/");
  });
});

describe("admin route middleware", () => {
  it("redirects visitors without a session to sign in", async () => {
    mockedGetToken.mockResolvedValue(null);

    const response = await middleware(request("/app/admin/"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://learning.example/?callbackUrl=%2Fapp%2Fadmin%2F"
    );
  });

  it("redirects authenticated employees away from the admin panel", async () => {
    mockedGetToken.mockResolvedValue({ role: "employee" });

    const response = await middleware(request("/app/admin/"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://learning.example/app/dashboard/");
  });

  it("allows an authenticated admin to continue", async () => {
    mockedGetToken.mockResolvedValue({ role: "admin" });

    const response = await middleware(request("/app/admin/"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets signed-in people who aren't waiting for approval use other app pages", async () => {
    mockedGetToken.mockResolvedValue({ role: "employee", pending: false });

    const response = await middleware(request("/app/dashboard/"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("does not inspect session cookies for public pages", async () => {
    const response = await middleware(request("/"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(mockedGetToken).not.toHaveBeenCalled();
  });
});

describe("people waiting to join a university", () => {
  beforeEach(() => mockedGetToken.mockResolvedValue({ role: "employee", pending: true }));

  it("sends every app page to the waiting page", async () => {
    for (const path of ["/app/dashboard/", "/app/learn/?course=x", "/app/tutor/", "/app"]) {
      const response = await middleware(request(path));
      expect(response.status).toBe(307);
      // Next keeps the request's trailing-slash style; both reach the same page.
      expect(response.headers.get("location")).toMatch(/^https:\/\/learning\.example\/pending\/?$/);
    }
  });

  it("answers every data API with 403", async () => {
    for (const path of ["/api/courses/", "/api/assignment", "/api/chat", "/api/me", "/api/authority"]) {
      const response = await middleware(request(path));
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ code: "pending_approval" });
    }
  });

  it("still lets them reach sign-in/out, the waiting page and public endpoints", async () => {
    for (const path of ["/pending/", "/api/auth/session", "/api/auth/signout", "/api/branding", "/api/health"]) {
      const response = await middleware(request(path));
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  });
});

describe("embeddable protected files", () => {
  it("allows the same site to frame tutor submission files with a trailing slash", async () => {
    const response = await middleware(
      request("/api/tutor/assignment-submissions/file/?submissionId=1&inline=1")
    );

    const csp = response.headers.get("content-security-policy");
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("frame-ancestors 'none'");
  });
});

describe("content security policy", () => {
  it("allows nonce-trusted scripts to load the YouTube IFrame API", async () => {
    const response = await middleware(request("/app/learn/"));
    const csp = response.headers.get("content-security-policy");

    expect(csp).toMatch(/script-src[^;]*'nonce-[^']+'/);
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).toContain("frame-src 'self' blob: https://www.youtube.com");
  });
});

describe("search indexing headers", () => {
  it.each(["/app/dashboard/", "/api/speech/", "/login/", "/reset-password/"])(
    "marks %s as non-indexable without changing the CSP",
    async path => {
      const response = await middleware(request(path));
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(response.headers.get("content-security-policy")).toContain("'strict-dynamic'");
    },
  );

  it.each(["/", "/student-lms/", "/robots.txt", "/sitemap.xml", "/social-image/"])(
    "does not exclude public SEO resource %s",
    async path => {
      const response = await middleware(request(path));
      expect(response.headers.get("x-robots-tag")).toBeNull();
    },
  );
});

// The browser uploads lecture video straight to the originals bucket and plays it from the
// delivery bucket (plan task 2.10), so those exact origins join the page policy when the media
// pipeline is on, and nothing else changes. TEST_MEDIA_ENV's NODE_ENV is "test", as Jest's is,
// so script-src is the same with the media settings and without them.
describe("media hosts in the content security policy", () => {
  const ORIGINALS = "https://test-originals.s3.us-east-2.amazonaws.com";
  const DELIVERY = "https://test-delivery.s3.us-east-2.amazonaws.com";
  const MEDIA_ON: Readonly<Record<string, string | undefined>> = { ...TEST_MEDIA_ENV, MEDIA_PIPELINE: "on" };

  isolateAwsEnvironment();
  beforeEach(() => { delete process.env.MEDIA_PIPELINE; });

  function useEnv(changes: Readonly<Record<string, string | undefined>>): void {
    for (const [name, value] of Object.entries(changes)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  /** The policy's directives by name for the page at path, with the nonce blanked so two policies compare. */
  async function pagePolicy(path = "/"): Promise<Readonly<Record<string, string>>> {
    const response = await middleware(request(path));
    const header = response.headers.get("content-security-policy") ?? "";
    return Object.fromEntries(header.split("; ").map((directive) => {
      const text = directive.replace(/'nonce-[^']+'/, "'nonce'");
      return [text.split(" ")[0], text];
    }));
  }

  it("adds both bucket origins to connect-src and the delivery origin to media-src, and nothing else", async () => {
    const today = await pagePolicy();
    useEnv(MEDIA_ON);
    const policy = await pagePolicy();
    expect(policy).toEqual({
      ...today,
      "connect-src": `${today["connect-src"]} ${ORIGINALS} ${DELIVERY}`,
      "media-src": `${today["media-src"]} ${DELIVERY}`,
    });
    expect(policy["worker-src"]).toBe("worker-src 'self'");
  });

  it.each<readonly [string, Readonly<Record<string, string | undefined>>]>([
    ["MEDIA_PIPELINE is unset", { MEDIA_PIPELINE: undefined }],
    ["MEDIA_PIPELINE is ON", { MEDIA_PIPELINE: "ON" }],
    ["MEDIA_PIPELINE is off", { MEDIA_PIPELINE: "off" }],
    ["a bucket adds a host after a space", { MEDIA_DELIVERY_BUCKET: "test-delivery https://evil.example" }],
    ["a bucket adds a directive after a semicolon", { MEDIA_DELIVERY_BUCKET: "test-delivery; script-src *" }],
    ["the Region is outside the US", { AWS_REGION: "eu-west-1" }],
    ["the Region adds a directive after a semicolon", { AWS_REGION: "us-east-2; script-src *" }],
  ])("leaves the policy as it is today when %s", async (_label, change) => {
    const today = await pagePolicy();
    useEnv({ ...MEDIA_ON, ...change });
    expect(await pagePolicy()).toEqual(today);
    // The same settings without the change do add the hosts, so the change is what kept them out.
    useEnv(MEDIA_ON);
    expect((await pagePolicy())["media-src"]).toBe(`${today["media-src"]} ${DELIVERY}`);
  });

  // hls.js plays lecture video through a MediaSource blob: URL (it sets the video's source to
  // URL.createObjectURL(mediaSource)), so the lesson page's media-src keeps blob: with the pipeline
  // on. With it off, blob: still carries a tutor's local recording preview and subtitle tracks, so
  // it never moves behind the pipeline switch (plan task 4.2.2).
  it("media-src keeps blob: with the pipeline off", async () => {
    // Every media setting but the switch, so the missing delivery host shows the switch keeps it out.
    useEnv({ ...MEDIA_ON, MEDIA_PIPELINE: undefined });
    const sources = (await pagePolicy("/app/learn/"))["media-src"].split(" ").slice(1);
    expect(sources).toEqual(expect.arrayContaining(["'self'", "blob:"]));
    expect(sources).not.toContain(DELIVERY);
  });

  it("media-src keeps blob: with the pipeline on", async () => {
    useEnv(MEDIA_ON);
    const sources = (await pagePolicy("/app/learn/"))["media-src"].split(" ").slice(1);
    expect(sources).toEqual(expect.arrayContaining(["blob:", DELIVERY]));
  });

  /**
   * Every directive of the given name in the policy for the page at path, read as a browser reads
   * the header: split at each semicolon, trimmed, and named without regard to case. A browser obeys
   * the first directive of a name and ignores any later one, while pagePolicy keeps the last, so
   * the pins below also hold the policy to a single directive of each name.
   */
  async function directivesNamed(name: string, path: string, run: typeof middleware = middleware): Promise<readonly string[]> {
    const response = await run(request(path));
    const header = response.headers.get("content-security-policy") ?? "";
    return header.split(";").map((directive) => directive.trim())
      .filter((directive) => directive.split(/\s+/)[0].toLowerCase() === name);
  }

  // Where lesson video may load from, whole and in order (plan task F2N-b, board F2N item 3).
  // hls.js fetches playlists, keys and segments with XHR, which connect-src governs, and hands the
  // element only a blob: URL; media-src governs what the element loads itself, that blob: URL now
  // and Safari's own HLS where hls.js can't run (task 4.3). The tests above compare with today's
  // policy or look for single sources, so a source added to either directive in src/middleware.ts
  // passes them all. Here adding, removing or moving one fails.
  it("pins the whole media-src with the pipeline off", async () => {
    // Every media setting but the switch, as in the blob: test above, so the switch alone keeps the delivery host out.
    useEnv({ ...MEDIA_ON, MEDIA_PIPELINE: undefined });
    expect(await directivesNamed("media-src", "/app/learn/")).toEqual(["media-src 'self' blob: https://*.heygen.ai https://*.heygen.com"]);
  });

  it("pins the whole media-src with the pipeline on", async () => {
    useEnv(MEDIA_ON);
    expect(await directivesNamed("media-src", "/app/learn/")).toEqual([
      `media-src 'self' blob: https://*.heygen.ai https://*.heygen.com ${DELIVERY}`,
    ]);
  });

  // The rest of connect-src is Google sign-in and Turnstile. RECORDING_UPLOAD_URL adds its origin
  // when set, so it is unset here, whatever the machine running the tests has.
  const GOOGLE_AND_TURNSTILE = "https://accounts.google.com https://oauth2.googleapis.com https://challenges.cloudflare.com";

  it("pins the whole connect-src with the pipeline off", async () => {
    useEnv({ ...MEDIA_ON, MEDIA_PIPELINE: undefined, RECORDING_UPLOAD_URL: undefined });
    expect(await directivesNamed("connect-src", "/app/learn/")).toEqual([`connect-src 'self' ${GOOGLE_AND_TURNSTILE}`]);
  });

  it("pins the whole connect-src with the pipeline on", async () => {
    useEnv({ ...MEDIA_ON, RECORDING_UPLOAD_URL: undefined });
    expect(await directivesNamed("connect-src", "/app/learn/")).toEqual([
      `connect-src 'self' ${GOOGLE_AND_TURNSTILE} ${ORIGINALS} ${DELIVERY}`,
    ]);
  });

  // The same four pins in production (plan task F2N-c; F2c part 2, NOTE 4). Jest runs the ones
  // above under NODE_ENV "test", and script-src already reads NODE_ENV, so a source added the same
  // way to media-src or connect-src would reach only the live policy and pass them all. A flag read
  // once, when a module loads, would too: the middleware imported at the top of this file loaded
  // under "test", while the production build inlines NODE_ENV in every module. So each pin loads
  // its own copy, with fresh copies of everything it imports, after setting the environment. The
  // live site runs on Replit with REPLIT_DEPLOYMENT set, and this repo reads it and VERCEL_ENV as
  // production too (src/lib/server/base-url.ts), so both are set as well. For /app/learn/,
  // production changes nothing else: the session cookie's name, which the mocked getToken ignores,
  // and the login redirect, which acts on /login paths only. Each also checks that script-src has
  // dropped 'unsafe-eval', so the copy read the environment it was loaded under.
  const PRODUCTION: Readonly<Record<string, string | undefined>> = {
    NODE_ENV: "production", REPLIT_DEPLOYMENT: "1", VERCEL_ENV: "production", RECORDING_UPLOAD_URL: undefined,
  };

  /** A copy of the middleware loaded now, with its own copies of its imports, so it reads the environment as it is now. */
  function loadedNow(): typeof middleware {
    let loaded!: typeof middleware;
    jest.isolateModules(() => {
      loaded = (require("@/middleware") as typeof import("@/middleware")).middleware;
    });
    return loaded;
  }

  /** Every directive of the given name in the lesson page's policy, from a copy loaded now, once script-src shows it is production's. */
  async function inProduction(name: string): Promise<readonly string[]> {
    const live = loadedNow();
    expect(await directivesNamed("script-src", "/app/learn/", live)).toEqual([expect.not.stringContaining("'unsafe-eval'")]);
    return directivesNamed(name, "/app/learn/", live);
  }

  it("pins the whole media-src in production, pipeline off", async () => {
    useEnv({ ...MEDIA_ON, MEDIA_PIPELINE: undefined, ...PRODUCTION });
    expect(await inProduction("media-src")).toEqual(["media-src 'self' blob: https://*.heygen.ai https://*.heygen.com"]);
  });

  it("pins the whole media-src in production, pipeline on", async () => {
    useEnv({ ...MEDIA_ON, ...PRODUCTION });
    expect(await inProduction("media-src")).toEqual([
      `media-src 'self' blob: https://*.heygen.ai https://*.heygen.com ${DELIVERY}`,
    ]);
  });

  it("pins the whole connect-src in production, pipeline off", async () => {
    useEnv({ ...MEDIA_ON, MEDIA_PIPELINE: undefined, ...PRODUCTION });
    expect(await inProduction("connect-src")).toEqual([`connect-src 'self' ${GOOGLE_AND_TURNSTILE}`]);
  });

  it("pins the whole connect-src in production, pipeline on", async () => {
    useEnv({ ...MEDIA_ON, ...PRODUCTION });
    expect(await inProduction("connect-src")).toEqual([
      `connect-src 'self' ${GOOGLE_AND_TURNSTILE} ${ORIGINALS} ${DELIVERY}`,
    ]);
  });
});