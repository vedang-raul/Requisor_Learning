// Media routes reach AWS only through clients.ts (plan task 2.2's note for the first route task,
// taken up by task 2.9): no route under src/app/api/media names the core's client factories or
// loads an AWS SDK package itself, so every client a route uses comes from the settings, with
// their region and the media account as bucket owner. A type-only import loads nothing and is
// allowed.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";
import { ROOT, SRC } from "./fixtures/module-graph";
import { runtimeReferences } from "./fixtures/module-references";

const MEDIA_ROUTES = join(SRC, "app", "api", "media");
const AWS_PACKAGE = /^(?:@aws-sdk\/|@smithy\/|aws-sdk$)/;
// createTranslateClient joined on purpose (FB-LANGS B5): the app builds its Translate client lazily in its
// own server module, never in a route, so learner and upload routes never load the package (design 3.5).
const FACTORIES: ReadonlySet<string> = new Set(["createS3Client", "createMediaConvertClient", "createTranscribeClient", "createTranslateClient"]);

/** The playback routes task 2.9 adds, from src/app/api/media. */
const PLAYBACK_ROUTES: readonly string[] = [
  "lessons/[lessonId]/playback/route.ts",
  "lessons/[lessonId]/poster/route.ts",
  "play/[token]/[playlist]/route.ts",
  "play/[token]/key/route.ts",
];

function routeFiles(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name === "route.ts" ? [path] : [];
  });
}

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

// Any mention of a factory by name, as an identifier or a string, whatever module it came through.
function factoryMentions(source: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const text = ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : "";
    if (FACTORIES.has(text)) found.push(text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What in a route's source breaks the rule; empty when it keeps it. */
function breaches(source: ts.SourceFile): readonly string[] {
  return [...runtimeReferences(source).filter((specifier) => AWS_PACKAGE.test(specifier)), ...factoryMentions(source)];
}

const ROUTES = routeFiles(MEDIA_ROUTES);

describe("the media routes", () => {
  it("include every playback route", () => {
    expect(ROUTES.map((file) => relative(MEDIA_ROUTES, file).split("\\").join("/"))).toEqual(expect.arrayContaining([...PLAYBACK_ROUTES]));
  });

  it.each(ROUTES.map((file) => [relative(ROOT, file), file]))("%s loads no AWS SDK package and names no client factory", (_, file) => {
    expect(breaches(parse(file, readFileSync(file, "utf8")))).toEqual([]);
  });
});

describe("the check itself", () => {
  it.each([
    ["the S3 factory by name", 'import { createS3Client } from "@/lib/media/s3-client";', ["createS3Client"]],
    ["the MediaConvert factory through a namespace", 'import * as jobs from "@/lib/media/jobs";\njobs.createMediaConvertClient(cfg);', ["createMediaConvertClient"]],
    ["the S3 factory by a string", 'import * as s3 from "@/lib/media/s3-client";\ns3["createS3Client"](cfg);', ["createS3Client"]],
    ["an AWS SDK client", 'import { S3Client } from "@aws-sdk/client-s3";', ["@aws-sdk/client-s3"]],
    ["an AWS SDK presigner", 'const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");', ["@aws-sdk/s3-request-presigner"]],
    ["the Transcribe factory by name", 'import { createTranscribeClient } from "@/lib/media/transcribe";', ["createTranscribeClient"]],
    ["the Transcribe SDK client", 'import { TranscribeClient } from "@aws-sdk/client-transcribe";', ["@aws-sdk/client-transcribe"]],
    ["the Translate factory by name", 'import { createTranslateClient } from "@/lib/media/translate";', ["createTranslateClient"]],
    ["the Translate SDK client", 'import { TranslateClient } from "@aws-sdk/client-translate";', ["@aws-sdk/client-translate"]],
  ])("catches a route that loads %s", (_, text, found) => {
    expect(breaches(parse("route.ts", text))).toEqual(found);
  });

  it("allows clients.ts and type-only AWS imports", () => {
    const text = 'import type { S3Client } from "@aws-sdk/client-s3";\nimport { presignS3 } from "@/lib/server/media/clients";';
    expect(breaches(parse("route.ts", text))).toEqual([]);
  });
});
