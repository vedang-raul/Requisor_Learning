// hls.js reaches learners only on demand (plan tasks 4.1 and 4.2.8). One file under src/ names it:
// the player component. One file names that component: its loader, which names it only inside a
// top-level next/dynamic call with ssr: false, which Next.js allows only in a Client Component. So
// hls.js is in no server bundle and in no page's first bundle, and the server side never loads it.
// Any form of naming counts, type-only ones too, through module-references.ts's syntax-tree scan.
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
// covers what the effect does: React runs the cleanup it returns on unmount and before a new
// playback request (task 4.2.8). Only the request is in the list: the link is one object for the
// player's whole life, and a new poster or title must not restart hls.js (D5, D6).
const START = "@/lib/player/start-hls-player";
const EFFECT = "useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback])";
const RETURN = "its effect does not return startHlsPlayer(Hls, <ref>.current, playback, link)";
const DEPENDENCIES = "its effect's dependency list is not exactly [playback]";
const NOT_BARE = "its effect is not called as useEffect(...)";
const STRAY_START = "names startHlsPlayer outside the call its effect returns";
// React's effect hooks. A layout or insertion effect counts as an effect too: a server render runs
// neither, and hls-player-effect.test.ts's stand-in records only useEffect, so only this check
// would see one.
const EFFECT_HOOK = /^use(?:Layout|Insertion)?Effect$/;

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

const isNamed = (node: ts.Expression | undefined, name: string | undefined): boolean =>
  node !== undefined && name !== undefined && ts.isIdentifier(node) && node.text === name;

/** Whether the expression is startHlsPlayer(<hls.js's import>, <ref>.current, playback, link), with nothing more. */
function startsThePlayer(expression: ts.Expression | undefined, hls: string | undefined): boolean {
  if (expression === undefined || !ts.isCallExpression(expression) || !isNamed(expression.expression, "startHlsPlayer")) return false;
  const [library, media, playback, link, ...rest] = expression.arguments;
  return rest.length === 0 && isNamed(library, hls)
    && media !== undefined && ts.isPropertyAccessExpression(media) && ts.isIdentifier(media.expression) && media.name.text === "current"
    && isNamed(playback, "playback") && isNamed(link, "link");
}

function isPlaybackOnly(dependencies: ts.Expression | undefined): boolean {
  if (dependencies === undefined || !ts.isArrayLiteralExpression(dependencies)) return false;
  const [only, ...rest] = dependencies.elements;
  return rest.length === 0 && isNamed(only, "playback");
}

/** The name a call is made under: useEffect for useEffect(...), React.useEffect(...) and React["useEffect"](...). */
function calledName(callee: ts.Expression): string | undefined {
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
    ? callee.argumentExpression.text : undefined;
}

/** Each effect hook a file imports under another name, as "imports useLayoutEffect as useAfterPaint". */
const renamedEffectHooks = (source: ts.SourceFile): readonly string[] =>
  source.statements.filter(ts.isImportDeclaration).flatMap((statement) => {
    const bindings = statement.importClause?.namedBindings;
    return bindings !== undefined && ts.isNamedImports(bindings) ? [...bindings.elements] : [];
  }).flatMap(({ propertyName, name }) => propertyName !== undefined && EFFECT_HOOK.test(propertyName.text)
    && name.text !== propertyName.text ? [`imports ${propertyName.text} as ${name.text}`] : []);

/** How often a file names startHlsPlayer outside its imports. */
function startUses(source: ts.SourceFile): number {
  let uses = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "startHlsPlayer" && !ts.isImportSpecifier(node.parent)) uses += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

/**
 * What breaks the effect rule in the player component; empty when it keeps it. Every call made
 * under the name of one of React's effect hooks counts, through React's namespace too, so a second
 * effect can't hide as React.useEffect(...) (task 4.2.8) or as a layout or insertion effect, and an
 * effect hook imported under another name is refused, since calls to it would escape the count
 * (4.2.8's review). The one effect must be the bare useEffect(...) call, and it is the only place
 * the file may name startHlsPlayer, so no handler, such as onPlay, starts a second hls.js on the
 * element.
 */
function effectProblems(source: ts.SourceFile): readonly string[] {
  const effects: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && EFFECT_HOOK.test(calledName(node.expression) ?? "")) effects.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const [effect] = effects;
  const shape = effects.length === 1 && effect !== undefined ? [
    ...(isNamed(effect.expression, "useEffect") ? [] : [NOT_BARE]),
    ...(startsThePlayer(returnedBy(effect.arguments[0]), defaultImportName(source, "hls.js")) ? [] : [RETURN]),
    ...(isPlaybackOnly(effect.arguments[1]) ? [] : [DEPENDENCIES]),
  ] : [`has ${effects.length} effect calls, not one`];
  return [
    ...(importsStart(source) ? [] : [`does not import startHlsPlayer from ${START}`]),
    ...renamedEffectHooks(source),
    ...shape,
    ...(startUses(source) > 1 ? [STRAY_START] : []),
  ];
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

  const player = (
    effect: string,
    imports = `import { startHlsPlayer } from "${START}";\n`,
    react = 'import { useEffect, useRef } from "react";',
  ): ts.SourceFile => parse(PLAYER, [
    '"use client";',
    react,
    'import Hls from "hls.js";',
    'import type { Playback, PlayerLink } from "@/lib/player/hls-controller";',
    "type Props = { readonly playback: Playback | null; readonly link: PlayerLink; readonly poster?: string; readonly title: string };",
    `${imports}export function HlsPlayer({ playback, link, poster, title }: Props) {`,
    "  const videoRef = useRef<HTMLVideoElement>(null);",
    `  ${effect}`,
    "  return <video ref={videoRef} controls playsInline poster={poster} aria-label={title} />;",
    "}",
  ].join("\n"));
  /** The pinned call with other arguments, for refused shapes. */
  const starting = (args: string, dependencies = "[playback]"): string => `useEffect(() => startHlsPlayer(${args}), ${dependencies});`;

  it.each([
    ["a concise arrow", `${EFFECT};`],
    ["a block that only returns it", "useEffect(() => { return startHlsPlayer(Hls, videoRef.current, playback, link); }, [playback]);"],
  ])("accepts an effect that returns startHlsPlayer's cleanup through %s, with its four arguments", (_label, effect) => {
    expect(effectProblems(player(effect))).toEqual([]);
  });

  it.each([
    ["calls it without returning its cleanup", "useEffect(() => { startHlsPlayer(Hls, videoRef.current, playback, link); }, [playback]);", [RETURN]],
    ["returns attachHls's result instead", "useEffect(() => attachHls({ Hls, media: videoRef.current, src: playback.src }), [playback]);", [RETURN]],
    ["swaps the element and the playback request", starting("Hls, playback, videoRef.current, link"), [RETURN]],
    ["swaps the playback request and the link", starting("Hls, videoRef.current, link, playback"), [RETURN]],
    ["passes three arguments, leaving out the link", starting("Hls, videoRef.current, playback"), [RETURN]],
    ["passes a fifth argument", starting("Hls, videoRef.current, playback, link, poster"), [RETURN]],
    ["keeps task 4.1's form", "useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src]);", [RETURN, DEPENDENCIES]],
    ["runs once only, with []", starting("Hls, videoRef.current, playback, link", "[]"), [DEPENDENCIES]],
    ["runs after every render, with no list", "useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link));", [DEPENDENCIES]],
    ["re-runs for a new link too", starting("Hls, videoRef.current, playback, link", "[playback, link]"), [DEPENDENCIES]],
    ["re-runs for a new poster too", starting("Hls, videoRef.current, playback, link", "[playback, poster]"), [DEPENDENCIES]],
    ["re-runs for a new title too", starting("Hls, videoRef.current, playback, link", "[playback, title]"), [DEPENDENCIES]],
    ["re-runs only for a new src, missing a new request for the same one", starting("Hls, videoRef.current, playback, link", "[playback.src]"), [DEPENDENCIES]],
    ["adds a second effect", `${EFFECT};\n  useEffect(() => undefined, []);`, ["has 2 effect calls, not one"]],
    ["adds a second effect through React.useEffect", `${EFFECT};\n  React.useEffect(() => undefined, []);`, ["has 2 effect calls, not one"]],
    ['adds a second effect through React["useEffect"]', `${EFFECT};\n  React["useEffect"](() => undefined, []);`, ["has 2 effect calls, not one"]],
    ["adds a second effect through useLayoutEffect", `${EFFECT};\n  useLayoutEffect(() => { videoRef.current?.load(); }, [poster]);`, ["has 2 effect calls, not one"]],
    ["adds a second effect through useInsertionEffect", `${EFFECT};\n  useInsertionEffect(() => undefined, []);`, ["has 2 effect calls, not one"]],
    ["is called as React.useEffect", `React.${EFFECT};`, [NOT_BARE]],
    ["is a layout effect", "useLayoutEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]);", [NOT_BARE]],
    ["has a second startHlsPlayer call beside it", `${EFFECT};\n  const replay = () => startHlsPlayer(Hls, videoRef.current, playback, link);`, [STRAY_START]],
    ["has no effect", "", ["has 0 effect calls, not one"]],
  ])("refuses a player whose effect %s", (_label, effect, problems) => {
    expect(effectProblems(player(effect))).toEqual(problems);
  });

  // A call to an effect hook under another name would escape the count.
  it.each([
    ["useLayoutEffect", 'import { useEffect, useLayoutEffect as useAfterPaint, useRef } from "react";'],
    ["useEffect", 'import { useEffect, useEffect as useAfterPaint, useRef } from "react";'],
  ])("refuses a player that imports %s under another name, for a second effect", (hook, react) => {
    const effect = `${EFFECT};\n  useAfterPaint(() => { videoRef.current?.load(); }, [poster]);`;
    expect(effectProblems(player(effect, undefined, react))).toEqual([`imports ${hook} as useAfterPaint`]);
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
