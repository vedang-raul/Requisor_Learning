// The caption editor's loader, called by hand (plan task 5.2c), in the form of
// tests/unit/player/lazy-hls-player-loader.test.ts. A stand-in next/dynamic writes down what
// lazy-caption-editor.tsx hands it, and the tests call the loader as the browser's next/dynamic does
// when a tutor first presses Edit on a language's row. The editor is a stand-in too, so its own
// imports, the player's container among them, never load here. The last case reads every code file
// under src with typescript, as tests/unit/player/player-boundary.test.ts does for the player, so the
// editor stays out of the tutor page's first bundle.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import dynamic from "next/dynamic";
import * as ts from "typescript";
import { CaptionEditor } from "@/components/tutor/caption-editor";
import { LazyCaptionEditor } from "@/components/tutor/lazy-caption-editor";
import { FullWindow } from "@/components/ui/full-window";
import { referenceOf } from "./media/fixtures/module-references";

// The stand-in is made inside the factory: lazy-caption-editor.tsx calls dynamic() while its import
// above loads, before a const declared in this file would be set.
jest.mock("next/dynamic", () => ({ __esModule: true, default: jest.fn(() => () => null) }));

// One stand-in component, so loading the editor's module loads nothing it imports.
jest.mock("@/components/tutor/caption-editor", () => ({ __esModule: true, CaptionEditor: () => null }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const ROOT = resolve(__dirname, "..", "..");
const SRC = join(ROOT, "src");
const EDITOR = join(SRC, "components", "tutor", "caption-editor.tsx");
const LOADER = join(SRC, "components", "tutor", "lazy-caption-editor.tsx");
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const STATIC_IMPORT = 'import { CaptionEditor } from "@/components/tutor/caption-editor";\n';

// What lazy-caption-editor.tsx handed next/dynamic as it loaded. package.json's Jest settings clear no
// mocks between tests, so the call is still there.
const handed = jest.mocked(dynamic).mock;

/** The loader lazy-caption-editor.tsx handed next/dynamic. */
function loader(): () => Promise<unknown> {
  const [call] = handed.calls;
  const handedLoader = call?.[0];
  if (typeof handedLoader !== "function") throw new Error("lazy-caption-editor.tsx handed next/dynamic no loader");
  return handedLoader;
}

// The scan below repeats tests/unit/player/player-boundary.test.ts's (namesPlayer, isClientOnlyDynamic,
// isTopLevel, loadsOnlyThroughDynamic, loaderProblems), which that file does not export, for the editor.
const parse = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const withoutExtension = (path: string): string => path.replace(CODE_FILE, "");

function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

/** Whether a specifier in the given file names the editor: "@/" is src/, "./" and "../" start at the file's folder. */
function namesEditor(fromFile: string, specifier: string): boolean {
  const named = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
    : specifier.startsWith("./") || specifier.startsWith("../") ? resolve(dirname(fromFile), specifier) : null;
  return named !== null && withoutExtension(named) === withoutExtension(EDITOR);
}

/** The nodes of a file that name the editor, in any form. */
function editorReferences(source: ts.SourceFile): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const specifier = referenceOf(node);
    if (specifier !== undefined && namesEditor(source.fileName, specifier)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const isUseClient = (statement: ts.Statement | undefined): boolean =>
  statement !== undefined && ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)
  && statement.expression.text === "use client";

/** The name a file gives next/dynamic's default export, when it imports it as a value. */
const dynamicName = (source: ts.SourceFile): string | undefined => source.statements.filter(ts.isImportDeclaration)
  .find((statement) => ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === "next/dynamic"
    && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword)?.importClause?.name?.text;

const propertyName = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

/** Whether the call is dynamic(loader, { ssr: false }), with the file's name for next/dynamic. */
function isClientOnlyDynamic(call: ts.CallExpression, name: string): boolean {
  const options = call.arguments[1];
  return ts.isIdentifier(call.expression) && call.expression.text === name
    && options !== undefined && ts.isObjectLiteralExpression(options)
    && options.properties.some((property) => ts.isPropertyAssignment(property)
      && propertyName(property.name) === "ssr" && property.initializer.kind === ts.SyntaxKind.FalseKeyword);
}

// Next.js matches a dynamic() call to its chunk only at a module's top level: export const X = dynamic(...).
const isTopLevel = (call: ts.CallExpression): boolean =>
  ts.isVariableDeclaration(call.parent) && ts.isVariableDeclarationList(call.parent.parent)
  && ts.isVariableStatement(call.parent.parent.parent) && ts.isSourceFile(call.parent.parent.parent.parent);

/** Whether an import() sits in the first argument of a top-level, client-only dynamic() call, and in no other call on the way. */
function loadsOnlyThroughDynamic(node: ts.Node, name: string): boolean {
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) return false;
  for (let child: ts.Node = node, parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    const isArgument = (argument: ts.Expression): boolean => argument === child;
    if (ts.isCallExpression(parent) && parent.arguments.some(isArgument)) {
      return parent.arguments[0] === child && isClientOnlyDynamic(parent, name) && isTopLevel(parent);
    }
    if ((ts.isNewExpression(parent) && parent.arguments?.some(isArgument)) || ts.isTaggedTemplateExpression(parent)) return false;
  }
  return false;
}

/** What breaks the loader rule in a file; empty when it keeps it. */
function loaderProblems(source: ts.SourceFile): readonly string[] {
  const name = dynamicName(source);
  const references = editorReferences(source);
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  return [
    ...(isUseClient(source.statements[0]) ? [] : ['does not start with "use client"']),
    ...(name === undefined ? ["does not import next/dynamic"] : []),
    ...(references.length === 1 ? [] : [`names the editor ${references.length} times, not once`]),
    ...references
      .filter((node) => name === undefined || !loadsOnlyThroughDynamic(node, name))
      .map((node) => `names the editor outside a top-level dynamic(() => import(...), { ssr: false }) on line ${lineOf(node)}`),
  ];
}

describe("LazyCaptionEditor, made by a stand-in next/dynamic (plan task 5.2c)", () => {
  it("is the component next/dynamic returned, made once, with server rendering off", () => {
    expect(handed.calls).toHaveLength(1);
    expect(handed.calls[0]?.[1]?.ssr).toBe(false);
    expect(LazyCaptionEditor).toBe(handed.results[0]?.value);
  });

  it("its loader loads the editor's component itself, not the module around it", async () => {
    await expect(loader()()).resolves.toBe(CaptionEditor);
  });

  // No approved frame draws the moment between Edit and the editor's code arriving (Needs a mock, 1).
  it("while the chunk loads a blank panel holds the dialog's place, hidden from screen readers and saying nothing", () => {
    const loading = handed.calls[0]?.[1]?.loading;
    const markup = renderToStaticMarkup(loading?.({ isLoading: true, pastDelay: true, error: null }));
    expect(markup).toBe('<div aria-hidden="true" class="fixed inset-0 z-[100] !mt-0 bg-background"></div>');
  });

  // The panel covers the window as the editor will, so it leaves the lesson list's framer-motion transform too (browser
  // pass ER1-F1), and the page behind it stays still. In node there is no body, so FullWindow draws it in place.
  it("the blank panel is drawn through FullWindow, into the page's body, as the editor's dialog is", () => {
    const panel = handed.calls[0]?.[1]?.loading?.({ isLoading: true, pastDelay: true, error: null });
    if (!React.isValidElement(panel)) throw new Error("the loading panel is not one element");
    const { children } = panel.props as { readonly children?: React.ReactNode };
    expect([panel.type, React.isValidElement(children) && renderToStaticMarkup(children)])
      .toEqual([FullWindow, '<div aria-hidden="true" class="fixed inset-0 z-[100] !mt-0 bg-background"></div>']);
  });

  it("it is a Client Component, and the one file that names the editor", () => {
    const text = readFileSync(LOADER, "utf8");
    expect(text.split("\n")[0]).toBe('"use client";');
    const naming = listCodeFiles(SRC).filter((file) => editorReferences(parse(file, readFileSync(file, "utf8"))).length > 0);
    expect(naming.map((file) => relative(ROOT, file))).toEqual([relative(ROOT, LOADER)]);
    expect(loaderProblems(parse(LOADER, text))).toEqual([]);
    // A static import beside the dynamic one would put the editor in the page's first bundle.
    const anchor = 'import dynamic from "next/dynamic";\n';
    expect(text.split(anchor).length - 1).toBe(1);
    const lineOfAnchor = text.split("\n").indexOf(anchor.trim()) + 2;
    expect(loaderProblems(parse(LOADER, text.replace(anchor, `${anchor}${STATIC_IMPORT}`)))).toEqual([
      "names the editor 2 times, not once",
      `names the editor outside a top-level dynamic(() => import(...), { ssr: false }) on line ${lineOfAnchor}`,
    ]);
  });
});
