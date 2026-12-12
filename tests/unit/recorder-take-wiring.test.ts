// The recorder's wiring for a take with lecture video on (plan task 3.3a, decisions 4 to 7, 12 and 14). Lecture video
// is the tutor layout's reading (S3), and the take uploads through the recorder tab's own uploads provider (S1). Node
// has no camera, MediaRecorder or DOM, so VideoRecorder can't reach Stop here: its first screen is rendered as a
// server renders it, and its effects, handlers and onstop are read from the source with typescript, each rule shown
// to fail on mutated(): the file with one change. 3.3c wires R4's Retry and R2's Cancel upload to the provider, the
// questions on Record again and Back to the lesson, the server's caps into the press, the kept sign that the server
// holds the take, and the ended card's Try again, which now decides as Use this take does. The rules themselves are
// take-frame.test.ts's, start-take.test.ts's and take-panel.test.ts's; the browser check runs the lines.
import { join } from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import {
  ancestorsOf, attributesNamed, functionNamed, functionsNamed, guardOf, importedNames, isFunctionValue, mutated, nodesOf, ownerOf, parsePage, statementsOf,
  tagged, usesOf, written, writtenValue,
} from "./fixtures/page-ast";
import { LectureVideoProvider } from "@/components/tutor/lecture-video-context";
import { VideoRecorder } from "@/components/tutor/video-recorder";
import { TAKE_FRAME } from "@/lib/uploads/take-words";

// The recorder's first screen uses none of these, and loading them would put about 1,100 untested lines into the coverage report.
jest.mock("@/components/tutor/video-edit-studio", () => ({ VideoEditStudio: () => null }));
jest.mock("@/components/tutor/video-editor", () => ({ VideoEditor: () => null }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
// The recorder imports the uploads provider, whose module imports the app's store. No test here renders the
// provider, so the store's untested lines stay out of the report too.
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const RECORDER = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
const LIMITS = Object.freeze({ maxUploadBytes: 16 * 1024 ** 3, maxDurationSeconds: 1800 });
const LESSON = "intro-course-1733400000000";
const TODAY_SENTENCE = "The recording stays on your computer until you download it.";
const TODAY_LONG = "This is a long recording: stop and download it soon, it is kept in your browser's memory until you do.";

type Source = ts.SourceFile;
const recorderOf = (source: Source) => functionNamed(source, source, "VideoRecorder");
/** VideoRecorder's own statements that start with this text. */
const startingWith = (source: Source, start: string): readonly string[] => statementsOf(recorderOf(source), source).filter((statement) => statement.startsWith(start));
/** VideoRecorder's effects whose text holds this. */
const effectsWith = (source: Source, part: string): readonly string[] => startingWith(source, "useEffect(").filter((statement) => statement.includes(part));
/** The statements of a function declared once in VideoRecorder, or [] for none. */
const bodyOf = (source: Source, name: string): readonly string[] => functionsNamed(recorderOf(source), source, name).flatMap((fn) => statementsOf(fn, source));

/** The first screen as the server renders it, inside the tutor layout's provider or outside it. */
function firstScreen(lessonId: string, lectureVideoOn: boolean): string {
  const recorder = createElement(VideoRecorder, { lessonTitle: "Pricing bread", sessionId: "", lessonId, voiceFollowByDefault: false });
  return renderToStaticMarkup(lectureVideoOn ? createElement(LectureVideoProvider, { limits: LIMITS, children: recorder }) : recorder);
}
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The screen's role=status lines, as text. */
const statusLines = (markup: string): readonly string[] => [...markup.matchAll(/<p[^>]*role="status"[^>]*>(.*?)<\/p>/g)].map((match) => textOf(match[1]));

const HOOKS = ["const lectureVideo = useLectureVideo();", "const uploads = useUploads();", "const watchLesson = uploads?.watchLesson ?? null;"];
const WATCHING = "const watching = watchingLesson({ lectureVideoOn: lectureVideo !== null, lessonId, afterStop: stoppedAt !== null, found: find.kind === \"found\" });";
const WATCH = "useEffect(() => { if (!watching || watchLesson === null) return undefined; setWatchedAt((current) => current ?? Date.now()); "
  + "return watchLesson(lessonId); }, [watching, watchLesson, lessonId]);";
const FIND = [
  "const now = Date.now();",
  "const lessonEntry = uploads === null ? null : lessonEntryOf(uploads.state, lessonId);",
  "const find = lessonFind(lessonId, lessonEntry, watchedAt, now);",
];

/** Each read of lecture video and the uploads, as VideoRecorder's statement before its return that holds it; the lesson's find and watch. */
function readsOf(source: Source) {
  const recorder = recorderOf(source);
  const body = recorder.body as ts.Block;
  const firstReturn = body.statements.findIndex(ts.isReturnStatement);
  return {
    calls: nodesOf(recorder).filter(ts.isCallExpression)
      .filter((call) => ["useLectureVideo", "useUploads"].includes(call.expression.getText(source)))
      .map((call) => {
        const top = ancestorsOf(call).find((parent) => parent.parent === body);
        const at = top === undefined ? -1 : body.statements.indexOf(top as ts.Statement);
        return at >= 0 && at < firstReturn ? written(top as ts.Node, source) : `not on every render: ${written(call, source)}`;
      }),
    watchLesson: startingWith(source, "const watchLesson = "),
    find: statementsOf(recorder, source).filter((statement) => /^const (now|lessonEntry|find) = /.test(statement)),
    watching: startingWith(source, "const watching = "),
    watch: effectsWith(source, "watchLesson("),
    imported: [...importedNames(source, "@/components/tutor/lecture-video-context"), ...importedNames(source, "@/components/layout/uploads-provider")],
  };
}
const READS = { calls: HOOKS.slice(0, 2), watchLesson: [HOOKS[2]], find: FIND, watching: [WATCHING], watch: [WATCH], imported: ["useLectureVideo", "browserLeaveTarget", "useUploads"] };

/** The condition each channel post sits under, or "unguarded". */
const channelGuards = (source: Source): readonly string[] => nodesOf(recorderOf(source)).filter(ts.isCallExpression)
  .filter((call) => written(call.expression, source) === "channel.postMessage")
  .map((call) => {
    const branch = ancestorsOf(call).find(ts.isIfStatement);
    return branch === undefined ? "unguarded" : written(branch.expression, source);
  });
const CHANNEL = "lectureVideo === null && sessionId && typeof BroadcastChannel !== \"undefined\"";

/** One property of the object VideoRecorder hands takeFrame, as written. */
const takeFrameField = (source: Source, name: string): readonly string[] => nodesOf(recorderOf(source)).filter(ts.isCallExpression)
  .filter((call) => call.expression.getText(source) === "takeFrame")
  .flatMap((call) => call.arguments.filter(ts.isObjectLiteralExpression))
  .flatMap((object) => object.properties.filter((property) => property.name?.getText(source) === name).map((property) => written(property, source)));

/** The time of Stop before any Stop, onstop's lines that keep the take and that time, where Use this take's freshness comes from, and Record again's clearing of it. */
function stopOf(source: Source) {
  const onstop = nodesOf(recorderOf(source)).filter(ts.isBinaryExpression)
    .filter((node) => node.operatorToken.kind === ts.SyntaxKind.EqualsToken && written(node.left, source) === "recorder.onstop")
    .map((node) => node.right).filter(isFunctionValue);
  return {
    initial: startingWith(source, "const [stoppedAt, "),
    stop: onstop.flatMap((fn) => statementsOf(fn, source)).filter((statement) => /^set(Recording|StoppedAt)\(/.test(statement)),
    fresh: takeFrameField(source, "fresh"),
    cleared: bodyOf(source, "recordAgain").filter((statement) => statement.startsWith("setStoppedAt(")),
  };
}
const STOPPED_AT = "const [stoppedAt, setStoppedAt] = useState<number | null>(null);";
const STOP = {
  initial: [STOPPED_AT],
  stop: ["setRecording({ file, url: URL.createObjectURL(blob), seconds: secondsRef.current });", "setStoppedAt(Date.now());"],
  fresh: ["fresh: freshSince(lessonEntry, stoppedAt)"],
  cleared: ["setStoppedAt(null);"],
};

const AT_RISK = "const atRisk = takeAtRisk({ lectureVideoOn: lectureVideo !== null, stopped: stoppedAt !== null, hasTake: recording !== null, upload: takeEntry, "
  + "lesson: lessonEntry, held: takeState.held });";
const WARN = "useEffect(() => { if (!atRisk) return undefined; const stop = warnWhile(browserLeaveTarget()); stopWarningRef.current = stop; return stop; }, [atRisk]);";
const warningOf = (source: Source) => ({
  atRisk: startingWith(source, "const atRisk = "),
  entry: startingWith(source, "const takeEntry = "),
  effect: effectsWith(source, "warnWhile("),
  ref: startingWith(source, "const stopWarningRef = "),
});
const WARNING = {
  atRisk: [AT_RISK],
  entry: ["const takeEntry = uploads === null ? null : takeUpload(uploads.state, takeState.assetId);"],
  effect: [WARN],
  ref: ["const stopWarningRef = useRef<(() => void) | null>(null);"],
};

const PANEL_PROPS = [
  "frame=takeFrame({ card: takeState.card, upload: takeEntry, find, starting, fresh: freshSince(lessonEntry, stoppedAt), linkTitle: lessonTitle, "
    + "lesson: lessonEntry, held: takeState.held })",
  "take={ url: recording.url, fileName: recording.file.name, line: clock(recording.seconds) + DOT + formatBytes(recording.file.size) }",
  "now=now",
  "refusal=takeState.refusal",
  "onUse=putTake",
  "onUseInstead=(otherAssetId) => void sendTake(otherAssetId, null)",
  "onKeepOther=() => setTakeState(NO_TAKE)",
  "onTryAgain=tryAgain",
  "onBack=backToLesson",
  "onRecordAgain=recordAgain",
  "onClose=closeTab",
  "onRetry=retryTake",
  "onCancelUpload=cancelTake",
  "discarding=discarding",
  "cancelRefusal=takeState.cancelRefusal",
  // Added on purpose for the TK design's T12: TakePanel draws R1's trim area from the take's trim, and R2's and R3's
  // lines from it, the same handle the press reads.
  "trim=takeTrim",
];
const SEND_TAKE = [
  "if (uploads === null || recording === null || lectureVideo === null || starting) return;",
  "setTakeState(takePressed);",
  "setStarting(true);",
  // Changed on purpose for the TK design's T11: the press reads the take's trim from useTakeTrim's ref at the press, so
  // startTake puts it on the start, and an untouched trim (null) leaves the start as it was.
  "const outcome = await startTake(recording, { lessonId, limits: lectureVideo, askReplace: ask, replaces, isOpen: () => mountedRef.current, start: uploads.start, "
    + "trim: takeTrim?.wire() ?? null });",
  "if (outcome.kind === \"closed\") return;",
  "setStarting(false);",
  "setTakeState((current) => takeAfter(current, outcome));",
];
/** The take's trim in VideoRecorder (the TK design's T11): useTakeTrim's call as written, if a statement before the first return holds it, its import, and every setRecording. */
function trimOf(source: Source) {
  const recorder = recorderOf(source);
  const body = recorder.body as ts.Block;
  const firstReturn = body.statements.findIndex(ts.isReturnStatement);
  const callsOf = (name: string): readonly ts.CallExpression[] => nodesOf(recorder).filter(ts.isCallExpression).filter((call) => call.expression.getText(source) === name);
  return {
    hook: callsOf("useTakeTrim").map((call) => {
      const top = ancestorsOf(call).find((parent) => parent.parent === body);
      const at = top === undefined ? -1 : body.statements.indexOf(top as ts.Statement);
      return at >= 0 && at < firstReturn ? written(top as ts.Node, source) : `not on every render: ${written(call, source)}`;
    }),
    imported: importedNames(source, "@/components/tutor/take-trim-state"),
    recordings: callsOf("setRecording").map((call) => written(call, source)),
  };
}
// Changed on purpose by TK's fix (the spec review of 11 Dec): the hook takes both of the server's caps, as the press
// checks the take against them, so a take the press refuses over either cap opens no trim (D7); it took the length cap alone.
const TRIM_HOOK = "const takeTrim = useTakeTrim(recording, lectureVideo);";
const TRIM = {
  hook: [TRIM_HOOK],
  imported: ["useTakeTrim"],
  // Stop's new take, and Record again's none: nothing else ever changes the recording state (D8).
  recordings: ["setRecording({ file, url: URL.createObjectURL(blob), seconds: secondsRef.current })", "setRecording(null)"],
};
const TODAY_QUESTION = "askConfirm(\"Discard this recording and start again? Download it first if you want to keep it.\", { confirmLabel: \"Discard\", danger: true })";
const RECORD_AGAIN = [
  "if (starting) return;",
  "const discard = atRisk ? askConfirm(RECORD_AGAIN_QUESTION.message, { title: RECORD_AGAIN_QUESTION.title, confirmLabel: RECORD_AGAIN_QUESTION.confirm, "
    + `danger: true }) : ${TODAY_QUESTION};`,
  "if (!(await discard)) return;",
  "setRecording(null);",
  "setError(null);",
  "setTakeState(NO_TAKE);",
  "setStoppedAt(null);",
  "setPhase(\"idle\");",
];
/** The review branch: the take's state before any press, where TakePanel and today's panel show, TakePanel's props, and Use this take's press. */
function reviewOf(source: Source) {
  const recorder = recorderOf(source);
  return {
    state: [...startingWith(source, "const [takeState, "), ...startingWith(source, "const [starting, ")],
    panel: tagged(recorder, source, "TakePanel").map((panel) => ({
      guard: guardOf(panel, recorder, source),
      props: panel.attributes.properties.filter(ts.isJsxAttribute).map((attribute) => `${attribute.name.getText(source)}=${writtenValue(attribute, source)}`),
    })),
    // Today's panel, found by its Download recording link.
    today: tagged(recorder, source, "a").filter((anchor) => attributesNamed(anchor, "download", source).some((value) => writtenValue(value, source) === "recording.file.name"))
      .map((anchor) => guardOf(anchor, recorder, source)),
    send: bodyOf(source, "sendTake"),
    press: [...startingWith(source, "const askToReplace = "), ...startingWith(source, "const lessonStatus = "), ...startingWith(source, "const putTake = ")],
    again: bodyOf(source, "recordAgain"),
    open: startingWith(source, "useEffect(() => { mountedRef.current = true;"),
    brief: nodesOf(recorder).filter(ts.isExpressionStatement).map((statement) => written(statement, source)).filter((statement) => statement.startsWith("setBriefYoutube(")),
  };
}
const STARTING = "const [starting, setStarting] = useState(false);";
const REVIEW = {
  state: ["const [takeState, setTakeState] = useState<TakeState>(NO_TAKE);", STARTING],
  panel: [{ guard: "phase === \"review\" && recording && lectureVideo !== null", props: PANEL_PROPS }],
  today: ["phase === \"review\" && recording && lectureVideo === null"],
  send: SEND_TAKE,
  press: [
    "const askToReplace = () => askConfirm(REPLACE_QUESTION.message, { title: REPLACE_QUESTION.title, confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel });",
    "const lessonStatus = find.kind === \"found\" ? find.status : null;",
    "const putTake = () => void sendTake(takeReplaces(lessonStatus), takeAsksFirst(briefYoutube, lessonStatus) ? askToReplace : null);",
  ],
  again: RECORD_AGAIN,
  open: ["useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);"],
  brief: ["setBriefYoutube(found?.savedYoutube === true);"],
};

describe("the recorder's take, wired", () => {
  it("the first screen says the lesson is being found, or that a take can't be added, with the approved sentence, with lecture video on only", () => {
    // The title is in bold, as today: <strong>Pricing bread</strong>.
    const sentence = `For <strong>Pricing bread</strong>. ${TAKE_FRAME.firstScreen}`;
    // A lesson in the link: being found (recorder.html:373), with a spinner, until a read answers.
    const finding = firstScreen(LESSON, true);
    expect(finding).toContain(sentence);
    expect(statusLines(finding)).toEqual([TAKE_FRAME.findingLesson]);
    expect(finding).toMatch(/<p role="status"[^>]*><svg[^>]*animate-spin/);
    // None: the amber note at once (:430), and recording still works.
    const missing = firstScreen("", true);
    expect(missing).toContain(sentence);
    expect(statusLines(missing)).toEqual([TAKE_FRAME.noLesson]);
    expect([finding, missing].map((markup) => markup.includes(TODAY_SENTENCE))).toEqual([false, false]);
    expect(missing).toContain("Turn on camera");
    // With lecture video off, today's sentence (:664) and neither line, whatever the link names.
    for (const lessonId of [LESSON, ""]) {
      const off = firstScreen(lessonId, false);
      expect([off.includes(`For <strong>Pricing bread</strong>. ${TODAY_SENTENCE}`), off.includes(TAKE_FRAME.firstScreen), statusLines(off)]).toEqual([true, false, []]);
    }
  });

  it("the long-recording warning follows lecture video", () => {
    const spansOf = (source: Source) => tagged(recorderOf(source), source, "span")
      .filter((span) => attributesNamed(span, "className", source).some((value) => writtenValue(value, source) === "\"text-amber-300\""))
      .map((span) => ({ guard: guardOf(span, recorderOf(source), source), written: written(span.parent, source) }));
    const SPAN = { guard: "seconds >= LONG_RECORDING_SECONDS", written: `<span className="text-amber-300"> {lectureVideo === null ? "${TODAY_LONG}" : TAKE_FRAME.longRecording}</span>` };
    expect(spansOf(parsePage(RECORDER))).toEqual([SPAN]);
    // Fixed either way, it would ask a tutor with lecture video on to download the take, or one with it off to use it for the lesson.
    const FOLLOW = `{lectureVideo === null ? "${TODAY_LONG}" : TAKE_FRAME.longRecording}`;
    expect(spansOf(mutated(RECORDER, [[FOLLOW, "{TAKE_FRAME.longRecording}"]]))).toEqual([{ ...SPAN, written: "<span className=\"text-amber-300\"> {TAKE_FRAME.longRecording}</span>" }]);
    expect(spansOf(mutated(RECORDER, [[FOLLOW, `{"${TODAY_LONG}"}`]]))).toEqual([{ ...SPAN, written: `<span className="text-amber-300"> {"${TODAY_LONG}"}</span>` }]);
  });

  it("VideoRecorder reads lecture video and the uploads before any return, and watches its lesson through watchingLesson", () => {
    expect(readsOf(parsePage(RECORDER))).toEqual(READS);
    // Under a condition, the hooks' order would change between renders.
    expect(readsOf(mutated(RECORDER, [[HOOKS[1], "const uploads = lectureVideo === null ? null : useUploads();"]])).calls)
      .toEqual([HOOKS[0], "const uploads = lectureVideo === null ? null : useUploads();"]);
    // Taken from the uploads object, which is new on every progress event, the watch would end and start again with each one.
    const fromObject = mutated(RECORDER, [
      ["if (!watching || watchLesson === null) return undefined;", "if (!watching || uploads === null) return undefined;"],
      ["    return watchLesson(lessonId);\n  }, [watching, watchLesson, lessonId]);", "    return uploads.watchLesson(lessonId);\n  }, [watching, uploads, lessonId]);"],
    ]);
    expect(readsOf(fromObject).watch).toEqual([WATCH.replace("watchLesson === null", "uploads === null").replace("return watchLesson(lessonId); }, [watching, watchLesson,", "return uploads.watchLesson(lessonId); }, [watching, uploads,")]);
    // Watched whenever lecture video is on, a found lesson would be read every 5 seconds through an hour's recording (720 reads);
    // without the unwatch, it would never stop.
    expect(readsOf(mutated(RECORDER, [[WATCHING, "const watching = lectureVideo !== null && lessonId !== \"\";"]])).watching)
      .toEqual(["const watching = lectureVideo !== null && lessonId !== \"\";"]);
    expect(readsOf(mutated(RECORDER, [["    return watchLesson(lessonId);\n", "    watchLesson(lessonId);\n    return undefined;\n"]])).watch)
      .toEqual([WATCH.replace("return watchLesson(lessonId);", "watchLesson(lessonId); return undefined;")]);
    // The window runs from the first watch only; set again at Stop, a lesson that can't be found would look for 10 more seconds.
    expect(readsOf(mutated(RECORDER, [["setWatchedAt((current) => current ?? Date.now());", "setWatchedAt(Date.now());"]])).watch)
      .toEqual([WATCH.replace("setWatchedAt((current) => current ?? Date.now());", "setWatchedAt(Date.now());")]);
  });

  it("with lecture video on, the take never crosses the channel", () => {
    expect(channelGuards(parsePage(RECORDER))).toEqual([CHANNEL]);
    // Posted whatever lecture video says, the lesson tab would get the take as a File, and its Recording received box would come back.
    expect(channelGuards(mutated(RECORDER, [["lectureVideo === null && sessionId && ", "sessionId && "]]))).toEqual(["sessionId && typeof BroadcastChannel !== \"undefined\""]);
  });

  it("onstop keeps the time of Stop, and Use this take reads only a read sent since", () => {
    expect(stopOf(parsePage(RECORDER))).toEqual(STOP);
    // Started at 0, the recorder would read as after Stop from its first render, so a found lesson would be read every 5 seconds
    // while the first take records (720 reads an hour).
    const fromZero = STOPPED_AT.replace("(null);", "(0);");
    expect(stopOf(mutated(RECORDER, [[STOPPED_AT, fromZero]])).initial).toEqual([fromZero]);
    // Never set, the press would wait for good; taken as fresh, it would decide from a read from before the take (S12).
    expect(stopOf(mutated(RECORDER, [["      setStoppedAt(Date.now());\n", ""]])).stop).toEqual(STOP.stop.slice(0, 1));
    expect(stopOf(mutated(RECORDER, [["fresh: freshSince(lessonEntry, stoppedAt)", "fresh: true"]])).fresh).toEqual(["fresh: true"]);
    // Kept past Record again, the next take would read a read from before it as fresh, and the lesson would be watched while it records.
    expect(stopOf(mutated(RECORDER, [["    setStoppedAt(null);\n", ""]])).cleared).toEqual([]);
  });

  it("while the take is at risk, the browser warns through warnWhile", () => {
    expect(warningOf(parsePage(RECORDER))).toEqual(WARNING);
    // Keyed on the phase, or on always, the warning would stay up after the take is uploaded, or never come back after Record again.
    expect(warningOf(mutated(RECORDER, [["  }, [atRisk]);", "  }, [phase]);"]])).effect).toEqual([WARN.replace("[atRisk]", "[phase]")]);
    expect(warningOf(mutated(RECORDER, [["    if (!atRisk) return undefined;\n", ""]])).effect).toEqual([WARN.replace("if (!atRisk) return undefined; ", "")]);
    // Without its stop returned, the warning would outlive the take.
    expect(warningOf(mutated(RECORDER, [["    return stop;\n  }, [atRisk]);", "    return undefined;\n  }, [atRisk]);"]])).effect)
      .toEqual([WARN.replace("return stop; }", "return undefined; }")]);
    // Without the read and the kept sign that the server holds the take (3.3c), the warning would stay up on R3 after a stop.
    expect(warningOf(mutated(RECORDER, [["upload: takeEntry, lesson: lessonEntry, held: takeState.held });", "upload: takeEntry });"]])).atRisk)
      .toEqual([AT_RISK.replace("upload: takeEntry, lesson: lessonEntry, held: takeState.held });", "upload: takeEntry });")]);
  });

  it("after Stop, TakePanel with lecture video on, today's panel with it off, and Use this take goes through startTake", () => {
    expect(reviewOf(parsePage(RECORDER))).toEqual(REVIEW);
    // Started as pressed, Use this take would spin for good, and the cards' buttons and Record again would do nothing.
    const pressed = STARTING.replace("(false);", "(true);");
    expect(reviewOf(mutated(RECORDER, [[STARTING, pressed]])).state).toEqual([REVIEW.state[0], pressed]);
    // Shown with lecture video off, today's panel and its steps would never show; today's panel with it on would offer YouTube.
    expect(reviewOf(mutated(RECORDER, [["recording && lectureVideo !== null && (", "recording && ("]])).panel[0].guard).toBe("phase === \"review\" && recording");
    expect(reviewOf(mutated(RECORDER, [["recording && lectureVideo === null && (", "recording && ("]])).today).toEqual(["phase === \"review\" && recording"]);
    // A press that left the old card would keep drawing it over the new upload; one that never waits could send twice.
    expect(reviewOf(mutated(RECORDER, [["    setTakeState(takePressed);\n    setStarting(true);\n", "    setStarting(true);\n"]])).send)
      .toEqual(SEND_TAKE.filter((line) => line !== "setTakeState(takePressed);"));
    const GUARD = SEND_TAKE[0];
    expect(reviewOf(mutated(RECORDER, [[GUARD, "if (uploads === null || recording === null || lectureVideo === null) return;"]])).send[0])
      .toBe("if (uploads === null || recording === null || lectureVideo === null) return;");
    // A closed recorder must be told nothing, so isOpen reads the mounted ref.
    expect(reviewOf(mutated(RECORDER, [["isOpen: () => mountedRef.current,", "isOpen: () => true,"]])).send[3]).toBe(SEND_TAKE[3].replace("() => mountedRef.current", "() => true"));
    // The caps are lecture video's own, as the tutor layout read them (3.3c): with none, a take over a cap would start.
    expect(reviewOf(mutated(RECORDER, [["{ lessonId, limits: lectureVideo, askReplace", "{ lessonId, askReplace"]])).send[3]).toBe(SEND_TAKE[3].replace("limits: lectureVideo, ", ""));
    // U6 m asked for every take, or never; replaces null, or taken from a read before Stop: each would replace a video silently or block on the take's own.
    const PUT = REVIEW.press[2];
    const PUT_ASKS = "(takeReplaces(lessonStatus), takeAsksFirst(briefYoutube, lessonStatus) ? askToReplace : null);";
    expect(reviewOf(mutated(RECORDER, [[PUT_ASKS, PUT_ASKS.replace("? askToReplace : null", "? askToReplace : askToReplace")]])).press[2])
      .toBe(PUT.replace("? askToReplace : null", "? askToReplace : askToReplace"));
    expect(reviewOf(mutated(RECORDER, [["void sendTake(takeReplaces(lessonStatus),", "void sendTake(null,"]])).press[2]).toBe(PUT.replace("takeReplaces(lessonStatus)", "null"));
    expect(reviewOf(mutated(RECORDER, [["const lessonStatus = find.kind === \"found\" ? find.status : null;", "const lessonStatus = lessonEntry?.status ?? null;"]])).press[1])
      .toBe("const lessonStatus = lessonEntry?.status ?? null;");
    // The ended card's Try again decides as Use this take does (3.3c, below); sending the ended upload with no U6 m, as
    // 3.3a did, would replace a video that went live meanwhile without asking.
    expect(reviewOf(mutated(RECORDER, [["onTryAgain={tryAgain}", "onTryAgain={(assetId) => void sendTake(assetId, null)}"]])).panel[0].props[7])
      .toBe("onTryAgain=(assetId) => void sendTake(assetId, null)");
    // Record again clears the take's upload, card and red line, so the next take starts from R1.
    expect(reviewOf(mutated(RECORDER, [["    setTakeState(NO_TAKE);\n", ""]])).again).toEqual(RECORD_AGAIN.filter((line) => line !== "setTakeState(NO_TAKE);"));
    // Without the brief's flag, a lesson whose only video is on YouTube would lose it to a take without U6 m.
    expect(reviewOf(mutated(RECORDER, [["    setBriefYoutube(found?.savedYoutube === true);\n", ""]])).brief).toEqual([]);
  });

  it("keeps the take's trim beside the take through useTakeTrim on every render, never in the recording state; the press reads it (T11), TakePanel draws it (T12)", () => {
    expect(trimOf(parsePage(RECORDER))).toEqual(TRIM);
    // Under a condition, the hooks' order would change between renders; keyed by anything but the take, a new take would
    // keep the last one's trim; with caps of its own, the trim would open on a take the press, which reads the server's
    // caps, refuses. (TK's fix: the hook is handed the caps themselves, so the guarded and own-cap mutants say lectureVideo.)
    const guarded = "const takeTrim = lectureVideo === null ? null : useTakeTrim(recording, lectureVideo);";
    expect(trimOf(mutated(RECORDER, [[TRIM_HOOK, guarded]])).hook).toEqual([guarded]);
    expect(trimOf(mutated(RECORDER, [["useTakeTrim(recording, ", "useTakeTrim(null, "]])).hook).toEqual([TRIM_HOOK.replace("(recording, ", "(null, ")]);
    const ownCaps = "useTakeTrim(recording, { maxUploadBytes: Infinity, maxDurationSeconds: 1800 })";
    expect(trimOf(mutated(RECORDER, [["useTakeTrim(recording, lectureVideo)", ownCaps]])).hook).toEqual([TRIM_HOOK.replace("useTakeTrim(recording, lectureVideo)", ownCaps)]);
    // Sent as null, a trim would never travel; read from the trim this render drew rather than from the ref, a time a box's
    // blur committed in the press's own click would be lost (D9).
    const sendOf = (source: Source): string => reviewOf(source).send[3];
    expect(sendOf(mutated(RECORDER, [["trim: takeTrim?.wire() ?? null", "trim: null"]]))).toBe(SEND_TAKE[3].replace("takeTrim?.wire() ?? null", "null"));
    const drawn = "trim: takeTrim === null ? null : wireTrim(takeTrim.edit, lectureVideo.maxDurationSeconds)";
    expect(sendOf(mutated(RECORDER, [["trim: takeTrim?.wire() ?? null", drawn]]))).toBe(SEND_TAKE[3].replace("trim: takeTrim?.wire() ?? null", drawn));
    // Kept in the recording state, a trim's every change would make its effect revoke the URL the take plays from (D8).
    const pressed = "    setTakeState(takePressed);\n    setStarting(true);\n";
    const kept = mutated(RECORDER, [[pressed, pressed.replace("\n", "\n    setRecording({ ...recording });\n")]]);
    expect(trimOf(kept).recordings).toEqual([...TRIM.recordings, "setRecording({ ...recording })"]);
    // T12: TakePanel is handed the same trim. Without it R1 would draw no trim area; with none, the lines would never show.
    const panelOf = (source: Source): readonly string[] => reviewOf(source).panel[0].props;
    expect(panelOf(mutated(RECORDER, [[" trim={takeTrim}", ""]]))).toEqual(PANEL_PROPS.filter((prop) => prop !== "trim=takeTrim"));
    expect(panelOf(mutated(RECORDER, [["trim={takeTrim}", "trim={null}"]]))).toEqual([...PANEL_PROPS.slice(0, -1), "trim=null"]);
  });

  it("Retry and Cancel upload reach the provider; Record again and Back to the lesson ask while the take is at risk", () => {
    /** 3.3c's lines in VideoRecorder: Retry, Cancel upload and its flag, the two questions, Try again, the kept sign, and where closeTab is used. */
    const askingOf = (source: Source) => ({
      retry: bodyOf(source, "retryTake"),
      discarding: startingWith(source, "const [discarding, "),
      cancel: bodyOf(source, "cancelTake"),
      again: bodyOf(source, "recordAgain"),
      back: bodyOf(source, "backToLesson"),
      tryAgain: startingWith(source, "const tryAgain = "),
      holds: startingWith(source, "const serverHolds = "),
      hold: effectsWith(source, "takeHold"),
      closes: usesOf(recorderOf(source), "closeTab").map((use) => ownerOf(use, source)),
    });
    const DISCARDING = "const [discarding, setDiscarding] = useState(false);";
    const TRY_AGAIN = "const tryAgain = (assetId: string) => void sendTake(takeReplaces(lessonStatus) ?? assetId, takeAsksFirst(briefYoutube, lessonStatus) ? askToReplace : null);";
    const HOLD = "useEffect(() => { if (serverHolds) setTakeState(takeHold); }, [serverHolds]);";
    const ASKING = {
      // R4's Retry carries the take's stopped upload on; with no job kept to carry on, it starts again as Try again does (C-R16).
      retry: ["if (uploads === null || starting) return;", "setTakeState(takePressed);", "if (!uploads.retry(assetId)) tryAgain(assetId);"],
      discarding: [DISCARDING],
      // R2's Cancel upload: the DELETE, then C9's line for a refused answer, and nothing of the take before the answer.
      cancel: [
        "if (uploads === null || discarding) return;",
        "setDiscarding(true);",
        "setTakeState(takePressed);",
        "const answer = await uploads.discard(assetId, lessonId);",
        "if (!mountedRef.current) return;",
        "setDiscarding(false);",
        "setTakeState((current) => takeAfterCancel(current, answer));",
      ],
      again: RECORD_AGAIN,
      back: [
        "if (atRisk && !(await askConfirm(CLOSE_QUESTION.message, { title: CLOSE_QUESTION.title, confirmLabel: CLOSE_QUESTION.confirm, danger: true }))) return;",
        "stopWarningRef.current?.();",
        "closeTab();",
      ],
      tryAgain: [TRY_AGAIN],
      holds: ["const serverHolds = takeHeldNow(takeEntry, lessonEntry);"],
      hold: [HOLD],
      // Only TakePanel's Back to the lesson asks: the first screen's X, R3's Close this tab and today's panel's Back close at once.
      closes: ["backToLesson", "<button onClick>", "<TakePanel onClose>", "<Button onClick>"],
    };
    expect(askingOf(parsePage(RECORDER))).toEqual(ASKING);
    // Retry: a new upload whatever retry() answers would send the take twice; no fallback, and a Retry with no job would do nothing.
    const RETRY = "if (!uploads.retry(assetId)) tryAgain(assetId);";
    expect(askingOf(mutated(RECORDER, [[RETRY, "uploads.retry(assetId);\n    tryAgain(assetId);"]])).retry).toEqual([...ASKING.retry.slice(0, 2), "uploads.retry(assetId);", "tryAgain(assetId);"]);
    expect(askingOf(mutated(RECORDER, [[RETRY, "uploads.retry(assetId);"]])).retry).toEqual([...ASKING.retry.slice(0, 2), "uploads.retry(assetId);"]);
    // Cancel upload: started as out, it would never act; never cleared, it would act once; told after the tab closed, or
    // with every answer read as discarded, a refused cancel would say nothing while the upload carries on.
    expect(askingOf(mutated(RECORDER, [[DISCARDING, DISCARDING.replace("(false);", "(true);")]])).discarding).toEqual([DISCARDING.replace("(false);", "(true);")]);
    expect(askingOf(mutated(RECORDER, [["    setDiscarding(false);\n", ""]])).cancel).toEqual(ASKING.cancel.filter((line) => line !== "setDiscarding(false);"));
    expect(askingOf(mutated(RECORDER, [["    if (!mountedRef.current) return;\n", ""]])).cancel).toEqual(ASKING.cancel.filter((line) => line !== "if (!mountedRef.current) return;"));
    expect(askingOf(mutated(RECORDER, [["takeAfterCancel(current, answer)", "takeAfterCancel(current, \"discarded\")"]])).cancel[6])
      .toBe("setTakeState((current) => takeAfterCancel(current, \"discarded\"));");
    // Record again: C-R2's question whatever atRisk says would ask "Record again?" with lecture video off; today's words stay as they are.
    expect(askingOf(mutated(RECORDER, [["const discard = atRisk", "const discard = true"]])).again[1]).toBe(RECORD_AGAIN[1].replace("atRisk ?", "true ?"));
    expect(askingOf(mutated(RECORDER, [["\"Discard this recording and start again? Download it first if you want to keep it.\"", "RECORD_AGAIN_QUESTION.message"]])).again[1])
      .toBe(RECORD_AGAIN[1].replace("\"Discard this recording and start again? Download it first if you want to keep it.\"", "RECORD_AGAIN_QUESTION.message"));
    // Back to the lesson: asked whatever atRisk says, it would ask on R3; closing after Cancel, the take would be lost; with
    // the warning left on, or stopped only after window.close(), the browser would ask a second time.
    expect(askingOf(mutated(RECORDER, [["if (atRisk && !(await askConfirm(CLOSE_QUESTION", "if (!(await askConfirm(CLOSE_QUESTION"]])).back[0])
      .toBe(ASKING.back[0].replace("atRisk && ", ""));
    const ASK_BACK = ASKING.back[0];
    const IGNORED = "if (atRisk) await askConfirm(CLOSE_QUESTION.message, { title: CLOSE_QUESTION.title, confirmLabel: CLOSE_QUESTION.confirm, danger: true });";
    expect(askingOf(mutated(RECORDER, [[ASK_BACK, IGNORED]])).back).toEqual([IGNORED, ...ASKING.back.slice(1)]);
    expect(askingOf(mutated(RECORDER, [["    stopWarningRef.current?.();\n", ""]])).back).toEqual([ASK_BACK, "closeTab();"]);
    expect(askingOf(mutated(RECORDER, [["    stopWarningRef.current?.();\n    closeTab();\n", "    closeTab();\n    stopWarningRef.current?.();\n"]])).back)
      .toEqual([ASK_BACK, "closeTab();", "stopWarningRef.current?.();"]);
    // TakePanel's Back left on closeTab would never ask. The X, R3's Close this tab or today's panel moved to backToLesson would
    // ask too: atRisk is false with lecture video off and on R3, so only the source can tell these apart.
    expect(askingOf(mutated(RECORDER, [["onBack={backToLesson}", "onBack={closeTab}"]])).closes)
      .toEqual(["backToLesson", "<button onClick>", "<TakePanel onBack>", "<TakePanel onClose>", "<Button onClick>"]);
    expect(askingOf(mutated(RECORDER, [["onClick={closeTab} aria-label=\"Close the recorder\"", "onClick={backToLesson} aria-label=\"Close the recorder\""]])).closes)
      .toEqual(["backToLesson", "<TakePanel onClose>", "<Button onClick>"]);
    expect(askingOf(mutated(RECORDER, [["onClose={closeTab}", "onClose={backToLesson}"]])).closes).toEqual(["backToLesson", "<button onClick>", "<Button onClick>"]);
    expect(askingOf(mutated(RECORDER, [["variant=\"outline\" onClick={closeTab}>", "variant=\"outline\" onClick={backToLesson}>"]])).closes)
      .toEqual(["backToLesson", "<button onClick>", "<TakePanel onClose>"]);
    // Try again with replaces left at the ended asset would meet the conflict card after U6 m; without the question, a take
    // would replace a video that went live meanwhile without asking.
    expect(askingOf(mutated(RECORDER, [["sendTake(takeReplaces(lessonStatus) ?? assetId,", "sendTake(assetId,"]])).tryAgain).toEqual([TRY_AGAIN.replace("takeReplaces(lessonStatus) ?? assetId", "assetId")]);
    expect(askingOf(mutated(RECORDER, [["?? assetId, takeAsksFirst(briefYoutube, lessonStatus) ? askToReplace : null);", "?? assetId, null);"]])).tryAgain)
      .toEqual([TRY_AGAIN.replace("takeAsksFirst(briefYoutube, lessonStatus) ? askToReplace : null", "null")]);
    // The kept sign: without the effect, or keeping it whatever the read shows, R3 would turn into the ended card at go-live,
    // or show for a take the server never held.
    expect(askingOf(mutated(RECORDER, [[`  ${HOLD}\n`, ""]])).hold).toEqual([]);
    expect(askingOf(mutated(RECORDER, [["if (serverHolds) ", ""]])).hold).toEqual([HOLD.replace("if (serverHolds) ", "")]);
  });
});
