// hls.js reaches learners only on demand (plan task 4.1). One file under src/ names it: the player
// component. One file names that component: its loader, which names it only inside a top-level
// next/dynamic call with ssr: false, which Next.js allows only in a Client Component. So hls.js
// is in no server bundle and in no page's first bundle, and the server side never loads it. Any
// form of naming counts, type-only ones too, through module-references.ts's syntax-tree scan.
// The player starts hls.js from one effect of a fixed form, so its behaviour is tested in node
// through start-hls-player.test.ts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { IMPORT_FORMS, moduleReferences, referenceOf } from "../media/fixtures/module-references";

const ROOT = resolve(__dirname, "..", "..", "..");
const SRC = join(ROOT, "src");
const PLAYER = join(SRC, "components", "lesson", "hls-player.tsx");
const LOADER = join(SRC, "components", "lesson", "lazy-hls-player.tsx");
const CODE_FILE = /\.[cm]?[jt]sx?$/;
// The package, or a path inside it such as hls.js/light.
const HLS_JS = /^hls\.js(?:\/|$)/;
const SERVER_SIDE: readonly string[] = [join(SRC, "lib", "media"), join(SRC, "lib", "server"), join(SRC, "app", "api")];

const parse = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const parseFile = (file: string): ts.SourceFile => parse(file, readFileSync(file, "utf8"));
const shown = (file: string): string => relative(ROOT, file);
const withoutExtension = (path: string): string => path.replace(CODE_FILE, "");

function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

const namesHlsJs = (source: ts.SourceFile): boolean => moduleReferences(source).some((specifier) => HLS_JS.test(specifier));

/** Whether a specifier in the given file names the player: "@/" is src/, "./" and "../" start at the file's folder. */
function namesPlayer(fromFile: string, specifier: string): boolean {
  const named = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
    : specifier.startsWith("./") || specifier.startsWith("../") ? resolve(dirname(fromFile), specifier) : null;
  return named !== null && withoutExtension(named) === withoutExtension(PLAYER);
}

const isUseClient = (statement: ts.Statement | undefined): boolean =>
  statement !== undefined && ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)
  && statement.expression.text === "use client";

/** The value imports a file takes from a module, leaving out type-only ones. */
const valueImportsOf = (source: ts.SourceFile, module: string): readonly ts.ImportDeclaration[] =>
  source.statements.filter(ts.isImportDeclaration).filter((statement) =>
    ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === module
    && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword);

/** The name a file gives a module's default export, when it imports it as a value. */
const defaultImportName = (source: ts.SourceFile, module: string): string | undefined =>
  valueImportsOf(source, module)[0]?.importClause?.name?.text;

const dynamicName = (source: ts.SourceFile): string | undefined => defaultImportName(source, "next/dynamic");

const propertyName = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

/** Whether the call is dynamic(loader, { ssr: false }), with the file's name for next/dynamic. */
function isClientOnlyDynamic(call: ts.CallExpression, dynamic: string): boolean {
  const options = call.arguments[1];
  return ts.isIdentifier(call.expression) && call.expression.text === dynamic
    && options !== undefined && ts.isObjectLiteralExpression(options)
    && options.properties.some((property) => ts.isPropertyAssignment(property)
      && propertyName(property.name) === "ssr" && property.initializer.kind === ts.SyntaxKind.FalseKeyword);
}

// Next.js matches a dynamic() call to its chunk only at a module's top level: export const X = dynamic(...).
const isTopLevel = (call: ts.CallExpression): boolean =>
  ts.isVariableDeclaration(call.parent) && ts.isVariableDeclarationList(call.parent.parent)
  && ts.isVariableStatement(call.parent.parent.parent) && ts.isSourceFile(call.parent.parent.parent.parent);

/**
 * Whether an import() sits in the first argument of a top-level, client-only dynamic() call, and
 * in no other call's arguments, no new expression's arguments and no tagged template on the way.
 */
function loadsOnlyThroughDynamic(node: ts.Node, dynamic: string): boolean {
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) return false;
  for (let child: ts.Node = node, parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    const isArgument = (argument: ts.Expression): boolean => argument === child;
    if (ts.isCallExpression(parent) && parent.arguments.some(isArgument)) {
      return parent.arguments[0] === child && isClientOnlyDynamic(parent, dynamic) && isTopLevel(parent);
    }
    if ((ts.isNewExpression(parent) && parent.arguments?.some(isArgument)) || ts.isTaggedTemplateExpression(parent)) return false;
  }
  return false;
}

/** The nodes of a file that name the player. */
function playerReferences(source: ts.SourceFile): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const specifier = referenceOf(node);
    if (specifier !== undefined && namesPlayer(source.fileName, specifier)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What breaks the loader rule in a file; empty when it keeps it. */
function loaderProblems(source: ts.SourceFile): readonly string[] {
  const dynamic = dynamicName(source);
  const references = playerReferences(source);
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  return [
    ...(isUseClient(source.statements[0]) ? [] : ['does not start with "use client"']),
    ...(dynamic === undefined ? ["does not import next/dynamic"] : []),
    ...(references.length === 0 ? ["never names the player"] : []),
    ...references
      .filter((node) => dynamic === undefined || !loadsOnlyThroughDynamic(node, dynamic))
      .map((node) => `names the player outside a top-level dynamic(() => import(...), { ssr: false }) on line ${lineOf(node)}`),
  ];
}

// The player starts hls.js from one effect, in exactly this form, so start-hls-player.test.ts
// covers what the effect does: React runs the cleanup it returns on unmount and before a new src.
const START = "@/lib/player/start-hls-player";
const EFFECT = "useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src])";

/** Whether a file imports startHlsPlayer as a value, under that name, from its module. */
const importsStart = (source: ts.SourceFile): boolean => valueImportsOf(source, START).some((statement) => {
  const bindings = statement.importClause?.namedBindings;
  return bindings !== undefined && ts.isNamedImports(bindings) && bindings.elements.some((element) =>
    !element.isTypeOnly && element.propertyName === undefined && element.name.text === "startHlsPlayer");
});

/** What a function hands back: its concise body, or the value of its only statement when that is a return. */
function returnedBy(fn: ts.Expression | undefined): ts.Expression | undefined {
  if (fn === undefined || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined;
  if (!ts.isBlock(fn.body)) return fn.body;
  const [only, ...rest] = fn.body.statements;
  return rest.length === 0 && only !== undefined && ts.isReturnStatement(only) ? only.expression : undefined;
}

/** Whether the expression is startHlsPlayer(<hls.js's import>, <ref>.current, src). */
function startsThePlayer(expression: ts.Expression | undefined, hls: string | undefined): boolean {
  if (expression === undefined || !ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression)
    || expression.expression.text !== "startHlsPlayer") return false;
  const [library, media, src, ...rest] = expression.arguments;
  return rest.length === 0 && hls !== undefined && library !== undefined && ts.isIdentifier(library) && library.text === hls
    && media !== undefined && ts.isPropertyAccessExpression(media) && ts.isIdentifier(media.expression) && media.name.text === "current"
    && src !== undefined && ts.isIdentifier(src) && src.text === "src";
}

function isSrcOnly(dependencies: ts.Expression | undefined): boolean {
  if (dependencies === undefined || !ts.isArrayLiteralExpression(dependencies)) return false;
  const [only, ...rest] = dependencies.elements;
  return rest.length === 0 && only !== undefined && ts.isIdentifier(only) && only.text === "src";
}

/** What breaks the effect rule in the player component; empty when it keeps it. */
function effectProblems(source: ts.SourceFile): readonly string[] {
  const effects: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useEffect") effects.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const [effect] = effects;
  const shape = effects.length === 1 && effect !== undefined ? [
    ...(startsThePlayer(returnedBy(effect.arguments[0]), defaultImportName(source, "hls.js")) ? []
      : ["its effect does not return startHlsPlayer(Hls, <ref>.current, src)"]),
    ...(isSrcOnly(effect.arguments[1]) ? [] : ["its effect's dependency list is not exactly [src]"]),
  ] : [`has ${effects.length} useEffect calls, not one`];
  return [...(importsStart(source) ? [] : [`does not import startHlsPlayer from ${START}`]), ...shape];
}

describe("the check itself", () => {
  it.each(["hls.js", "hls.js/light", "hls.js/dist/hls.mjs"])("takes %s for hls.js", (specifier) => {
    expect(HLS_JS.test(specifier)).toBe(true);
  });

  it.each(["hls.js-extra", "my-hls.js", "hlsjs", "./hls.js", "@/components/lesson/hls-player"])("does not take %s for hls.js", (specifier) => {
    expect(HLS_JS.test(specifier)).toBe(false);
  });

  it.each(IMPORT_FORMS)("finds hls.js named through %s, whether or not it loads", (_form, write) => {
    expect(namesHlsJs(parse(join(SRC, "sample.ts"), write("hls.js")))).toBe(true);
  });

  it.each(["@/components/lesson/hls-player", "@/components/lesson/hls-player.tsx", "./hls-player", "../lesson/hls-player"])(
    "takes %s, from the loader's folder, for the player",
    (specifier) => {
      expect(namesPlayer(LOADER, specifier)).toBe(true);
    },
  );

  it.each(["@/components/lesson/hls-player-extra", "@/components/lesson/lazy-hls-player", "./video-embed", "hls-player", "hls.js"])(
    "does not take %s for the player",
    (specifier) => {
      expect(namesPlayer(LOADER, specifier)).toBe(false);
    },
  );

  const loader = (body: string, directive = '"use client";\n'): ts.SourceFile =>
    parse(LOADER, `${directive}import dynamic from "next/dynamic";\n${body}`);

  it.each([
    ["an alias path and a named export", 'export const A = dynamic(() => import("@/components/lesson/hls-player").then((m) => m.HlsPlayer), { ssr: false });'],
    ["a relative path and await", 'export const A = dynamic(async () => (await import("./hls-player")).HlsPlayer, { loading: () => null, ssr: false });'],
  ])("accepts a loader that names the player through %s", (_label, body) => {
    expect(loaderProblems(loader(body))).toEqual([]);
  });

  it.each([
    ["without ssr: false", 'export const A = dynamic(() => import("./hls-player"));'],
    ["with ssr: true", 'export const A = dynamic(() => import("./hls-player"), { ssr: true });'],
    ["with ssr set from a variable", 'const off = false; export const A = dynamic(() => import("./hls-player"), { ssr: off });'],
    ["inside a function, not at the top level", 'export function make() { return dynamic(() => import("./hls-player"), { ssr: false }); }'],
    ["through React.lazy", 'import { lazy } from "react"; export const A = lazy(() => import("./hls-player"));'],
    ["inside another call within dynamic()", 'export const A = dynamic(() => wrap(import("./hls-player")), { ssr: false });'],
    ["inside a later argument of another call within dynamic()", 'export const A = dynamic(() => wrap(0, import("./hls-player")), { ssr: false });'],
    ["inside a new expression within dynamic()", 'export const A = dynamic(() => new Wrap(import("./hls-player")), { ssr: false });'],
    ["inside a tagged template within dynamic()", 'export const A = dynamic(() => tag`${import("./hls-player")}`, { ssr: false });'],
  ])("refuses a loader that names the player %s", (_label, body) => {
    expect(loaderProblems(loader(body))).toEqual([
      "names the player outside a top-level dynamic(() => import(...), { ssr: false }) on line 3",
    ]);
  });

  it("refuses a static import beside a good dynamic() call, since it puts hls.js in the loader's bundle", () => {
    const body = 'import { HlsPlayer } from "./hls-player";\nexport const A = dynamic(() => import("./hls-player"), { ssr: false });';
    expect(loaderProblems(loader(body))).toEqual([
      "names the player outside a top-level dynamic(() => import(...), { ssr: false }) on line 3",
    ]);
  });

  it('refuses a loader without "use client" at the top, where Next.js refuses ssr: false', () => {
    expect(loaderProblems(loader('export const A = dynamic(() => import("./hls-player"), { ssr: false });', "")))
      .toEqual(['does not start with "use client"']);
  });

  it("refuses a loader that does not import next/dynamic or never names the player", () => {
    expect(loaderProblems(parse(LOADER, '"use client";\nexport const A = 1;')))
      .toEqual(["does not import next/dynamic", "never names the player"]);
  });

  const player = (effect: string, imports = `import { startHlsPlayer } from "${START}";\n`): ts.SourceFile => parse(PLAYER, [
    '"use client";',
    'import { useEffect, useRef } from "react";',
    'import Hls from "hls.js";',
    `${imports}export function HlsPlayer({ src, title }: { readonly src: string; readonly title: string }) {`,
    "  const videoRef = useRef<HTMLVideoElement>(null);",
    `  ${effect}`,
    "  return <video ref={videoRef} aria-label={title} />;",
    "}",
  ].join("\n"));
  const RETURN = "its effect does not return startHlsPlayer(Hls, <ref>.current, src)";
  const DEPENDENCIES = "its effect's dependency list is not exactly [src]";

  it.each([
    ["a concise arrow", `${EFFECT};`],
    ["a block that only returns it", "useEffect(() => { return startHlsPlayer(Hls, videoRef.current, src); }, [src]);"],
  ])("accepts an effect that returns startHlsPlayer's cleanup through %s", (_label, effect) => {
    expect(effectProblems(player(effect))).toEqual([]);
  });

  it.each([
    ["calls it without returning its cleanup", "useEffect(() => { startHlsPlayer(Hls, videoRef.current, src); }, [src]);", [RETURN]],
    ["returns attachHls's result instead", "useEffect(() => attachHls({ Hls, media: videoRef.current, src }), [src]);", [RETURN]],
    ["swaps the element and the src", "useEffect(() => startHlsPlayer(Hls, src, videoRef.current), [src]);", [RETURN]],
    ["runs once only, with []", "useEffect(() => startHlsPlayer(Hls, videoRef.current, src), []);", [DEPENDENCIES]],
    ["runs after every render, with no list", "useEffect(() => startHlsPlayer(Hls, videoRef.current, src));", [DEPENDENCIES]],
    ["re-runs for a new title too", "useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src, title]);", [DEPENDENCIES]],
    ["adds a second effect", `${EFFECT};\n  useEffect(() => undefined, []);`, ["has 2 useEffect calls, not one"]],
    ["has no effect", "", ["has 0 useEffect calls, not one"]],
  ])("refuses a player whose effect %s", (_label, effect, problems) => {
    expect(effectProblems(player(effect))).toEqual(problems);
  });

  it.each([
    ["no import", ""],
    ["an import from another module", 'import { startHlsPlayer } from "./start-hls-player-copy";\n'],
    ["a type-only import", `import type { startHlsPlayer } from "${START}";\n`],
  ])("refuses a player that takes startHlsPlayer from %s", (_label, imports) => {
    expect(effectProblems(player(`${EFFECT};`, imports))).toEqual([`does not import startHlsPlayer from ${START}`]);
  });
});

describe("hls.js in src/", () => {
  const files = listCodeFiles(SRC);
  const parsed = new Map(files.map((file) => [file, parseFile(file)]));
  const inFolder = (folder: string, file: string): boolean => file.startsWith(folder + sep);
  const namingHlsJs = (folder: string): readonly string[] =>
    files.filter((file) => inFolder(folder, file) && namesHlsJs(parsed.get(file) as ts.SourceFile)).map(shown);

  it("has the player component and its loader", () => {
    expect(files.length).toBeGreaterThan(0);
    expect([PLAYER, LOADER].filter((file) => !existsSync(file)).map(shown)).toEqual([]);
  });

  it("is named by one file only: the player component", () => {
    expect(namingHlsJs(SRC)).toEqual([shown(PLAYER)]);
  });

  it("puts the player component in a Client Component", () => {
    expect(isUseClient(parsed.get(PLAYER)?.statements[0])).toBe(true);
  });

  it(`has the player start hls.js from one effect only: ${EFFECT}`, () => {
    const source = parsed.get(PLAYER);
    expect(source).toBeDefined();
    expect(effectProblems(source as ts.SourceFile)).toEqual([]);
  });

  it("has the player component named by one file only: its loader", () => {
    const naming = files.filter((file) => moduleReferences(parsed.get(file) as ts.SourceFile)
      .some((specifier) => namesPlayer(file, specifier)));
    expect(naming.map(shown)).toEqual([shown(LOADER)]);
  });

  it("has the loader name the player only inside a top-level next/dynamic call with ssr: false, in a Client Component", () => {
    const source = parsed.get(LOADER);
    expect(source).toBeDefined();
    expect(loaderProblems(source as ts.SourceFile)).toEqual([]);
  });

  it.each(SERVER_SIDE.map((folder) => [shown(folder), folder]))("is named by nothing under %s", (_shown, folder) => {
    expect(files.some((file) => inFolder(folder, file))).toBe(true);
    expect(namingHlsJs(folder)).toEqual([]);
  });
});

describe("src/lib/player", () => {
  it("holds only .ts code files, so the coverage floor's glob in jest.coverage.config.js reaches every one", () => {
    const files = listCodeFiles(join(SRC, "lib", "player"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !file.endsWith(".ts")).map(shown)).toEqual([]);
  });
});
