// Asking before a lesson's uploaded video is removed, as the lesson wizard wires it (plan task 3.2d4a). The wizard
// keeps one mark for the removal, works out once per render whether it still stands, and hands the save and the
// Upload video tab that one answer; the rules themselves live in src/lib/uploads/video-removal.ts and
// src/lib/courses/lesson-video.ts, which their own tests cover. Jest renders no page, so these tests read page.tsx
// with typescript, and each rule is shown to fail on mutated(): the built page with one change. The lines are
// checked, not run: the browser check (3.2e) runs them. 3.2d4b wires the switch: a click on another source's tab asks
// first, Switch marks the save and pauses the upload, coming back undoes both, closing the wizard carries the upload
// on, and a save that removed the video has the provider discard the upload the switch left.
import { join } from "node:path";
import * as ts from "typescript";
import {
  attributesNamed, functionNamed, functionsNamed, importedNames, mutated, ownerOf, parsePage, statementsOf, tagged, usesOf, written, writtenValue,
} from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The statements of the function with this name, declared once inside the wizard. */
const bodyOf = (source: Source, name: string): readonly string[] => statementsOf(functionNamed(wizardOf(source), source, name), source);
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));
/** Every use of a name in the wizard, as "owner: what uses it". */
const usesIn = (source: Source, name: string): readonly string[] =>
  usesOf(wizardOf(source), name).map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`);

const MARK = "const [videoRemoval, setVideoRemoval] = useState<VideoRemoval | null>(null);";

const UPLOADED = "const uploadedVideo = uploadedVideoOf({ saved: savedLesson, coursePublished, uploadOn, allowUploads, entries, lesson: lessonEntry, renderSince, now: Date.now() });";
const REMOVAL = "const removal = standingRemoval(videoRemoval, uploadedVideo);";
/** The uploaded video's statement, the standing removal's, and whether they come in that order before the save's answer. */
function standingOf(source: Source) {
  const statements = statementsOf(wizardOf(source), source);
  const at = ["const uploadedVideo = ", "const removal = ", "const video = "].map((start) => statements.findIndex((statement) => statement.startsWith(start)));
  return {
    uploaded: wizardStatements(source, "const uploadedVideo = "),
    removal: wizardStatements(source, "const removal = "),
    inOrder: at.every((index, place) => index >= 0 && (place === 0 || at[place - 1] < index)),
  };
}
const STANDING = { uploaded: [UPLOADED], removal: [REMOVAL], inOrder: true };

const LAPSE = "useEffect(() => { if (videoRemoval !== null && removal === null) setVideoRemoval(null); });";
/** The wizard's effects that set the mark. */
const lapsesOf = (source: Source): readonly string[] => wizardStatements(source, "useEffect(").filter((statement) => statement.includes("setVideoRemoval("));

const REMOVAL_WATCH = "useEffect(() => (watchLesson && videoRemoval !== null ? watchLesson(wizardLessonId) : undefined), [watchLesson, videoRemoval, wizardLessonId]);";
/** The wizard's effects that watch its lesson whatever the step: steps 2 and 5 have their own, which tutor-upload-tab-wiring.test.ts pins. */
const removalWatchesOf = (source: Source): readonly string[] => wizardStatements(source, "useEffect(")
  .filter((statement) => statement.includes("watchLesson(wizardLessonId)") && !statement.includes("step !== "));

const ASK_REMOVAL = "const askRemoval = (question: RemovalQuestion) => askConfirm(question.message, "
  + "{ title: question.title, confirmLabel: question.confirm, cancelLabel: question.cancel, danger: question.danger });";
const ASK_REMOVE = ["if (!(await askRemoval(removeQuestion(uploadedVideo))) || !openRef.current) return;", "setVideoRemoval(\"remove\");"];
const KEEP = "const keepVideo = () => setVideoRemoval(null);";
/** Remove's box, U5's Remove (whether it waits for the answer, and its statements) and the undo. */
const askingOf = (source: Source) => ({
  box: wizardStatements(source, "const askRemoval = "),
  remove: functionsNamed(wizardOf(source), source, "askRemove")
    .map((asks) => ({ async: (ts.getCombinedModifierFlags(asks) & ts.ModifierFlags.Async) !== 0, statements: statementsOf(asks, source) })),
  keep: wizardStatements(source, "const keepVideo = "),
});
const ASKING = { box: [ASK_REMOVAL], remove: [{ async: true, statements: ASK_REMOVE }], keep: [KEEP] };

const HANDED = ["removing=removal === \"remove\" ? removingLines(uploadedVideo) : null", "onRemoveVideo=() => void askRemove()", "onKeepVideo=keepVideo"];
/** What the wizard hands the Upload video tab for Remove, the card that stands in for U5 and the undo. */
const handedOf = (source: Source): readonly string[] => tagged(wizardOf(source), source, "UploadVideoTab")
  .flatMap((tab) => ["removing", "onRemoveVideo", "onKeepVideo"]
    .flatMap((name) => attributesNamed(tab, name, source).map((attribute) => `${name}=${writtenValue(attribute, source)}`)));

const SPENT = "if (built.removeVideo === true) videoRemoved();";

const PICK_TAB = [
  "followedRef.current = true;",
  "const choice = tabPick(mode, removal, uploadedVideo);",
  "if (choice.kind === \"ask\") { if (!(await askRemoval(choice.question)) || !openRef.current) return; setVideoRemoval(\"switch\"); uploads?.pause(wizardLessonId); }",
  "if (choice.kind === \"undo\") { setVideoRemoval(null); uploads?.resume(wizardLessonId); }",
  "setVideoMode(mode);",
];
/** pickTab: whether it waits for the answer, and its statements. */
const pickTabOf = (source: Source) => functionsNamed(wizardOf(source), source, "pickTab")
  .map((picks) => ({ async: (ts.getCombinedModifierFlags(picks) & ts.ModifierFlags.Async) !== 0, statements: statementsOf(picks, source) }));
const PICKING = [{ async: true, statements: PICK_TAB }];
/** PICK_TAB with one statement's text changed. */
const pickingWith = (at: number, statement: string) => [{ async: true, statements: PICK_TAB.map((line, index) => (index === at ? statement : line)) }];

const RESUME_UPLOADS = "const resumeUploads = uploads?.resume ?? null;";
const CARRY_ON = "useEffect(() => { if (!resumeUploads) return undefined; return () => resumeUploads(wizardLessonId); }, [resumeUploads, wizardLessonId]);";
/** The wizard's resume function and the effect that carries a paused upload on as the wizard closes. */
const carryOnOf = (source: Source) => ({
  resume: wizardStatements(source, "const resumeUploads = "),
  effects: wizardStatements(source, "useEffect(").filter((statement) => statement.includes("resumeUploads(")),
});
const CARRYING = { resume: [RESUME_UPLOADS], effects: [CARRY_ON] };

const VIDEO_REMOVED = ["setVideoRemoval(null);", "const left = unfinishedUpload(entries);", "if (left !== null) void uploads?.discard(left, wizardLessonId);"];

const AI_MOVES = {
  onVideoPosted: ["(videoId, script) => { setYoutubeId(videoId); setTranscript(script); setTranscriptSource(\"manual\"); setVideoMode(\"youtube\"); }"],
  onUseLinkTab: ["() => setVideoMode(\"youtube\")"],
};
/** AI video's own moves to the link tab, as written. */
const aiMovesOf = (source: Source) => {
  const studios = tagged(wizardOf(source), source, "AiVideoStudio");
  const valuesOf = (name: string): readonly string[] => studios.flatMap((studio) => attributesNamed(studio, name, source).map((attribute) => writtenValue(attribute, source)));
  return { onVideoPosted: valuesOf("onVideoPosted"), onUseLinkTab: valuesOf("onUseLinkTab") };
};

const MARKS = [
  "LessonWizard: setVideoRemoval(null)",
  "pickTab: setVideoRemoval(\"switch\")",
  "pickTab: setVideoRemoval(null)",
  "askRemove: setVideoRemoval(\"remove\")",
  "keepVideo: setVideoRemoval(null)",
  "videoRemoved: setVideoRemoval(null)",
];

describe("removing a lesson's uploaded video, in the lesson wizard", () => {
  it("the wizard keeps one removal mark, empty at first", () => {
    const source = parsePage(PAGE);
    expect(wizardStatements(source, "const [videoRemoval")).toEqual([MARK]);
    expect(importedNames(source, "@/lib/uploads/video-removal")).toEqual(["removeQuestion", "removingLines", "standingRemoval", "tabPick", "unfinishedUpload", "uploadedVideoOf"]);
    // Marked from the start, the first save of any lesson opened on a ready video would remove it, unasked.
    expect(wizardStatements(mutated(PAGE, [["useState<VideoRemoval | null>(null);", "useState<VideoRemoval | null>(\"remove\");"]]), "const [videoRemoval"))
      .toEqual([MARK.replace("(null);", "(\"remove\");")]);
  });

  it("the uploaded video and the removal that stands are worked out before the save's answer", () => {
    expect(standingOf(parsePage(PAGE))).toEqual(STANDING);
    // Asking the lesson prop alone, a lesson the wizard's own save made would read as never saved: once published, the
    // box and the card would never say learners still see its video, nor that Save changes then needs another.
    expect(standingOf(mutated(PAGE, [["saved: savedLesson, coursePublished", "saved: lesson, coursePublished"]])))
      .toEqual({ ...STANDING, uploaded: [UPLOADED.replace("saved: savedLesson", "saved: lesson")] });
    // Without the provider's read there is no ready video to remove, so every chosen Remove would lapse at once.
    expect(standingOf(mutated(PAGE, [["lesson: lessonEntry, renderSince, now", "lesson: null, renderSince, now"]])))
      .toEqual({ ...STANDING, uploaded: [UPLOADED.replace("lesson: lessonEntry", "lesson: null")] });
    // The mark read as it is would still stand once another video is on its way: the save would take away a video the
    // tutor was never asked about.
    expect(standingOf(mutated(PAGE, [["standingRemoval(videoRemoval, uploadedVideo)", "videoRemoval"]]))).toEqual({ ...STANDING, removal: ["const removal = videoRemoval;"] });
    // Worked out after the save's answer, the answer would read a removal that isn't there yet.
    const late = "  const removal = standingRemoval(videoRemoval, uploadedVideo);\n";
    const watch = "  useEffect(() => {\n    if (!watchLesson || !uploadOn || !allowUploads";
    expect(standingOf(mutated(PAGE, [[late, ""], [watch, `${late}${watch}`]]))).toEqual({ ...STANDING, inOrder: false });
  });

  it("a Remove that no longer stands is dropped for good", () => {
    expect(lapsesOf(parsePage(PAGE))).toEqual([LAPSE]);
    // Run once, as the wizard opens with no mark, it would never drop one: a Remove that lapsed while a replacement
    // uploaded would come back, for that replacement, the moment it is ready.
    expect(lapsesOf(mutated(PAGE, [["removal === null) setVideoRemoval(null);\n  });", "removal === null) setVideoRemoval(null);\n  }, []);"]])))
      .toEqual([LAPSE.replace("});", "}, []);")]);
    // So would it with no effect at all.
    expect(lapsesOf(mutated(PAGE, [["  useEffect(() => {\n    if (videoRemoval !== null && removal === null) setVideoRemoval(null);\n  });\n", ""]]))).toEqual([]);
  });

  it("the wizard watches its lesson on every step while a removal is marked", () => {
    // Steps 1, 3 and 4 read no status of their own, and the wizard saves from each: a Remove marked on step 2 must
    // still lapse there once another video is on its way (a take from the recorder, or another tab's upload).
    expect(removalWatchesOf(parsePage(PAGE))).toEqual([REMOVAL_WATCH]);
    // Whatever the mark, every open lesson's status would be read on every step: with lecture video off too, and for a
    // new lesson, whose reads answer 404.
    expect(removalWatchesOf(mutated(PAGE, [["(watchLesson && videoRemoval !== null ? watchLesson(wizardLessonId)", "(watchLesson ? watchLesson(wizardLessonId)"]])))
      .toEqual([REMOVAL_WATCH.replace(" && videoRemoval !== null", "")]);
    // Set up once, as the wizard opens with no mark, it would never start for a Remove chosen later.
    expect(removalWatchesOf(mutated(PAGE, [[", [watchLesson, videoRemoval, wizardLessonId]);", ", []);"]])))
      .toEqual([REMOVAL_WATCH.replace("[watchLesson, videoRemoval, wizardLessonId]", "[]")]);
  });

  it("U5's Remove asks in Remove's box, then marks the save; Keep the video undoes it", () => {
    expect(askingOf(parsePage(PAGE))).toEqual(ASKING);
    // Marked before the question, Keep the video in the box would leave the video marked for the next save.
    const mark = "    setVideoRemoval(\"remove\");\n";
    const question = "    if (!(await askRemoval(removeQuestion(uploadedVideo)))";
    expect(askingOf(mutated(PAGE, [[mark, ""], [question, `${mark}${question}`]])).remove).toEqual([{ async: true, statements: [ASK_REMOVE[1], ASK_REMOVE[0]] }]);
    // The box can outlive the wizard: answered after it closed, the mark would be set on a form that is gone.
    expect(askingOf(mutated(PAGE, [["removeQuestion(uploadedVideo))) || !openRef.current", "removeQuestion(uploadedVideo)))"]])).remove)
      .toEqual([{ async: true, statements: [ASK_REMOVE[0].replace(" || !openRef.current", ""), ASK_REMOVE[1]] }]);
    // Without the question's style, Remove video would be the box's plain button (the mock draws it red).
    expect(askingOf(mutated(PAGE, [["danger: question.danger", ""]])).box).toEqual([ASK_REMOVAL.replace("danger: question.danger ", "")]);
    // Swapped, Keep the video would remove the video, and Remove video would keep it.
    expect(askingOf(mutated(PAGE, [["confirmLabel: question.confirm, cancelLabel: question.cancel", "confirmLabel: question.cancel, cancelLabel: question.confirm"]])).box)
      .toEqual([ASK_REMOVAL.replace("confirmLabel: question.confirm, cancelLabel: question.cancel", "confirmLabel: question.cancel, cancelLabel: question.confirm")]);
  });

  it("the tab is handed Remove, the card's lines and the undo", () => {
    expect(handedOf(parsePage(PAGE))).toEqual(HANDED);
    // For any mark, the card would stand in for U5 after a confirmed switch too (3.2d4b), which has no Remove to undo. The
    // piece holds the attribute since the owner's ask of 10 Dec, as the Record tab's box is handed the same lines (its
    // own mutant is tutor-record-tab-wiring.test.ts's), so the piece stays one of a kind.
    expect(handedOf(mutated(PAGE, [["removing={removal === \"remove\" ?", "removing={removal !== null ?"]])))
      .toEqual(["removing=removal !== null ? removingLines(uploadedVideo) : null", ...HANDED.slice(1)]);
    // With no lines, U5 would stay after Remove as if nothing was chosen, with no way to undo it.
    expect(handedOf(mutated(PAGE, [["removing={removal === \"remove\" ? removingLines(uploadedVideo) : null}", "removing={null}"]]))).toEqual(["removing=null", ...HANDED.slice(1)]);
    // A Remove that asks nothing would do nothing.
    expect(handedOf(mutated(PAGE, [["onRemoveVideo={() => void askRemove()}", "onRemoveVideo={() => undefined}"]]))).toEqual([HANDED[0], "onRemoveVideo=() => undefined", HANDED[2]]);
    // Keep the video would ask to remove the video again.
    expect(handedOf(mutated(PAGE, [["onKeepVideo={keepVideo}", "onKeepVideo={() => void askRemove()}"]]))).toEqual([...HANDED.slice(0, 2), "onKeepVideo=() => void askRemove()"]);
  });

  it("a save that removed the video spends the mark", () => {
    const source = parsePage(PAGE);
    expect(bodyOf(source, "afterSave").slice(0, 3)).toEqual(["setSavedHere(built);", "setSavedAt(Date.now());", SPENT]);
    expect(bodyOf(source, "videoRemoved")[0]).toBe("setVideoRemoval(null);");
    // Left marked, the next save from the form that stayed open would send removeVideo again, for a video added since,
    // until a status read shows the removed one gone and the mark lapses.
    expect(bodyOf(mutated(PAGE, [[`        ${SPENT}\n`, ""]]), "afterSave")[2]).toMatch(/^if \(transcriptChanged\) \{/);
    // Turned round, a save that removed the video would leave the mark, as above.
    expect(bodyOf(mutated(PAGE, [[SPENT, SPENT.replace("=== true", "!== true")]]), "afterSave")[2]).toBe("if (built.removeVideo !== true) videoRemoved();");
  });

  it("pickTab asks before a switch, pauses the upload, and undoes both on the way back", () => {
    expect(pickTabOf(parsePage(PAGE))).toEqual(PICKING);
    // Asking the raw mark, a Remove that lapsed would still count as marked: a switch after it would never ask.
    expect(pickTabOf(mutated(PAGE, [["tabPick(mode, removal, uploadedVideo)", "tabPick(mode, videoRemoval, uploadedVideo)"]])))
      .toEqual(pickingWith(1, "const choice = tabPick(mode, videoRemoval, uploadedVideo);"));
    // Without the pause, this tab's upload would send on behind the other tab, for a save that deletes it.
    expect(pickTabOf(mutated(PAGE, [["      uploads?.pause(wizardLessonId);\n", ""]])))
      .toEqual(pickingWith(2, PICK_TAB[2].replace(" uploads?.pause(wizardLessonId);", "")));
    // Without the resume, coming back would leave the paused upload stopped, with no button to carry it on.
    expect(pickTabOf(mutated(PAGE, [["      uploads?.resume(wizardLessonId);\n", ""]])))
      .toEqual(pickingWith(3, PICK_TAB[3].replace(" uploads?.resume(wizardLessonId);", "")));
    // The box can outlive the wizard: answered after it closed, the switch would mark and pause for a form that is gone.
    expect(pickTabOf(mutated(PAGE, [["askRemoval(choice.question)) || !openRef.current", "askRemoval(choice.question))"]])))
      .toEqual(pickingWith(2, PICK_TAB[2].replace(" || !openRef.current", "")));
    // Marked before the question, Keep the video would leave the save marked to remove the video.
    const mark = "      setVideoRemoval(\"switch\");\n";
    const question = "      if (!(await askRemoval(choice.question))";
    expect(pickTabOf(mutated(PAGE, [[mark, ""], [question, `${mark}${question}`]])))
      .toEqual(pickingWith(2, "if (choice.kind === \"ask\") { setVideoRemoval(\"switch\"); if (!(await askRemoval(choice.question)) || !openRef.current) return; uploads?.pause(wizardLessonId); }"));
    // Opened before the question, Keep the video would not keep the tutor on the tab they were on.
    const open = "    setVideoMode(mode);\n";
    const choice = "    const choice = tabPick(";
    expect(pickTabOf(mutated(PAGE, [[open, ""], [choice, `${open}${choice}`]])))
      .toEqual([{ async: true, statements: [PICK_TAB[0], PICK_TAB[4], ...PICK_TAB.slice(1, 4)] }]);
  });

  it("closing the wizard without saving carries a paused upload on", () => {
    expect(carryOnOf(parsePage(PAGE))).toEqual(CARRYING);
    // Called as the wizard opens rather than as it closes, it would carry nothing on: the switch pauses later.
    expect(carryOnOf(mutated(PAGE, [["return () => resumeUploads(wizardLessonId);", "resumeUploads(wizardLessonId); return undefined;"]])))
      .toEqual({ ...CARRYING, effects: [CARRY_ON.replace("return () => resumeUploads(wizardLessonId);", "resumeUploads(wizardLessonId); return undefined;")] });
    // With no effect, a switch the tutor never saved would leave the upload stopped in the provider until the tab reloads.
    const effect = "  useEffect(() => {\n    if (!resumeUploads) return undefined;\n    return () => resumeUploads(wizardLessonId);\n  }, [resumeUploads, wizardLessonId]);\n";
    expect(carryOnOf(mutated(PAGE, [[effect, ""]]))).toEqual({ ...CARRYING, effects: [] });
  });

  it("after a save that removed the video, the upload it left goes through the provider, not awaited", () => {
    expect(bodyOf(parsePage(PAGE), "videoRemoved")).toEqual(VIDEO_REMOVED);
    // Awaited, the form would stay open on the DELETE's answer; the provider outlives the form, so it needn't (plan 1073).
    expect(bodyOf(mutated(PAGE, [["void uploads?.discard(left, wizardLessonId)", "await uploads?.discard(left, wizardLessonId)"]]), "videoRemoved")[2])
      .toBe("if (left !== null) await uploads?.discard(left, wizardLessonId);");
    // Under the lesson prop's id, a lesson the wizard itself saved has none: the provider refuses the empty id and sends no DELETE.
    expect(bodyOf(mutated(PAGE, [["uploads?.discard(left, wizardLessonId)", "uploads?.discard(left, lesson?.id ?? \"\")"]]), "videoRemoved")[2])
      .toBe("if (left !== null) void uploads?.discard(left, lesson?.id ?? \"\");");
    // Left alone, a paused upload would stay in the provider, with its file, for a lesson whose save already removed it.
    expect(bodyOf(mutated(PAGE, [["    if (left !== null) void uploads?.discard(left, wizardLessonId);\n", ""]]), "videoRemoved")).toEqual(VIDEO_REMOVED.slice(0, 2));
  });

  it("AI video's own move to the link tab asks nothing again", () => {
    // The mock's Question 6: AI video asked once, as its tab was picked, and the video it posts moves the tutor on to the
    // link tab without a second question.
    expect(aiMovesOf(parsePage(PAGE))).toEqual(AI_MOVES);
    expect(aiMovesOf(mutated(PAGE, [["onUseLinkTab={() => setVideoMode(\"youtube\")}", "onUseLinkTab={() => pickTab(\"youtube\")}"]])))
      .toEqual({ ...AI_MOVES, onUseLinkTab: ["() => pickTab(\"youtube\")"] });
  });

  it("nothing else sets the mark", () => {
    expect(usesIn(parsePage(PAGE), "setVideoRemoval")).toEqual(MARKS);
    // A second place that marks the save would remove a video nobody was asked about.
    expect(usesIn(mutated(PAGE, [[KEEP, KEEP.replace("(null)", "(\"remove\")")]]), "setVideoRemoval")).toEqual([...MARKS.slice(0, 4), "keepVideo: setVideoRemoval(\"remove\")", MARKS[5]]);
  });
});
