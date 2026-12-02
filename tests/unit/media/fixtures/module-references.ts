import * as ts from "typescript";

// The one scan of which modules a file names, shared by the core boundary test and the smoke
// run's wiring test. Each test used to carry its own copy, and the copies drifted apart: the
// smoke one missed import-equals. It reads the syntax tree, so an import that appears only in a
// comment or a string never counts. It catches accidental coupling, not deliberate tricks such
// as process.getBuiltinModule, a renamed require or eval; code review covers those.

/** Stands for an import() or require() whose argument is not a plain string: no rule can check it. */
export const COMPUTED = "<computed specifier>";

const literalText = (node: ts.Node | undefined): string =>
  node !== undefined && ts.isStringLiteralLike(node) ? node.text : COMPUTED;

// import(), require() and require.resolve() each name a module in their first argument.
function isModuleCall(callee: ts.Expression): boolean {
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(callee)) return callee.text === "require";
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    && callee.expression.text === "require" && callee.name.text === "resolve";
}

/** The module a node names, or undefined when the node names none. */
export function referenceOf(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node)) return literalText(node.moduleSpecifier);
  if (ts.isExportDeclaration(node)) return node.moduleSpecifier && literalText(node.moduleSpecifier);
  if (ts.isImportEqualsDeclaration(node)) {
    return ts.isExternalModuleReference(node.moduleReference) ? literalText(node.moduleReference.expression) : undefined;
  }
  if (ts.isImportTypeNode(node)) return literalText(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
  if (ts.isModuleDeclaration(node)) return ts.isStringLiteral(node.name) ? node.name.text : undefined;
  if (ts.isCallExpression(node) && isModuleCall(node.expression)) return literalText(node.arguments[0]);
  return undefined;
}

// The modules the tree's nodes name, in source order, from the nodes that pass the test.
function referencesWhere(source: ts.SourceFile, keep: (node: ts.Node) => boolean): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const reference = referenceOf(node);
    if (reference !== undefined && keep(node)) found.push(reference);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Every module a file names: its triple-slash references first, then the rest in source order. */
export function moduleReferences(source: ts.SourceFile): readonly string[] {
  // Triple-slash directives live in comments, so the compiler lists them apart from the tree.
  const directives = [...source.referencedFiles, ...source.typeReferenceDirectives].map((ref) => ref.fileName);
  return [...directives, ...referencesWhere(source, () => true)];
}

// Without verbatimModuleSyntax, as in this repo, the compiler drops an import or re-export list
// whose every name is marked type, and an empty import list, so neither loads its module.
const everyNameIsType = (names: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): boolean =>
  names.every((name) => name.isTypeOnly);

function importLoads(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return true;
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return false;
  const named = clause.namedBindings;
  return clause.name !== undefined || named === undefined || ts.isNamespaceImport(named) || !everyNameIsType(named.elements);
}

// Whether a node that names a module also loads it when the file runs. Directives, import types,
// module declarations and require.resolve name a module without loading it.
function loadsWhenRun(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) return importLoads(node.importClause);
  if (ts.isExportDeclaration(node)) {
    const named = node.exportClause;
    return !node.isTypeOnly && (named === undefined || ts.isNamespaceExport(named) || !everyNameIsType(named.elements));
  }
  if (ts.isImportEqualsDeclaration(node)) return !node.isTypeOnly;
  return ts.isCallExpression(node) && !ts.isPropertyAccessExpression(node.expression);
}

/**
 * The modules a file loads when it runs, in source order: value imports and re-exports, import()
 * and require(). It reads syntax only, so it still counts a value import whose names are never
 * used as values, which the compiler drops. A check that must match what runs reads the compiled
 * file instead, as core-boundary.test.ts does for each module's same-path test file.
 */
export function runtimeReferences(source: ts.SourceFile): readonly string[] {
  return referencesWhere(source, loadsWhenRun);
}

/**
 * A form of naming a module, a line of code that names the given module in that form, and
 * whether that line loads the module when the file runs.
 */
export type ImportForm = readonly [form: string, write: (specifier: string) => string, loads: boolean];

/**
 * Every form the scan finds, so each test that applies a rule to the scan can show the rule
 * holds for all of them. The triple-slash forms come first: a directive counts only above a
 * file's first statement. A form loads its module unless its syntax marks it as types only:
 * type-only forms, and imports or re-exports whose every name is marked type. Whether a file
 * uses an import's names as values is beyond the scan (see runtimeReferences).
 */
export const IMPORT_FORMS: readonly ImportForm[] = [
  ["a triple-slash path reference", (specifier) => `/// <reference path="${specifier}" />`, false],
  ["a triple-slash types reference", (specifier) => `/// <reference types="${specifier}" />`, false],
  ["a default import", (specifier) => `import a from "${specifier}";`, true],
  ["a type-only import", (specifier) => `import type { B } from "${specifier}";`, false],
  ["a side-effect import", (specifier) => `import "${specifier}";`, true],
  ["a namespace import", (specifier) => `import * as c from "${specifier}";`, true],
  ["an import-equals require", (specifier) => `import d = require("${specifier}");`, true],
  ["an export from", (specifier) => `export { e } from "${specifier}";`, true],
  ["an export of everything from", (specifier) => `export * from "${specifier}";`, true],
  ["a type-only export from", (specifier) => `export type { G } from "${specifier}";`, false],
  ["a dynamic import", (specifier) => `const h = await import("${specifier}");`, true],
  ["a require call", (specifier) => `const i = require("${specifier}");`, true],
  ["a require.resolve call", (specifier) => `const j = require.resolve("${specifier}");`, false],
  ["an import type", (specifier) => `type K = typeof import("${specifier}");`, false],
  ["a module declaration", (specifier) => `declare module "${specifier}" {}`, false],
  ["an import whose every name is marked type", (specifier) => `import { type L, type M } from "${specifier}";`, false],
  ["an export whose every name is marked type", (specifier) => `export { type N } from "${specifier}";`, false],
  ["a type-only import-equals require", (specifier) => `import type o = require("${specifier}");`, false],
  ["a type-only export of everything from", (specifier) => `export type * from "${specifier}";`, false],
];
