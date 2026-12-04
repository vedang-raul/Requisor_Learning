// What the lesson player may import, and what the src modules it imports may do (plan task F2N-c;
// F2N-b's builder note, and F2c part 2's NOTEs 5 and 6). hls.js's request data, that is the
// playback token's path, presigned segment links and the key, must not leave the player. So the
// player's files name only the packages listed below, each for its reason; no code file in src,
// nor Next's instrumentation-client file in the root, names an instrumenting SDK, and package.json
// installs none; and the src modules the player loads, followed through value imports to the end,
// use no console and throw no built message either, and neither they nor the player's files name
// @/lib/analytics. Each rule reads the syntax tree, so a module named only in a comment or a plain
// string doesn't count, and each is shown to fail on a fixture holding the form it forbids.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type * as ts from "typescript";
import { COMPUTED, moduleReferences, runtimeReferences } from "../media/fixtures/module-references";
import {
  CODE_FILE, ROOT, SRC, consoleUses, listCodeFiles, parse, playerFiles, rootInstrumentationFiles, shown, throwsWithoutFixedMessage,
} from "./fixtures/scan-rules";

/** A package the player's files may name, and why that is safe. */
type AllowedPackage = { readonly specifier: string; readonly reason: string };

// Every package a player file may name, written as it is imported. Type-only imports count, as they
// do in player-boundary.test.ts. The list says what the player depends on, and a type is often the
// first step to a value from the same package; counting every form also leaves no import syntax to
// misjudge as types only.
const ALLOWED_PACKAGES: readonly AllowedPackage[] = [
  {
    specifier: "react",
    reason: "React itself: the components' hooks and the error boundary's Component. What it prints is a caught "
      + "throw, which player-no-logging.test.ts holds to a fixed message.",
  },
  {
    specifier: "lucide-react",
    reason: "The overlay's and the note's icons: components that draw an SVG from the props they get, and make no "
      + "request.",
  },
  {
    specifier: "hls.js",
    reason: "The player itself, named only by hls-player.tsx (player-boundary.test.ts). Its requests stay its own "
      + "(hls-request-setup.test.ts) and its debug logging off (player-no-logging.test.ts).",
  },
  {
    specifier: "next/dynamic",
    reason: "The loader's one client-only dynamic() call, which keeps hls.js out of every server bundle and every "
      + "page's first bundle (player-boundary.test.ts). It loads the player's chunk and sees no playback data.",
  },
];

/** Whether a specifier names a file in this repo: "@/" is src/, and "./" or "../" start at the file's folder. */
const isLocal = (specifier: string): boolean => specifier.startsWith("@/") || /^\.\.?(?:\/|$)/.test(specifier);

/** The repo path a local specifier names, before an ending is added: "@/lib/x" is src/lib/x from any file. */
const localTarget = (fromFile: string, specifier: string): string =>
  specifier.startsWith("@/") ? posix.join("src", specifier.slice(2)) : posix.join(posix.dirname(fromFile), specifier);

/** The packages a file names, in any form and in source order. A specifier built at run time counts, as one no list can hold. */
const packagesNamed = (source: ts.SourceFile): readonly string[] =>
  moduleReferences(source).filter((specifier) => !isLocal(specifier));

/**
 * The package rule: each package a player file names that isn't on the list, and each entry no
 * file names or that gives no reason, so an entry can't outlive the import it allowed.
 */
function packageProblems(sources: readonly ts.SourceFile[], allowed: readonly AllowedPackage[]): readonly string[] {
  const listed = allowed.map(({ specifier }) => specifier);
  const named = sources.flatMap((source) => packagesNamed(source).map((specifier) => ({ file: source.fileName, specifier })));
  return [
    ...named.filter(({ specifier }) => !listed.includes(specifier))
      .map(({ file, specifier }) => `${file} names ${specifier}, which is not on the allowlist`),
    ...listed.filter((specifier) => !named.some((name) => name.specifier === specifier))
      .map((specifier) => `the allowlist entry for ${specifier} matches no import`),
    ...allowed.filter(({ reason }) => reason.trim() === "").map(({ specifier }) => `the allowlist entry for ${specifier} gives no reason`),
  ];
}

// trackEvent's module, which sends events to the tracker the live site loads (src/lib/analytics.ts).
// Its filter is no reason to hand it player data: the player names it nowhere (F2N-b's note).
const ANALYTICS = "src/lib/analytics";

/** Whether a specifier in the given file names @/lib/analytics: by alias or relative path, with or without an ending, or a file under it. */
function namesAnalytics(fromFile: string, specifier: string): boolean {
  if (!isLocal(specifier)) return false;
  const target = localTarget(fromFile, specifier).replace(CODE_FILE, "");
  return target === ANALYTICS || target.startsWith(`${ANALYTICS}/`);
}

/** The analytics rule for one file: each place it names @/lib/analytics, in any form, type-only ones included. */
const analyticsNames = (source: ts.SourceFile): readonly string[] =>
  moduleReferences(source).filter((specifier) => namesAnalytics(source.fileName, specifier))
    .map((specifier) => `${source.fileName} names ${specifier}`);

// Instrumenting SDKs, any of which, once set up, wraps XMLHttpRequest and fetch, or records the
// requests the page makes, for the whole page. They are matched by vendor, so a vendor's other
// packages count too (@bugsnag/browser is @bugsnag/js's browser half): by the vendor's own scope,
// by the start of its packages' names inside a shared scope, or by exact name. OpenTelemetry is
// matched by its browser packages alone: its API and its server packages, which instrumentation.ts
// may use, wrap nothing in the browser.
const SDK_PREFIXES: readonly string[] = [
  "@sentry/", "@datadog/", "@bugsnag/", "@newrelic/", "@highlight-run/", "@openreplay/", "@honeybadger-io/", "@rollbar/",
  "@microsoft/applicationinsights-", "@grafana/faro-", "@elastic/apm-rum",
  "@opentelemetry/instrumentation-fetch", "@opentelemetry/instrumentation-xml-http-request",
  "@opentelemetry/auto-instrumentations-web", "@opentelemetry/sdk-trace-web",
];
const SDK_PACKAGES: readonly string[] = [
  "newrelic", "logrocket", "posthog-js", "mixpanel-browser", "@vercel/analytics", "highlight.run", "rollbar", "trackjs",
];

/** The package a specifier is in: @scope/name for a scoped one, its first segment otherwise. */
const packageOf = (specifier: string): string =>
  specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

const isSdk = (specifier: string): boolean => {
  const name = packageOf(specifier);
  return SDK_PREFIXES.some((prefix) => name.startsWith(prefix)) || SDK_PACKAGES.includes(name);
};

/** The SDK rule for code: each place a file names an instrumenting SDK, or a path inside one, in any form. */
const sdkNames = (source: ts.SourceFile): readonly string[] =>
  packagesNamed(source).filter(isSdk).map((specifier) => `${source.fileName} names ${specifier}, an instrumenting SDK`);

/** The parts of package.json that install packages. */
type Manifest = {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
};

const INSTALLING: readonly (keyof Manifest)[] = ["dependencies", "devDependencies"];

/** The SDK rule for package.json: each instrumenting SDK its dependencies or devDependencies hold. */
const sdkDependencies = (manifest: Manifest): readonly string[] =>
  INSTALLING.flatMap((field) => Object.keys(manifest[field] ?? {}).filter(isSdk)
    .map((name) => `package.json's ${field} hold ${name}, an instrumenting SDK`));

/** What a walk reads: whether a repo path is a file, and a file's text. */
type Files = { readonly isFile: (path: string) => boolean; readonly read: (path: string) => string };

// The repo on disk. Only code files are ever read: an import of any other file is only checked to exist.
const ON_DISK: Files = {
  isFile: (path) => existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isFile(),
  read: (path) => readFileSync(join(ROOT, path), "utf8"),
};

// The endings a bundler tries for a path written without one, before a folder's index file.
const ENDINGS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

/** The file a local path names: the path itself, or with an ending added, or its folder's index file. */
const resolveLocal = (target: string, files: Files): string | undefined =>
  [target, ...ENDINGS.map((ending) => `${target}${ending}`), ...ENDINGS.map((ending) => `${target}/index${ending}`)]
    .find((path) => files.isFile(path));

/** Where a walk got to: the code modules outside the player it loads, in the order reached, and the imports it couldn't follow. */
type Reach = { readonly modules: readonly ts.SourceFile[]; readonly unresolved: readonly string[] };

/**
 * Follows the player's value imports, "@/..." and relative ones, into the modules outside the
 * player, and on through theirs, as runtimeReferences reads them: value imports and re-exports,
 * import() and require(), but not import type, nor an import whose every name is a type, since
 * those load nothing. Each module is read once, so a cycle ends. A local import that names no
 * file, or a module named at run time, can't be followed, so it is reported rather than skipped.
 */
function reachedModules(players: readonly ts.SourceFile[], files: Files): Reach {
  const seen = new Set(players.map(({ fileName }) => fileName));
  const modules: ts.SourceFile[] = [];
  const unresolved: string[] = [];
  function enter(path: string): void {
    if (seen.has(path)) return;
    seen.add(path);
    // A stylesheet or a data file runs no code.
    if (!CODE_FILE.test(path)) return;
    const loaded = parse(path, files.read(path));
    modules.push(loaded);
    follow(loaded);
  }
  function follow(source: ts.SourceFile): void {
    runtimeReferences(source).filter((specifier) => specifier === COMPUTED || isLocal(specifier)).forEach((specifier) => {
      const found = specifier === COMPUTED ? undefined : resolveLocal(localTarget(source.fileName, specifier), files);
      if (found === undefined) unresolved.push(`${source.fileName} loads ${specifier}, which names no file`);
      else enter(found);
    });
  }
  players.forEach(follow);
  return { modules, unresolved };
}

/**
 * The analytics rule over the player: each place a player file, or a src module it loads, names
 * @/lib/analytics. A helper that imports or re-exports trackEvent puts it in the player's code as
 * surely as an import in a player file would.
 */
const analyticsInPlayer = (players: readonly ts.SourceFile[], reach: Reach): readonly string[] =>
  [...players, ...reach.modules].flatMap(analyticsNames);

/**
 * The throw rule over the src modules the player loads, rethrows included, since none needs one
 * today: a message a helper builds from what the player gave it prints as surely as the player's
 * own would (fact 26).
 */
const throwsInReach = (reach: Reach): readonly string[] =>
  reach.modules.flatMap(throwsWithoutFixedMessage).map(({ at }) => `${at} throws or rejects without a fixed message`);

/** A file made in memory from its lines. */
const file = (name: string, ...lines: readonly string[]): ts.SourceFile => parse(name, lines.join("\n"));

/** Files in memory by repo path, for the walk. */
const inMemory = (texts: Readonly<Record<string, string>>): Files => ({
  isFile: (path) => Object.hasOwn(texts, path),
  read: (path) => texts[path],
});

describe("what the player imports", () => {
  let players: readonly ts.SourceFile[] = [];
  let everyFile: readonly ts.SourceFile[] = [];
  let reach: Reach = { modules: [], unresolved: [] };

  beforeAll(() => {
    const read = (path: string): ts.SourceFile => parse(shown(path), readFileSync(path, "utf8"));
    players = playerFiles().map(read);
    // Every code file in src, and Next's instrumentation-client file in the root, which Next bundles
    // into every page when src/ has none (hls-request-setup.test.ts pins which names count).
    everyFile = [...listCodeFiles(SRC), ...rootInstrumentationFiles()].map(read);
    reach = reachedModules(players, ON_DISK);
  });

  it("player files import only the allowed packages", () => {
    expect(packageProblems(players, ALLOWED_PACKAGES)).toEqual([]);
  });

  // trackEvent matters only where player data could be handed to it, so that ban is the player's:
  // its files, and the src modules they load. An SDK set up anywhere wraps XMLHttpRequest and fetch
  // for the whole page, the player's requests included (NOTE 5), so that ban covers every code file
  // in src, Next's instrumentation-client file in the root, and what package.json installs.
  it("no file in src imports @/lib/analytics into the player, or an instrumenting SDK anywhere", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;
    // trackEvent's own module and the player's package are among what is read, so neither scan can pass by reading nothing.
    expect(everyFile.map(({ fileName }) => fileName)).toContain(`${ANALYTICS}.ts`);
    expect(Object.keys(manifest.dependencies ?? {})).toContain("hls.js");
    expect({
      analytics: analyticsInPlayer(players, reach),
      sdks: everyFile.flatMap(sdkNames),
      packageJson: sdkDependencies(manifest),
    }).toEqual({ analytics: [], sdks: [], packageJson: [] });
  });

  // console in a helper the player calls prints as surely as console in the player (NOTE 6), and so
  // does a message it builds into a throw, which Next prints when a boundary catches it (fact 26).
  // The walk reaches these three modules today, and whatever it reaches later is held to both rules.
  it("the src modules the player imports use no console either", () => {
    expect(reach.modules.map(({ fileName }) => fileName)).toEqual(
      expect.arrayContaining(["src/lib/navigation/after-sign-in.ts", "src/components/ui/button.tsx", "src/lib/utils.ts"]),
    );
    expect({ unresolved: reach.unresolved, console: reach.modules.flatMap(consoleUses), throws: throwsInReach(reach) })
      .toEqual({ unresolved: [], console: [], throws: [] });
  });

  // An entry allows the specifier exactly as written, so a package that only starts like an entry,
  // or another entry point of an allowed package, is off the list too.
  it("the package rule finds a package off the list in any form, an entry no file names, and one with no reason", () => {
    const sources = [
      file(
        "src/lib/player/fixture.ts",
        'import posthog from "posthog-js";',
        'export { motion } from "framer-motion";',
        'const confetti = () => import("canvas-confetti");',
        'const pad = require("left-pad");',
        'import type { Draft } from "immer";',
        "const any = () => import(name);",
        'import ReactGA from "react-ga4";',
        'import { jsx } from "react/jsx-runtime";',
        'import Hls from "hls.js/dist/hls.light.mjs";',
        'import { useState } from "react";',
        'import { cn } from "@/lib/utils";',
        'import { PLAYER_WORDS } from "./player-words";',
        'import { up } from "../up";',
        '// import { init } from "@sentry/react";',
        'const words = "lodash";',
      ),
      file("src/components/lesson/hls-player.tsx", 'import Hls from "hls.js";'),
    ];
    const allowed: readonly AllowedPackage[] = [
      { specifier: "react", reason: " " },
      { specifier: "hls.js", reason: "a reason" },
      { specifier: "lucide-react", reason: "a reason" },
    ];
    const off = (specifier: string): string => `src/lib/player/fixture.ts names ${specifier}, which is not on the allowlist`;
    expect(packageProblems(sources, allowed)).toEqual([
      ...[
        "posthog-js", "framer-motion", "canvas-confetti", "left-pad", "immer", COMPUTED, "react-ga4", "react/jsx-runtime",
        "hls.js/dist/hls.light.mjs",
      ].map(off),
      "the allowlist entry for lucide-react matches no import",
      "the allowlist entry for react gives no reason",
    ]);
  });

  it("the analytics rule finds @/lib/analytics named from a player file in any form", () => {
    const name = "src/components/lesson/uploaded-video/fixture.tsx";
    const forbidden = [
      'import { trackEvent } from "@/lib/analytics";',
      'import type { AnalyticsData } from "../../../lib/analytics";',
      'export { trackEvent as track } from "@/lib/analytics.ts";',
      'const later = () => import("@/lib/analytics/index");',
      'const old = require("./../../../lib/analytics.js");',
    ];
    const allowed = [
      'import { cn } from "@/lib/utils";',
      'import { words } from "@/lib/analytics-words";',
      'import { track } from "analytics";',
      '// import { trackEvent } from "@/lib/analytics";',
      'const path = "@/lib/analytics";',
    ];
    expect(analyticsNames(file(name, ...forbidden, ...allowed))).toEqual(
      ["@/lib/analytics", "../../../lib/analytics", "@/lib/analytics.ts", "@/lib/analytics/index", "./../../../lib/analytics.js"]
        .map((specifier) => `${name} names ${specifier}`),
    );
  });

  // A vendor's own scope, a vendor's prefix inside a shared scope, and an exact name each match;
  // OpenTelemetry's API, another package in a shared scope, and another vendor's server SDK don't.
  it("the SDK rule finds an instrumenting SDK named from any file in src, and one in package.json's dependencies", () => {
    const layout = file(
      "src/app/layout.tsx",
      'import * as Sentry from "@sentry/react";',
      'import type { Scope } from "@sentry/types";',
      'const rum = () => import("@datadog/browser-rum");',
      'const agent = require("newrelic");',
      'export { inject } from "@vercel/analytics/react";',
      'import posthog from "posthog-js/react";',
      'import Bugsnag from "@bugsnag/browser";',
      'import { datadogRum } from "@datadog/browser-rum-slim";',
      'import { ApplicationInsights } from "@microsoft/applicationinsights-web";',
      'import { TracingInstrumentation } from "@grafana/faro-web-tracing";',
      'import { XMLHttpRequestInstrumentation } from "@opentelemetry/instrumentation-xml-http-request";',
      'import { H } from "highlight.run";',
      'import Rollbar from "rollbar";',
      'import { trackEvent } from "@/lib/analytics";',
      'import { init } from "sentry-lite";',
      'import { report } from "@/lib/sentry";',
      'import { trace } from "@opentelemetry/api";',
      'import { fetchEventSource } from "@microsoft/fetch-event-source";',
      'import { PostHog } from "posthog-node";',
    );
    expect(sdkNames(layout)).toEqual(
      [
        "@sentry/react", "@sentry/types", "@datadog/browser-rum", "newrelic", "@vercel/analytics/react", "posthog-js/react",
        "@bugsnag/browser", "@datadog/browser-rum-slim", "@microsoft/applicationinsights-web", "@grafana/faro-web-tracing",
        "@opentelemetry/instrumentation-xml-http-request", "highlight.run", "rollbar",
      ].map((specifier) => `src/app/layout.tsx names ${specifier}, an instrumenting SDK`),
    );
    expect(sdkDependencies({
      dependencies: { "@sentry/nextjs": "^8.0.0", react: "^18.3.1", "@opentelemetry/api": "^1.9.0" },
      devDependencies: { logrocket: "^9.0.0", "@types/react": "^18.3.11", "@elastic/apm-rum": "^5.16.0" },
    })).toEqual([
      "package.json's dependencies hold @sentry/nextjs, an instrumenting SDK",
      "package.json's devDependencies hold logrocket, an instrumenting SDK",
      "package.json's devDependencies hold @elastic/apm-rum, an instrumenting SDK",
    ]);
  });

  // A helper the player loads, two modules away, that re-exports trackEvent or throws a message built
  // from what it was given, reaches the tracker or the console as surely as the player would. A
  // fixed message passes, as it does in the player.
  it("the rules for the modules the player loads find @/lib/analytics and a built throw two modules away", () => {
    const texts = inMemory({
      "src/lib/player/start.ts": 'import { step, check } from "@/lib/one";\nexport const start = (url: string) => check(url) && step();',
      "src/lib/one.ts": 'export { step, check, track } from "./two";',
      "src/lib/two.ts": [
        'export { trackEvent as track } from "@/lib/analytics";',
        "export const step = () => true;",
        'export const check = (url: string) => { if (!url.startsWith("https:")) throw new Error(`bad url ${url}`); return true; };',
        'export const fixed = () => { throw new Error("a fixed message"); };',
      ].join("\n"),
      "src/lib/analytics.ts": "export const trackEvent = (name: string) => name;",
    });
    const players = [parse("src/lib/player/start.ts", texts.read("src/lib/player/start.ts"))];
    const reach = reachedModules(players, texts);
    const reached = reach.modules.map(({ fileName }) => fileName);
    expect({ reached, analytics: analyticsInPlayer(players, reach), throws: throwsInReach(reach) }).toEqual({
      reached: ["src/lib/one.ts", "src/lib/two.ts", "src/lib/analytics.ts"],
      analytics: ["src/lib/two.ts names @/lib/analytics"],
      throws: ["src/lib/two.ts:3 throws or rejects without a fixed message"],
    });
  });

  it("the walk follows value imports to console two modules away, and reads each module once, so a cycle ends", () => {
    const texts = inMemory({
      "src/lib/player/start.ts": 'import { step } from "@/lib/one";\nexport const start = () => step();',
      "src/lib/one.ts": 'import { print } from "./two";\nexport const step = () => print("step");',
      "src/lib/two.ts": [
        'import { step } from "./one";',
        'import { start } from "@/lib/player/start";',
        "export const print = (x: unknown) => console.warn(x);",
      ].join("\n"),
    });
    const read: string[] = [];
    const counted: Files = { isFile: texts.isFile, read: (path) => { read.push(path); return texts.read(path); } };
    const { modules, unresolved } = reachedModules([parse("src/lib/player/start.ts", texts.read("src/lib/player/start.ts"))], counted);
    expect({ read, reached: modules.map(({ fileName }) => fileName), unresolved, console: modules.flatMap(consoleUses) }).toEqual({
      read: ["src/lib/one.ts", "src/lib/two.ts"],
      reached: ["src/lib/one.ts", "src/lib/two.ts"],
      unresolved: [],
      console: ["src/lib/two.ts:3 uses console"],
    });
  });

  it("the walk skips type-only imports and packages, follows re-exports, import(), require() and a folder's index, and reports what names no file", () => {
    const start = [
      'import type { Shape } from "@/lib/typed";',
      'import { type Only } from "@/lib/named-type";',
      'import { cn } from "clsx";',
      'export { later } from "../late";',
      'const lazy = () => import("../lazy");',
      'import { sibling } from "./sibling";',
      'const old = require("@/lib/old");',
      'import { gone } from "@/lib/gone";',
      "const any = () => import(name);",
      'import "./player.css";',
      'import { helper } from "@/lib/helpers";',
    ].join("\n");
    const texts = inMemory({
      "src/lib/player/start.ts": start,
      "src/lib/player/sibling.ts": 'export const sibling = (x: unknown) => console.info(x);',
      "src/lib/player/player.css": ".player { color: black; }",
      "src/lib/typed.ts": 'export type Shape = string;\nconsole.log("never loaded");',
      "src/lib/named-type.ts": 'export type Only = string;\nconsole.log("never loaded");',
      "src/lib/late.ts": "export const later = 1;",
      "src/lib/lazy.ts": "export const lazy = 1;",
      "src/lib/old.ts": "module.exports = { old: true };",
      "src/lib/helpers/index.ts": "export const helper = 1;",
      "node_modules/clsx/index.js": 'console.log("a package");',
    });
    // sibling.ts is a player file, so the walk never reads it again, and its console is the player rule's.
    const players = ["src/lib/player/start.ts", "src/lib/player/sibling.ts"].map((path) => parse(path, texts.read(path)));
    const { modules, unresolved } = reachedModules(players, texts);
    expect({ reached: modules.map(({ fileName }) => fileName), unresolved }).toEqual({
      reached: ["src/lib/late.ts", "src/lib/lazy.ts", "src/lib/old.ts", "src/lib/helpers/index.ts"],
      unresolved: [
        "src/lib/player/start.ts loads @/lib/gone, which names no file",
        `src/lib/player/start.ts loads ${COMPUTED}, which names no file`,
      ],
    });
  });
});
