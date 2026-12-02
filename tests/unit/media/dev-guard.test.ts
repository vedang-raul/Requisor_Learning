import { mediaRequestAllowed } from "@/lib/server/media/dev-guard";

const withHost = (host: string) => new Request("http://localhost:3000/api/media/uploads/", { headers: { host } });
const PRODUCTION = { NODE_ENV: "production" };
const DEV_LOCAL = { NODE_ENV: "development", MEDIA_DEV_LOOPBACK: "1" };

describe("media routes in development answer only on this machine", () => {
  it("leaves production to each route's own checks", () => {
    expect(mediaRequestAllowed(withHost("learning.example.edu"), PRODUCTION)).toBe(true);
  });

  it("refuses a dev server that npm run dev:local did not start", () => {
    expect(mediaRequestAllowed(withHost("localhost:3000"), { NODE_ENV: "development" })).toBe(false);
    expect(mediaRequestAllowed(withHost("localhost:3000"), { NODE_ENV: "test" })).toBe(false);
    expect(mediaRequestAllowed(withHost("localhost:3000"), { NODE_ENV: "development", MEDIA_DEV_LOOPBACK: "true" })).toBe(false);
  });

  it.each(["localhost:3000", "127.0.0.1:3000", "LOCALHOST:3000", "[::1]:3000", "localhost"])(
    "allows a request addressed to %s",
    (host) => {
      expect(mediaRequestAllowed(withHost(host), DEV_LOCAL)).toBe(true);
    },
  );

  it.each([
    "evil.example:3000", // a DNS-rebinding page keeps its own host name
    "localhost.evil.example",
    "127.0.0.1.nip.io",
    "192.168.1.20:3000",
    "localhost:3000:evil.example",
    "localhost.:3000",
    "",
  ])("refuses a request addressed to %j", (host) => {
    expect(mediaRequestAllowed(withHost(host), DEV_LOCAL)).toBe(false);
  });

  it("refuses a request without a Host header", () => {
    expect(mediaRequestAllowed({ headers: new Headers() }, DEV_LOCAL)).toBe(false);
  });

  it("reads this server's own environment when the route passes none", () => {
    const saved = process.env.MEDIA_DEV_LOOPBACK;
    try {
      delete process.env.MEDIA_DEV_LOOPBACK;
      expect(mediaRequestAllowed(withHost("localhost:3000"))).toBe(false); // Jest runs with NODE_ENV=test
      process.env.MEDIA_DEV_LOOPBACK = "1";
      expect(mediaRequestAllowed(withHost("localhost:3000"))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.MEDIA_DEV_LOOPBACK;
      else process.env.MEDIA_DEV_LOOPBACK = saved;
    }
  });
});
