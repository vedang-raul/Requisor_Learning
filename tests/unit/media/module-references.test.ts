import { join } from "node:path";
import * as ts from "typescript";
import { COMPUTED, IMPORT_FORMS, moduleReferences, runtimeReferences } from "./fixtures/module-references";

// The shared module scan's own tests (fixtures/module-references.ts). The core boundary test and
// the smoke run's wiring test each apply their own rule to every form in IMPORT_FORMS, and the
// boundary test uses runtimeReferences to see that each module's test file loads it.

const sample = (text: string): ts.SourceFile =>
  ts.createSourceFile(join(__dirname, "sample.ts"), text, ts.ScriptTarget.Latest);

describe("the shared module scan", () => {
  it.each(IMPORT_FORMS)("finds %s", (_form, write) => {
    expect(moduleReferences(sample(write("./x")))).toEqual(["./x"]);
  });

  it("finds every form in one file, in order", () => {
    const names = IMPORT_FORMS.map((_form, at) => `./m${at}`);
    const source = sample(IMPORT_FORMS.map(([, write], at) => write(names[at])).join("\n"));
    expect(moduleReferences(source)).toEqual(names);
  });

  it("ignores imports that appear only in comments and strings", () => {
    const source = sample([
      '// import pg from "pg";',
      '/* const next = require("next"); */',
      '/** Loaded like import("next-auth"). */',
      "const text = 'import(\"pg\")';",
      'const template = `require("next")`;',
    ].join("\n"));
    expect(moduleReferences(source)).toEqual([]);
  });

  it("ignores declarations and calls that name no module", () => {
    const source = sample([
      "export { a };",
      "import d = Space.Member;",
      "declare namespace Space {}",
      'load("./x");',
      'path.resolve("./x");',
      'require.cache("./x");',
    ].join("\n"));
    expect(moduleReferences(source)).toEqual([]);
  });

  it("marks an import() or require() whose argument is not a plain string", () => {
    const source = sample("require(name);\nimport(`./${part}`);\nrequire();");
    expect(moduleReferences(source)).toEqual([COMPUTED, COMPUTED, COMPUTED]);
  });

  it("marks an import type whose argument is not a string", () => {
    expect(moduleReferences(sample("type K = typeof import(Name);"))).toEqual([COMPUTED]);
  });
});

describe("the scan of modules a file loads when it runs", () => {
  it.each(IMPORT_FORMS)("finds %s only when that form loads the module", (_form, write, loads) => {
    expect(runtimeReferences(sample(write("./x")))).toEqual(loads ? ["./x"] : []);
  });

  it("finds every loading form in one file, in order, and no other", () => {
    const names = IMPORT_FORMS.map((_form, at) => `./m${at}`);
    const source = sample(IMPORT_FORMS.map(([, write], at) => write(names[at])).join("\n"));
    expect(runtimeReferences(source)).toEqual(names.filter((_name, at) => IMPORT_FORMS[at][2]));
  });

  it.each([
    ["one value name beside a name marked type", 'import { type A, b } from "./x";'],
    ["a default import beside a name marked type", 'import a, { type B } from "./x";'],
    ["a default import beside a namespace", 'import a, * as b from "./x";'],
    ["a re-export of one value name beside a name marked type", 'export { type A, b } from "./x";'],
    ["a re-export of everything as a namespace", 'export * as space from "./x";'],
    ["a deferred namespace import", 'import defer * as space from "./x";'],
  ])("counts %s as loading the module", (_label, text) => {
    expect(runtimeReferences(sample(text))).toEqual(["./x"]);
  });

  it.each([
    ["an empty import list, which the compiler drops", 'import {} from "./x";'],
    ["a type-only export of everything as a namespace", 'export type * as space from "./x";'],
  ])("counts %s as not loading the module", (_label, text) => {
    expect(runtimeReferences(sample(text))).toEqual([]);
  });

  it("marks a loading import() or require() whose argument is not a plain string", () => {
    expect(runtimeReferences(sample("require(name);\nimport(`./${part}`);"))).toEqual([COMPUTED, COMPUTED]);
  });

  it("ignores loads that appear only in comments and strings", () => {
    expect(runtimeReferences(sample('// import "./x";\nconst text = \'require("./x")\';'))).toEqual([]);
  });
});
