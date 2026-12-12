// hls.js makes its requests its own way (plan task F2N-b, board F2N item 4). A request hook, that
// is xhrSetup, fetchSetup or a custom loader, sees every URL hls.js loads, the playback token's
// path and the presigned segment links among them, and can add headers or credentials to each
// request. hls-options.test.ts already holds the settings hls.js is created with to none of them.
// This file covers the rest: every code file in src/, Next's instrumentation-client file in the
// repo's root and its config, and the controller's wire, which gets the live instance, whose
// config hls.js reads again for each segment and key it loads.
//
// A wrapper put on the page's own request globals has the same power without naming a hook (plan
// task F2N-c; F2c part 2, NOTE 5): hls.js's XhrLoader makes every playlist, key and segment
// request with new self.XMLHttpRequest() (xhr-loader.ts:61), so a replaced XMLHttpRequest, a
// patched member of its prototype or a replaced fetch sees each token path and presigned link. So
// the scan of src also fails on any write to them, while making a request, which only reads or
// calls them, passes.
import { readFileSync } from "node:fs";
import * as ts from "typescript";
import type { HlsLevel, HlsLibrary, HlsPlayback } from "@/lib/player/attach-hls";
import {
  startHlsController, type Carry, type Playback, type PlayerLink, type PlayerReport,
} from "@/lib/player/hls-controller";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";
import { PLAYLIST_SRC, fakeHls, type Fake } from "./fixtures/fake-hls";
import {
  SRC, isAssignment, isInType, isIndexOrKey, isRootInstrumentation, listCodeFiles, nodesOf, parse, rootFiles,
  rootInstrumentationFiles, shown, where, writtenName,
} from "./fixtures/scan-rules";

// hls.js's settings that change how a request is made (HlsConfig, hls.d.ts:3672-3678).
const REQUEST_HOOKS: readonly string[] = ["xhrSetup", "fetchSetup", "loader", "pLoader", "fLoader"];

const isHook = (name: string | undefined): name is string => name !== undefined && REQUEST_HOOKS.includes(name);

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

/**
 * Each place a file writes a request hook's name as code, as "<file>:<line> <form>". It reads the
 * syntax tree, so comments never count, and a string counts only when it is a hook's whole name
 * outside a type. A name built at run time escapes it; the controller's test below covers that
 * for the wire.
 */
function hookUses(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => {
    const form = hookForm(node);
    return form === undefined ? [] : [`${where(source, node)} ${form}`];
  });
}

// The globals a page makes requests through, and the names its global object goes by.
const REQUEST_GLOBALS: readonly string[] = ["XMLHttpRequest", "fetch"];
const GLOBAL_OBJECTS: readonly string[] = ["window", "globalThis", "self"];
// The calls that write a member named by their second argument, and those that write the members
// the object literals after their first argument name. Each takes the object written first.
const KEYED_WRITES: readonly string[] = ["Object.defineProperty", "Reflect.set", "Reflect.defineProperty"];
const LITERAL_WRITES: readonly string[] = ["Object.defineProperties", "Object.assign"];

/** An expression without the parentheses, type assertions and non-null marks around it: (window as any) is window. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
    || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node;
}

type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;

const isMember = (node: ts.Node): node is Member => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The name a member is written with: after a dot, or as a string in brackets. One built at run time has none. */
const memberName = (node: Member): string | undefined =>
  ts.isPropertyAccessExpression(node) ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;

/** Whether an expression is the page's global object: window, globalThis or self, or one reached through another. */
function isGlobalObject(node: ts.Expression): boolean {
  const expression = bare(node);
  if (ts.isIdentifier(expression)) return GLOBAL_OBJECTS.includes(expression.text);
  return isMember(expression) && GLOBAL_OBJECTS.includes(memberName(expression) ?? "") && isGlobalObject(expression.expression);
}

/** The request global an expression is, bare or on the global object: XMLHttpRequest, window.fetch or self["fetch"]. */
function requestGlobal(node: ts.Expression): string | undefined {
  const expression = bare(node);
  const name = ts.isIdentifier(expression) ? expression.text
    : isMember(expression) && isGlobalObject(expression.expression) ? memberName(expression) : undefined;
  return name !== undefined && REQUEST_GLOBALS.includes(name) ? name : undefined;
}

/** Whether an expression is XMLHttpRequest.prototype, however XMLHttpRequest is reached. */
function isXhrPrototype(node: ts.Expression): boolean {
  const expression = bare(node);
  return isMember(expression) && memberName(expression) === "prototype" && requestGlobal(expression.expression) === "XMLHttpRequest";
}

/**
 * What writing the member key of object changes, when it is a request global, XMLHttpRequest's
 * prototype or a member of it. key is undefined when the scan can't read it, as for a variable or
 * a spread: a write into the prototype or the global object under such a key counts, since it may
 * be any member, the request globals among them.
 */
function writtenThrough(object: ts.Expression, key: string | undefined): string | undefined {
  if (isXhrPrototype(object)) return key === undefined ? "a member of XMLHttpRequest.prototype" : `XMLHttpRequest.prototype.${key}`;
  if (isGlobalObject(object)) {
    if (key === undefined) return "a member of the global object";
    return REQUEST_GLOBALS.includes(key) ? key : undefined;
  }
  return key === "prototype" && requestGlobal(object) === "XMLHttpRequest" ? "XMLHttpRequest.prototype" : undefined;
}

/** What an assignment's left side changes: a request global written bare, or a member, as writtenThrough judges it. */
function assignedTo(target: ts.Expression): string | undefined {
  const expression = bare(target);
  if (ts.isIdentifier(expression)) return REQUEST_GLOBALS.includes(expression.text) ? expression.text : undefined;
  return isMember(expression) ? writtenThrough(expression.expression, memberName(expression)) : undefined;
}

/** The name a call is made under, as Object.assign for Object.assign(...) and Object["assign"](...). */
function calledAs(callee: ts.Expression): string | undefined {
  const expression = bare(callee);
  if (!isMember(expression) || !ts.isIdentifier(expression.expression)) return undefined;
  const name = memberName(expression);
  return name === undefined ? undefined : `${expression.expression.text}.${name}`;
}

/** The keys an argument's object literal names, undefined for one it can't name, and one undefined for an argument that isn't a literal. */
function literalKeys(argument: ts.Expression): readonly (string | undefined)[] {
  const expression = bare(argument);
  if (!ts.isObjectLiteralExpression(expression)) return [undefined];
  return expression.properties.map((member) => (member.name === undefined ? undefined : writtenName(member.name)));
}

/** The keys a call writes, after the object it writes: its key argument's, or those its object literals name. None for other calls. */
function keysWritten(how: string, rest: readonly ts.Expression[]): readonly (string | undefined)[] {
  const [key] = rest;
  if (KEYED_WRITES.includes(how)) return [key !== undefined && ts.isStringLiteralLike(key) ? key.text : undefined];
  return LITERAL_WRITES.includes(how) ? rest.flatMap(literalKeys) : [];
}

/** What one node writes, and how: an assignment's target, or each request global, prototype or member of it a call writes. */
function writesAt(node: ts.Node): readonly string[] {
  if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
    const what = assignedTo(node.left);
    return what === undefined ? [] : [`writes ${what} by assignment`];
  }
  if (!ts.isCallExpression(node)) return [];
  const how = calledAs(node.expression);
  const [object, ...rest] = node.arguments;
  if (how === undefined || object === undefined) return [];
  return keysWritten(how, rest).flatMap((key) => writtenThrough(object, key) ?? []).map((what) => `writes ${what} by ${how}`);
}

/**
 * Each place a file writes XMLHttpRequest, its prototype or a member of it, or fetch, bare or on
 * window, globalThis or self, as "<file>:<line> writes <what> by <how>": by assignment of any kind,
 * or by Object.defineProperty, Object.defineProperties, Object.assign, Reflect.set or
 * Reflect.defineProperty. Reading or calling them writes nothing, so making a request passes, and
 * so does a write to an instance, such as xhr.onload. A write into the global object or the
 * prototype under a key the scan can't read counts, whatever the key holds. An alias escapes it,
 * such as const proto = XMLHttpRequest.prototype or const page = window, and code review covers
 * those.
 */
function requestGlobalWrites(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => writesAt(node).map((what) => `${where(source, node)} ${what}`));
}

// Next's config, in any of the endings it loads.
const NEXT_CONFIG = /^next\.config\.[cm]?[jt]s$/;
// The setting that has Next put more modules, each a package or a path from the repo's root, into
// every page ahead of instrumentation-client.* (node_modules/next/dist/server/config-shared.d.ts:1519-1524).
const INJECT_SETTING = "instrumentationClientInject";

/** Each place a config names instrumentationClientInject as code: as a name or a key, or as a whole string. */
const injectSettings = (source: ts.SourceFile): readonly string[] =>
  nodesOf(source).filter((node) => (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === INJECT_SETTING)
    .map((node) => `${where(source, node)} names ${INJECT_SETTING}`);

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

/**
 * The lesson's video element as the controller uses it: listeners, the three fields it reads, the
 * screen it is shown on and a play() that resolves.
 */
function fakeVideo(): Video {
  let listening: ReadonlyArray<readonly [event: string, listener: () => void]> = [];
  let added: readonly string[] = [];
  const element = {
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    // A 1366x768 screen, so the manifest's sizes below cap Auto, and the listener runs the branch
    // that writes the cap to the live instance (hls-controller-quality.test.ts holds the cap itself).
    ownerDocument: { defaultView: { screen: { width: 1366, height: 768 }, devicePixelRatio: 1 } },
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

// The renditions the manifest lists, lowest first, as hls.js sorts them: 1080p is over the floor
// of 720 lines and more than the element's 1366x768 screen shows, so Auto is capped at 720p.
const SIZED_LEVELS: readonly HlsLevel[] = [{ width: 640, height: 360 }, { width: 1280, height: 720 }, { width: 1920, height: 1080 }];

/**
 * Fires every event the wire listens for, so a hook set later, in a listener, shows too: the
 * manifest, with sizes that cap Auto, the element's events, a buffered fragment, the level the
 * picture plays switching (since the quality menu, option B's step 2), an end, a fatal media
 * error, which the controller recovers from, and then the run's last error. Returns the events it
 * fired, which the drive checks against those the wire listens for.
 */
function fireEveryEvent({ Hls, emit }: Fake, video: Video, ending: Ending): EventNames {
  const { Events, ErrorTypes } = Hls;
  const fired: string[] = [];
  const fire = (event: string, data: unknown): void => {
    fired.push(event);
    emit(event, data);
  };
  fire(Events.MANIFEST_PARSED, { levels: SIZED_LEVELS, firstLevel: 0 });
  MEDIA_EVENTS.forEach((event) => video.fire(event));
  fire(Events.FRAG_BUFFERED, { id: "main", frag: { start: 0, duration: 6 } });
  fire(Events.LEVEL_SWITCHED, { level: 1 });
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
// With a bandwidth estimate, so the carry run's listener writes it to the live instance too.
const CARRY: Carry = { time: 42, paused: false, rate: 1.5, estimate: 2_000_000 };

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

/**
 * The calls every run makes: the listeners capped Auto, loaded and recovered, and the cleanup
 * destroyed the instance. The carry run also starts hls.js's estimate from the carry's.
 */
const EVERY_RUN_CALLS: readonly string[] = ["autoLevelCapping", "startLoad", "recoverMediaError", "destroy"];
const RUN_CALLS: Readonly<Record<Playback["resume"], readonly string[]>> = {
  start: EVERY_RUN_CALLS,
  carry: [...EVERY_RUN_CALLS, "bandwidthEstimate"],
};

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

  it("no file in src writes XMLHttpRequest, its prototype or fetch", () => {
    // The one file in src that makes its own XHR is among those read, so the scan can't pass by reading nothing.
    expect(sources.map(({ fileName }) => fileName)).toContain("src/components/tutor/video-edit-studio.tsx");
    expect(sources.flatMap(requestGlobalWrites)).toEqual([]);
  });

  it("the scan finds a write to XMLHttpRequest, its prototype or fetch on window, globalThis or self, by assignment, Object.defineProperty, Object.assign or Reflect.set", () => {
    const forbidden: ReadonlyArray<readonly [line: string, found: string]> = [
      ["window.fetch = tracedFetch;", "writes fetch by assignment"],
      ["globalThis.fetch ??= tracedFetch;", "writes fetch by assignment"],
      ['self["fetch"] = tracedFetch;', "writes fetch by assignment"],
      ["fetch = tracedFetch;", "writes fetch by assignment"],
      ["(window as unknown as { fetch: typeof fetch }).fetch = tracedFetch;", "writes fetch by assignment"],
      ["globalThis.window.XMLHttpRequest = TracedXhr;", "writes XMLHttpRequest by assignment"],
      ["XMLHttpRequest = TracedXhr;", "writes XMLHttpRequest by assignment"],
      ["XMLHttpRequest.prototype.open = tracedOpen;", "writes XMLHttpRequest.prototype.open by assignment"],
      ['self.XMLHttpRequest.prototype["send"] = tracedSend;', "writes XMLHttpRequest.prototype.send by assignment"],
      ["XMLHttpRequest.prototype[method] = traced;", "writes a member of XMLHttpRequest.prototype by assignment"],
      ["window.XMLHttpRequest.prototype = TracedXhr.prototype;", "writes XMLHttpRequest.prototype by assignment"],
      ['Object.defineProperty(window, "fetch", { value: tracedFetch });', "writes fetch by Object.defineProperty"],
      [
        "Object.defineProperty(XMLHttpRequest.prototype, `open`, { value: tracedOpen });",
        "writes XMLHttpRequest.prototype.open by Object.defineProperty",
      ],
      ["Object.defineProperties(globalThis, { XMLHttpRequest: { value: TracedXhr } });", "writes XMLHttpRequest by Object.defineProperties"],
      ["Object.assign(window, { fetch: tracedFetch });", "writes fetch by Object.assign"],
      ['Object["assign"](self, { "XMLHttpRequest": TracedXhr });', "writes XMLHttpRequest by Object.assign"],
      ["Object.assign(globalThis, { fetch });", "writes fetch by Object.assign"],
      ["Object.assign(XMLHttpRequest.prototype, patches);", "writes a member of XMLHttpRequest.prototype by Object.assign"],
      ["Object.assign(XMLHttpRequest.prototype, { ...patches });", "writes a member of XMLHttpRequest.prototype by Object.assign"],
      ['Reflect.set(self, "fetch", tracedFetch);', "writes fetch by Reflect.set"],
      ['Reflect.set(XMLHttpRequest, "prototype", TracedXhr.prototype);', "writes XMLHttpRequest.prototype by Reflect.set"],
      ["Reflect.set(XMLHttpRequest.prototype, method, traced);", "writes a member of XMLHttpRequest.prototype by Reflect.set"],
      ['Reflect.defineProperty(globalThis, "XMLHttpRequest", { value: TracedXhr });', "writes XMLHttpRequest by Reflect.defineProperty"],
    ];
    expect(requestGlobalWrites(parse("src/fixture.ts", forbidden.map(([line]) => line).join("\n"))))
      .toEqual(forbidden.map(([, found], index) => `src/fixture.ts:${index + 1} ${found}`));
  });

  // TypeScript often wraps what it writes in parentheses or a type assertion, as a patch of
  // XMLHttpRequest.prototype's open or send typically is, so each place the scan looks through
  // one is shown to matter, as is each object after Object.assign's first.
  it("the scan sees a write through parentheses, as, <T>, ! and satisfies, and in every object Object.assign is given", () => {
    const forbidden: ReadonlyArray<readonly [line: string, found: string]> = [
      ["(XMLHttpRequest.prototype as any).open = tracedOpen;", "writes XMLHttpRequest.prototype.open by assignment"],
      ["(XMLHttpRequest as any).prototype.send = tracedSend;", "writes XMLHttpRequest.prototype.send by assignment"],
      ["(window.fetch as typeof fetch) = tracedFetch;", "writes fetch by assignment"],
      ["(<any>window).fetch = tracedFetch;", "writes fetch by assignment"],
      ["window!.fetch = tracedFetch;", "writes fetch by assignment"],
      ["(Object.assign)(window, { fetch: tracedFetch });", "writes fetch by Object.assign"],
      ["Object.assign(window, { fetch: tracedFetch } as Partial<Window>);", "writes fetch by Object.assign"],
      ["Object.assign(window, { fetch: tracedFetch } satisfies Partial<Window>);", "writes fetch by Object.assign"],
      ["Object.assign(window, { onload: start }, { fetch: tracedFetch });", "writes fetch by Object.assign"],
    ];
    expect(requestGlobalWrites(parse("src/fixture.ts", forbidden.map(([line]) => line).join("\n"))))
      .toEqual(forbidden.map(([, found], index) => `src/fixture.ts:${index + 1} ${found}`));
  });

  // A key held in a constant, a variable or a spread may be fetch or XMLHttpRequest, so a write
  // into the global object under a key the scan can't read counts, as one into XMLHttpRequest's
  // prototype does. The constant itself is no write, so it passes. Nothing in src writes into
  // window, globalThis or self under such a key.
  it("the scan counts a write into the global object under a key it can't read", () => {
    const what = "writes a member of the global object";
    const forbidden: ReadonlyArray<readonly [line: string, found: string]> = [
      ["window[NAME] = tracedFetch;", `${what} by assignment`],
      ["Reflect.set(globalThis, NAME, tracedFetch);", `${what} by Reflect.set`],
      ["Object.defineProperty(self, name, { value: tracedFetch });", `${what} by Object.defineProperty`],
      ["Object.assign(window, PATCHED);", `${what} by Object.assign`],
      ["Object.assign(globalThis, { ...tracing });", `${what} by Object.assign`],
      ["Object.defineProperties(self, descriptors);", `${what} by Object.defineProperties`],
    ];
    const fixture = ['const NAME = "fetch";', ...forbidden.map(([line]) => line)].join("\n");
    expect(requestGlobalWrites(parse("src/fixture.ts", fixture)))
      .toEqual(forbidden.map(([, found], index) => `src/fixture.ts:${index + 2} ${found}`));
  });

  // Making a request only reads or calls a global, and an instance's members are its own, so
  // video-edit-studio.tsx's upload, copied here, passes, as do another object's fetch, also when
  // that object is a member named window or a member of window, and a type.
  it("the scan lets reads and calls pass, so making a request is not a write", () => {
    const fixture = [
      "const loader = new self.XMLHttpRequest();",
      "const response = fetch(url);",
      'const again = window.fetch(url, { method: "POST" });',
      "const saved = globalThis.fetch;",
      "const { open } = XMLHttpRequest.prototype;",
      // video-edit-studio.tsx's uploadRecording, lines 92-104.
      "const xhr = new XMLHttpRequest();",
      'xhr.open("POST", url);',
      'if (token) xhr.setRequestHeader("x-upload-token", token);',
      "xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };",
      "xhr.onload = () => resolve();",
      'xhr.onerror = () => reject(new Error("The upload was interrupted."));',
      "xhr.send(form);",
      "this.deps.fetch = stubFetch;",
      "entry.window.fetch = stubFetch;",
      "window.deps.fetch = stubFetch;",
      "const deps = { fetch: (input: string) => fetch(input) };",
      "Object.assign(options, { fetch: stubFetch });",
      'Reflect.set(settings, "fetch", stubFetch);',
      'Object.defineProperty(client, "send", { value: send });',
      "let self = entry; self = next;",
      "type Fetch = typeof window.fetch;",
      "// window.fetch = tracedFetch;",
      'const words = "XMLHttpRequest.prototype.open = traced";',
    ].join("\n");
    expect(requestGlobalWrites(parse("src/fixture.ts", fixture))).toEqual([]);
  });

  // Next takes instrumentation-client.* from the repo's root when src/ has none and bundles it into
  // every page, where it runs before the page is interactive (create-compiler-aliases.js:181-183).
  // Its docs suggest the file for monitoring and analytics, so it is where a page-wide wrapper would
  // most likely go, and both rules read the root's copy too, in whichever code ending it has (there
  // is none today). instrumentationClientInject puts more modules there, from a package or any
  // path, so the config may not name it.
  it("Next's instrumentation-client file in the root sets no hook and writes no request global, and next.config injects no module", () => {
    const read = (path: string): ts.SourceFile => parse(shown(path), readFileSync(path, "utf8"));
    const root = rootInstrumentationFiles().map(read);
    const configs = rootFiles(NEXT_CONFIG).map(read);
    // The config is read, so the setting's rule can't pass by reading nothing.
    expect(configs.map(({ fileName }) => fileName)).toEqual(["next.config.mjs"]);
    expect({ hooks: root.flatMap(hookUses), writes: root.flatMap(requestGlobalWrites), injected: configs.flatMap(injectSettings) })
      .toEqual({ hooks: [], writes: [], injected: [] });
  });

  it("the root scan picks Next's instrumentation-client file, and the config rule finds instrumentationClientInject in any form", () => {
    // instrumentation.* runs on the server, and Next takes it only from beside the app folder, src/
    // here (node_modules/next/dist/build/index.js:698-722), so a copy in the root never runs.
    const names = [
      "instrumentation-client.ts", "instrumentation-client.mjs", "instrumentation-client.jsx", "instrumentation.ts",
      "instrumentation.js", "next.config.mjs", "middleware.ts", "instrumentation-client.css", "my-instrumentation-client.ts",
      "instrumentation-clients.ts",
    ];
    const config = [
      'const nextConfig = { instrumentationClientInject: ["./scripts/trace.js"] };',
      'nextConfig.instrumentationClientInject = ["@vendor/tracer"];',
      'nextConfig["instrumentationClientInject"] = [];',
      "export default { instrumentationClientInject };",
      "// instrumentationClientInject would add a module to every page",
      'const words = "instrumentationClientInject: []";',
    ];
    expect({
      picked: names.filter(isRootInstrumentation),
      injected: injectSettings(parse("next.config.mjs", config.join("\n"))),
    }).toEqual({
      picked: ["instrumentation-client.ts", "instrumentation-client.mjs", "instrumentation-client.jsx"],
      injected: [1, 2, 3, 4].map((line) => `next.config.mjs:${line} names ${INJECT_SETTING}`),
    });
  });

  // The wire gets the live instance, and hls.js reads its config again for each segment and key it
  // loads (hls.mjs:9868-9883, 39540-39541), the presigned segment requests included (F2's NOTE on
  // attachHls's wire call). The listeners the wire adds run too, so a hook set later, by one of
  // them, fails here as well, and so does one put in the class's DefaultConfig, which hls.js
  // copies into each new instance's config. Each run also shows it fired every event the wire
  // listened for and ended in the branch it was meant to, so no listener or branch went unrun. That
  // includes the quality core's two writes to the live instance once the manifest is parsed: the
  // cap on Auto in both runs, and the carried estimate in the carry run, so a hook set in either
  // branch fails here too.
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
      calls: expect.arrayContaining(ending === "halt" ? [...RUN_CALLS[resume], "stopLoad"] : RUN_CALLS[resume]),
    })));
  });
});
