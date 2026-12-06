import { isBuiltin } from "node:module";
import { join, relative } from "node:path";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";

// The part uploader runs in the tutor's browser (plan task 3.1), so it loads no package and no
// Node builtin: only core files that load none either, never uploads.ts, which loads the AWS SDK,
// or s3-client.ts. The walk follows what each module loads when it runs, through
// module-graph.ts. upload-calls.ts holds the app-call loop split from part-uploader.ts, so it is
// held to the same rule. So is render-request.ts, Try again's call (plan task 3.2d2), which the uploads
// controller loads into every member's shell chunk: core-boundary.test.ts can't show it, since the core
// may load @aws-sdk, node:crypto and node:buffer.

const CORE = join(SRC, "lib", "media");
const AWS_PACKAGE = /^(?:@aws-sdk\/|@smithy\/|aws-sdk$)/;
const UPLOADER = ["upload-answers.ts", "part-put.ts", "part-uploader.ts", "upload-calls.ts"];
// The core files the paragraph lets the uploader use, none of which loads a package.
const ALLOWED = [...UPLOADER, "parts.ts", "keys.ts", "rules.ts", "state.ts", "types.ts"].map((name) => join(CORE, name));
const shown = (files: readonly string[]): readonly string[] => files.map((file) => relative(ROOT, file)).sort();

describe("what the part uploader loads", () => {
  it("the walk finds @aws-sdk in uploads.ts", () => {
    // Green on purpose: it shows the walk would see the SDK if an uploader module reached it.
    expect(loadsFrom(join(CORE, "uploads.ts")).packages.some((name) => AWS_PACKAGE.test(name))).toBe(true);
  });

  it("the three modules load no package and only files in src/lib/media, never uploads.ts or s3-client.ts", () => {
    for (const name of UPLOADER) {
      const { files, packages } = loadsFrom(join(CORE, name));
      expect([name, packages, packages.filter(isBuiltin)]).toEqual([name, [], []]);
      expect(shown(files.filter((file) => !ALLOWED.includes(file)))).toEqual([]);
      expect(files).not.toContain(join(CORE, "uploads.ts"));
      expect(files).not.toContain(join(CORE, "s3-client.ts"));
    }
  });

  it("render-request.ts loads no package and no builtin, and no core file but upload-answers.ts", () => {
    const { files, packages } = loadsFrom(join(CORE, "render-request.ts"));
    expect([packages, packages.filter(isBuiltin)]).toEqual([[], []]);
    expect(shown(files)).toEqual(shown([join(CORE, "render-request.ts"), join(CORE, "upload-answers.ts")]));
  });
});
