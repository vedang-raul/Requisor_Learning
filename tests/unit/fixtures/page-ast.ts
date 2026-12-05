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
