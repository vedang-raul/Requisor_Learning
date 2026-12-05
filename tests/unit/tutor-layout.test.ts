// The tutor pages' lecture video signal (plan task 3.2b1, decision 11). The tutor folder's layout, a
// server component, reads it on each request, after connection(), and hands the two caps, or null
// when lecture video is off or refused, to every tutor page through a client context, which stays
// mounted across the tutor routes. No client code reads the settings: in the browser a setting's
// name reads as nothing, and a build-time variable couldn't follow production's refusal (task S2).
// A server render in node runs the layout and the context; a stand-in connection() turns the
// pipeline on only once it has resolved, as tutor-record-page.test.ts does for the recorder.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connection } from "next/server";
import * as ts from "typescript";
import TutorLayout from "@/app/app/tutor/layout";
import { LectureVideoProvider, useLectureVideo } from "@/components/tutor/lecture-video-context";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { nodesOf, parse } from "./fixtures/page-ast";
import { isolateAwsEnvironment } from "./media/fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./media/fixtures/settings";

jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), connection: jest.fn() }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const LAYOUT = join(__dirname, "..", "..", "src", "app", "app", "tutor", "layout.tsx");
const CONTEXT = join(__dirname, "..", "..", "src", "components", "tutor", "lecture-video-context.tsx");
const mockedConnection = jest.mocked(connection);
const CAPS = { maxUploadBytes: 17_179_869_184, maxDurationSeconds: 1800 };

isolateAwsEnvironment();
restoreSettingsVariables();
beforeEach(() => {
  resetMediaSettingsForTests();
  delete process.env.MEDIA_PIPELINE;
  mockedConnection.mockReset();
  mockedConnection.mockResolvedValue(undefined);
});
afterAll(() => resetMediaSettingsForTests());

/** What useLectureVideo gives each time the element renders, in a server render. */
function seenBy(render: (probe: React.ReactElement) => React.ReactElement): readonly unknown[] {
  const seen: unknown[] = [];
  const Probe = (): null => {
    seen.push(useLectureVideo());
    return null;
  };
  renderToStaticMarkup(render(createElement(Probe)));
  return seen;
}

/** What a tutor page under the layout gets for one request. */
async function signalForOneRequest(): Promise<unknown> {
  const seen: unknown[] = [];
  const Probe = (): null => {
    seen.push(useLectureVideo());
    return null;
  };
  renderToStaticMarkup(await TutorLayout({ children: createElement(Probe) }));
  expect(seen).toHaveLength(1);
  return seen[0];
}

/** The modules a file names in its imports, in order. */
const importsOf = (path: string): readonly string[] => parse(path, readFileSync(path, "utf8")).statements
  .filter(ts.isImportDeclaration).map(({ moduleSpecifier }) => (ts.isStringLiteral(moduleSpecifier) ? moduleSpecifier.text : "?"));

describe("the tutor pages' lecture video signal", () => {
  it("reads lecture video after connection() and hands it to the tutor pages", async () => {
    // The pipeline comes on only once connection() has resolved, a microtask in, so a layout that
    // reads the settings first, doesn't wait for connection() or never calls it gives the pages null.
    mockedConnection.mockImplementation(async () => {
      await Promise.resolve();
      useSettingsInProcessEnv();
    });
    expect(await signalForOneRequest()).toEqual(CAPS);
    expect(mockedConnection).toHaveBeenCalledTimes(1);
    // Off, the pages get null.
    mockedConnection.mockReset();
    mockedConnection.mockResolvedValue(undefined);
    resetMediaSettingsForTests();
    delete process.env.MEDIA_PIPELINE;
    expect(await signalForOneRequest()).toBeNull();
    // In production lecture video is refused until task L11 (S2): the pages get null, and still render.
    useSettingsInProcessEnv({ NODE_ENV: "production" });
    expect(await signalForOneRequest()).toBeNull();
  });

  it("useLectureVideo is null outside the provider and gives the caps inside", () => {
    const limits = Object.freeze({ maxUploadBytes: 5 * 1024 ** 2, maxDurationSeconds: 60 });
    expect(seenBy((probe) => probe)).toEqual([null]);
    const inside = seenBy((probe) => createElement(LectureVideoProvider, { limits, children: probe }));
    expect(inside).toEqual([limits]);
    expect(inside[0]).toBe(limits);
    expect(seenBy((probe) => createElement(LectureVideoProvider, { limits: null, children: probe }))).toEqual([null]);
    // The provider draws nothing of its own.
    expect(renderToStaticMarkup(createElement(LectureVideoProvider, { limits, children: "Tutor page" }))).toBe("Tutor page");
  });

  // The directive leaves no trace in what a module exports, so this reads the files.
  it("the layout is a server component and the context never reads env", () => {
    const layout = readFileSync(LAYOUT, "utf8");
    expect(layout).not.toMatch(/^\s*["']use client["']/m);
    expect(importsOf(LAYOUT)).toEqual(["react", "next/server", "@/components/tutor/lecture-video-context", "@/lib/server/media/lecture-video"]);
    const context = readFileSync(CONTEXT, "utf8");
    expect(context.split(/\r?\n/, 1)[0]).toBe('"use client";');
    // It reads no env and names no setting in its code (comments aren't nodes), and imports only
    // React and the caps' type.
    const names = nodesOf(parse(CONTEXT, context)).filter((node) => ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      .map((node) => (node as ts.Identifier | ts.StringLiteralLike).text);
    expect(names.filter((name) => name === "process" || name === "env" || name.includes("MEDIA_"))).toEqual([]);
    expect(importsOf(CONTEXT)).toEqual(["react", "@/lib/uploads/video-file"]);
    expect(context).toMatch(/^import type \{ LectureVideoLimits \} from "@\/lib\/uploads\/video-file";$/m);
  });
});
