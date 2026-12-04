// scripts/migrate.js runs on every Replit pull (scripts/post-merge.sh runs it after each merge), so every
// statement in it runs again with each deploy. One of them turned every waiting request to join a university
// or company into a membership with no admin's approval, although the app has asked for that approval since
// 775583a (plan task HF9). The file is read as text here and never run.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const migrate = readFileSync(join(__dirname, "..", "..", "scripts", "migrate.js"), "utf8");

describe("the database migration and join requests", () => {
  it("never approves a waiting join request", () => {
    expect(migrate).not.toMatch(/university_status\s*=\s*'pending'/i);
    expect(migrate).not.toMatch(/SET\s+university_status\s*=\s*'active'/i);
  });
});
