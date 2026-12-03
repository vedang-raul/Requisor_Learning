import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { isResourceFileUrl } from "./lib/courses/resource-files";
import { canonicalLoginRedirect } from "./lib/courses/auth-domain";
// Loads only the media core's config and rules: this file runs on the Edge runtime.
import { mediaCspHosts } from "@/lib/server/media/csp-hosts";

/** APIs a person waiting for approval may still call: auth itself and public endpoints. */
const OPEN_WHILE_PENDING = ["/api/auth", "/api/health", "/api/branding", "/api/public", "/api/landing-chat",
  "/api/signup", "/api/verify", "/api/forgot", "/api/reset"];
const isUnder = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
export const isOpenWhilePending = (path: string) => OPEN_WHILE_PENDING.some((open) => isUnder(path, open));

/** A CSP directive with more sources after it; each is an exact origin checked before it gets here. */
const withHosts = (directive: string, hosts: readonly string[]) => [directive, ...hosts].join(" ");

/** The signed-in person's session token, or null. */
async function readSessionToken(req: NextRequest) {
  // Must mirror the cookie name used in authOptions exactly.
  // authOptions derives it from NODE_ENV, not whether the request is HTTPS —
  // so we do the same here instead of letting getToken auto-detect from the
  // request URL (which is always HTTPS behind Replit's proxy even in dev,
  // causing a cookie-name mismatch that makes getToken return null).
  const isSecure = process.env.NODE_ENV === "production";
  const cookieName = isSecure
    ? "__Secure-next-auth.session-token"
    : "next-auth.session-token";
  return getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET || process.env.SESSION_SECRET,
    cookieName,
  });
}

export async function middleware(req: NextRequest) {
  // Replit's proxy may give nextUrl an internal host; use its forwarded public
  // host for comparison only. The redirect destination is server-owned.
  const loginRedirect = canonicalLoginRedirect(
    {
      pathname: req.nextUrl.pathname,
      search: req.nextUrl.search,
      host: (req.headers.get("x-forwarded-host") || req.headers.get("host") || req.nextUrl.host)
        .split(",")[0].trim(),
      method: req.method,
    },
    process.env.NEXTAUTH_URL,
    process.env.NODE_ENV === "production",
  );
  if (loginRedirect) {
    const response = NextResponse.redirect(loginRedirect);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  }

  // The Pyodide (in-browser Python) worker is fetched as its own resource,
  // so per spec it enforces whatever CSP header THAT response carries —
  // not the strict-dynamic policy below meant for HTML documents. Scope the
  // relaxation (CDN script/connect, 'wasm-unsafe-eval' for WASM compilation)
  // to just this one path instead of loosening the app's real CSP.
  if (req.nextUrl.pathname === "/pyodide-worker.js") {
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", [
      "default-src 'self'",
      "script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'",
      "connect-src 'self' https://cdn.jsdelivr.net",
      "worker-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; "));
    return response;
  }

  // The "Hey Requisor" wake-word recogniser (vosk-browser, generated into
  // public/vosk/ by scripts/fetch-vosk-model.js) runs Emscripten WebAssembly
  // that generates code at runtime, so this one worker file — and only it —
  // allows 'unsafe-eval'/'wasm-unsafe-eval'. data: is its embedded .wasm;
  // 'self' is the speech model it downloads from this site.
  if (req.nextUrl.pathname === "/vosk/vosk-worker.js") {
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", [
      "default-src 'self'",
      "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
      "connect-src 'self' data:",
      "worker-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; "));
    return response;
  }

  // The JavaScript "Try it Yourself" worker runs learner-written code via
  // eval() in its own isolated worker realm (no DOM/document access there).
  // Same per-resource-CSP mechanism as the Pyodide worker above, scoped to
  // just 'unsafe-eval' on this one path — the main document's CSP keeps
  // 'strict-dynamic' with no eval allowed.
  if (req.nextUrl.pathname === "/js-worker.js") {
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", [
      "default-src 'self'",
      "script-src 'self' 'unsafe-eval'",
      "connect-src 'self'",
      "worker-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; "));
    return response;
  }

  // ── Per-request nonce ───────────────────────────────────────────────────
  // A fresh cryptographic nonce is generated for every HTML response.
  // Buffer.from(...).toString("base64") produces standard base64 which matches
  // the regex Next.js uses when extracting the nonce from the CSP header:
  //   /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isEmbeddableFileRoute =
    req.nextUrl.pathname.startsWith("/api/resources/") ||
    req.nextUrl.pathname.startsWith("/api/tutor/assignment-submissions/file");
  // ── Content-Security-Policy ─────────────────────────────────────────────
  // Built per-request so the nonce can be embedded.  Kept in middleware
  // (not next.config.mjs headers()) because next.config.mjs runs once at
  // build time and cannot reference a request-scoped value.
  //
  // script-src with 'strict-dynamic':
  //  • Only scripts that carry the correct nonce are initially trusted.
  //  • Any script dynamically created by a nonce-trusted script is also
  //    trusted, so Next.js's own chunk loader and VideoEmbed's runtime
  //    injection of the YouTube IFrame API (document.createElement("script"))
  //    both work without needing a host allowlist.
  //  • 'unsafe-inline' and 'unsafe-eval' are intentionally absent: an
  //    injected <script> or eval() call is blocked even if an XSS vector exists.
  //  • Host allowlists ('self', https://www.youtube.com) are superseded by
  //    'strict-dynamic' in CSP3 browsers.  They are omitted to prevent an
  //    attacker from injecting <script src="https://www.youtube.com/..."> and
  //    having it executed by an older browser that falls back to the host list.
  //
  // style-src retains 'unsafe-inline':
  //  React JSX style={{}} props produce HTML style= attributes which cannot
  //  carry a nonce.  Removing 'unsafe-inline' from style-src would block every
  //  inline-styled element in the app; that refactor is tracked separately.
  const uploadOrigin = /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test((process.env.RECORDING_UPLOAD_URL ?? "").trim())
    ? (process.env.RECORDING_UPLOAD_URL ?? "").trim().replace(/\/+$/, "")
    : null;
  // Lecture video uploads straight to the originals bucket and plays from the delivery bucket
  // (plan task 2.10). Their exact origins are added only while the media pipeline is on.
  const mediaHosts = mediaCspHosts();
  const csp = [
    "default-src 'self'",
    // The Cloudflare host is needed for the browser-loaded Turnstile API.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com${process.env.NODE_ENV !== "production" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    // challenges.cloudflare.com: Turnstile widget makes API calls from the page
    // to Cloudflare to validate challenge responses.
    // Plus, when set, the copy of this app that takes large recording uploads, and the
    // two media buckets: upload parts go to one, the player fetches segments from the other.
    withHosts(`connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com https://challenges.cloudflare.com${uploadOrigin ? ` ${uploadOrigin}` : ""}`, mediaHosts.connect),
    // Edited lesson videos preview from this app's own download route. blob:
    // lets a tutor preview their recording locally and carries subtitle tracks.
    // AI-generated lesson videos are previewed straight from the video service (src/lib/video/ai-video.ts).
    // Lecture video segments come from the media delivery bucket. hls.js plays them through a
    // MediaSource blob: URL, so blob: must stay in media-src (tests/unit/middleware.test.ts pins it).
    // blob: never goes into worker-src (below): hls.js runs without a worker (src/lib/player/hls-options.ts).
    withHosts("media-src 'self' blob: https://*.heygen.ai https://*.heygen.com", mediaHosts.media),
    // fonts.gstatic.com serves the actual Inter font binary files.
    "font-src 'self' data: https://fonts.gstatic.com",
    // challenges.cloudflare.com: Turnstile renders its challenge UI inside a
    // sandboxed iframe served from Cloudflare.
    "frame-src 'self' blob: https://www.youtube.com https://www.youtube-nocookie.com https://challenges.cloudflare.com",
    isEmbeddableFileRoute ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
    // PDF.js parses submission PDFs in a same-origin, bundled Web Worker. The
    // "Hey Requisor" recogniser runs in /vosk/vosk-worker.js, which has its own policy (above).
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com",
  ].join("; ");

  const path = req.nextUrl.pathname;

  // ── Waiting for a university's approval: no access to anything ─────────
  // Someone who asked to join a university sees only the waiting page until
  // its admin approves them: every app page redirects there, every data API
  // answers 403. Sign-in/out, sign-up and public endpoints stay reachable.
  if (isUnder(path, "/app") || (path.startsWith("/api/") && !isOpenWhilePending(path))) {
    const token = await readSessionToken(req);
    if (token?.pending === true) {
      if (path.startsWith("/api/")) {
        return Response.json(
          { error: "Your request to join is waiting for approval.", code: "pending_approval" },
          { status: 403 }
        );
      }
      const waitingUrl = req.nextUrl.clone();
      waitingUrl.pathname = "/pending/";
      waitingUrl.search = "";
      return NextResponse.redirect(waitingUrl);
    }
  }

  // ── Privileged workspace protection ─────────────────────────────────────
  const needsAdmin = path.startsWith("/app/admin");
  const needsTutorWorkspace = path.startsWith("/app/tutor");
  if (needsAdmin || needsTutorWorkspace) {
    const token = await readSessionToken(req);

    // No session at all — redirect to login.
    if (!token) {
      const loginUrl = req.nextUrl.clone();
      loginUrl.pathname = "/";
      loginUrl.searchParams.set("callbackUrl", req.nextUrl.pathname);
      return NextResponse.redirect(loginUrl);
    }

    // Admins retain catalog access; tutors additionally access their workspace.
    if ((needsAdmin && token.role !== "admin") || (needsTutorWorkspace && token.role !== "admin" && token.role !== "tutor")) {
      const dashboardUrl = req.nextUrl.clone();
      dashboardUrl.pathname = "/app/dashboard/";
      dashboardUrl.search = "";
      return NextResponse.redirect(dashboardUrl);
    }
  }

  // ── Propagate nonce ─────────────────────────────────────────────────────
  // The CSP is set on the REQUEST headers for two reasons:
  //   1. Next.js App Router reads the nonce from headers['content-security-policy']
  //      in app-render.js and stamps it onto every framework-generated <script>
  //      and <link> tag in the rendered HTML.
  //   2. x-nonce is read by src/app/layout.tsx (via next/headers) so the nonce is
  //      available for any explicit <Script nonce={nonce}> elements.
  // The CSP is also set on the RESPONSE headers so the browser enforces it.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);
  // Proposal preview pages render bare: no session, store or app data requests
  // (src/app/layout.tsx). Set only here, never taken from the visitor.
  if (path.startsWith("/p/")) requestHeaders.set("x-preview-page", "1");
  else requestHeaders.delete("x-preview-page");

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  response.headers.set("Content-Security-Policy", csp);
  // Do not expose account screens or API responses as search results.
  if (["/app", "/api", "/login", "/reset-password", "/p"].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  )) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  // Proposal preview links (/p/<code>): the code is the key, so keep it out of
  // caches and out of the Referer header that other sites receive.
  if (path.startsWith("/p/")) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "strict-origin");
  }

  return response;
}

export const config = {
  // Run on every request except Next.js internals and static assets.
  // The nonce must be present on every HTML page response; static files
  // (_next/static chunks, images, fonts) are not HTML so they don't need it.
  // The recording upload route is skipped too: middleware buffers request
  // bodies in memory, and that route streams multi-gigabyte videos through.
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|api/tutor/video-edits/[^/]+/upload|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
