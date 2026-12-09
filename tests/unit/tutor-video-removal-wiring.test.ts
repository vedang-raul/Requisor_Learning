// Asking before a lesson's uploaded video is removed, as the lesson wizard wires it (plan task 3.2d4a). The wizard
// keeps one mark for the removal, works out once per render whether it still stands, and hands the save and the
// Upload video tab that one answer; the rules themselves live in src/lib/uploads/video-removal.ts and
// src/lib/courses/lesson-video.ts, which their own tests cover. Jest renders no page, so these tests read page.tsx
// with typescript, and each rule is shown to fail on mutated(): the built page with one change. The lines are
// checked, not run: the browser check (3.2e) runs them.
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

const MARKS = [
  "LessonWizard: setVideoRemoval(null)",
  "askRemove: setVideoRemoval(\"remove\")",
  "keepVideo: setVideoRemoval(null)",
  "videoRemoved: setVideoRemoval(null)",
];

describe("removing a lesson's uploaded video, in the lesson wizard", () => {
  it("the wizard keeps one removal mark, empty at first", () => {
    const source = parsePage(PAGE);
    expect(wizardStatements(source, "const [videoRemoval")).toEqual([MARK]);
    expect(importedNames(source, "@/lib/uploads/video-removal")).toEqual(["removeQuestion", "removingLines", "standingRemoval", "uploadedVideoOf"]);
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
    // For any mark, the card would stand in for U5 after a confirmed switch too (3.2d4b), which has no Remove to undo.
    expect(handedOf(mutated(PAGE, [["removal === \"remove\" ? removingLines(uploadedVideo) : null", "removal !== null ? removingLines(uploadedVideo) : null"]])))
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
    expect(bodyOf(source, "videoRemoved")).toEqual(["setVideoRemoval(null);"]);
    // Left marked, the next save from the form that stayed open would send removeVideo again, for a video added since,
    // until a status read shows the removed one gone and the mark lapses.
    expect(bodyOf(mutated(PAGE, [[`        ${SPENT}\n`, ""]]), "afterSave")[2]).toMatch(/^if \(transcriptChanged\) \{/);
    // Turned round, a save that removed the video would leave the mark, as above.
    expect(bodyOf(mutated(PAGE, [[SPENT, SPENT.replace("=== true", "!== true")]]), "afterSave")[2]).toBe("if (built.removeVideo !== true) videoRemoved();");
  });

  it("nothing else sets the mark", () => {
    expect(usesIn(parsePage(PAGE), "setVideoRemoval")).toEqual(MARKS);
    // A second place that marks the save would remove a video nobody was asked about.
    expect(usesIn(mutated(PAGE, [[KEEP, KEEP.replace("(null)", "(\"remove\")")]]), "setVideoRemoval")).toEqual([MARKS[0], MARKS[1], "keepVideo: setVideoRemoval(\"remove\")", MARKS[3]]);
  });
});
