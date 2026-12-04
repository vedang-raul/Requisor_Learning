// Next 16.4.2 stops a build, and the dev server, to show an upgrade notice when it thinks an AI agent runs it and
// its own version has a security advisory (node_modules/next/dist/lib/upgrade/nudge.js). It counts Replit as an
// agent whenever REPL_ID is set, and a plain retry of npm run build never gets past the notice, because prebuild's
// rm -rf .next deletes the receipt the retry needs. So a publish on Replit could fail every time. Next loads the
// notice only when experimental.agentUpgrade is 'security' (its default), 'latest' or 'experimental-future'
// (build/index.js:545, server/lib/router-server.js:173), so next.config.mjs sets it to false (plan task HF8).
// Next's advisories now have to be checked by hand with npm audit, since nothing runs it automatically. The config
// is transpiled and the object it exports is read; nothing here hands it to Next.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";

type NextConfig = { experimental?: Record<string, unknown> };
type ConfigSchema = { safeParse(value: unknown): { success: true } | { success: false; error: { issues: unknown[] } } };

function exportedConfig(): NextConfig {
  const source = readFileSync(join(__dirname, "..", "..", "next.config.mjs"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} as { default?: NextConfig } };
  runInNewContext(outputText, { module, exports: module.exports });
  return module.exports.default ?? {};
}

describe("next.config.mjs and Next's upgrade notice for agents", () => {
  it("turns the notice off, so no build or dev server stops for it, on Replit or here", () => {
    expect(exportedConfig().experimental?.agentUpgrade).toBe(false);
  });

  it("passes Next's own config schema, which accepts false for that setting", () => {
    // Next validates next.config.mjs with this schema at every start (server/config.js:1615-1616).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { configSchema } = require("next/dist/server/config-schema") as { configSchema: ConfigSchema };
    const state = configSchema.safeParse(exportedConfig());
    expect(state.success ? [] : state.error.issues).toEqual([]);
  });
});
