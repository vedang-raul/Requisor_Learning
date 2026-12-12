// The fake hls.js (fixtures/fake-hls.ts) must use the names hls.js itself uses (plan task 4.2.3),
// or the player's tests could pass on events and error types the real library never sends. The
// real names are read from hls.js's type declarations, as text, so nothing here loads hls.js.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fakeHls } from "./fixtures/fake-hls";

const DECLARATIONS = readFileSync(resolve(__dirname, "..", "..", "..", "node_modules", "hls.js", "dist", "hls.d.ts"), "utf8");

// The names the player uses, with their values in hls.js 1.7.4. Changed on purpose for the quality
// menu (option B's step 2): LEVEL_SWITCHED, which says what the picture plays now.
const EVENTS = {
  MANIFEST_PARSED: "hlsManifestParsed", ERROR: "hlsError", FRAG_BUFFERED: "hlsFragBuffered", MEDIA_ENDED: "hlsMediaEnded",
  LEVEL_SWITCHED: "hlsLevelSwitched",
};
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

// The build `import Hls from "hls.js"` loads, for what hls.js does rather than declares.
const BUILD = readFileSync(resolve(__dirname, "..", "..", "..", "node_modules", "hls.js", "dist", "hls.mjs"), "utf8");

// The player lets hls.js wait for the connection when it marks an error with reason "offline"
// (playback-errors.ts, readNonFatalRefusal). The value is set in hls.js's code, not declared in
// hls.d.ts, so this reads the build `import Hls from "hls.js"` loads, dist/hls.mjs. If hls.js
// renames the reason, the player would stop hls.js's wait, and this fails.
describe("hls.js's wait for the connection", () => {
  it("hls.js still marks a segment's and a playlist's wait for the connection with reason 'offline'", () => {
    expect(BUILD.match(/\b(?:data|errorEvent)\.reason = 'offline';/g)).toEqual(["data.reason = 'offline';", "errorEvent.reason = 'offline';"]);
  });
});

/** The members of a class hls.d.ts declares, one per line as written there, trimmed. Its body ends at a brace on a line of its own. */
function declaredClass(name: string): readonly string[] {
  const body = new RegExp(`(?:export )?declare class ${name} [^{]*\\{([\\s\\S]*?)\\n\\}`).exec(DECLARATIONS)?.[1];
  if (body === undefined) throw new Error(`hls.d.ts declares no class ${name}`);
  return body.split("\n").map((line) => line.trim());
}

/** How many times a pattern matches the build. */
const inBuild = (pattern: RegExp): number => (BUILD.match(new RegExp(pattern.source, "g")) ?? []).length;

// The quality core (after the 10 Dec demo): the controller reads hls.js's levels and its bandwidth
// estimate, sets the estimate and caps Auto (hls-controller.ts). tsc checks the members' types
// (attach-hls.test.ts); these check under Jest that the names are still there, and that hls.js
// still does what the controller builds on.
describe("hls.js's levels, bandwidth estimate and cap on Auto", () => {
  it("hls.js still declares the members the player reads and sets, and a level's size", () => {
    expect(declaredClass("Hls")).toEqual(expect.arrayContaining([
      "get levels(): Level[];",
      "get bandwidthEstimate(): number;",
      "set bandwidthEstimate(abrEwmaDefaultEstimate: number);",
      "get autoLevelCapping(): number;",
      "set autoLevelCapping(newLevel: number);",
    ]));
    expect(declaredClass("Level")).toEqual(expect.arrayContaining(["readonly width: number;", "readonly height: number;"]));
  });

  // autoCapIndex (playback-choices.ts) counts on index 0 being the lowest rendition, and on each
  // level above it being taller. No bitrate may be compared before the height (a.bitrate,
  // a.averageBitrate): the word alone may, as hls.js's comment there says "height before bitrate".
  it("hls.js still lists its levels lowest first, by height before bitrate", () => {
    expect(inBuild(/\/\/ sort levels from lowest to highest\s+levels\.sort\(\(a, b\) => \{(?:(?!\.\w*[bB]itrate)[^])*?if \(resolutionFound && a\.height !== b\.height\) \{\s+return a\.height - b\.height;/)).toBe(1);
  });

  // The cap holds for the first rendition too: hls.js picks it at startLoad through firstAutoLevel,
  // which looks no higher than hls's maxAutoLevel, the cap's index once one is set (capAtScreen in
  // hls-controller.ts), whether it finds a rendition for the estimate or falls back to the first.
  it("hls.js still picks the first rendition no higher than maxAutoLevel", () => {
    const inGetter = String.raw`(?:(?!\n  \})[^])*?`;
    const firstAutoLevel = new RegExp([
      String.raw`get firstAutoLevel\(\) \{`,
      String.raw`const \{\s+maxAutoLevel,\s+minAutoLevel\s+\} = hls;`,
      String.raw`this\.findBestLevel\(bwEstimate, minAutoLevel, maxAutoLevel,`,
      String.raw`Math\.min\(Math\.max\(firstLevel, minAutoLevel\), maxAutoLevel, firstAutoFloor\);`,
    ].join(inGetter));
    expect(inBuild(firstAutoLevel)).toBe(1);
  });

  // A carried estimate starts the next instance through this setter: hls.js's own
  // abrEwmaDefaultEstimate, with the estimator started again from it.
  it("setting bandwidthEstimate still makes it hls.js's abrEwmaDefaultEstimate and starts the estimator from it", () => {
    expect(inBuild(/set bandwidthEstimate\(abrEwmaDefaultEstimate\) \{\s+this\.abrController\.resetEstimator\(abrEwmaDefaultEstimate\);\s+\}/)).toBe(1);
    expect(inBuild(/resetEstimator\(abrEwmaDefaultEstimate\) \{[^]*?this\.hls\.config\.abrEwmaDefaultEstimate = abrEwmaDefaultEstimate;\s+\}\s+this\.firstSelection = -1;\s+this\.bwEstimator = this\.initEstimator\(\);/)).toBe(1);
  });

  // While it parses the manifest, hls.js lifts its starting estimate to the first variant's bitrate
  // (lecture-v1 lists 1080p first) unless abrEwmaDefaultEstimate was a setting, which hlsOptions()
  // can't make per instance. The controller sets the carried estimate at MANIFEST_PARSED, after the
  // lift, so the lift has to stay before that event.
  it("hls.js still lifts its starting estimate to the first variant's bitrate before it sends MANIFEST_PARSED", () => {
    const lift = BUILD.indexOf("this.hls.bandwidthEstimate = startingBwEstimate;");
    const parsed = BUILD.indexOf("this.hls.trigger(Events.MANIFEST_PARSED, edata);");
    expect([inBuild(/this\.hls\.bandwidthEstimate = startingBwEstimate;/), inBuild(/this\.hls\.trigger\(Events\.MANIFEST_PARSED, edata\);/)]).toEqual([1, 1]);
    expect(lift).toBeGreaterThan(-1);
    expect(lift).toBeLessThan(parsed);
  });
});

// The quality menu (option B's step 2): the learner's pick goes to hls.js through nextLevel, and
// what the picture plays now comes from LEVEL_SWITCHED (hls-quality.ts). tsc checks the member's
// type (attach-hls.test.ts); these check that hls.js still has them and still does what the menu
// builds on.
describe("hls.js's level switch", () => {
  it("hls.js still declares nextLevel, and LEVEL_SWITCHED's data still names the level by its index alone", () => {
    expect(declaredClass("Hls")).toEqual(expect.arrayContaining(["get nextLevel(): number;", "set nextLevel(newLevel: number);"]));
    expect(declaredObject("LevelSwitchedData").split("\n").map((line) => line.trim()).filter(Boolean)).toEqual(["level: number;"]);
  });

  // A pick plays from the next fragment on without stopping playback: nextLevel makes it hls.js's
  // manual level, which Auto's choice and its cap no longer touch, and switches at the next
  // fragment, flushing only the buffer after it. -1 gives the choice back to Auto.
  it("setting nextLevel still makes it hls.js's manual level, then switches at the next fragment", () => {
    expect(inBuild(/set nextLevel\(newLevel\) \{\s+this\.logger\.log\(`set nextLevel:\$\{newLevel\}`\);\s+this\.levelController\.manualLevel = newLevel;\s+this\.streamController\.nextLevelSwitch\(\);\s+\}/)).toBe(1);
  });

  // LEVEL_SWITCHED comes when the fragment that plays is of another level than the one before it,
  // so it says what the picture shows, not what hls.js loads next (LEVEL_SWITCHING, whose data
  // holds the level's URLs).
  it("hls.js still sends LEVEL_SWITCHED with the playing fragment's level alone, when it changes", () => {
    expect(inBuild(/if \(\(previousFrag == null \? void 0 : previousFrag\.level\) !== fragCurrentLevel\) \{\s+this\.hls\.trigger\(Events\.LEVEL_SWITCHED, \{\s+level: fragCurrentLevel\s+\}\);/)).toBe(1);
  });
});
