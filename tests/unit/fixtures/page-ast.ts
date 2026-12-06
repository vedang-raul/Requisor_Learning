// Helpers for the tests that pin a page's lines by parsing it with typescript, since Jest renders no
// page (first written for lesson-list-pages.test.ts, plan task 4.4; shared since plan task 3.2b1, so
// no test copies them). Values are compared as written, runs of white space made one space, and each
// rule is shown to fail on mutated(): the built page with one change.
import { readFileSync } from "node:fs";
import * as ts from "typescript";

export const parse = (path: string, text: string): ts.SourceFile => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
export const parsePage = (path: string): ts.SourceFile => parse(path, readFileSync(path, "utf8"));

/** The built page with each change made in turn. Each piece must occur once, so a later edit to the page can't quietly void a mutant. */
export function mutated(path: string, changes: readonly (readonly [from: string, to: string])[]): ts.SourceFile {
  const text = changes.reduce((current, [from, to]) => {
    const count = current.split(from).length - 1;
    if (count !== 1) throw new Error(`${from} occurs ${count} times in ${path}, not once`);
    return current.replace(from, () => to);
  }, readFileSync(path, "utf8"));
  return parse(path, text);
}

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

export type JsxTagged = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

export const isJsxTagged = (node: ts.Node): node is JsxTagged => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
/** A node as written, with runs of white space made one space. */
export const written = (node: ts.Node, source: ts.SourceFile): string => node.getText(source).replace(/\s+/g, " ");
/** The elements under root with this tag, opening or self-closing. */
export const tagged = (root: ts.Node, source: ts.SourceFile, tag: string): readonly JsxTagged[] =>
  nodesOf(root).filter(isJsxTagged).filter((element) => element.tagName.getText(source) === tag);
export const attributesNamed = (element: JsxTagged, name: string, source: ts.SourceFile): readonly ts.JsxAttribute[] =>
  element.attributes.properties.filter(ts.isJsxAttribute).filter((attribute) => attribute.name.getText(source) === name);

/** An attribute's value as written: what its braces hold, a string with its quotes, or nothing for a bare name. */
export function writtenValue(attribute: ts.JsxAttribute, source: ts.SourceFile): string {
  const value = attribute.initializer;
  if (value === undefined) return "";
  return ts.isJsxExpression(value) ? (value.expression === undefined ? "" : written(value.expression, source)) : written(value, source);
}

// Added for plan task 3.2b2's wiring checks, after tutor-editor-key.test.ts's own helpers of the same
// names (that file keeps its copies), so the new tests can find a page function and read its lines.

export type FunctionValue = ts.ArrowFunction | ts.FunctionExpression;
export type FunctionLike = ts.FunctionDeclaration | FunctionValue;

export const isFunctionValue = (node: ts.Node | undefined): node is FunctionValue =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** The function a const holds: const name = () => {}, or const name = useCallback(() => {}, deps). */
export function functionOf(declaration: ts.VariableDeclaration): FunctionValue | undefined {
  const value = declaration.initializer;
  if (isFunctionValue(value)) return value;
  const first = value !== undefined && ts.isCallExpression(value) ? value.arguments[0] : undefined;
  return isFunctionValue(first) ? first : undefined;
}

/** The functions under root with this name, declared with function or held by a const. */
export const functionsNamed = (root: ts.Node, source: ts.SourceFile, name: string): readonly FunctionLike[] => nodesOf(root).flatMap((node): FunctionLike[] => {
  if (ts.isFunctionDeclaration(node)) return node.name?.text === name ? [node] : [];
  if (!ts.isVariableDeclaration(node) || node.name.getText(source) !== name) return [];
  const held = functionOf(node);
  return held === undefined ? [] : [held];
});

/** The one function under root with this name; it throws unless there is exactly one. */
export function functionNamed(root: ts.Node, source: ts.SourceFile, name: string): FunctionLike {
  const found = functionsNamed(root, source, name);
  if (found.length !== 1) throw new Error(`${name} is declared ${found.length} times, not once`);
  return found[0];
}

/** A function's statements as written, or its one expression for an arrow without braces. */
export function statementsOf(fn: FunctionLike, source: ts.SourceFile): readonly string[] {
  if (fn.body === undefined) return [];
  return ts.isBlock(fn.body) ? fn.body.statements.map((statement) => written(statement, source)) : [written(fn.body, source)];
}

/** A node's parents, nearest first. */
export function ancestorsOf(node: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) found.push(parent);
  return found;
}

/** Whether an identifier is where its binding is made, or a member, attribute or property of the same name. */
function namesNoUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isBindingElement(parent)) return parent.name === node || parent.propertyName === node;
  if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isParameter(parent)) && parent.name === node) return true;
  return (ts.isJsxAttribute(parent) || ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent))
    && parent.name === node;
}

/** Every use of a name under root, in source order. */
export const usesOf = (root: ts.Node, name: string): readonly ts.Identifier[] =>
  nodesOf(root).filter((node): node is ts.Identifier => ts.isIdentifier(node) && node.text === name && !namesNoUse(node));

/** Where a node sits: the JSX attribute whose handler holds it, as <Tag attribute>, or the nearest named function. */
export function ownerOf(node: ts.Node, source: ts.SourceFile): string {
  for (const parent of ancestorsOf(node)) {
    if (ts.isJsxAttribute(parent)) return `<${parent.parent.parent.tagName.getText(source)} ${parent.name.getText(source)}>`;
    if (ts.isFunctionDeclaration(parent) && parent.name !== undefined) return parent.name.text;
    if (ts.isVariableDeclaration(parent) && functionOf(parent) !== undefined) return parent.name.getText(source);
  }
  return "the module";
}

/** The values a file imports from a module, by name, in the order written. */
export const importedNames = (source: ts.SourceFile, from: string): readonly string[] => source.statements
  .filter(ts.isImportDeclaration)
  .filter(({ moduleSpecifier, importClause }) => ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === from && importClause?.isTypeOnly !== true)
  .flatMap(({ importClause }) => {
    const names = importClause?.namedBindings;
    return names !== undefined && ts.isNamedImports(names) ? names.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text) : [];
  });

// Added for plan task 3.3a's wiring checks, after tutor-upload-tab-wiring.test.ts's own guardOf (that file keeps its
// copy), so the recorder's and the Record tab's tests can read the condition an element shows under.

/** The condition of the nearest && or ?: between a node and the container, as written; !(...) for a ?:'s else; null for none. */
export function guardOf(node: ts.Node, container: ts.Node, source: ts.SourceFile): string | null {
  let child: ts.Node = node;
  for (const parent of ancestorsOf(node)) {
    if (parent === container) return null;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && child === parent.right) {
      return written(parent.left, source);
    }
    if (ts.isConditionalExpression(parent) && child !== parent.condition) {
      return child === parent.whenTrue ? written(parent.condition, source) : `!(${written(parent.condition, source)})`;
    }
    child = parent;
  }
  return null;
}
