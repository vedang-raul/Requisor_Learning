// The fake hls.js (fixtures/fake-hls.ts) must use the names hls.js itself uses (plan task 4.2.3),
// or the player's tests could pass on events and error types the real library never sends. The
// real names are read from hls.js's type declarations, as text, so nothing here loads hls.js.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fakeHls } from "./fixtures/fake-hls";

const DECLARATIONS = readFileSync(resolve(__dirname, "..", "..", "..", "node_modules", "hls.js", "dist", "hls.d.ts"), "utf8");

// The names the player uses, with their values in hls.js 1.7.4.
const EVENTS = { MANIFEST_PARSED: "hlsManifestParsed", ERROR: "hlsError", FRAG_BUFFERED: "hlsFragBuffered", MEDIA_ENDED: "hlsMediaEnded" };
const ERROR_TYPES = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };

/** The members of one of the enums hls.d.ts declares, as written there. */
function declaredEnum(name: string): string {
  const members = new RegExp(`export declare enum ${name} \\{([^}]*)\\}`).exec(DECLARATIONS)?.[1];
  if (members === undefined) throw new Error(`hls.d.ts declares no enum ${name}`);
  return members;
}

/** The lines of the names given that the enum doesn't hold, written as hls.d.ts writes them. */
const missingFrom = (members: string, names: Readonly<Record<string, string>>): readonly string[] =>
  Object.entries(names).map(([name, value]) => `${name} = "${value}"`).filter((line) => !members.includes(line));

describe("the fake's hls.js names", () => {
  it("the fake uses hls.js 1.7.4's event names", () => {
    expect(missingFrom(declaredEnum("Events"), EVENTS)).toEqual([]);
    expect(fakeHls().Hls.Events).toEqual(EVENTS);
  });

  it("the fake uses hls.js 1.7.4's error types", () => {
    expect(missingFrom(declaredEnum("ErrorTypes"), ERROR_TYPES)).toEqual([]);
    expect(fakeHls().Hls.ErrorTypes).toEqual(ERROR_TYPES);
  });
});

/**
 * The members of one of the object types hls.d.ts declares, as written there. hls.js 1.7.4
 * declares IErrorAction as a type alias, which declaredEnum's pattern can't match, so this takes
 * an interface or a type alias.
 */
function declaredObject(name: string): string {
  const members = new RegExp(`export declare (?:interface ${name}|type ${name} =) \\{([^}]*)\\}`).exec(DECLARATIONS)?.[1];
  if (members === undefined) throw new Error(`hls.d.ts declares no object type ${name}`);
  return members;
}

// Task 4.2.7a: the player tells "no rendition left" from "still switching" by errorAction's
// nextAutoLevel alone (D3, revised 2026-12-03), since ErrorActionFlags is a const enum that
// isolatedModules can't read. If hls.js renames the member or lets it be null, this fails.
describe("hls.js's error action", () => {
  it("IErrorAction still has nextAutoLevel?: number", () => {
    const members = declaredObject("IErrorAction").split("\n").map((line) => line.trim());
    expect(members).toContain("nextAutoLevel?: number;");
  });
});

// The player lets hls.js wait for the connection when it marks an error with reason "offline"
// (playback-errors.ts, readNonFatalRefusal). The value is set in hls.js's code, not declared in
// hls.d.ts, so this reads the build `import Hls from "hls.js"` loads, dist/hls.mjs. If hls.js
// renames the reason, the player would stop hls.js's wait, and this fails.
describe("hls.js's wait for the connection", () => {
  it("hls.js still marks a segment's and a playlist's wait for the connection with reason 'offline'", () => {
    const build = readFileSync(resolve(__dirname, "..", "..", "..", "node_modules", "hls.js", "dist", "hls.mjs"), "utf8");
    expect(build.match(/\b(?:data|errorEvent)\.reason = 'offline';/g)).toEqual(["data.reason = 'offline';", "errorEvent.reason = 'offline';"]);
  });
});
