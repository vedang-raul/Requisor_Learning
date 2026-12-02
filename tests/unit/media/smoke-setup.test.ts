import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { IMPORT_FORMS, moduleReferences, referenceOf } from "./fixtures/module-references";

// How the smoke run (plan task 1.13) is wired, checked without running it: its own script and
// Jest config, the Node version it needs, a root config that never matches it, helpers that read
// no files, and a test file whose top level only opens the gate and whose one write saves a
// capture into a git-ignored folder, never over a file. A run costs money and needs the product
// owner's OK each time, so nothing here imports the smoke test: it is read as a syntax tree.

const ROOT = resolve(__dirname, "..", "..", "..");
const SMOKE = join(ROOT, "tests", "smoke");
const SMOKE_TEST = "media-smoke.test.ts";
const CONFIG = "jest.config.js";
const SCRIPT = "jest --config tests/smoke/jest.config.js --runInBand";
const REGISTRATION = "(gate.on ? it : it.skip)";
const MEDIA_CORE = /^@\/lib\/media\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/;
const SMOKE_HELPER = /^\.\/smoke-[a-z]+$/;
const HELPER_BUILTINS: readonly string[] = ["node:crypto", "node:path", "node:util"];
const TEST_BUILTINS: readonly string[] = [...HELPER_BUILTINS, "node:fs", "node:fs/promises", "node:timers/promises"];
// What a top-level const may call: the gate, and a path, such as the env file's, which is not read there.
const INERT_CALLS: readonly RegExp[] = [/^smokeGate\(process\.env\)$/, /^join\(__dirname(?:, "[^"]*")+\)$/];
// Where the smoke run saves the playlists it captured, one folder per render, which git ignores.
const CAPTURED_PATH: readonly string[] = ["..", "unit", "media", "fixtures", "playlists", "captured"];
const CAPTURED_FOLDER = `join(__dirname, ${CAPTURED_PATH.map((part) => JSON.stringify(part)).join(", ")})`;
const IGNORED_CAPTURES = `/${relative(ROOT, join(SMOKE, ...CAPTURED_PATH)).split(sep).join("/")}/`;
// The smoke test's whole use of the file system beyond the env file: the video opened to read,
// and one capture saved into its render's folder through captureTarget, never over a file.
const SAVER_DECLARATIONS: readonly (readonly [string, string])[] = [
  ["CAPTURED", CAPTURED_FOLDER],
  ["target", "captureTarget(CAPTURED, renderId, name)"],
];
const FS_CALLS: readonly string[] = [
  'open(path, "r")',
  "captureTarget(CAPTURED, renderId, name)",
  "mkdirSync(target.folder, { recursive: true })",
  'writeFileSync(target.file, text, { flag: "wx" })',
];
const FS_IMPORTS: readonly (readonly [string, string])[] = [
  ["node:fs", "{ mkdirSync, readFileSync, writeFileSync }"],
  ["node:fs/promises", "{ open }"],
];

// smoke-env.ts reads the env file's text with util.parseEnv, which Node 20.12 added.
const NODE_RANGE = ">=20.12";

type JestBlock = { readonly testMatch: unknown; readonly transform: unknown; readonly moduleNameMapper: unknown };
type Engines = { readonly engines?: { readonly node?: string } };
type Manifest = Engines & { readonly scripts: Record<string, string>; readonly jest: JestBlock };
type Lockfile = { readonly packages: Readonly<Record<string, Engines>> };
const readJson = <T>(name: string): T => JSON.parse(readFileSync(join(ROOT, name), "utf8")) as T;
const pkg = readJson<Manifest>("package.json");
const files = readdirSync(SMOKE).sort();
const helpers = files.filter((name) => /^smoke-[a-z]+\.ts$/.test(name));

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const read = (name: string): ts.SourceFile => parse(name, readFileSync(join(SMOKE, name), "utf8"));
const lineOf = (node: ts.Node): number => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

function nodesWhere<T extends ts.Node>(source: ts.SourceFile, test: (node: ts.Node) => node is T): readonly T[] {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (test(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const identifiers = (source: ts.SourceFile, name: string): readonly ts.Identifier[] =>
  nodesWhere(source, (node): node is ts.Identifier => ts.isIdentifier(node) && node.text === name);

const calls = (source: ts.SourceFile, name: string): readonly ts.CallExpression[] =>
  nodesWhere(source, (node): node is ts.CallExpression =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name);

const textsWith = (source: ts.SourceFile, text: string): readonly ts.Node[] =>
  nodesWhere(source, (node): node is ts.StringLiteral | ts.TemplateLiteralToken =>
    (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) && node.text.includes(text));

const disallowed = (source: ts.SourceFile, builtins: readonly string[]): readonly string[] =>
  moduleReferences(source).filter((name) => !MEDIA_CORE.test(name) && !SMOKE_HELPER.test(name) && !builtins.includes(name));

function isInert(value: ts.Expression): boolean {
  if (ts.isNumericLiteral(value) || ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return true;
  if (ts.isParenthesizedExpression(value)) return isInert(value.expression);
  if (ts.isBinaryExpression(value)) return isInert(value.left) && isInert(value.right);
  return ts.isCallExpression(value) && INERT_CALLS.some((pattern) => pattern.test(value.getText()));
}

function constProblems(statement: ts.VariableStatement): readonly string[] {
  if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) return [`line ${lineOf(statement)}: not const`];
  return statement.declarationList.declarations
    .filter(({ initializer }) => initializer === undefined || !isInert(initializer))
    .map((declaration) => `line ${lineOf(declaration)}: ${declaration.name.getText()} runs code at import`);
}

const isRegistration = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
  && statement.expression.expression.getText() === REGISTRATION;

/** What runs when the file is imported, beyond imports, declarations, inert consts and the one registration. */
function topLevelProblems(source: ts.SourceFile): readonly string[] {
  const problems = source.statements.flatMap((statement): readonly string[] => {
    if (ts.isImportDeclaration(statement) || ts.isFunctionDeclaration(statement)) return [];
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) || isRegistration(statement)) return [];
    if (ts.isVariableStatement(statement)) return constProblems(statement);
    return [`line ${lineOf(statement)}: ${ts.SyntaxKind[statement.kind]} runs code at import`];
  });
  const registrations = source.statements.filter(isRegistration).length;
  return registrations === 1 ? problems : [...problems, `${registrations} registrations of ${REGISTRATION}, not one`];
}

/** .env.local is read in one place: the readEnvFile that smokeSettings calls once it has checked the gate. */
function envFileProblems(source: ts.SourceFile): readonly string[] {
  const settings = calls(source, "smokeSettings");
  const reads = calls(source, "readFileSync");
  const reader = settings.length === 1 ? settings[0].arguments[1] : undefined;
  const readsTheFile = reads.length === 1 && reader !== undefined && ts.isArrowFunction(reader) && reader.body === reads[0]
    && reads[0].arguments[0]?.getText() === "ENV_FILE";
  // Only the declaration's own name is not a use: `const copy = ENV_FILE` hands the path on.
  const strayUses = identifiers(source, "ENV_FILE").filter((use) =>
    !(ts.isVariableDeclaration(use.parent) && use.parent.name === use) && use.parent !== reads[0]);
  return [
    ...(settings.length === 1 && settings[0].arguments[0]?.getText() === "process.env" ? [] : ["smokeSettings is not called once, with process.env"]),
    ...(readsTheFile ? [] : ["readFileSync is not called once, as the readEnvFile of smokeSettings, on ENV_FILE"]),
    ...strayUses.map((use) => `line ${lineOf(use)}: ENV_FILE is used outside that call`),
  ];
}

const declarationsOf = (source: ts.SourceFile, name: string): readonly ts.VariableDeclaration[] =>
  nodesWhere(source, (node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText() === name);

// Each module imported once, by exactly these names: no default, namespace, alias, require() or import().
function fsImportProblems(source: ts.SourceFile): readonly string[] {
  return FS_IMPORTS.flatMap(([module, names]) => {
    const imports = source.statements.filter((statement): statement is ts.ImportDeclaration =>
      ts.isImportDeclaration(statement) && referenceOf(statement) === module);
    const references = moduleReferences(source).filter((name) => name === module).length;
    const clause = imports.length === 1 && references === 1 ? imports[0].importClause?.getText() : undefined;
    return clause === names ? [] : [`${module} is not imported once, as ${names}`];
  });
}

/** What the smoke test does with files beyond the env file, against the one shape allowed. */
function captureProblems(source: ts.SourceFile): readonly string[] {
  const declared = SAVER_DECLARATIONS.flatMap(([name, value]) => {
    const found = declarationsOf(source, name);
    return found.length === 1 && found[0].initializer?.getText() === value ? [] : [`${name} is not declared once, as ${value}`];
  });
  const called = FS_CALLS.flatMap((expected) => {
    const name = expected.slice(0, expected.indexOf("("));
    const found = calls(source, name);
    return found.length === 1 && found[0].getText() === expected ? [] : [`${name} is not called once, as ${expected}`];
  });
  // Only its own name and the one captureTarget call: a copy, such as const other = CAPTURED, counts.
  const strayUses = identifiers(source, "CAPTURED").filter((use) =>
    !(ts.isVariableDeclaration(use.parent) && use.parent.name === use)
    && !(ts.isCallExpression(use.parent) && use.parent.getText() === FS_CALLS[1]));
  return [
    ...declared,
    ...called,
    ...strayUses.map((use) => `line ${lineOf(use)}: CAPTURED is used outside captureTarget`),
    ...fsImportProblems(source),
  ];
}

describe("the smoke run's script and Jest configs", () => {
  it("has its own npm script, which runs only the smoke config, in band", () => {
    expect(pkg.scripts["test:media-smoke"]).toBe(SCRIPT);
  });

  it("has a config that matches only tests/smoke, with the root config's transform and @/ mapping", () => {
    const config = require(join(SMOKE, CONFIG)) as Record<string, unknown>;
    expect(Object.keys(config).sort()).toEqual(["moduleNameMapper", "rootDir", "testEnvironment", "testMatch", "transform"]);
    expect(config).toEqual({
      rootDir: ROOT,
      testEnvironment: "node",
      transform: pkg.jest.transform,
      moduleNameMapper: pkg.jest.moduleNameMapper,
      testMatch: ["<rootDir>/tests/smoke/**/*.test.ts"],
    });
  });

  it("leaves the root config matching tests/unit only", () => {
    expect(pkg.jest.testMatch).toEqual(["<rootDir>/tests/unit/**/*.test.ts"]);
  });

  it("asks for Node 20.12 or later, the first with util.parseEnv, in package.json and in the lockfile", () => {
    expect(pkg.engines?.node).toBe(NODE_RANGE);
    // npm copies the field into the lockfile's root entry; a stale copy there would make the next
    // npm install, such as Replit's after each pull, rewrite the lockfile.
    expect(readJson<Lockfile>("package-lock.json").packages[""]?.engines?.node).toBe(NODE_RANGE);
  });

  it("keeps one test file in tests/smoke, beside its helpers and its config", () => {
    expect(files.filter((name) => name.endsWith(".test.ts"))).toEqual([SMOKE_TEST]);
    expect(files.filter((name) => name !== SMOKE_TEST && name !== CONFIG && !helpers.includes(name))).toEqual([]);
  });
});

describe("what tests/smoke may load and touch", () => {
  it.each(helpers)("%s imports only the media core, its sibling helpers and node:crypto, node:path or node:util", (name) => {
    expect(disallowed(read(name), HELPER_BUILTINS)).toEqual([]);
  });

  it.each(IMPORT_FORMS)("finds a helper that names node:fs through %s", (_form, write) => {
    expect(disallowed(parse("smoke-helper.ts", write("node:fs")), HELPER_BUILTINS)).toEqual(["node:fs"]);
  });

  it("lets the smoke test add node:fs, to open the test video, read .env.local and save the captures, and node:timers/promises", () => {
    expect(disallowed(read(SMOKE_TEST), TEST_BUILTINS)).toEqual([]);
  });

  it("lets the config require only node:path and package.json", () => {
    expect(moduleReferences(read(CONFIG))).toEqual(["node:path", "../../package.json"]);
  });

  it("uses neither console nor process.loadEnvFile anywhere", () => {
    const found = files.flatMap((name) => [...identifiers(read(name), "console"), ...identifiers(read(name), "loadEnvFile")]);
    expect(found.map((node) => `${node.getSourceFile().fileName}:${lineOf(node)}`)).toEqual([]);
  });

  it("names .env.local in the smoke test alone, once", () => {
    expect(files.map((name) => [name, textsWith(read(name), ".env.local").length]).filter(([, count]) => count !== 0))
      .toEqual([[SMOKE_TEST, 1]]);
  });
});

describe("the smoke test's top level", () => {
  it("only opens the gate and registers one test, skipped unless the gate is on", () => {
    expect(topLevelProblems(read(SMOKE_TEST))).toEqual([]);
  });

  it("reads .env.local only through smokeSettings, which checks the gate first", () => {
    expect(envFileProblems(read(SMOKE_TEST))).toEqual([]);
  });

  it("opens the video only to read it, and saves each capture into its render's folder, never over a file", () => {
    expect(captureProblems(read(SMOKE_TEST))).toEqual([]);
  });

  it("saves the captures where git ignores them", () => {
    expect(readFileSync(join(ROOT, ".gitignore"), "utf8").split(/\r?\n/)).toContain(IGNORED_CAPTURES);
    expect(IGNORED_CAPTURES).toBe("/tests/unit/media/fixtures/playlists/captured/");
  });
});

describe("the top-level checks themselves", () => {
  const SHAPED = [
    'import { readFileSync } from "node:fs";',
    "const gate = smokeGate(process.env);",
    'const ENV_FILE = join(__dirname, "..", "..", ".env.local");',
    "const LIMIT = 60 * 60_000;",
    "type Limit = number;",
    'function run(): void { smokeSettings(process.env, () => readFileSync(ENV_FILE, "utf8")); }',
    '(gate.on ? it : it.skip)("runs", () => run(), LIMIT);',
  ];
  const shaped = (...extra: readonly string[]): ts.SourceFile => parse("shaped.ts", [...SHAPED, ...extra].join("\n"));

  it("pass a file shaped like the smoke test", () => {
    expect([...topLevelProblems(shaped()), ...envFileProblems(shaped())]).toEqual([]);
  });

  it.each([
    ["reads .env.local at import", 'const env = readFileSync(ENV_FILE, "utf8");'],
    ["sets a variable at import", "let tries = 0;"],
    ["runs a step at import", "if (gate.on) run();"],
    ["registers a second test", 'it("always runs", () => run());'],
  ])("find a file that %s", (_label, line) => {
    expect(topLevelProblems(shaped(line)).length).toBeGreaterThan(0);
  });

  it("find a file with no registration behind the gate", () => {
    const ungated = parse("ungated.ts", SHAPED.slice(0, -1).join("\n"));
    expect(topLevelProblems(ungated)).toEqual([`0 registrations of ${REGISTRATION}, not one`]);
  });

  it.each([
    ["reads the env file outside smokeSettings", 'function peek(): string { return readFileSync(ENV_FILE, "utf8"); }'],
    ["hands the env file's path elsewhere", "function leak(): void { send(ENV_FILE); }"],
    ["copies the env file's path at the top level", "const copy = ENV_FILE;"],
    ["copies the env file's path inside a function", "function copy(): string { const path = ENV_FILE; return path; }"],
    ["calls smokeSettings twice", 'function again(): void { smokeSettings(process.env, () => ""); }'],
  ])("find a file that %s", (_label, line) => {
    expect(envFileProblems(shaped(line)).length).toBeGreaterThan(0);
  });
});

describe("the checks of the smoke test's file use", () => {
  const SAVER = [
    'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
    'import { open } from "node:fs/promises";',
    `const CAPTURED = ${CAPTURED_FOLDER};`,
    'async function video(path: string): Promise<void> { await open(path, "r"); }',
    "function saveCapture(renderId: string, name: string, text: string): void {",
    "  const target = captureTarget(CAPTURED, renderId, name);",
    "  mkdirSync(target.folder, { recursive: true });",
    '  writeFileSync(target.file, text, { flag: "wx" });',
    "}",
  ];
  /** The shaped saver with line `index` replaced, or with lines added at the end. */
  const saver = (index?: number, line?: string, ...extra: readonly string[]): ts.SourceFile =>
    parse("saver.ts", [...SAVER.map((text, at) => (at === index && line !== undefined ? line : text)), ...extra].join("\n"));

  it("pass a file shaped like the smoke test's saver", () => {
    expect(captureProblems(saver())).toEqual([]);
  });

  it.each([
    ["writes over a file it finds", 7, "  writeFileSync(target.file, text);"],
    ["saves somewhere else", 2, 'const CAPTURED = join(__dirname, "..", "unit", "media", "fixtures", "playlists");'],
    ["skips captureTarget", 5, "  const target = { folder: CAPTURED, file: join(CAPTURED, name) };"],
    ["imports another way to write", 0, 'import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";'],
    ["imports node:fs whole", 0, 'import * as fs from "node:fs";'],
    ["opens the video to write", 3, 'async function video(path: string): Promise<void> { await open(path, "w"); }'],
  ])("find a saver that %s", (_label, index, line) => {
    expect(captureProblems(saver(index, line)).length).toBeGreaterThan(0);
  });

  it.each([
    ["writes a second file", 'function stray(): void { writeFileSync(join(CAPTURED, "x.m3u8"), "", { flag: "wx" }); }'],
    ["names a folder beside the captures", 'const AGAIN = join(CAPTURED, "..");'],
    ["copies the captures folder", "const AGAIN = CAPTURED;"],
    ["loads node:fs a second way", 'const fs = require("node:fs");'],
    ["loads node:fs through import-equals", 'import fs = require("node:fs");'],
  ])("find a file that %s", (_label, line) => {
    expect(captureProblems(saver(undefined, undefined, line)).length).toBeGreaterThan(0);
  });
});
