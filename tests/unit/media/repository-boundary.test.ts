// No AWS call can run inside a media transaction (ARCHITECTURE.md 7.2, plan task 2.3): the modules
// that hold transactions and the checks they run load nothing from the AWS SDK and not clients.ts,
// even through the modules they import. Routes make their AWS calls before BEGIN or after COMMIT;
// lesson-uploads.test.ts and lesson-uploads-discard.test.ts pin that createLessonUpload and
// discardPendingUpload hand back the upload to abort after the commit.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript";
import { runtimeReferences } from "./fixtures/module-references";

const ROOT = join(__dirname, "..", "..", "..");
const SRC = join(ROOT, "src");
const SERVER_MEDIA = join(SRC, "lib", "server", "media");
const CLIENTS = join(SERVER_MEDIA, "clients.ts");
const AWS_PACKAGE = /^(?:@aws-sdk\/|@smithy\/|aws-sdk$)/;

const ENTRIES: readonly string[] = [
  "authorization.ts", "repository.ts", "transaction.ts", "audit.ts", "fields.ts",
  "lesson-uploads.ts", "go-live.ts", "lesson-media.ts", "upload-progress.ts", "render-records.ts", "render-retry.ts", "render-edit.ts",
  "caption-records.ts", "full-length-copy.ts", "caption-jobs.ts",
  // The transaction that queues a trimmed take's full-length copy (the TK design's T10); copy-jobs.ts sends its job.
  "copy-render.ts",
  // A video's caption languages (FB-LANGS B6): statements other modules' transactions run.
  "caption-settings.ts",
  // Machine translations' records, and the statements other caption transactions run on them (FB-LANGS B7).
  "caption-translations.ts", "caption-lineage.ts",
  // The settings PUT's one transaction (FB-LANGS C3), in its own module so caption-settings.ts stays a leaf.
  "caption-settings-change.ts",
];

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

/** The repo file an import names, or null for a package. */
function localFile(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
    : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (base === null) return null;
  const found = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find((path) => existsSync(path) && statSync(path).isFile());
  if (found === undefined) throw new Error(`${relative(ROOT, from)} imports ${specifier}, which names no file`);
  return found;
}

/** Every repo file and package a module loads when it runs, following the repo files it loads. */
function loads(entry: string): { readonly files: readonly string[]; readonly packages: readonly string[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of runtimeReferences(parse(file))) {
      const local = localFile(file, specifier);
      if (local === null) packages.add(specifier);
      else queue.push(local);
    }
  }
  return { files: [...files], packages: [...packages] };
}

describe("the media transaction modules", () => {
  it("find AWS where it is: clients.ts loads the AWS SDK through the core", () => {
    const { files, packages } = loads(CLIENTS);
    expect(packages.some((name) => AWS_PACKAGE.test(name))).toBe(true);
    expect(files).toContain(join(SRC, "lib", "media", "s3-client.ts"));
    expect(files).toContain(join(SRC, "lib", "media", "transcribe.ts"));
  });

  it.each(ENTRIES)("%s loads no AWS SDK package and not clients.ts, directly or through its imports", (name) => {
    const { files, packages } = loads(join(SERVER_MEDIA, name));
    expect(packages.filter((specifier) => AWS_PACKAGE.test(specifier))).toEqual([]);
    expect(files.map((file) => relative(ROOT, file))).not.toContain(relative(ROOT, CLIENTS));
  });
});
