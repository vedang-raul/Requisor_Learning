// hls.js makes its requests its own way (plan task F2N-b, board F2N item 4). A request hook, that
// is xhrSetup, fetchSetup or a custom loader, sees every URL hls.js loads, the playback token's
// path and the presigned segment links among them, and can add headers or credentials to each
// request. hls-options.test.ts already holds the settings hls.js is created with to none of them.
// This file covers the rest: every code file in src/, and the controller's wire, which gets the
// live instance, whose config hls.js reads again for each segment and key it loads.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import type { HlsLibrary, HlsPlayback } from "@/lib/player/attach-hls";
import {
  startHlsController, type Carry, type Playback, type PlayerLink, type PlayerReport,
} from "@/lib/player/hls-controller";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";
import { PLAYLIST_SRC, fakeHls, type Fake } from "./fixtures/fake-hls";

const ROOT = resolve(__dirname, "..", "..", "..");
const SRC = join(ROOT, "src");
// Every code file: src/ holds three .js and .jsx files too, and a hook set in one works the same.
const CODE_FILE = /\.[cm]?[jt]sx?$/;
// hls.js's settings that change how a request is made (HlsConfig, hls.d.ts:3672-3678).
const REQUEST_HOOKS: readonly string[] = ["xhrSetup", "fetchSetup", "loader", "pLoader", "fLoader"];

/** A file's path from the repo's root, with forward slashes on every system. */
const shown = (file: string): string => relative(ROOT, file).split(sep).join("/");

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

function listCodeFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

const isHook = (name: string | undefined): name is string => name !== undefined && REQUEST_HOOKS.includes(name);

/** The name a key is written with, when it is written out: loader, "loader" or ["loader"]. */
function writtenName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
}

/** Whether a string is an index or an object literal's key, which hookForm reports in those forms. */
function isIndexOrKey(node: ts.StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === node;
  const name = ts.isComputedPropertyName(parent) ? parent : node;
  const member = name.parent;
  return ts.isObjectLiteralElementLike(member) && member.name === name && ts.isObjectLiteralExpression(member.parent);
}

/** Whether a string names something in a type, where it sets nothing: HlsConfig["xhrSetup"], or a member { "xhrSetup": T }. */
const isInType = (node: ts.StringLiteralLike): boolean =>
  ts.isLiteralTypeNode(node.parent) || (ts.isTypeElement(node.parent) && node.parent.name === node);

/**
 * How a node writes a request hook's name as code: after a dot, in brackets, as an object literal's
 * key, or as a string anywhere else outside a type, as Reflect.set, Object.defineProperty or a
 * constant used as a key would hold it.
 */
function hookForm(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isHook(node.name.text)) return `.${node.name.text}`;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
    && isHook(node.argumentExpression.text)) return `["${node.argumentExpression.text}"]`;
  const key = ts.isObjectLiteralElementLike(node) && ts.isObjectLiteralExpression(node.parent) && node.name !== undefined
    ? writtenName(node.name) : undefined;
  if (isHook(key)) return `the key ${key}`;
  return ts.isStringLiteralLike(node) && isHook(node.text) && !isIndexOrKey(node) && !isInType(node)
    ? `the string "${node.text}"` : undefined;
}

const lineOf = (source: ts.SourceFile, node: ts.Node): number =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/**
 * Each place a file writes a request hook's name as code, as "<file>:<line> <form>". It reads the
 * syntax tree, so comments never count, and a string counts only when it is a hook's whole name
 * outside a type. A name built at run time escapes it; the controller's test below covers that
 * for the wire.
 */
function hookUses(source: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const form = hookForm(node);
    if (form !== undefined) found.push(`${source.fileName}:${lineOf(source, node)} ${form}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** hls.js's settings, as an object of named values. */
type Settings = Readonly<Record<string, unknown>>;

/** An hls.js instance with the two settings objects a real one carries (hls.d.ts:3172-3178). */
type WithSettings = HlsPlayback & { readonly config: Settings; readonly userConfig: object };

/** hls.js's class with DefaultConfig, which a real one copies into each new instance's config. */
type WithDefaults = HlsLibrary & { DefaultConfig: Settings };

/** Stands in for hls.js's XhrLoader, its default loader, so a loader put in its place shows. */
class DefaultLoader {}

// The request hooks in hls.js 1.7.4's default settings (src/config.ts:495-499): loader is its own
// XhrLoader, and fLoader, pLoader and xhrSetup are there but unset; fetchSetup isn't there at all.
// A real instance's config always holds these keys, so the test looks for a changed value, never
// for a key.
const HLS_DEFAULT_HOOKS: Settings = { loader: DefaultLoader, fLoader: undefined, pLoader: undefined, xhrSetup: undefined };

/**
 * The fake hls.js the controller's tests use, holding its request setup where a real one does: the
 * class's DefaultConfig, which starts with hls.js's own hooks, and on each instance userConfig, the
 * object it was given, and config, a copy of DefaultConfig with that object over it, as hls.js's
 * mergeConfig makes it (src/hls.ts:196-200, src/config.ts:768 and 819-822). hls.js reads config for
 * every request. Each instance goes to made as it is created, before the wire runs on it.
 */
function withSettings(Hls: HlsLibrary, made: (hls: WithSettings) => void): WithDefaults {
  return class HlsWithSettings extends Hls {
    // A fresh copy for each class, never frozen: a write lands, as it would on hls.js's, and stays in its own run.
    static DefaultConfig: Settings = { ...HLS_DEFAULT_HOOKS };

    readonly userConfig: HlsPlayerOptions;
    readonly config: Settings;

    constructor(options: HlsPlayerOptions) {
      super(options);
      this.userConfig = options;
      this.config = { ...HlsWithSettings.DefaultConfig, ...options };
      made(this);
    }
  };
}

type MediaEvent = "play" | "playing" | "pause" | "seeking";
type Video = {
  readonly element: HTMLMediaElement;
  readonly fire: (event: MediaEvent) => void;
  /** Each event the element has had a listener for, removed ones included. */
  readonly heard: () => readonly string[];
};

const once = (names: readonly string[]): readonly string[] => [...new Set(names)];

/** The lesson's video element as the controller uses it: listeners, the three fields it reads and a play() that resolves. */
function fakeVideo(): Video {
  let listening: ReadonlyArray<readonly [event: string, listener: () => void]> = [];
  let added: readonly string[] = [];
  const element = {
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    addEventListener: (event: string, listener: () => void): void => {
      listening = [...listening, [event, listener]];
      added = [...added, event];
    },
    removeEventListener: (event: string, listener: () => void): void => {
      listening = listening.filter(([name, added]) => name !== event || added !== listener);
    },
    play: (): Promise<void> => Promise.resolve(),
  };
  return {
    element: element as unknown as HTMLMediaElement,
    fire: (event) => listening.filter(([name]) => name === event).forEach(([, listener]) => listener()),
    heard: () => once(added),
  };
}

/** How a run's last error stops the instance: a halt, or a report. Only the first such error counts (D4). */
type Ending = "halt" | "report";

/**
 * The last error of a run, in the shapes hls-controller.test.ts uses: a refused segment with no
 * rendition left, which the controller halts on, or a fatal 503, which it reports.
 */
function lastError({ NETWORK_ERROR }: HlsLibrary["ErrorTypes"], ending: Ending): unknown {
  const segment = { type: NETWORK_ERROR, details: "fragLoadError", frag: { start: 0, duration: 6 } };
  if (ending === "report") return { ...segment, fatal: true, response: { url: "", code: 503, text: "" } };
  // With no nextAutoLevel, hls.js has no rendition left to switch to.
  const noRenditionLeft = { action: 2, flags: 1, resolved: true };
  return { ...segment, fatal: false, response: { url: "", code: 403, text: "" }, errorAction: noRenditionLeft };
}

/** What each ending tells the container last: the halt's refusal, or the reported failure. */
const LAST_REPORT: Readonly<Record<Ending, PlayerReport>> = {
  halt: { kind: "refused", status: 403, at: 0 },
  report: { kind: "failed", status: 503, at: 0 },
};

/** Events by name, each once: hls.js's, and the element's. */
type EventNames = { readonly hls: readonly string[]; readonly media: readonly string[] };

const MEDIA_EVENTS: readonly MediaEvent[] = ["play", "playing", "seeking", "pause"];

/**
 * Fires every event the wire listens for, so a hook set later, in a listener, shows too: the
 * manifest, the element's events, a buffered fragment, an end, a fatal media error, which the
 * controller recovers from, and then the run's last error. Returns the events it fired, which the
 * drive checks against those the wire listens for.
 */
function fireEveryEvent({ Hls, emit }: Fake, video: Video, ending: Ending): EventNames {
  const { Events, ErrorTypes } = Hls;
  const fired: string[] = [];
  const fire = (event: string, data: unknown): void => {
    fired.push(event);
    emit(event, data);
  };
  fire(Events.MANIFEST_PARSED, { levels: [], firstLevel: 0 });
  MEDIA_EVENTS.forEach((event) => video.fire(event));
  fire(Events.FRAG_BUFFERED, { id: "main", frag: { start: 0, duration: 6 } });
  fire(Events.MEDIA_ENDED, { stalled: false });
  fire(Events.ERROR, { type: ErrorTypes.MEDIA_ERROR, details: "bufferAppendError", fatal: true });
  fire(Events.ERROR, lastError(ErrorTypes, ending));
  return { hls: once(fired), media: MEDIA_EVENTS };
}

/** The request hooks put on an instance, on its config and on the settings object it was given. */
type Hooks = {
  readonly instance: readonly string[];
  readonly config: readonly string[];
  readonly userConfig: readonly string[];
};

const NO_HOOKS: Hooks = { instance: [], config: [], userConfig: [] };
const CARRY: Carry = { time: 42, paused: false, rate: 1.5 };

// The in operator finds a hook however it was put there: inherited, or defined as not enumerable.
const hooksIn = (target: object): readonly string[] => REQUEST_HOOKS.filter((hook) => hook in target);

/** The hooks whose value isn't hls.js's own. Reading the value finds a hook defined as not enumerable too. */
const hooksChanged = (settings: Settings): readonly string[] =>
  REQUEST_HOOKS.filter((hook) => !Object.is(settings[hook], HLS_DEFAULT_HOOKS[hook]));

const hooksOn = (hls: WithSettings): Hooks =>
  ({ instance: hooksIn(hls), config: hooksChanged(hls.config), userConfig: hooksIn(hls.userConfig) });

const unfired = (listened: readonly string[], fired: readonly string[]): readonly string[] =>
  listened.filter((event) => !fired.includes(event));

/**
 * Starts a controller on a fresh fake, runs every listener, stops it, and says which hooks each
 * instance and the class held, and when, which events the wire listened for that the drive never
 * fired, and what the controller told the container last.
 */
function drive(resume: Playback["resume"], ending: Ending) {
  const fake = fakeHls();
  const made: WithSettings[] = [];
  const reports: PlayerReport[] = [];
  const video = fakeVideo();
  const link: PlayerLink = {
    carry: CARRY,
    media: null,
    report: (report) => {
      reports.push(report);
    },
    renewalDue: () => true,
  };
  const Hls = withSettings(fake.Hls, (hls) => made.push(hls));
  const stop = startHlsController({ Hls, media: video.element, playback: { src: PLAYLIST_SRC, resume }, link });
  const afterWire = made.map(hooksOn);
  const fired = fireEveryEvent(fake, video, ending);
  stop?.();
  // Read once the run is over, so a listener added later, by another listener, counts too.
  const listened: EventNames = {
    hls: once(fake.steps.flatMap(([step, event]) => (step === "on" && typeof event === "string" ? [event] : []))),
    media: video.heard(),
  };
  return {
    resume,
    ending,
    afterWire,
    afterEvents: made.map(hooksOn),
    defaults: hooksChanged(Hls.DefaultConfig),
    neverFired: { hls: unfired(listened.hls, fired.hls), media: unfired(listened.media, fired.media) },
    lastReport: reports.at(-1),
    calls: fake.steps.map(([step]) => step),
  };
}

// Both modes, and both ways an error stops an instance, so every listener runs, and so do the
// error handling's recover, halt and report branches.
const RUNS = [["start", "halt"], ["carry", "report"]] as const;

/** The calls every run makes: the listeners loaded and recovered, and the cleanup destroyed the instance. */
const EVERY_RUN_CALLS: readonly string[] = ["startLoad", "recoverMediaError", "destroy"];

describe("hls.js's request setup", () => {
  let sources: readonly ts.SourceFile[] = [];

  beforeAll(() => {
    sources = listCodeFiles(SRC).map((file) => parse(shown(file), readFileSync(file, "utf8")));
  });

  it("no file in src sets xhrSetup, fetchSetup or a loader", () => {
    // The player's settings and controller are among the files read, so the scan can't pass by reading nothing.
    expect(sources.map(({ fileName }) => fileName)).toEqual(
      expect.arrayContaining(["src/lib/player/hls-options.ts", "src/lib/player/hls-controller.ts"]),
    );
    expect(sources.flatMap(hookUses)).toEqual([]);
  });

  it("the scan finds a request hook after a dot, in brackets, as an object literal's key or as a string", () => {
    const fixture = [
      "hls.config.xhrSetup = (xhr) => { xhr.withCredentials = true; };",
      'config["fetchSetup"] = (context, init) => new Request(context.url, init);',
      "config[`fLoader`] = SegmentLoader;",
      "const read = hls?.config?.pLoader;",
      "new Hls({ loader: TokenLoader });",
      'const quoted = { "xhrSetup": addToken };',
      "const short = { fetchSetup };",
      'const computed = { ["pLoader"]: PlaylistLoader };',
      "const method = { fLoader() { return SegmentLoader; } };",
      "const accessor = { get loader() { return TokenLoader; } };",
      'Reflect.set(Hls.DefaultConfig, "xhrSetup", addToken);',
      'const HOOK = "loader";',
      "Object.defineProperty(config, `fetchSetup`, { value: addToken });",
      'const named = { hook: "pLoader" };',
      'config[ready ? "fLoader" : "unused"] = SegmentLoader;',
    ].join("\n");
    expect(hookUses(parse("src/fixture.ts", fixture))).toEqual([
      "src/fixture.ts:1 .xhrSetup",
      'src/fixture.ts:2 ["fetchSetup"]',
      'src/fixture.ts:3 ["fLoader"]',
      "src/fixture.ts:4 .pLoader",
      "src/fixture.ts:5 the key loader",
      "src/fixture.ts:6 the key xhrSetup",
      "src/fixture.ts:7 the key fetchSetup",
      "src/fixture.ts:8 the key pLoader",
      "src/fixture.ts:9 the key fLoader",
      "src/fixture.ts:10 the key loader",
      'src/fixture.ts:11 the string "xhrSetup"',
      'src/fixture.ts:12 the string "loader"',
      'src/fixture.ts:13 the string "fetchSetup"',
      'src/fixture.ts:14 the string "pLoader"',
      'src/fixture.ts:15 the string "fLoader"',
    ]);
  });

  it("the scan skips comments, strings that only mention a hook, and types, so hls-options.ts's note that there are none passes", () => {
    const fixture = [
      "// No xhrSetup, fetchSetup or custom loader: hls.js makes its own requests.",
      "/* hls.config.loader = TokenLoader; */",
      'const words = "xhrSetup fetchSetup loader pLoader fLoader";',
      'type Hook = HlsConfig["xhrSetup"];',
      'type Hooks = Pick<HlsConfig, "loader" | "pLoader">;',
      'interface Saved { "fetchSetup": unknown }',
      "const settings = { enableWorker: false, autoStartLoad: false };",
    ].join("\n");
    expect(hookUses(parse("src/fixture.ts", fixture))).toEqual([]);
  });

  // The wire gets the live instance, and hls.js reads its config again for each segment and key it
  // loads (hls.mjs:9868-9883, 39540-39541), the presigned segment requests included (F2's NOTE on
  // attachHls's wire call). The listeners the wire adds run too, so a hook set later, by one of
  // them, fails here as well, and so does one put in the class's DefaultConfig, which hls.js
  // copies into each new instance's config. Each run also shows it fired every event the wire
  // listened for and ended in the branch it was meant to, so no listener or branch went unrun.
  it("the controller's wire leaves hls.js's request setup alone", () => {
    expect(RUNS.map(([resume, ending]) => drive(resume, ending))).toEqual(RUNS.map(([resume, ending]) => ({
      resume,
      ending,
      afterWire: [NO_HOOKS],
      afterEvents: [NO_HOOKS],
      defaults: [],
      neverFired: { hls: [], media: [] },
      lastReport: LAST_REPORT[ending],
      // A halt shows as stopLoad; a report calls nothing on hls.js.
      calls: expect.arrayContaining(ending === "halt" ? [...EVERY_RUN_CALLS, "stopLoad"] : EVERY_RUN_CALLS),
    })));
  });
});
