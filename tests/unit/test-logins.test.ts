jest.mock("@/lib/server/db", () => ({
  db: { query: jest.fn() },
  roleForEmail: jest.fn(() => "employee"),
  ADMIN_EMAIL: "admin@example.test",
}));
jest.mock("@/lib/server/email", () => ({ skipEmailVerification: () => false, sendWelcomeEmail: jest.fn() }));
jest.mock("@/lib/server/activity", () => ({ recordLogin: jest.fn() }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));

const ONE_CLICK_LOGINS = ["dev-admin", "dev-student", "dev-tutor", "dev-uni-admin"];
const env = process.env as Record<string, string | undefined>;
const savedNodeEnv = env.NODE_ENV;

// Before NextAuth processes them, a credentials provider's own id sits in its options.
const providerId = (p: unknown) => (p as { options?: { id?: string } }).options?.id ?? (p as { id: string }).id;

function providerIdsUnder(nodeEnv: string): string[] {
  env.NODE_ENV = nodeEnv;
  let ids: string[] = [];
  jest.isolateModules(() => {
    const { authOptions } = require("@/lib/auth/auth") as typeof import("@/lib/auth/auth");
    ids = authOptions.providers.map(providerId);
  });
  return ids;
}

afterEach(() => {
  env.NODE_ENV = savedNodeEnv;
});

describe("one-click test logins", () => {
  it("are never registered by a production build", () => {
    const ids = providerIdsUnder("production");
    expect(ids).toContain("view-as"); // the module loaded and built its providers
    for (const id of ONE_CLICK_LOGINS) expect(ids).not.toContain(id);
  });

  it("are all registered in a development copy", () => {
    expect(providerIdsUnder("development")).toEqual(expect.arrayContaining(ONE_CLICK_LOGINS));
  });
});
