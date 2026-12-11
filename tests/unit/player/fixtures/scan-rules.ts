// What the player's scans share (plan task F2N-c): the files they read, the syntax helpers, the
// console rule and the throw rule. player-no-logging.test.ts holds the player's own files to both
// rules, player-imports.test.ts holds the src modules they load to them, and
// hls-request-setup.test.ts reads the same files with the same helpers, so each judges a string
// or a key one way: two copies of a scan drift apart (tests/unit/media/fixtures/module-references.ts
// says how). Every rule reads the syntax tree, so comments never count.
import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";

export const ROOT = resolve(__dirname, "..", "..", "..", "..");
export const SRC = join(ROOT, "src");
const LESSON = join(SRC, "components", "lesson");
// The player's code: its helpers, the container's folder, the learner's control bar (the owner's
// mock of 11 Dec, option B), and the player component and its loader.
export const PLAYER_FOLDERS: readonly string[] = [join(SRC, "lib", "player"), join(LESSON, "uploaded-video"), join(LESSON, "player-bar")];
export const PLAYER_FILES: readonly string[] = [join(LESSON, "hls-player.tsx"), join(LESSON, "lazy-hls-player.tsx")];
// Every code file, as the other scans read them: src/ holds .js and .jsx files too, a .js or .jsx
// file in uploaded-video would run the same, and only src/lib/player is held to .ts
// (player-boundary.test.ts).
export const CODE_FILE = /\.[cm]?[jt]sx?$/;

/** A file's path from the repo's root, with forward slashes on every system. */
export const shown = (file: string): string => relative(ROOT, file).split(sep).join("/");

export const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

export function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

/** The files directly in the repo's root whose names match. */
export const rootFiles = (name: RegExp): readonly string[] =>
  readdirSync(ROOT, { withFileTypes: true }).filter((entry) => entry.isFile() && name.test(entry.name))
    .map((entry) => join(ROOT, entry.name));

// Next bundles instrumentation-client.* into every page, to run before the page is interactive,
// taking it from src/ or, when src/ has none, from the repo's root
// (node_modules/next/dist/build/create-compiler-aliases.js:181-183). A scan of src reads the first
// place; this name is the second. instrumentation.* is not: it runs on the server, and Next takes
// it only from beside the app folder, src/ here (node_modules/next/dist/build/index.js:698-722).
const ROOT_INSTRUMENTATION = /^instrumentation-client\.[cm]?[jt]sx?$/;

/** Whether a file name in the repo's root is Next's instrumentation-client file, in any code ending. */
export const isRootInstrumentation = (name: string): boolean => ROOT_INSTRUMENTATION.test(name);

/** Next's instrumentation-client files in the repo's root, whichever exist. */
export const rootInstrumentationFiles = (): readonly string[] => rootFiles(ROOT_INSTRUMENTATION);

/** The player's code files: every one in its two folders, then whichever of its two components exist. */
export const playerFiles = (): readonly string[] =>
  [...PLAYER_FOLDERS.flatMap(listCodeFiles), ...PLAYER_FILES.filter((file) => existsSync(file))];

/** Where a node starts, as "<file>:<line>". */
export const where = (source: ts.SourceFile, node: ts.Node): string =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;

/** Every node under root, root included, in source order. Comments aren't nodes, so they never count. */
export function nodesOf(root: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

export const isText = (node: ts.Node, text: string): boolean => ts.isStringLiteralLike(node) && node.text === text;

export const isAssignment = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/** The name a key is written with, when it is written out: debug, "debug" or ["debug"]. */
export function writtenName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
}

/** Whether a string is an index or an object literal's key, which the rules judge by what they reach or set. */
export function isIndexOrKey(node: ts.StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === node;
  const name = ts.isComputedPropertyName(parent) ? parent : node;
  const member = name.parent;
  return ts.isObjectLiteralElementLike(member) && member.name === name && ts.isObjectLiteralExpression(member.parent);
}

/** Whether a string names something in a type, where it sets nothing: HlsConfig["debug"], or a member { "debug": T }. */
export const isInType = (node: ts.StringLiteralLike): boolean =>
  ts.isLiteralTypeNode(node.parent) || (ts.isTypeElement(node.parent) && node.parent.name === node);

// What prints to the browser's console: console itself, and reportError, which hands what it gets
// to the page's error event and, unless a handler stops it, to the console as an uncaught error.
export const PRINTERS: readonly string[] = ["console", "reportError"];

/** The name a node reaches something by: an identifier, or a string in brackets, as in globalThis["console"]. */
export function reachedName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text : undefined;
}

/** Whether a node is console or reportError as a whole string outside an index, a key and a type, as Reflect.get takes it. */
const namesPrinter = (node: ts.Node): node is ts.StringLiteralLike =>
  ts.isStringLiteralLike(node) && PRINTERS.includes(node.text) && !isIndexOrKey(node) && !isInType(node);

/**
 * The console rule: console or reportError anywhere, as an identifier or in brackets, and either
 * as a whole string anywhere else outside a type, where what it reaches can't be read from the
 * code, as in Reflect.get(globalThis, "console") (F2c part 2, NOTE 6).
 */
export function consoleUses(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => {
    const name = reachedName(node);
    if (name !== undefined && PRINTERS.includes(name)) return [`${where(source, node)} uses ${name}`];
    return namesPrinter(node) ? [`${where(source, node)} names ${node.text} in a string`] : [];
  });
}

/**
 * A throw or rejection without a fixed message: where it is, the function it is in, and whether it
 * passes on what a catch clause caught.
 */
export type Throw = { readonly file: string; readonly at: string; readonly inFunction: string | undefined; readonly rethrow: boolean };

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
 * a fixed message, marked when it is a rethrow. Next prints each error a boundary catches with
 * console.error, in production too (fact 26), and a browser prints an uncaught error or an
 * unhandled rejection the same way, so a message built from data is a route to the console.
 */
export function throwsWithoutFixedMessage(source: ts.SourceFile): readonly Throw[] {
  const found = (node: ts.Node, rethrow: boolean): Throw =>
    ({ file: source.fileName, at: where(source, node), inFunction: functionName(node), rethrow });
  return nodesOf(source).flatMap((node) => {
    if (ts.isThrowStatement(node)) return isFixedError(node.expression) ? [] : [found(node, isRethrow(node))];
    return ts.isCallExpression(node) && isRejection(node) && !isFixedError(node.arguments[0]) ? [found(node, false)] : [];
  });
}
