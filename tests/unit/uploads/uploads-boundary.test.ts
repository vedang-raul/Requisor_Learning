// The uploader reaches the browser only on demand (plan task 3.2a, decision 5). One file under
// src/ names run-upload.ts: the uploads provider, and only inside one import() call, so the
// bundler can give the uploader a chunk of its own that loads at the first start. Outside
// src/lib/media, only run-upload.ts names 3.1's part uploader, its transport or its app-call loop
// (upload-calls.ts, which 3.1 split out of the part uploader), so none of them reaches the shell
// chunk; run-upload.ts reaches the loop only through the part uploader, so no file names it.
// upload-answers.ts, which the shell loads through the status reader, names none of them. Any form
// of naming counts, type-only ones too, as in player-boundary.test.ts, through
// module-references.ts's syntax-tree scan, so words in a comment never count. Whether the bundler
// really emits a separate chunk is left to a chunk check after a production build.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as ts from "typescript";
import { IMPORT_FORMS, referenceOf } from "../media/fixtures/module-references";
import { listCodeFiles, parse, shown, SRC } from "../player/fixtures/scan-rules";

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const MEDIA = join(SRC, "lib", "media");
const RUN_UPLOAD = join(SRC, "lib", "uploads", "run-upload.ts");
const PROVIDER = join(SRC, "components", "layout", "uploads-provider.tsx");
const UPLOAD_ANSWERS = join(MEDIA, "upload-answers.ts");
// Each of 3.1's modules the shell must not load, with the only files outside src/lib/media that may name it.
const TRANSPORTS: ReadonlyArray<readonly [name: string, file: string, namedBy: readonly string[]]> = [
  ["src/lib/media/part-uploader", join(MEDIA, "part-uploader.ts"), [RUN_UPLOAD]],
  ["src/lib/media/part-put", join(MEDIA, "part-put.ts"), [RUN_UPLOAD]],
  ["src/lib/media/upload-calls", join(MEDIA, "upload-calls.ts"), []],
];

const withoutExtension = (path: string): string => path.replace(CODE_FILE, "");

/** The module a specifier names from the given file, without its extension: "@/" is src/, "./" and "../" start at the file's folder; null for a package. */
function moduleNamed(fromFile: string, specifier: string): string | null {
  const named = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
    : specifier.startsWith("./") || specifier.startsWith("../") ? resolve(dirname(fromFile), specifier) : null;
  return named === null ? null : withoutExtension(named);
}

/** One place a file names a module: the node that does it, or null for a triple-slash directive, and its line. */
type Naming = { readonly specifier: string; readonly node: ts.Node | null; readonly line: number };

/** Every module a file names: its triple-slash directives first, which live in comments, then the tree's, in source order. */
function namingsOf(source: ts.SourceFile): readonly Naming[] {
  const lineAt = (position: number): number => source.getLineAndCharacterOfPosition(position).line + 1;
  const found: Naming[] = [...source.referencedFiles, ...source.typeReferenceDirectives]
    .map((directive) => ({ specifier: directive.fileName, node: null, line: lineAt(directive.pos) }));
  const visit = (node: ts.Node): void => {
    const specifier = referenceOf(node);
    if (specifier !== undefined) found.push({ specifier, node, line: lineAt(node.getStart(source)) });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The places a file names the module, in any form. */
const namingsOfModule = (file: string, source: ts.SourceFile, module: string): readonly Naming[] =>
  namingsOf(source).filter((naming) => moduleNamed(file, naming.specifier) === withoutExtension(module));

const isImportCall = (node: ts.Node | null): boolean =>
  node !== null && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

/** What breaks the provider's rule in a file: it names run-upload in exactly one import() call, and in no other form. */
function providerProblems(file: string, source: ts.SourceFile): readonly string[] {
  const namings = namingsOfModule(file, source, RUN_UPLOAD);
  const calls = namings.filter((naming) => isImportCall(naming.node));
  return [
    ...(calls.length === 1 ? [] : [`names run-upload in ${calls.length} import() calls`]),
    ...namings.filter((naming) => !isImportCall(naming.node)).map((naming) => `names run-upload outside an import() call on line ${naming.line}`),
  ];
}

describe("the uploader's module in src/", () => {
  const files = listCodeFiles(SRC);
  const parsed = new Map(files.map((file) => [file, parse(file, readFileSync(file, "utf8"))]));
  const naming = (module: string, among: readonly string[]): readonly string[] =>
    among.filter((file) => namingsOfModule(file, parsed.get(file) as ts.SourceFile, module).length > 0).map(shown);

  it("names run-upload in one file only: the uploads provider", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(naming(RUN_UPLOAD, files)).toEqual([shown(PROVIDER)]);
  });

  it("has the provider name run-upload in exactly one import() call, and in no other form", () => {
    expect(providerProblems(PROVIDER, parse(PROVIDER, readFileSync(PROVIDER, "utf8")))).toEqual([]);
  });

  it.each(TRANSPORTS)(
    "outside src/lib/media, and in upload-answers.ts, only run-upload.ts names the part uploader or its transport: %s",
    (_name, module, namedBy) => {
      // The module is there, so a row that expects no file can't pass because it was renamed.
      expect(existsSync(module)).toBe(true);
      const checked = files.filter((file) => !file.startsWith(MEDIA + sep) || file === UPLOAD_ANSWERS);
      // upload-answers.ts is read, so the row can't pass by leaving it out.
      expect(checked).toContain(UPLOAD_ANSWERS);
      expect(naming(module, checked)).toEqual(namedBy.map(shown));
    },
  );
});

describe("the check itself", () => {
  const sample = join(SRC, "components", "layout", "sample.tsx");
  const goodImport = 'export const load = () => import("@/lib/uploads/run-upload");';

  it.each(IMPORT_FORMS)("counts every form in IMPORT_FORMS as naming run-upload: %s", (_form, write) => {
    expect(namingsOfModule(sample, parse(sample, write("@/lib/uploads/run-upload")), RUN_UPLOAD)).toHaveLength(1);
    expect(namingsOfModule(PROVIDER, parse(PROVIDER, write("../../lib/uploads/run-upload.ts")), RUN_UPLOAD)).toHaveLength(1);
    // Beside a good import(), any of them breaks the provider's rule.
    expect(providerProblems(PROVIDER, parse(PROVIDER, `${write("@/lib/uploads/run-upload")}\n${goodImport}`))).not.toEqual([]);
  });

  it("refuses a static import beside a good import()", () => {
    expect(providerProblems(PROVIDER, parse(PROVIDER, goodImport))).toEqual([]);
    const body = `import { createUpload } from "@/lib/uploads/run-upload";\n${goodImport}`;
    expect(providerProblems(PROVIDER, parse(PROVIDER, body))).toEqual(["names run-upload outside an import() call on line 1"]);
    expect(providerProblems(PROVIDER, parse(PROVIDER, "export const none = 1;"))).toEqual(["names run-upload in 0 import() calls"]);
  });
});
