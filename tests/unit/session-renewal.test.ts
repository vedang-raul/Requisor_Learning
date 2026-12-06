// What renews the session, and what doesn't (plan task 3.4's check). The session is a JWT with a
// one-hour maxAge (auth.ts). next-auth's own session read, which GET /api/auth/session runs and
// the inactivity guard's getSession() reaches, encodes it again for another hour and sets the
// cookie again. The one-argument getServerSession, the only form in src (requireAccess reaches it
// through currentAccess, and many routes call it directly), hands next-auth a response that drops
// its cookies, so no API call renews the session. The first three are premises 3.4 relies on, true
// before it; the last holds the guard's renewals to the session's hour. The mocks and options are
// session-revocation.test.ts's.
jest.mock("@/lib/server/db", () => ({
  db: { query: jest.fn() },
  roleForEmail: jest.fn(() => "employee"),
  ADMIN_EMAIL: "admin@example.com",
}));
jest.mock("@/lib/server/email", () => ({
  skipEmailVerification: () => false,
  sendWelcomeEmail: jest.fn(),
}));
jest.mock("@/lib/auth/turnstile", () => ({
  verifyTurnstile: jest.fn().mockResolvedValue({ success: true }),
}));
jest.mock("bcryptjs", () => ({
  hash: jest.fn().mockResolvedValue("new-password-hash"),
}));

// The one-argument form reads the request through next/headers (next-auth/next/index.js:109-115);
// activity.ts, which auth.ts loads, imports headers from it too.
const mockCookieSet = jest.fn();
const mockCookieGetAll = jest.fn((): { name: string; value: string }[] => []);
jest.mock("next/headers", () => ({
  headers: () => new Headers(),
  cookies: () => ({ getAll: mockCookieGetAll, set: mockCookieSet }),
}));

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getServerSession, type NextAuthOptions } from "next-auth";
import { decode, encode } from "next-auth/jwt";
import { authOptions } from "@/lib/auth/auth";
import { db } from "@/lib/server/db";

const SRC = join(__dirname, "..", "..", "src");

/** Every code file under the folder, at any depth. */
function codeFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return codeFiles(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [path] : [];
  });
}

const query = db.query as jest.Mock;
const secret = "isolated-session-renewal-test-secret";
const logger = { error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
const options: NextAuthOptions = { ...authOptions, secret, logger };
const COOKIE = "next-auth.session-token";
const TUTOR = {
  id: 101, email: "tutor@example.com", role: "tutor", name: "Test Tutor", session_version: 0,
  university_id: null, university_status: null, university_name: null,
};

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** The tutor's session cookie, with maxAge seconds left and its activity stamped lastActivity. */
function sessionToken(maxAge: number, lastActivity: number): Promise<string> {
  return encode({
    secret,
    maxAge,
    token: { email: TUTOR.email, uid: "101", role: "tutor", sessionVersion: 0, lastActivity, accessCheckedAt: nowSeconds() },
  });
}

/** next-auth's own session read, through the pages form, whose response keeps the cookies it is given. */
async function sessionRead(value: string) {
  const response = { getHeader: jest.fn(), setHeader: jest.fn() };
  const result = await getServerSession(
    { headers: {}, cookies: { [COOKIE]: value } } as never,
    response as never,
    options,
  );
  return { result, response };
}

/** The session cookie the read set, as its Set-Cookie line. */
function setSessionCookie(response: { setHeader: jest.Mock }): string {
  const lines = response.setHeader.mock.calls
    .filter(([name]) => name === "Set-Cookie")
    .flatMap(([, value]: [string, string[]]) => value);
  const found = lines.filter((line) => line.startsWith(`${COOKIE}=`));
  expect(found).toHaveLength(1);
  return found[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  query.mockReset().mockResolvedValue({ rows: [{ ...TUTOR }] });
  mockCookieGetAll.mockReset().mockReturnValue([]);
});

describe("renewing the session", () => {
  it("next-auth's session read renews the session for an hour from now and stamps its activity", async () => {
    const value = await sessionToken(2 * 60, nowSeconds() - 50 * 60);
    const { result, response } = await sessionRead(value);
    expect(result?.user.id).toBe("101");
    const line = setSessionCookie(response);
    const renewed = await decode({ secret, token: line.slice(COOKIE.length + 1, line.indexOf(";")) });
    const now = nowSeconds();
    expect(Math.abs(Number(renewed?.exp) - (now + 3600))).toBeLessThanOrEqual(5);
    expect(Math.abs(Number(renewed?.lastActivity) - now)).toBeLessThanOrEqual(5);
    const expires = Date.parse(/; Expires=([^;]+)/.exec(line)?.[1] ?? "");
    expect(Math.abs(expires - (Date.now() + 3600 * 1000))).toBeLessThanOrEqual(5000);
  });

  it("a session not renewed within its hour is gone at the next read, and its cookie is cleared", async () => {
    const value = await sessionToken(-60, nowSeconds() - 61 * 60);
    const { result, response } = await sessionRead(value);
    expect(result).toBeNull();
    const line = setSessionCookie(response);
    expect(line.startsWith(`${COOKIE}=;`)).toBe(true);
    expect(line).toContain("Max-Age=0");
  });

  it("the one-argument form every route uses writes no cookie, so route handlers never renew the session", async () => {
    // Every session read in src is this one form, comments included.
    const reads = codeFiles(SRC).flatMap((file) => readFileSync(file, "utf8").match(/getServerSession\([^)]*\)/g) ?? []);
    expect(reads.length).toBeGreaterThan(0);
    expect([...new Set(reads)]).toEqual(["getServerSession(authOptions)"]);
    const value = await sessionToken(2 * 60, nowSeconds() - 50 * 60);
    mockCookieGetAll.mockReturnValue([{ name: COOKIE, value }]);
    const result = await getServerSession(options);
    expect(result?.user.id).toBe("101");
    // The whole session read ran, the jwt callback's database check included, and its renewed
    // cookie went to a response that drops it. next-auth 4.24.15 never calls set here; that check
    // is for an upgrade that writes the cookie through next/headers.
    expect(query).toHaveBeenCalledTimes(1);
    expect(mockCookieSet).not.toHaveBeenCalled();
  });

  it("the guard renews at least six times within the session's hour", () => {
    // Loaded here alone, with no type import, so only this case fails while the module is missing.
    const { KEEP_ALIVE_MS } = jest.requireActual("@/lib/session/inactivity") as { KEEP_ALIVE_MS: number };
    const maxAgeSeconds = authOptions.session?.maxAge;
    if (maxAgeSeconds === undefined) throw new Error("authOptions sets no session maxAge");
    expect(Math.floor((maxAgeSeconds * 1000) / KEEP_ALIVE_MS)).toBeGreaterThanOrEqual(6);
  });
});
