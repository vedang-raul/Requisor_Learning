// 3.3-L10, the first task of board row TK (trim a take in the recorder before it uploads): video-recorder.tsx, 1,107
// lines at 1dd9aa0, is split into four files by a pure move, so the trim can be built beside a VideoRecorder of about
// 670 lines. RecordStudio, the wizard's Record tab, moves to record-studio.tsx; the pop-out teleprompter to
// recorder-teleprompter.tsx; and what the three share (the recorder's phases, its take, the channel a take is handed
// back on, and how a length and a size are written) to recorder-shared.ts, which loads no React. Nothing is
// re-exported (TK's design, D12): a re-export would keep the recorder page loading the two video editors, about 1,100
// lines, and leave the source tests unsure which file holds RecordStudio. The module map is read from the files with
// typescript, and each rule is shown to fail on mutated(): the file with one change. The golden markup at the end was
// rendered at 1dd9aa0, before the move, and split before each opening tag; the same renders must still give it. Jest
// renders to static markup in node, where effects never run, as record-launcher.test.ts does.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { mutated, nodesOf, parse, parsePage, written } from "./fixtures/page-ast";
import { LectureVideoProvider } from "@/components/tutor/lecture-video-context";
// Changed on purpose with the move: the goldens below were rendered at 1dd9aa0, through video-recorder.tsx, which then
// exported all three. Since the move each comes from its own file, and the same renders must still give the same markup.
import { RecordStudio } from "@/components/tutor/record-studio";
import { clock, formatBytes } from "@/components/tutor/recorder-shared";
import { Teleprompter } from "@/components/tutor/recorder-teleprompter";
import { VideoRecorder } from "@/components/tutor/video-recorder";

// The launcher uses neither editor, and loading them would put about 1,100 untested lines into the coverage report.
jest.mock("@/components/tutor/video-edit-studio", () => ({ VideoEditStudio: () => null }));
jest.mock("@/components/tutor/video-editor", () => ({ VideoEditor: () => null }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
// The recorder imports the uploads provider, whose module imports the app's store. No test here renders the
// provider, so the store's untested lines stay out of the report too.
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const ROOT = join(__dirname, "..", "..");
const SRC = join(ROOT, "src");
const TUTOR = join(SRC, "components", "tutor");
const RECORDER_FILE = join(TUTOR, "video-recorder.tsx");
const STUDIO_FILE = join(TUTOR, "record-studio.tsx");
const TELEPROMPTER_FILE = join(TUTOR, "recorder-teleprompter.tsx");
const SHARED_FILE = join(TUTOR, "recorder-shared.ts");
const EDITORS = [join(TUTOR, "video-edit-studio.tsx"), join(TUTOR, "video-editor.tsx")];
/** What left video-recorder.tsx for files of its own. */
const MOVED = ["RecordStudio", "RecorderLink", "Teleprompter"];
/** An import line each file holds once, after which a test adds the import it shows failing. */
const BUTTON = 'import { Button } from "@/components/ui/button";\n';

/** A file as the tests name it: from the repository's root, with forward slashes. */
const shown = (file: string): string => relative(ROOT, file).split(sep).join("/");

/** Every name a file declares, at any depth: functions, classes, types, interfaces and variables. */
const declaredIn = (source: ts.SourceFile): ReadonlySet<string> => new Set(nodesOf(source).flatMap((node): string[] => {
  if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name !== undefined) return [node.name.text];
  if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return [node.name.text];
  return ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? [node.name.text] : [];
}));

/** The names a top-level statement declares. */
function namesOf(statement: ts.Statement): readonly string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) => (ts.isIdentifier(declaration.name) ? [declaration.name.text] : []));
  }
  const named = ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement);
  return named && statement.name !== undefined ? [statement.name.text] : [];
}

/** What a file exports: its own exported declarations by name, in order, and any export list or re-export as written. */
const exportsOf = (source: ts.SourceFile) => ({
  declared: source.statements
    .filter((statement) => ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
    .flatMap(namesOf),
  lists: source.statements.filter((statement) => ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)).map((statement) => written(statement, source)),
});

/** An import that brings in types alone, which TypeScript erases: import type, or only names marked type. */
function typesOnly(statement: ts.ImportDeclaration): boolean {
  const clause = statement.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  const names = clause.namedBindings;
  return clause.name === undefined && names !== undefined && ts.isNamedImports(names) && names.elements.length > 0
    && names.elements.every((element) => element.isTypeOnly);
}

/** The modules a file loads when it runs: imports and re-exports that aren't types alone, and import() and require() calls. */
function loadsOf(source: ts.SourceFile): readonly string[] {
  const declared = source.statements.flatMap((statement): string[] => {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) return typesOnly(statement) ? [] : [statement.moduleSpecifier.text];
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)) {
      return statement.isTypeOnly ? [] : [statement.moduleSpecifier.text];
    }
    return [];
  });
  const called = nodesOf(source).filter(ts.isCallExpression)
    .filter((call) => call.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(call.expression) && call.expression.text === "require"))
    .flatMap((call): string[] => {
      const [argument] = call.arguments;
      return call.arguments.length === 1 && argument !== undefined && ts.isStringLiteral(argument) ? [argument.text] : [];
    });
  return [...declared, ...called];
}

/** Where an import of the app's own code may point, in the order tried; none for a package. */
function placesFor(from: string, specifier: string): readonly string[] {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2)) : specifier.startsWith(".") ? join(dirname(from), specifier) : null;
  return base === null ? [] : ["", ".ts", ".tsx", ".js", "/index.ts", "/index.tsx"].map((ending) => normalize(base + ending));
}

/** Every file a file loads when it runs, itself included, and what those load in turn; the packages by name. */
function loadedBy(file: string, start: ts.SourceFile = parsePage(file)): { readonly files: ReadonlySet<string>; readonly packages: ReadonlySet<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (path: string, source: ts.SourceFile): void => {
    files.add(path);
    for (const specifier of loadsOf(source)) {
      const places = placesFor(path, specifier);
      if (places.length === 0) {
        packages.add(specifier);
        continue;
      }
      const next = places.find((place) => existsSync(place) && statSync(place).isFile());
      if (next === undefined) throw new Error(`${specifier} in ${shown(path)} names no file`);
      if (!files.has(next)) visit(next, parsePage(next));
    }
  };
  visit(normalize(file), start);
  return { files, packages };
}

/** Every .ts and .tsx file under a folder. */
const sourcesUnder = (folder: string): readonly string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
  const path = join(folder, entry.name);
  if (entry.isDirectory()) return sourcesUnder(path);
  return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
});

/** The names a file takes from video-recorder.tsx by import or re-export, types included: * for the whole module. */
function takenFromRecorder(file: string, source: ts.SourceFile): readonly string[] {
  return source.statements.flatMap((statement): readonly string[] => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier) || !placesFor(file, specifier.text).includes(RECORDER_FILE)) return [];
    if (ts.isExportDeclaration(statement)) {
      const list = statement.exportClause;
      return list !== undefined && ts.isNamedExports(list) ? list.elements.map((element) => (element.propertyName ?? element.name).text) : ["*"];
    }
    const names = statement.importClause?.namedBindings;
    return [
      ...(statement.importClause?.name === undefined ? [] : ["default"]),
      ...(names !== undefined && ts.isNamespaceImport(names) ? ["*"] : []),
      ...(names !== undefined && ts.isNamedImports(names) ? names.elements.map((element) => (element.propertyName ?? element.name).text) : []),
    ];
  });
}

describe("video-recorder.tsx, split in four (3.3-L10)", () => {
  it("video-recorder.tsx keeps VideoRecorder alone, in at most 800 lines, and re-exports nothing (D12)", () => {
    const text = readFileSync(RECORDER_FILE, "utf8");
    expect(text.split("\n").length - 1).toBeLessThanOrEqual(800);
    const source = parse(RECORDER_FILE, text);
    expect(["VideoRecorder", ...MOVED].filter((name) => declaredIn(source).has(name))).toEqual(["VideoRecorder"]);
    expect(exportsOf(source)).toEqual({ declared: ["VideoRecorder"], lists: [] });
    // A re-export would keep the old path working for every importer; one of RecordStudio would also keep the recorder
    // page loading the two editors.
    const IMPORT = 'import { Teleprompter } from "@/components/tutor/recorder-teleprompter";\n';
    const REEXPORT = 'export { Teleprompter } from "@/components/tutor/recorder-teleprompter";';
    expect(exportsOf(mutated(RECORDER_FILE, [[IMPORT, `${IMPORT}${REEXPORT}\n`]])).lists).toEqual([REEXPORT]);
  });

  it("record-studio.tsx holds RecordStudio and RecorderLink, and loads neither the recorder nor the teleprompter", () => {
    expect(existsSync(STUDIO_FILE)).toBe(true);
    const source = parsePage(STUDIO_FILE);
    expect(exportsOf(source)).toEqual({ declared: ["RecorderLink", "RecordStudio"], lists: [] });
    const reached = (start: ts.SourceFile): readonly string[] => {
      const { files } = loadedBy(STUDIO_FILE, start);
      return [RECORDER_FILE, TELEPROMPTER_FILE].filter((file) => files.has(file)).map(shown);
    };
    expect(reached(source)).toEqual([]);
    // A type alone is erased; a value would load the whole recorder, its teleprompter with it, on the wizard's page.
    expect(reached(mutated(STUDIO_FILE, [[BUTTON, `${BUTTON}import type { VideoRecorder } from "@/components/tutor/video-recorder";\n`]]))).toEqual([]);
    expect(reached(mutated(STUDIO_FILE, [[BUTTON, `${BUTTON}import { VideoRecorder } from "@/components/tutor/video-recorder";\n`]])))
      .toEqual(["src/components/tutor/video-recorder.tsx", "src/components/tutor/recorder-teleprompter.tsx"]);
  });

  it("recorder-teleprompter.tsx holds Teleprompter and loads no tutor component", () => {
    expect(existsSync(TELEPROMPTER_FILE)).toBe(true);
    const source = parsePage(TELEPROMPTER_FILE);
    expect(exportsOf(source)).toEqual({ declared: ["Teleprompter"], lists: [] });
    const components = (start: ts.SourceFile) => [...loadedBy(TELEPROMPTER_FILE, start).files]
      .filter((file) => file !== TELEPROMPTER_FILE && file.startsWith(TUTOR + sep) && file.endsWith(".tsx")).map(shown);
    expect(components(source)).toEqual([]);
    // The shared module it loads is no component; a tutor component would come with everything that one loads. Changed on
    // purpose for TK's T12: TakePanel now loads R1's TakeReview, its views and the editor's trim controls as well.
    const SHARED = 'import { clock, type Phase } from "@/components/tutor/recorder-shared";\n';
    expect(components(mutated(TELEPROMPTER_FILE, [[SHARED, `${SHARED}import { TakePanel } from "@/components/tutor/take-panel";\n`]])))
      .toEqual(["take-panel.tsx", "take-review.tsx", "take-review-views.tsx", "trim-controls.tsx"].map((name) => `src/components/tutor/${name}`));
  });

  it("recorder-shared.ts holds what the three share and loads no React", () => {
    expect(existsSync(SHARED_FILE)).toBe(true);
    const source = parsePage(SHARED_FILE);
    expect(exportsOf(source)).toEqual({ declared: ["Phase", "Recording", "RECORDER_CHANNEL", "RecorderMessage", "clock", "formatBytes"], lists: [] });
    const react = (start: ts.SourceFile): readonly string[] => {
      const { files, packages } = loadedBy(SHARED_FILE, start);
      const named = [...packages].filter((name) => name === "react" || name === "react-dom" || name.startsWith("react/") || name.startsWith("react-dom/"));
      return [...named, ...[...files].filter((file) => file.endsWith(".tsx")).map(shown)];
    };
    expect(react(source)).toEqual([]);
    const FIRST = "export type Phase = ";
    expect(react(mutated(SHARED_FILE, [[FIRST, `import { useState } from "react";\n${FIRST}`]]))).toEqual(["react"]);
  });

  it("nothing under src/ or tests/ takes RecordStudio, RecorderLink or Teleprompter from video-recorder.tsx", () => {
    const taken = [...sourcesUnder(SRC), ...sourcesUnder(join(ROOT, "tests"))].flatMap((file) => {
      const text = readFileSync(file, "utf8");
      if (!text.includes("video-recorder")) return [];
      return takenFromRecorder(file, parse(file, text)).filter((name) => MOVED.includes(name) || name === "*").map((name) => `${shown(file)}: ${name}`);
    });
    expect(taken).toEqual([]);
    // A type-only import counts, and so do a relative path and a re-export; VideoRecorder itself stays where it is.
    const probe = join(TUTOR, "probe.tsx");
    const takenBy = (text: string): readonly string[] => takenFromRecorder(probe, parse(probe, text));
    expect(takenBy('import type { RecorderLink } from "@/components/tutor/video-recorder";')).toEqual(["RecorderLink"]);
    expect(takenBy('import { Teleprompter as Prompter, VideoRecorder } from "./video-recorder";')).toEqual(["Teleprompter", "VideoRecorder"]);
    expect(takenBy('export { RecordStudio } from "./video-recorder";')).toEqual(["RecordStudio"]);
    expect(takenBy('import { RecordStudio } from "@/components/tutor/record-studio";')).toEqual([]);
  });

  it("VideoRecorder's runtime imports no longer reach video-edit-studio.tsx or video-editor.tsx", () => {
    const reached = (start: ts.SourceFile) => {
      const { files } = loadedBy(RECORDER_FILE, start);
      return {
        editors: EDITORS.filter((file) => files.has(file)).map(shown),
        split: [TELEPROMPTER_FILE, SHARED_FILE, join(TUTOR, "take-panel.tsx")].filter((file) => files.has(file)).map(shown),
      };
    };
    // The walk does reach the recorder's own parts, so an empty editors list means something.
    const SPLIT = ["src/components/tutor/recorder-teleprompter.tsx", "src/components/tutor/recorder-shared.ts", "src/components/tutor/take-panel.tsx"];
    expect(reached(parsePage(RECORDER_FILE))).toEqual({ editors: [], split: SPLIT });
    // One of an editor's values brings it back; one of its types alone doesn't.
    expect(reached(mutated(RECORDER_FILE, [[BUTTON, `${BUTTON}import { VideoEditor } from "@/components/tutor/video-editor";\n`]])).editors)
      .toEqual(["src/components/tutor/video-editor.tsx"]);
    expect(reached(mutated(RECORDER_FILE, [[BUTTON, `${BUTTON}import type { EditorSource } from "@/components/tutor/video-editor";\n`]])).editors).toEqual([]);
  });
});

const LESSON = "intro-course-1733400000000";
const LIMITS = Object.freeze({ maxUploadBytes: 16 * 1024 ** 3, maxDurationSeconds: 1800 });
/** A heading with its time, a paragraph, a note to self and a second paragraph: every kind of block the teleprompter draws. */
const SCRIPT = "# Cold open 0:25\nToday we look at how a bakery prices its bread.\n> Share screen\nFlour, water and time.";
const noop = (): void => undefined;

/** The markup in pieces, each opening tag starting one, so a failure shows only the elements that changed. */
const piecesOf = (markup: string): readonly string[] => markup.split(/(?=<[a-zA-Z])/);

type StudioProps = Parameters<typeof RecordStudio>[0];
/** RecordStudio's launcher as the server renders it, its session id (random on every render) read as RID. */
const studioMarkup = (over: Partial<StudioProps>): string => renderToStaticMarkup(createElement(RecordStudio, {
  lessonTitle: "Pricing bread", courseSlug: "intro-course", jobId: null, onJobChange: noop, onReadyToLink: noop, onVideoPosted: noop, ...over,
})).replace(/[?]rid=[a-z0-9]+&amp;/g, "?rid=RID&amp;");
/** VideoRecorder's first screen as the server renders it, inside the tutor layout's provider or outside it. */
const recorderMarkup = (lectureVideoOn: boolean): string => {
  const recorder = createElement(VideoRecorder, { lessonTitle: "Pricing bread", sessionId: "", lessonId: LESSON, voiceFollowByDefault: false });
  return renderToStaticMarkup(lectureVideoOn ? createElement(LectureVideoProvider, { limits: LIMITS, children: recorder }) : recorder);
};

describe("the recorder's markup as rendered at 1dd9aa0 (characterization: green before the split and after it)", () => {
  it("RecordStudio's launcher, with lecture video off, and on with the lesson's id", () => {
    expect(piecesOf(studioMarkup({}))).toEqual(GOLDEN.studioOff);
    expect(piecesOf(studioMarkup({ lessonId: LESSON, savedYoutube: true, onOpen: noop }))).toEqual(GOLDEN.studioOn);
  });

  it("the compact teleprompter with a script", () => {
    const props: Parameters<typeof Teleprompter>[0] = {
      win: {} as Window, script: SCRIPT, phase: "ready", seconds: 0, compact: true, voiceFollowByDefault: false, onStart: noop, onTogglePause: noop, onStop: noop,
    };
    expect(piecesOf(renderToStaticMarkup(createElement(Teleprompter, props)))).toEqual(GOLDEN.teleprompter);
  });

  it("VideoRecorder's first screen, with lecture video on and off", () => {
    expect(piecesOf(recorderMarkup(true))).toEqual(GOLDEN.recorderOn);
    expect(piecesOf(recorderMarkup(false))).toEqual(GOLDEN.recorderOff);
  });
});

// clock and formatBytes had no test, and none of the renders above reaches them. They were private to video-recorder.tsx
// at 1dd9aa0, so no test could call them there: these are the values 1dd9aa0's own copies give, found once by evaluating
// them, and t1-identity-check.py shows the moved bodies byte for byte as they were.
describe("recorder-shared.ts's clock and formatBytes, moved unchanged (characterization)", () => {
  it("clock writes a length as m:ss, or h:mm:ss from an hour, rounded to the second and never below 0:00", () => {
    expect([0, 4.4, 65, 761, 3599.5, 3600, 3725, -3].map(clock)).toEqual(["0:00", "0:04", "1:05", "12:41", "1:00:00", "1:00:00", "1:02:05", "0:00"]);
  });

  it("formatBytes writes whole MB, at least 1, below a GiB, and GB to one decimal from a GiB", () => {
    expect([0, 1, 284 * 1024 ** 2, 1024 ** 3 - 1, 1024 ** 3, 16 * 1024 ** 3].map(formatBytes)).toEqual(["1 MB", "1 MB", "284 MB", "1024 MB", "1.0 GB", "16.0 GB"]);
  });
});

// The golden markup, rendered at 1dd9aa0 before the move by the same renders as above and split as piecesOf splits it.
// The two characters past ASCII are built from their code points, so this file stays plain ASCII.
const MINUS = String.fromCodePoint(0x2212);
const ELLIPSIS = String.fromCodePoint(0x2026);
const GOLDEN = {
  /** RecordStudio's launcher with lecture video off: the wizard hands it no lesson id. */
  studioOff: [
    '<div class="space-y-3">',
    '<div class="space-y-3 rounded-xl border border-border bg-white p-4">',
    '<p class="text-sm text-zinc-600">Record your lesson in a full-screen recorder that opens in a new tab: just you on camera, or your screen with you in a corner bubble. You can add a teleprompter script there too, or have AI draft one from this lesson&#x27;s title and description.</p>',
    '<a href="/app/tutor/record/?rid=RID&amp;title=Pricing%20bread" target="_blank" rel="opener" class="focus-ring inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-4 w-4">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>Open the recorder',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-external-link h-3.5 w-3.5 opacity-80">',
    '<path d="M15 3h6v6"></path>',
    '<path d="M10 14 21 3"></path>',
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path></svg></a>',
    '<ol class="list-decimal space-y-1 pl-5 text-sm text-zinc-600">',
    '<li>Record, then download the video from the recorder.</li>',
    '<li>Upload it to your YouTube channel (public or unlisted).</li>',
    '<li>Come back here and paste its YouTube link.</li></ol>',
    '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 border border-border text-zinc-800 hover:border-primary/60 hover:text-zinc-900 hover:bg-primary/10 h-8 px-3 text-xs" type="button">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-youtube h-4 w-4">',
    '<path d="M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17"></path>',
    '<path d="m10 15 5-3-5-3z"></path></svg>Paste the YouTube link</button></div></div>',
  ],
  /** RecordStudio's launcher with lecture video on, handed the lesson's id. */
  studioOn: [
    '<div class="space-y-3">',
    '<div class="space-y-3 rounded-xl border border-border bg-white p-4">',
    '<p class="text-sm text-zinc-600">Record your lesson in a full-screen recorder that opens in a new tab: just you on camera, or your screen with you in a corner bubble. You can add a teleprompter script there too, or have AI draft one from this lesson&#x27;s title and description.</p>',
    '<a href="/app/tutor/record/?rid=RID&amp;title=Pricing%20bread&amp;lesson=intro-course-1733400000000" target="_blank" rel="opener" class="focus-ring inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-4 w-4">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>Open the recorder',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-external-link h-3.5 w-3.5 opacity-80">',
    '<path d="M15 3h6v6"></path>',
    '<path d="M10 14 21 3"></path>',
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path></svg></a></div></div>',
  ],
  /** The compact teleprompter over the preview, ready to record, with a heading, a note and two paragraphs. */
  teleprompter: [
    '<div style="display:flex;flex-direction:column;height:100%;background:#000;color:#f5f5f5;font-family:system-ui, -apple-system, Segoe UI, sans-serif">',
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;background:#111214;border-bottom:1px solid #232427;font-size:12px">',
    '<button type="button" style="border:1px solid #4ade80;background:#4ade80;color:#052e16;border-radius:6px;padding:4px 14px;font-size:12px;font-weight:700;cursor:pointer;line-height:1.3;margin-left:0" aria-label="Start the script">Start</button>',
    `<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3;opacity:1" aria-label="Slower">${MINUS}</button>`,
    '<span style="color:#8b8f98;font-size:11px;min-width:46px;text-align:center;font-variant-numeric:tabular-nums;opacity:1">Speed 3</span>',
    '<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3;opacity:1" aria-label="Faster">+</button>',
    `<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3" aria-label="Smaller text">A${MINUS}</button>`,
    '<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3" aria-label="Larger text">A+</button>',
    '<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3">Restart</button>',
    '<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3" aria-pressed="false">Mirror</button>',
    '<button type="button" style="border:1px solid #303236;background:#1c1d20;color:#f5f5f5;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;line-height:1.3">Copy text</button></div>',
    '<div style="position:relative;flex:1;min-height:0;overflow-y:auto;scrollbar-width:none;container-type:size">',
    '<div style="max-width:760px;margin:0 auto;padding:0 24px;padding-top:30cqh;padding-bottom:100cqh">',
    '<p style="margin:18px 0 6px;font-size:11px;font-weight:700;color:#4ade80;opacity:1;filter:none;transition:opacity 0.45s ease, filter 0.45s ease">Cold open',
    '<span style="margin-left:10px;font-weight:500;color:#6b7280;font-variant-numeric:tabular-nums">0:25</span></p>',
    '<p style="margin:0 0 14px;font-size:22px;line-height:1.5;font-weight:500;letter-spacing:0.005em">',
    '<span data-word="0" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">Today </span>',
    '<span data-word="1" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">we </span>',
    '<span data-word="2" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">look </span>',
    '<span data-word="3" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">at </span>',
    '<span data-word="4" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">how </span>',
    '<span data-word="5" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">a </span>',
    '<span data-word="6" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">bakery </span>',
    '<span data-word="7" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">prices </span>',
    '<span data-word="8" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">its </span>',
    '<span data-word="9" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">bread. </span></p>',
    '<p style="margin:10px 0;padding-left:12px;border-left:2px solid #fbbf24;font-size:11px;font-style:italic;color:#fbbf24;opacity:1;filter:none;transition:opacity 0.45s ease, filter 0.45s ease">Share screen</p>',
    '<p style="margin:0 0 14px;font-size:22px;line-height:1.5;font-weight:500;letter-spacing:0.005em">',
    '<span data-word="10" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">Flour, </span>',
    '<span data-word="11" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.62;filter:blur(0.4px);color:#e5e7eb">water </span>',
    '<span data-word="12" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.3;filter:blur(2.6px);color:#d4d4d8">and </span>',
    '<span data-word="13" style="transition:opacity 0.45s ease, filter 0.45s ease, color 0.45s ease;cursor:pointer;opacity:0.3;filter:blur(2.6px);color:#d4d4d8">time. </span></p></div></div></div>',
  ],
  /** VideoRecorder's first screen with lecture video on, while its lesson is being found. */
  recorderOn: [
    '<div class="fixed inset-0 z-[100] flex flex-col bg-zinc-950 text-white">',
    '<div class="flex flex-1 items-center justify-center overflow-y-auto p-4">',
    '<div class="w-full max-w-xl space-y-4 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl">',
    '<div class="flex items-start justify-between gap-3">',
    '<div>',
    '<h1 class="text-lg font-semibold">Record your lesson</h1>',
    '<p class="text-sm text-zinc-600">For ',
    '<strong>Pricing bread</strong>. The recording stays in this tab until you use it for the lesson or download a copy.</p></div>',
    '<button type="button" aria-label="Close the recorder" class="focus-ring rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x h-4 w-4">',
    '<path d="M18 6 6 18"></path>',
    '<path d="m6 6 12 12"></path></svg></button></div>',
    '<p role="status" class="flex items-center gap-1.5 text-sm text-zinc-600">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-loader-circle h-4 w-4 animate-spin" aria-hidden="true">',
    `<path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg>Getting the lesson ready${ELLIPSIS}</p>`,
    '<div role="radiogroup" aria-label="What to record" class="grid gap-2 sm:grid-cols-2">',
    '<button type="button" role="radio" aria-checked="true" class="focus-ring flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 border-primary bg-primary/5">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-5 w-5 shrink-0 text-primary" aria-hidden="true">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>',
    '<span>',
    '<span class="block text-sm font-medium text-zinc-900">Camera</span>',
    '<span class="block text-xs text-zinc-500">You, talking to the camera</span></span></button>',
    '<button type="button" role="radio" aria-checked="false" class="focus-ring flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 border-border hover:bg-zinc-50">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-monitor-up h-5 w-5 shrink-0 text-zinc-500" aria-hidden="true">',
    '<path d="m9 10 3-3 3 3"></path>',
    '<path d="M12 13V7"></path>',
    '<rect width="20" height="14" x="2" y="3" rx="2"></rect>',
    '<path d="M12 17v4"></path>',
    '<path d="M8 21h8"></path></svg>',
    '<span>',
    '<span class="block text-sm font-medium text-zinc-900">Screen + camera</span>',
    '<span class="block text-xs text-zinc-500">Your screen, with you in a corner bubble</span></span></button></div>',
    '<div class="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3">',
    '<p class="flex items-center gap-1.5 text-sm font-semibold text-zinc-900">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sparkles h-4 w-4 text-primary">',
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>',
    '<path d="M20 3v4"></path>',
    '<path d="M22 5h-4"></path>',
    '<path d="M4 17v2"></path>',
    '<path d="M5 18H3"></path></svg>Write the script with AI</p>',
    '<p class="text-xs text-zinc-600">Drafted from the lesson title only, so it will be general. Add a description in step 1 of the lesson, or a note below, for a better script.</p>',
    '<div class="flex flex-wrap items-center gap-2">',
    '<input maxLength="500" title="" aria-label="Anything to include in the script" placeholder="Anything to include? e.g. start with the bakery example" class="focus-ring h-9 min-w-0 flex-1 rounded-lg border border-border bg-white px-3 text-sm font-normal text-zinc-800" value=""/>',
    '<select aria-label="Script length" class="focus-ring h-9 rounded-lg border border-border bg-white px-2 text-sm">',
    '<option value="1">About 1 min</option>',
    '<option value="2">About 2 min</option>',
    '<option value="3" selected="">About 3 min</option>',
    '<option value="5">About 5 min</option>',
    '<option value="8">About 8 min</option>',
    '<option value="10">About 10 min</option></select>',
    '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 bg-primary text-white shadow-glow-sm hover:bg-secondary active:scale-[0.98] h-8 px-3 text-xs" type="button">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sparkles h-3.5 w-3.5">',
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>',
    '<path d="M20 3v4"></path>',
    '<path d="M22 5h-4"></path>',
    '<path d="M4 17v2"></path>',
    '<path d="M5 18H3"></path></svg>Write script</button></div></div>',
    '<label class="block text-sm font-medium text-zinc-800">Teleprompter script ',
    '<span class="font-normal text-zinc-500">(optional)</span>',
    '<textarea maxLength="20000" rows="5" placeholder="Paste or type what you want to say. It scrolls near the top of the screen, close to your camera, while you record." class="focus-ring mt-1 block w-full rounded-xl border border-border bg-white px-3 py-2 text-sm font-normal text-zinc-800"></textarea>',
    '<span class="mt-1 block text-xs font-normal text-zinc-500">Optional marks: start a line with ',
    '<code class="rounded bg-zinc-100 px-1">#</code> for a section heading (e.g. ',
    '<code class="rounded bg-zinc-100 px-1"># Cold open 0:25</code>) and with ',
    '<code class="rounded bg-zinc-100 px-1">&gt;</code> for a note to yourself, like ',
    '<code class="rounded bg-zinc-100 px-1">&gt; Share screen</code>.</span></label>',
    '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 bg-primary text-white shadow-glow-sm hover:bg-secondary active:scale-[0.98] h-10 px-4 text-sm" type="button">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-4 w-4">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>Turn on camera</button>',
    '<p class="text-xs text-zinc-500">Your browser will ask for permission to use your camera and microphone.</p></div></div></div>',
  ],
  /** VideoRecorder's first screen with lecture video off. */
  recorderOff: [
    '<div class="fixed inset-0 z-[100] flex flex-col bg-zinc-950 text-white">',
    '<div class="flex flex-1 items-center justify-center overflow-y-auto p-4">',
    '<div class="w-full max-w-xl space-y-4 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl">',
    '<div class="flex items-start justify-between gap-3">',
    '<div>',
    '<h1 class="text-lg font-semibold">Record your lesson</h1>',
    '<p class="text-sm text-zinc-600">For ',
    '<strong>Pricing bread</strong>. The recording stays on your computer until you download it.</p></div>',
    '<button type="button" aria-label="Close the recorder" class="focus-ring rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x h-4 w-4">',
    '<path d="M18 6 6 18"></path>',
    '<path d="m6 6 12 12"></path></svg></button></div>',
    '<div role="radiogroup" aria-label="What to record" class="grid gap-2 sm:grid-cols-2">',
    '<button type="button" role="radio" aria-checked="true" class="focus-ring flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 border-primary bg-primary/5">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-5 w-5 shrink-0 text-primary" aria-hidden="true">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>',
    '<span>',
    '<span class="block text-sm font-medium text-zinc-900">Camera</span>',
    '<span class="block text-xs text-zinc-500">You, talking to the camera</span></span></button>',
    '<button type="button" role="radio" aria-checked="false" class="focus-ring flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 border-border hover:bg-zinc-50">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-monitor-up h-5 w-5 shrink-0 text-zinc-500" aria-hidden="true">',
    '<path d="m9 10 3-3 3 3"></path>',
    '<path d="M12 13V7"></path>',
    '<rect width="20" height="14" x="2" y="3" rx="2"></rect>',
    '<path d="M12 17v4"></path>',
    '<path d="M8 21h8"></path></svg>',
    '<span>',
    '<span class="block text-sm font-medium text-zinc-900">Screen + camera</span>',
    '<span class="block text-xs text-zinc-500">Your screen, with you in a corner bubble</span></span></button></div>',
    '<div class="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3">',
    '<p class="flex items-center gap-1.5 text-sm font-semibold text-zinc-900">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sparkles h-4 w-4 text-primary">',
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>',
    '<path d="M20 3v4"></path>',
    '<path d="M22 5h-4"></path>',
    '<path d="M4 17v2"></path>',
    '<path d="M5 18H3"></path></svg>Write the script with AI</p>',
    '<p class="text-xs text-zinc-600">Drafted from the lesson title only, so it will be general. Add a description in step 1 of the lesson, or a note below, for a better script.</p>',
    '<div class="flex flex-wrap items-center gap-2">',
    '<input maxLength="500" title="" aria-label="Anything to include in the script" placeholder="Anything to include? e.g. start with the bakery example" class="focus-ring h-9 min-w-0 flex-1 rounded-lg border border-border bg-white px-3 text-sm font-normal text-zinc-800" value=""/>',
    '<select aria-label="Script length" class="focus-ring h-9 rounded-lg border border-border bg-white px-2 text-sm">',
    '<option value="1">About 1 min</option>',
    '<option value="2">About 2 min</option>',
    '<option value="3" selected="">About 3 min</option>',
    '<option value="5">About 5 min</option>',
    '<option value="8">About 8 min</option>',
    '<option value="10">About 10 min</option></select>',
    '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 bg-primary text-white shadow-glow-sm hover:bg-secondary active:scale-[0.98] h-8 px-3 text-xs" type="button">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sparkles h-3.5 w-3.5">',
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>',
    '<path d="M20 3v4"></path>',
    '<path d="M22 5h-4"></path>',
    '<path d="M4 17v2"></path>',
    '<path d="M5 18H3"></path></svg>Write script</button></div></div>',
    '<label class="block text-sm font-medium text-zinc-800">Teleprompter script ',
    '<span class="font-normal text-zinc-500">(optional)</span>',
    '<textarea maxLength="20000" rows="5" placeholder="Paste or type what you want to say. It scrolls near the top of the screen, close to your camera, while you record." class="focus-ring mt-1 block w-full rounded-xl border border-border bg-white px-3 py-2 text-sm font-normal text-zinc-800"></textarea>',
    '<span class="mt-1 block text-xs font-normal text-zinc-500">Optional marks: start a line with ',
    '<code class="rounded bg-zinc-100 px-1">#</code> for a section heading (e.g. ',
    '<code class="rounded bg-zinc-100 px-1"># Cold open 0:25</code>) and with ',
    '<code class="rounded bg-zinc-100 px-1">&gt;</code> for a note to yourself, like ',
    '<code class="rounded bg-zinc-100 px-1">&gt; Share screen</code>.</span></label>',
    '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 bg-primary text-white shadow-glow-sm hover:bg-secondary active:scale-[0.98] h-10 px-4 text-sm" type="button">',
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera h-4 w-4">',
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"></path>',
    '<circle cx="12" cy="13" r="3"></circle></svg>Turn on camera</button>',
    '<p class="text-xs text-zinc-500">Your browser will ask for permission to use your camera and microphone.</p></div></div></div>',
  ],
};
