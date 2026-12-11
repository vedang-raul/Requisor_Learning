// The lesson player never prints hls.js's error data, and never throws it (plan task F2N-b, board
// F2N item 5, with F2b's addition). That data holds the playback token's path, presigned segment
// links and, once loaded, the content key, and a browser's console is easy to share. So no player
// file uses console, or reportError, which prints what it gets as an uncaught error, by name or as
// a whole string (task F2N-c). None turns on hls.js's debug, which would log URLs (D14, fact 9),
// and hls.js is made in one place, from hlsOptions() alone. Every throw or rejection carries a
// fixed message, since Next prints each error a boundary catches with console.error, in
// production too (fact 26), and a browser prints an uncaught error or an unhandled rejection the
// same way. The console and throw rules live in fixtures/scan-rules.ts, since
// player-imports.test.ts holds the src modules the player loads to them too. Each rule is a
// checker over the syntax tree, so comments never count, nor does a string that only mentions a
// name, and each is shown to fail on a fixture holding the form it forbids.
import { readFileSync } from "node:fs";
import * as ts from "typescript";
import {
  PLAYER_FILES, PLAYER_FOLDERS, consoleUses, isAssignment, isInType, isIndexOrKey, isText, nodesOf, parse, playerFiles, shown,
  throwsWithoutFixedMessage, where, writtenName, type Throw,
} from "./fixtures/scan-rules";

/**
 * A throw that passes on what its catch clause caught: the file and the function it is in, and
 * why that is safe. Each entry allows one rethrow in that function.
 */
type AllowedRethrow = { readonly file: string; readonly inFunction: string; readonly reason: string };

const ALLOWED_RETHROWS: readonly AllowedRethrow[] = [
  {
    file: "src/lib/player/attach-hls.ts",
    inFunction: "attachHls",
    reason: "attachHls destroys the player it made, then passes on what wire, loadSource or attachMedia threw while "
      + "starting, so the boundary sees the real fault. hls.js reports its own errors as ERROR events, to listeners "
      + "the controller guards, so hls.js's error data never reaches this throw.",
  },
];

const isFalse = (node: ts.Node): boolean => node.kind === ts.SyntaxKind.FalseKeyword;

/** Whether an object literal's member sets debug to anything but false. A shorthand, a method or an accessor always does. */
const setsDebug = (member: ts.ObjectLiteralElementLike): boolean =>
  member.name !== undefined && writtenName(member.name) === "debug"
  && !(ts.isPropertyAssignment(member) && isFalse(member.initializer));

const namesDebug = (target: ts.Expression): boolean =>
  (ts.isPropertyAccessExpression(target) && target.name.text === "debug")
  || (ts.isElementAccessExpression(target) && isText(target.argumentExpression, "debug"));

/** Whether an expression writes .debug or ["debug"] with anything but = false, ||= and its kin included. */
const assignsDebug = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && namesDebug(node.left)
  && !(node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isFalse(node.right));

/** Whether a node is "debug" as a string anywhere else, as Reflect.set, Object.defineProperty or a constant key would take it. */
const debugAsString = (node: ts.Node): boolean =>
  ts.isStringLiteralLike(node) && node.text === "debug" && !isIndexOrKey(node) && !isInType(node);

/** What the debug rule reports at one node. */
function debugAt(source: ts.SourceFile, node: ts.Node): readonly string[] {
  const setting = [
    ...(ts.isObjectLiteralExpression(node) ? node.properties.filter(setsDebug) : []),
    ...(assignsDebug(node) ? [node] : []),
  ].map((found) => `${where(source, found)} sets debug to something other than false`);
  return debugAsString(node) ? [...setting, `${where(source, node)} names debug in a string`] : setting;
}

/**
 * The debug rule: each debug key or assignment whose value isn't the literal false, and "debug" as
 * a string anywhere else, where the value it goes with can't be read from the code, as in a
 * Reflect.set inside hlsOptions that only a browser runs. Reading debug is fine.
 */
function debugSettings(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => debugAt(source, node));
}

/** Whether a node makes hls.js: new Hls(...), under the name attach-hls.ts gives the class it is handed. */
const makesHls = (node: ts.Node): node is ts.NewExpression =>
  ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Hls";

/** Whether hls.js is made from hlsOptions() alone: one argument, a call to hlsOptions with none of its own. */
function fromOptionsAlone(node: ts.NewExpression): boolean {
  const args = node.arguments ?? [];
  const only = args[0];
  return args.length === 1 && ts.isCallExpression(only) && ts.isIdentifier(only.expression)
    && only.expression.text === "hlsOptions" && only.arguments.length === 0;
}

/**
 * The settings rule: each place hls.js is made from anything but hlsOptions() alone. hls.js turns
 * its logging on from the settings it is made with and nothing else (src/hls.ts:191-195), and
 * hls-options.test.ts holds hlsOptions() to its two keys, so settings spread or added here, such
 * as a debug flag read from storage at run time, are the way past the debug rule.
 */
function hlsMadeOtherwise(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).filter(makesHls).filter((node) => !fromOptionsAlone(node))
    .map((node) => `${where(source, node)} makes hls.js from something other than hlsOptions()`);
}

/** Where a rethrow is, or where an entry allows one: the file and the function. */
const placeOf = ({ file, inFunction }: { readonly file: string; readonly inFunction: string | undefined }): string =>
  `${file}, in ${inFunction ?? "no named function"}`;

/**
 * The allowlist rule: each rethrow needs an entry for its file and function, and each entry a
 * rethrow there to match and a reason, so an entry can't outlive the throw it allowed, or move with
 * it to another function.
 */
function allowlistProblems(rethrows: readonly Throw[], allowed: readonly AllowedRethrow[]): readonly string[] {
  const places = [...new Set([...rethrows, ...allowed].map(placeOf))].sort();
  return places.flatMap((place) => {
    const thrown = rethrows.filter((rethrow) => placeOf(rethrow) === place);
    const entries = allowed.filter((entry) => placeOf(entry) === place);
    return [
      ...thrown.slice(entries.length).map(({ at }) => `${at} passes on what it caught, with no entry in the allowlist`),
      ...entries.slice(thrown.length).map(() => `the allowlist entry for ${place}, matches no rethrow`),
      ...entries.filter(({ reason }) => reason.trim() === "").map(() => `the allowlist entry for ${place}, gives no reason`),
    ];
  });
}

const FIXTURE = "src/lib/player/fixture.ts";

/** A fixture file in the player's folder, one line per string. */
const fixture = (...lines: readonly string[]): ts.SourceFile => parse(FIXTURE, lines.join("\n"));

/** Where a fixture's line is, as the rules report it. */
const atLine = (line: number): string => `${FIXTURE}:${line}`;

/** What a rule reports for each of a fixture's first count lines. */
const onLines = (count: number, what: string): readonly string[] =>
  Array.from({ length: count }, (_, index) => `${atLine(index + 1)} ${what}`);

describe("the player's files", () => {
  let sources: readonly ts.SourceFile[] = [];

  beforeAll(() => {
    sources = playerFiles().map((file) => parse(shown(file), readFileSync(file, "utf8")));
  });

  // A folder or file the scan missed would pass every rule below by having nothing in it. Since the
  // owner's mock of 11 Dec (option B), the learner's control bar is the player's code too, so its
  // folder is read with the other two; this test's name said "both player folders" before.
  it("reads every player folder, the control bar's included, and both components", () => {
    expect(PLAYER_FOLDERS.map(shown)).toContain("src/components/lesson/player-bar");
    const read = sources.map(({ fileName }) => fileName);
    const unread = [...PLAYER_FOLDERS, ...PLAYER_FILES].map(shown)
      .filter((path) => !read.some((name) => name === path || name.startsWith(`${path}/`)));
    expect(unread).toEqual([]);
  });

  it("no player file uses console", () => {
    expect(sources.flatMap(consoleUses)).toEqual([]);
  });

  it("no player file turns on hls.js's debug", () => {
    expect(sources.flatMap(debugSettings)).toEqual([]);
  });

  // So the debug rule above and hls-options.test.ts's exact keys cover every instance's settings.
  // The one place has to be there too, so a renamed class can't pass by matching nothing.
  it("hls.js is made in one place, attach-hls.ts, from hlsOptions() alone", () => {
    const made = sources.flatMap((source) => nodesOf(source).filter(makesHls).map(() => source.fileName));
    expect({ made, otherwise: sources.flatMap(hlsMadeOtherwise) })
      .toEqual({ made: ["src/lib/player/attach-hls.ts"], otherwise: [] });
  });

  // A rethrow passes on whatever it caught, so each needs an entry in ALLOWED_RETHROWS saying why
  // that can't be hls.js's error data, and an entry whose rethrow has gone, or moved to another
  // function, fails too. A promise rejection counts as a throw: a browser prints an unhandled one
  // as it prints an uncaught error.
  it("every throw in the player's files throws a fixed message", () => {
    const found = sources.flatMap(throwsWithoutFixedMessage);
    expect({
      withoutFixedMessage: found.filter(({ rethrow }) => !rethrow).map(({ at }) => at),
      allowlist: allowlistProblems(found.filter(({ rethrow }) => rethrow), ALLOWED_RETHROWS),
    }).toEqual({ withoutFixedMessage: [], allowlist: [] });
  });

  it("the console rule finds console called, indexed, destructured or reached through globalThis, and reportError", () => {
    const forbidden: ReadonlyArray<readonly [line: string, name: string]> = [
      ['console.warn("hls.js error", data);', "console"],
      ['console["error"](data);', "console"],
      ["const { log } = console;", "console"],
      ["const out = globalThis.console;", "console"],
      ['globalThis["console"].info(data);', "console"],
      ["reportError(data);", "reportError"],
      ["globalThis.reportError(data);", "reportError"],
      ['window["reportError"](data);', "reportError"],
    ];
    const allowed = [
      "// console.log(data) would print the token's path",
      'const words = "console.error(data)";',
      "// reportError(data) would too",
    ];
    expect(consoleUses(fixture(...forbidden.map(([line]) => line), ...allowed)))
      .toEqual(forbidden.map(([, name], index) => `${atLine(index + 1)} uses ${name}`));
  });

  // A whole string reaches console as surely as its name, through Reflect.get or a constant used
  // as an index, so the rule flags one outside a type, as the debug rule does (F2c part 2, NOTE 6).
  // The constant's index on the next line is no string, so the constant is where it shows.
  it("the console rule finds console and reportError named in a string", () => {
    const forbidden: ReadonlyArray<readonly [line: string, name: string]> = [
      ['Reflect.get(globalThis, "console").warn(x);', "console"],
      ['const PRINT = "reportError";', "reportError"],
    ];
    const allowed = [
      "globalThis[PRINT](data);",
      'type Printer = "console";',
      'interface Sinks { "reportError": unknown }',
      'const words = "console.warn(data)";',
    ];
    expect(consoleUses(fixture(...forbidden.map(([line]) => line), ...allowed)))
      .toEqual(forbidden.map(([, name], index) => `${atLine(index + 1)} names ${name} in a string`));
  });

  it("the debug rule finds debug set to anything but the literal false, or named in a string", () => {
    const sets = "sets debug to something other than false";
    const names = "names debug in a string";
    const forbidden: ReadonlyArray<readonly [line: string, what: string]> = [
      ["new Hls({ debug: true });", sets],
      ['const quoted = { "debug": logger };', sets],
      ["const short = { debug };", sets],
      ['const computed = { ["debug"]: 1 };', sets],
      ["const method = { debug() { return true; } };", sets],
      ["hls.config.debug = true;", sets],
      ['Hls.DefaultConfig["debug"] = logger;', sets],
      ["hls.config.debug ||= true;", sets],
      ['if (typeof window !== "undefined") Reflect.set(options, "debug", true);', names],
      ['Object.defineProperty(hls.config, "debug", { value: true });', names],
      ['const KEY = "debug";', names],
    ];
    const allowed = [
      "new Hls({ debug: false });",
      "hls.config.debug = false;",
      "const on = hls.config.debug;",
      'const read = hls.config["debug"];',
      'type On = HlsConfig["debug"];',
      "// new Hls({ debug: true });",
      'const words = "debug: true";',
    ];
    expect(debugSettings(fixture(...forbidden.map(([line]) => line), ...allowed)))
      .toEqual(forbidden.map(([, what], index) => `${atLine(index + 1)} ${what}`));
  });

  it("the settings rule finds hls.js made with a spread, an extra argument or settings of its own", () => {
    const forbidden = [
      'new Hls({ ...hlsOptions(), ...JSON.parse(localStorage.getItem("hls-options") ?? "{}") });',
      "new Hls(hlsOptions(), extra);",
      "new Hls({ enableWorker: false, autoStartLoad: false });",
      "new Hls(options);",
      "new Hls();",
      "new Hls(hlsOptions(saved));",
    ];
    const allowed = ["new Hls(hlsOptions());", "new Other({ ...settings });", "// new Hls(saved);"];
    expect(hlsMadeOtherwise(fixture(...forbidden, ...allowed)))
      .toEqual(onLines(forbidden.length, "makes hls.js from something other than hlsOptions()"));
  });

  it("the throw rule finds every throw or rejection without a fixed message, and marks the ones that pass on what they caught", () => {
    // Each line, and whether it passes on what its catch clause caught. The clause's name, thrown
    // after the block declares it again or writes into it, is something else.
    const forbidden: ReadonlyArray<readonly [line: string, rethrow: boolean]> = [
      ["throw data;", false],
      ["throw new Error(`HTTP ${status} for ${url}`);", false],
      ["throw new Error(message);", false],
      ['throw new Error("failed", { cause: data });', false],
      ['throw new RangeError("out of range");', false],
      ['throw Error("failed");', false],
      ["throw new Error();", false],
      ["try { start(); } catch (error) { throw data; }", false],
      ["try { start(); } catch (error) { { const error = data; throw error; } }", false],
      ["try { start(); } catch (error) { error = data; throw error; }", false],
      ["try { start(); } catch (error) { error.message = url; throw error; }", false],
      ["Promise.reject(new Error(`HTTP ${status} for ${url}`));", false],
      ['Promise["reject"](data);', false],
      ["new Promise((resolve, reject) => reject(data));", false],
      ["try { start(); } catch (error) { throw error; }", true],
      ["try { start(); } catch (error) { state.error = true; throw error; }", true],
    ];
    const allowed = [
      "throw new TypeError(\"src must be the playlist's URL\");",
      "throw new Error(`a fixed message`);",
      'Promise.reject(new Error("refused"));',
      'new Promise((resolve, reject) => reject(new TypeError("refused")));',
      "new Promise((resolve) => resolve(data));",
    ];
    expect(throwsWithoutFixedMessage(fixture(...forbidden.map(([line]) => line), ...allowed))).toEqual(
      forbidden.map(([, rethrow], index) => ({ file: FIXTURE, at: atLine(index + 1), inFunction: undefined, rethrow })),
    );
  });

  it("the allowlist rule fails a rethrow with no entry, an entry with no rethrow, an entry in another function and one with no reason", () => {
    const rethrows = throwsWithoutFixedMessage(fixture(
      "function start() { try { go(); } catch (error) { throw error; } }",
      "const stop = () => { try { halt(); } catch (failure) { throw failure; } };",
    ));
    const entry = (inFunction: string, reason: string): AllowedRethrow => ({ file: FIXTURE, inFunction, reason });
    const [first] = rethrows;
    expect(rethrows.map(({ inFunction }) => inFunction)).toEqual(["start", "stop"]);
    expect([
      allowlistProblems([first], []),
      allowlistProblems([], [entry("start", "a reason")]),
      allowlistProblems(rethrows, [entry("start", "a reason")]),
      allowlistProblems([first], [entry("stop", "a reason")]),
      allowlistProblems([first], [entry("start", " ")]),
      allowlistProblems(rethrows, [entry("start", "a reason"), entry("stop", "another reason")]),
    ]).toEqual([
      [`${atLine(1)} passes on what it caught, with no entry in the allowlist`],
      [`the allowlist entry for ${FIXTURE}, in start, matches no rethrow`],
      [`${atLine(2)} passes on what it caught, with no entry in the allowlist`],
      [
        `${atLine(1)} passes on what it caught, with no entry in the allowlist`,
        `the allowlist entry for ${FIXTURE}, in stop, matches no rethrow`,
      ],
      [`the allowlist entry for ${FIXTURE}, in start, gives no reason`],
      [],
    ]);
  });
});
