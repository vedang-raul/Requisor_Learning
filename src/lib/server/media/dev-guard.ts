/**
 * Media routes call AWS with the keys in this server's environment. A dev
 * server listens on every network interface by default, and its one-click test
 * logins need no password, so outside production the media routes run only when
 * `npm run dev:local` started the server (bound to 127.0.0.1; it sets
 * MEDIA_DEV_LOOPBACK=1 for that process alone) and the request is addressed to
 * this machine. The Host check stops DNS-rebinding pages, whose requests carry
 * their own host name. Never set MEDIA_DEV_LOOPBACK in .env.local: that switches
 * the check off.
 */
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

type Env = Record<string, string | undefined>;

export function mediaRequestAllowed(request: Pick<Request, "headers">, env: Env = process.env): boolean {
  if (env.NODE_ENV === "production") return true;
  if (env.MEDIA_DEV_LOOPBACK !== "1") return false;
  const host = request.headers.get("host");
  return host !== null && LOOPBACK_HOST.test(host.trim().toLowerCase());
}
