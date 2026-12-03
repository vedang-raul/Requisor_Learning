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
