// The lesson player never prints hls.js's error data, and never throws it (plan task F2N-b, board
// F2N item 5, with F2b's addition). That data holds the playback token's path, presigned segment
// links and, once loaded, the content key, and a browser's console is easy to share. So no player
// file uses console, or reportError, which prints what it gets as an uncaught error. None turns on
// hls.js's debug, which would log URLs (D14, fact 9), and hls.js is made in one place, from
// hlsOptions() alone. Every throw or rejection carries a fixed message, since Next prints each
// error a boundary catches with console.error, in production too (fact 26), and a browser prints
// an uncaught error or an unhandled rejection the same way. Each rule is a checker over the syntax
// tree, so comments and strings never count, and each is shown to fail on a fixture holding the
// form it forbids.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";

const ROOT = resolve(__dirname, "..", "..", "..");
const LESSON = join(ROOT, "src", "components", "lesson");
// The player's code: its helpers, the container's folder, and the player component and its loader.
const PLAYER_FOLDERS: readonly string[] = [join(ROOT, "src", "lib", "player"), join(LESSON, "uploaded-video")];
const PLAYER_FILES: readonly string[] = [join(LESSON, "hls-player.tsx"), join(LESSON, "lazy-hls-player.tsx")];
// Every code file, as the other scans read them: a .js or .jsx file in uploaded-video would run the
// same, and only src/lib/player is held to .ts (player-boundary.test.ts).
const CODE_FILE = /\.[cm]?[jt]sx?$/;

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

/**
 * A throw or rejection without a fixed message: where it is, the function it is in, and whether it
 * passes on what a catch clause caught.
 */
type Throw = { readonly file: string; readonly at: string; readonly inFunction: string | undefined; readonly rethrow: boolean };

/** A file's path from the repo's root, with forward slashes on every system. */
const shown = (file: string): string => relative(ROOT, file).split(sep).join("/");

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

/** Where a node starts, as "<file>:<line>". */
const where = (source: ts.SourceFile, node: ts.Node): string =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;

/** Every node under root, root included, in source order. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

const isText = (node: ts.Node, text: string): boolean => ts.isStringLiteralLike(node) && node.text === text;

// What prints to the browser's console: console itself, and reportError, which hands what it gets
// to the page's error event and, unless a handler stops it, to the console as an uncaught error.
const PRINTERS: readonly string[] = ["console", "reportError"];

/** The name a node reaches something by: an identifier, or a string in brackets, as in globalThis["console"]. */
function reachedName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text : undefined;
}

/** The console rule: console or reportError anywhere, as an identifier or in brackets. */
function consoleUses(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => {
    const name = reachedName(node);
    return name !== undefined && PRINTERS.includes(name) ? [`${where(source, node)} uses ${name}`] : [];
  });
}

/** The name a key is written with, when it is written out: debug, "debug" or ["debug"]. */
function writtenName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
}

const isFalse = (node: ts.Node): boolean => node.kind === ts.SyntaxKind.FalseKeyword;

/** Whether an object literal's member sets debug to anything but false. A shorthand, a method or an accessor always does. */
const setsDebug = (member: ts.ObjectLiteralElementLike): boolean =>
  member.name !== undefined && writtenName(member.name) === "debug"
  && !(ts.isPropertyAssignment(member) && isFalse(member.initializer));

const namesDebug = (target: ts.Expression): boolean =>
  (ts.isPropertyAccessExpression(target) && target.name.text === "debug")
  || (ts.isElementAccessExpression(target) && isText(target.argumentExpression, "debug"));

const isAssignment = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/** Whether an expression writes .debug or ["debug"] with anything but = false, ||= and its kin included. */
const assignsDebug = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && namesDebug(node.left)
  && !(node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isFalse(node.right));

/** Whether a string is an index or an object literal's key, which the forms above judge by the value they set. */
function isIndexOrKey(node: ts.StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === node;
  const name = ts.isComputedPropertyName(parent) ? parent : node;
  const member = name.parent;
  return ts.isObjectLiteralElementLike(member) && member.name === name && ts.isObjectLiteralExpression(member.parent);
}

/** Whether a string names something in a type, where it sets nothing: HlsConfig["debug"], or a member { "debug": T }. */
const isInType = (node: ts.StringLiteralLike): boolean =>
  ts.isLiteralTypeNode(node.parent) || (ts.isTypeElement(node.parent) && node.parent.name === node);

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

// The errors a throw or rejection may build, each with one fixed message.
const FIXED_ERRORS: readonly string[] = ["Error", "TypeError"];

/** Whether an expression is new Error("...") or new TypeError("..."): one fixed message, no cause, nothing built. */
function isFixedError(expression: ts.Expression | undefined): boolean {
  if (expression === undefined || !ts.isNewExpression(expression) || !ts.isIdentifier(expression.expression)) return false;
  const args = expression.arguments ?? [];
  return FIXED_ERRORS.includes(expression.expression.text) && args.length === 1 && ts.isStringLiteralLike(args[0]);
}

/** Whether a callee is Promise.reject, written after a dot or in brackets. */
const isPromiseReject = (callee: ts.Expression): boolean =>
  (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
  && ts.isIdentifier(callee.expression) && callee.expression.text === "Promise"
  && (ts.isPropertyAccessExpression(callee) ? callee.name.text === "reject" : isText(callee.argumentExpression, "reject"));

/** Whether a function is a promise's executor, as in new Promise((resolve, reject) => ...), whose second parameter is name. */
const isExecutorNaming = (node: ts.Node, name: string): boolean =>
  (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isNewExpression(node.parent)
  && ts.isIdentifier(node.parent.expression) && node.parent.expression.text === "Promise"
  && node.parameters.length > 1 && ts.isIdentifier(node.parameters[1].name) && node.parameters[1].name.text === name;

/** Whether a call rejects a promise with its first argument: Promise.reject(x), or reject(x) in the executor that names it. */
function isRejection(call: ts.CallExpression): boolean {
  if (isPromiseReject(call.expression)) return true;
  const name = ts.isIdentifier(call.expression) ? call.expression.text : undefined;
  return name !== undefined && ts.findAncestor(call, (node) => isExecutorNaming(node, name)) !== undefined;
}

/** The name of the function a node is in: its own name, or that of the variable it is assigned to. None at the top level. */
function functionName(node: ts.Node): string | undefined {
  const fn = ts.findAncestor(node.parent, ts.isFunctionLike);
  const name = fn?.name ?? (fn !== undefined && ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined);
  return name !== undefined && ts.isIdentifier(name) ? name.text : undefined;
}

const caughtName = (clause: ts.CatchClause): string | undefined => {
  const name = clause.variableDeclaration?.name;
  return name !== undefined && ts.isIdentifier(name) ? name.text : undefined;
};

/** Whether a node declares name: a variable, a parameter, a destructured name, a function or a class. */
const declares = (node: ts.Node, name: string): boolean =>
  (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)
    || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
  && node.name !== undefined && ts.isIdentifier(node.name) && node.name.text === name;

/** Whether an identifier refers to name as a value: error, but not the property in state.error. */
const refersTo = (node: ts.Node, name: string): boolean =>
  ts.isIdentifier(node) && node.text === name && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node);

/** Whether a node writes to name or into it: name = x, name.message = x, or name in a destructuring assignment. */
const writes = (node: ts.Node, name: string): boolean =>
  ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)
  && nodesOf(node.left).some((part) => refersTo(part, name));

/**
 * Whether a throw passes on what a catch clause around it caught, as in catch (error) { destroy();
 * throw error; }. Nothing in the clause's block may declare that name again or write to it, so
 * what is thrown is what was caught, unchanged.
 */
function isRethrow(statement: ts.ThrowStatement): boolean {
  const thrown = ts.isIdentifier(statement.expression) ? statement.expression.text : undefined;
  if (thrown === undefined) return false;
  const clause = ts.findAncestor(statement, (node): node is ts.CatchClause => ts.isCatchClause(node) && caughtName(node) === thrown);
  return clause !== undefined && !nodesOf(clause.block).some((node) => declares(node, thrown) || writes(node, thrown));
}

/**
 * The throw rule: each throw, and each promise rejection, that isn't new Error or new TypeError with
 * a fixed message, marked when it is a rethrow.
 */
function throwsWithoutFixedMessage(source: ts.SourceFile): readonly Throw[] {
  const found = (node: ts.Node, rethrow: boolean): Throw =>
    ({ file: source.fileName, at: where(source, node), inFunction: functionName(node), rethrow });
  return nodesOf(source).flatMap((node) => {
    if (ts.isThrowStatement(node)) return isFixedError(node.expression) ? [] : [found(node, isRethrow(node))];
    return ts.isCallExpression(node) && isRejection(node) && !isFixedError(node.arguments[0]) ? [found(node, false)] : [];
  });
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
    const files = [...PLAYER_FOLDERS.flatMap(listCodeFiles), ...PLAYER_FILES.filter((file) => existsSync(file))];
    sources = files.map((file) => parse(shown(file), readFileSync(file, "utf8")));
  });

  // A folder or file the scan missed would pass every rule below by having nothing in it.
  it("reads both player folders and both components", () => {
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
