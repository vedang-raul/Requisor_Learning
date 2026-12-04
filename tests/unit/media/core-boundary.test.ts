import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { COMPUTED, IMPORT_FORMS, moduleReferences, runtimeReferences } from "./fixtures/module-references";

// The media core must stay liftable into the second product, so it may use only its own
// files, node:crypto, node:buffer and the AWS SDK (plan task 1.2, ARCHITECTURE.md 14.1). ESLint
// is not wired in this repo, so this test holds the line, through the syntax-tree scan in
// fixtures/module-references.ts that the smoke run's wiring test shares.

const ROOT = resolve(__dirname, "..", "..", "..");
const CORE = join(ROOT, "src", "lib", "media");
const CORE_TESTS = join(ROOT, "tests", "unit", "media");
const CODE_FILE = /\.[cm]?[jt]sx?$/;
// Package name, then optional subpath segments; no segment may start with a dot, so
// "@aws-sdk/client-s3/../../pg" cannot climb out to another package.
const AWS_SDK = /^@aws-sdk\/[a-z0-9][a-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
// The builtins the core may import, each named. Any other, such as node:fs, node:child_process,
// node:net, node:http or node:worker_threads, would tie the core to one kind of host.
const CORE_BUILTINS: readonly string[] = ["node:crypto", "node:buffer"];

const parse = (fileName: string, text: string): ts.SourceFile =>
  ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest);

function isAllowedSpecifier(specifier: string, fromFile: string): boolean {
  if (specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../")) {
    const target = resolve(dirname(fromFile), specifier);
    return target === CORE || target.startsWith(CORE + sep);
  }
  // A bare "crypto" also loads the builtin, but the node: form cannot be shadowed by a package.
  if (specifier.startsWith("node:")) return CORE_BUILTINS.includes(specifier);
  return AWS_SDK.test(specifier);
}

/** The modules a file in the core names that the boundary does not allow. */
const refusedIn = (source: ts.SourceFile, file: string): readonly string[] =>
  moduleReferences(source).filter((specifier) => !isAllowedSpecifier(specifier, file));

const hasDeclareModifier = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement)
  && (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);

// Conservative on purpose: anything that might emit JavaScript counts as runtime code.
function isTypeOnlyStatement(statement: ts.Statement): boolean {
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return true;
  if (ts.isImportDeclaration(statement)) return statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
  if (ts.isExportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) return statement.isTypeOnly;
  return hasDeclareModifier(statement);
}

const isTypeOnlyModule = (source: ts.SourceFile): boolean => source.statements.every(isTypeOnlyStatement);

function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

const testFileFor = (coreFile: string): string =>
  join(CORE_TESTS, relative(CORE, coreFile).replace(CODE_FILE, ".test.ts"));

// The file a test file's specifier names, without its extension: the @/ alias is src/, and a
// relative path starts at the test file's folder. A package name names no core file.
function namedFile(testFile: string, specifier: string): string | undefined {
  if (specifier.startsWith("@/")) return join(ROOT, "src", specifier.slice(2)).replace(CODE_FILE, "");
  if (specifier.startsWith("./") || specifier.startsWith("../")) return resolve(dirname(testFile), specifier).replace(CODE_FILE, "");
  return undefined;
}

/**
 * True when a file names the core module in a form that loads it. On a test file's source this
 * reads syntax only; on emitted() it reads what ts-jest runs.
 */
const loadsModule = (test: ts.SourceFile, coreFile: string): boolean =>
  runtimeReferences(test).some((specifier) => namedFile(test.fileName, specifier) === coreFile.replace(CODE_FILE, ""));

// What ts-jest runs: the test file compiled alone, with imports used only as types dropped.
// Without verbatimModuleSyntax, as in this repo, the compiler also drops a value import whose
// names are never used as values, which no syntax scan can tell.
const emitted = (test: ts.SourceFile): ts.SourceFile => {
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, isolatedModules: true, esModuleInterop: true };
  const { outputText } = ts.transpileModule(test.text, { fileName: test.fileName, compilerOptions });
  return ts.createSourceFile(`${test.fileName}.js`, outputText, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
};

const sample = (text: string): ts.SourceFile => parse(join(CORE, "sample.ts"), text);
const fromConfig = join(CORE, "config.ts");

describe("the boundary scan's own helpers", () => {
  it.each(["./types", "./profiles/lecture-v1", "node:crypto", "node:buffer", "@aws-sdk/client-s3",
    "@aws-sdk/s3-request-presigner", "@aws-sdk/client-mediaconvert", "@aws-sdk/client-s3/dist-types/commands"])(
    "allows %s",
    (specifier) => {
      expect(isAllowedSpecifier(specifier, fromConfig)).toBe(true);
    },
  );

  it("allows a parent path that stays inside the folder", () => {
    expect(isAllowedSpecifier("../keys", join(CORE, "profiles", "lecture-v1.ts"))).toBe(true);
  });

  it.each([
    "..", "../server/db", "../../app/api/media/route", "@/lib/server/db", "next/server", "pg", "next-auth",
    "crypto", "node:no-such-module", "@smithy/types", "aws-sdk", "@aws-sdk/../pg", "@aws-sdk/client-s3/../../pg",
    join(CORE, "keys.ts"), "file:///tmp/x.js", COMPUTED,
    "node:fs", "node:child_process", "node:net", "node:http", "node:worker_threads",
  ])("refuses %s", (specifier) => {
    expect(isAllowedSpecifier(specifier, fromConfig)).toBe(false);
  });

  it.each(IMPORT_FORMS)("refuses a module outside the boundary named through %s", (_form, write) => {
    expect(refusedIn(sample(write("pg")), fromConfig)).toEqual(["pg"]);
  });

  it.each([
    ["type aliases and interfaces", 'export type A = "a" | "b";\nexport interface B { readonly a: A }'],
    ["type-only imports and re-exports", 'import type { A } from "./a";\nexport type { A };\nexport type { C } from "./c";'],
    ["ambient declarations", "export declare function f(): void;\ndeclare const g: number;"],
  ])("treats %s as type-only", (_label, text) => {
    expect(isTypeOnlyModule(sample(text))).toBe(true);
  });

  it.each([
    ["a constant beside a type", "export type A = string;\nexport const a = 1;"],
    ["a function", "export function f(): void {}"],
    ["an enum", "export enum E { A }"],
    ["a class", "export class C {}"],
    ["a value import used only as a type", 'import { a } from "./a";\nexport type B = typeof a;'],
    // verbatimModuleSyntax keeps this as import "./a", so it can run code.
    ["an inline type modifier", 'import { type A } from "./a";\nexport type B = A;'],
    ["a side-effect import", 'import "./a";'],
    ["a value re-export", 'export { a } from "./a";'],
    ["a default export", "export default {};"],
  ])("treats %s as runtime code", (_label, text) => {
    expect(isTypeOnlyModule(sample(text))).toBe(false);
  });

  it("maps a core module to its test file at the same relative path", () => {
    expect(testFileFor(join(CORE, "profiles", "lecture-v1.ts")))
      .toBe(join(CORE_TESTS, "profiles", "lecture-v1.test.ts"));
    expect(testFileFor(join(CORE, "config.ts"))).toBe(join(CORE_TESTS, "config.test.ts"));
  });

  const configTest = (text: string): ts.SourceFile => parse(join(CORE_TESTS, "config.test.ts"), text);

  it.each(IMPORT_FORMS)("counts a test file as loading its module through %s only when that form loads it", (_form, write, loads) => {
    expect(loadsModule(configTest(write("@/lib/media/config")), fromConfig)).toBe(loads);
  });

  it.each(["@/lib/media/config", "@/lib/media/config.ts", "../../../src/lib/media/config"])(
    "finds the module named as %s",
    (specifier) => {
      expect(loadsModule(configTest(`import { loadMediaConfig } from "${specifier}";`), fromConfig)).toBe(true);
    },
  );

  it.each(["@/lib/media/config-extra", "@/lib/media/keys", "@/lib/media", "./config", "config", COMPUTED])(
    "does not take %s for the module",
    (specifier) => {
      expect(loadsModule(configTest(`import { a } from "${specifier}";`), fromConfig)).toBe(false);
    },
  );

  it.each<readonly [string, string, boolean]>([
    ["a value import used as a value", 'import { loadMediaConfig } from "@/lib/media/config";\nloadMediaConfig({});', true],
    ["a namespace import used as a value", 'import * as config from "@/lib/media/config";\nconfig.loadMediaConfig({});', true],
    ["a side-effect import", 'import "@/lib/media/config";', true],
    ["a relative path used as a value", 'import { loadMediaConfig } from "../../../src/lib/media/config";\nloadMediaConfig({});', true],
    ["a value import used only as a type", 'import { MediaConfigError } from "@/lib/media/config";\nlet e: MediaConfigError | undefined;', false],
    ["a namespace import used only as a type", 'import * as config from "@/lib/media/config";\nlet c: config.MediaConfigProblem | undefined;', false],
    ["a value import whose names are never used", 'import { loadMediaConfig } from "@/lib/media/config";', false],
  ])("counts %s as loading the module only when the compiled test file still loads it", (_label, text, loads) => {
    expect(loadsModule(emitted(configTest(text)), fromConfig)).toBe(loads);
  });
});

describe("the media core in src/lib/media/", () => {
  const coreFiles = (): readonly string[] => listCodeFiles(CORE);
  const parseFile = (file: string): ts.SourceFile => parse(file, readFileSync(file, "utf8"));
  const shown = (file: string): string => relative(ROOT, file);

  it("has at least one file", () => {
    expect(coreFiles().length).toBeGreaterThan(0);
  });

  it("imports only its own files, node:crypto, node:buffer and @aws-sdk packages", () => {
    const files = coreFiles();
    expect(files.length).toBeGreaterThan(0);
    const refused = files.flatMap((file) => refusedIn(parseFile(file), file)
      .map((specifier) => `${shown(file)} imports ${specifier}`));
    expect(refused).toEqual([]);
  });

  // Profiles build on the core, never the reverse, so the second product can leave lecture-v1
  // out and bring its own profile.
  it("has no module outside profiles/ that imports a profile", () => {
    const profiles = join(CORE, "profiles");
    const inProfiles = (path: string): boolean => path === profiles || path.startsWith(profiles + sep);
    const outside = coreFiles().filter((file) => !inProfiles(file));
    expect(outside.length).toBeGreaterThan(0);
    const reaching = outside.flatMap((file) => moduleReferences(parseFile(file))
      .filter((specifier) => specifier.startsWith(".") && inProfiles(resolve(dirname(file), specifier)))
      .map((specifier) => `${shown(file)} imports ${specifier}`));
    expect(reaching).toEqual([]);
  });

  // The floor applies to full coverage runs only (plan decision 20). Jest fails any --coverage
  // run that loads no file under a floor's key, so a floor in package.json would break a
  // coverage run of one unrelated test file.
  type JestSettings = Readonly<Record<string, unknown>> & {
    readonly coverageThreshold?: Readonly<Record<string, unknown>>;
  };
  type Manifest = { readonly scripts?: Readonly<Record<string, string>>; readonly jest?: JestSettings };
  const readManifest = (): Manifest => JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;
  // Jest checks a glob key against each file it matches, but a folder key only once, against the
  // folder's total, where a weak file can hide behind strong ones.
  const PER_FILE_FLOOR = "./src/lib/media/**/*.ts";
  // The app side of the media work (plan task 2.2), held to the same floor.
  const SERVER_PER_FILE_FLOOR = "./src/lib/server/media/**/*.ts";
  // The lesson player's helpers (plan task 4.1), held to the same floor.
  const PLAYER_PER_FILE_FLOOR = "./src/lib/player/**/*.ts";
  // The player's two components, hls-player.tsx and lazy-hls-player.tsx, held to it too: the
  // tests run the effect and the loader by hand (hls-player-effect.test.ts and
  // lazy-hls-player-loader.test.ts).
  const PLAYER_COMPONENTS_PER_FILE_FLOOR = "./src/components/lesson/*hls-player.tsx";
  // The uploaded video's folder (plan task 4.2.10, decision D14): its components and its hook, file
  // by file. Jest's glob expands the braces, so the one key reaches .ts and .tsx files alike.
  const UPLOADED_VIDEO_FOLDER = join(ROOT, "src", "components", "lesson", "uploaded-video");
  const UPLOADED_VIDEO_PER_FILE_FLOOR = "./src/components/lesson/uploaded-video/*.{ts,tsx}";
  const FLOOR = { branches: 80, functions: 80, lines: 80, statements: 80 };

  it("keeps an 80% coverage floor on each core file, each app-side media file, each player helper and each player component in full coverage runs (npm run test:coverage)", () => {
    const manifest = readManifest();
    expect(manifest.scripts?.["test:coverage"]).toBe("jest --runInBand --coverage --config jest.coverage.config.js");
    const configPath = join(ROOT, "jest.coverage.config.js");
    expect(existsSync(configPath)).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the config is CommonJS by design
    const { coverageThreshold, ...rest } = require(configPath) as JestSettings;
    expect(coverageThreshold).toEqual({
      [PER_FILE_FLOOR]: FLOOR,
      [SERVER_PER_FILE_FLOOR]: FLOOR,
      [PLAYER_PER_FILE_FLOOR]: FLOOR,
      [PLAYER_COMPONENTS_PER_FILE_FLOOR]: FLOOR,
      [UPLOADED_VIDEO_PER_FILE_FLOOR]: FLOOR,
    });
    // Everything else is the everyday settings, so the two can't drift apart.
    expect(rest).toEqual(manifest.jest);
  });

  it("pins the uploaded-video floor", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the config is CommonJS by design
    const { coverageThreshold } = require(join(ROOT, "jest.coverage.config.js")) as JestSettings;
    expect(coverageThreshold?.[UPLOADED_VIDEO_PER_FILE_FLOOR]).toEqual(FLOOR);
    // The key's * stops at the folder, so each code file must sit in it directly, as .ts or .tsx.
    const files = listCodeFiles(UPLOADED_VIDEO_FOLDER);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => dirname(file) !== UPLOADED_VIDEO_FOLDER || !/\.tsx?$/.test(file)).map(shown)).toEqual([]);
  });

  it("holds only .ts code files, so the per-file floor's glob reaches every one", () => {
    const files = coreFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !file.endsWith(".ts")).map(shown)).toEqual([]);
  });

  it("leaves the everyday Jest settings without a floor, so partial coverage runs work", () => {
    expect(readManifest().jest).toBeDefined();
    expect(readManifest().jest?.coverageThreshold).toBeUndefined();
  });

  it("has a test file at the same relative path for every module with runtime code", () => {
    const files = coreFiles();
    expect(files.length).toBeGreaterThan(0);
    const missing = files
      .filter((file) => !isTypeOnlyModule(parseFile(file)))
      .map(testFileFor)
      .filter((testFile) => !existsSync(testFile))
      .map(shown);
    expect(missing).toEqual([]);
  });

  // A test file that uses its module's names only as types leaves the module unrun, because
  // ts-jest drops that import, so this reads the compiled file. Coverage is no backstop: a module
  // that no test loads is left out of the report, and no floor checks a file the report leaves out.
  it("has a same-path test file that loads its module, not only its types, for every module with runtime code", () => {
    const runtime = coreFiles().filter((file) => !isTypeOnlyModule(parseFile(file)));
    expect(runtime.length).toBeGreaterThan(0);
    const unloaded = runtime
      .filter((file) => !(existsSync(testFileFor(file)) && loadsModule(emitted(parseFile(testFileFor(file))), file)))
      .map((file) => `${shown(testFileFor(file))} does not load ${shown(file)}`);
    expect(unloaded).toEqual([]);
  });
});
