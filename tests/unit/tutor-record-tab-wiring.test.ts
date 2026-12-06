// The Record tab's wiring in the lesson wizard (plan task 3.3a, decisions 9 to 11). With lecture video on, the tab
// hands the recorder the wizard's lesson id and whether the lesson as saved has a YouTube video, and opening the
// recorder saves a never-saved lesson as a draft while the recorder's tab opens at once from its link (a window
// opened after a wait is blocked as a pop-up). Record's switches to the link tab go through pickTab, as every tab
// does. Jest renders no page, so these tests read page.tsx with typescript, and each rule is shown to fail on
// mutated(): the built page with one change. The browser check runs the lines.
import { join } from "node:path";
import * as ts from "typescript";
import { attributesNamed, functionNamed, functionsNamed, importedNames, mutated, parsePage, statementsOf, tagged, writtenValue } from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
const STUDIO_PROPS = ["lessonId", "savedYoutube", "onOpen", "onReadyToLink", "onVideoPosted"] as const;
/** The Record tab's element: the props this task wires, as written, and none twice. */
const studioOf = (source: Source) => tagged(wizardOf(source), source, "RecordStudio").map((element) =>
  Object.fromEntries(STUDIO_PROPS.map((name) => [name, attributesNamed(element, name, source).map((attribute) => writtenValue(attribute, source))])));
const STUDIO = {
  lessonId: ["uploadOn && allowUploads ? wizardLessonId : undefined"],
  savedYoutube: ["savedYoutubeVideo(savedLesson)"],
  onOpen: ["() => void openRecorder()"],
  onReadyToLink: ["() => pickTab(\"youtube\")"],
  onVideoPosted: ["(videoId) => { setYoutubeId(videoId); pickTab(\"youtube\"); }"],
};

const OPEN_RECORDER = [
  "if (!needsDraft || !uploadOn || !allowUploads || preparing || saving) return;",
  "setPreparing(true);",
  "await saveDraft(null);",
  "if (openRef.current) setPreparing(false);",
];
/** The opener's statements, and whether it waits for the save. */
const openerOf = (source: Source) => functionsNamed(wizardOf(source), source, "openRecorder").map((opener) => ({
  async: ts.canHaveModifiers(opener) && (ts.getModifiers(opener) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword),
  statements: statementsOf(opener, source),
}));

describe("the Record tab in the lesson wizard", () => {
  it("the Record tab gets the wizard's lesson id with lecture video on, the saved YouTube flag and the opener", () => {
    const page = parsePage(PAGE);
    expect(studioOf(page)).toEqual([STUDIO]);
    expect(importedNames(page, "@/lib/uploads/upload-tab-frame")).toContain("savedYoutubeVideo");
    // Handed the id with uploads off (an unsaved AI-draft course) or with lecture video off, the recorder would look for a
    // lesson that can't take a take, or read lessons with the pipeline off.
    expect(studioOf(mutated(PAGE, [["lessonId={uploadOn && allowUploads ? wizardLessonId : undefined}", "lessonId={uploadOn ? wizardLessonId : undefined}"]])))
      .toEqual([{ ...STUDIO, lessonId: ["uploadOn ? wizardLessonId : undefined"] }]);
    expect(studioOf(mutated(PAGE, [["lessonId={uploadOn && allowUploads ? wizardLessonId : undefined}", "lessonId={wizardLessonId}"]])))
      .toEqual([{ ...STUDIO, lessonId: ["wizardLessonId"] }]);
    // Read from the lesson prop alone, a lesson the automatic save made would never ask; asked of the box's link, a link
    // typed since would ask about a video learners don't see.
    expect(studioOf(mutated(PAGE, [["savedYoutube={savedYoutubeVideo(savedLesson)}", "savedYoutube={savedYoutubeVideo(lesson)}"]])))
      .toEqual([{ ...STUDIO, savedYoutube: ["savedYoutubeVideo(lesson)"] }]);
    // Without the opener, a new lesson's recorder would never find its lesson.
    expect(studioOf(mutated(PAGE, [["\n                    onOpen={() => void openRecorder()}", ""]]))).toEqual([{ ...STUDIO, onOpen: [] }]);
  });

  it("opening the recorder saves a never-saved lesson as a draft while the save buttons wait", () => {
    const page = parsePage(PAGE);
    expect(openerOf(page)).toEqual([{ async: true, statements: OPEN_RECORDER }]);
    // The save buttons wait on preparing (busy), as for a pick.
    expect(statementsOf(wizardOf(page), page).filter((statement) => statement.startsWith("const busy = "))).toEqual(["const busy = saving || uploading || preparing;"]);
    const GUARD = OPEN_RECORDER[0];
    // A draft for a saved lesson would save step 1 over it; with lecture video or uploads off there is nothing to record into;
    // beside a pick or a save in flight, a second save would race the first (that one makes the lesson itself).
    const loosened: readonly (readonly [string, string])[] = [
      ["!needsDraft || ", ""], ["!uploadOn || ", ""], ["!allowUploads || ", ""], [" || preparing", ""], [" || saving", ""],
    ];
    for (const [from, to] of loosened) {
      expect(openerOf(mutated(PAGE, [[GUARD, GUARD.replace(from, to)]]))[0].statements[0]).toBe(GUARD.replace(from, to));
    }
    // Preparing never set, the buttons would let a save race the draft; never cleared, they would wait for good; cleared after
    // the wizard closed, React would warn of a state change on a gone component.
    expect(openerOf(mutated(PAGE, [["    setPreparing(true);\n    await saveDraft(null);", "    await saveDraft(null);"]]))[0].statements)
      .toEqual(OPEN_RECORDER.filter((statement) => statement !== "setPreparing(true);"));
    expect(openerOf(mutated(PAGE, [["    if (openRef.current) setPreparing(false);\n", ""]]))[0].statements).toEqual(OPEN_RECORDER.slice(0, 3));
    expect(openerOf(mutated(PAGE, [["if (openRef.current) setPreparing(false);", "setPreparing(false);"]]))[0].statements[3]).toBe("setPreparing(false);");
    // Not waiting for the save, preparing would clear before the draft exists.
    expect(openerOf(mutated(PAGE, [["    await saveDraft(null);\n", "    void saveDraft(null);\n"]]))[0].statements[2]).toBe("void saveDraft(null);");
  });

  it("Record's switches to the link tab go through pickTab", () => {
    const page = parsePage(PAGE);
    const switches = studioOf(page).map(({ onReadyToLink, onVideoPosted }) => [...onReadyToLink, ...onVideoPosted]);
    expect(switches).toEqual([[...STUDIO.onReadyToLink, ...STUDIO.onVideoPosted]]);
    expect(switches.flat().filter((handler) => handler.includes("setVideoMode"))).toEqual([]);
    // A switch that set the mode itself would leave the follow free to move the tutor back off the link tab (pickTab marks it followed).
    expect(studioOf(mutated(PAGE, [["onReadyToLink={() => pickTab(\"youtube\")}", "onReadyToLink={() => setVideoMode(\"youtube\")}"]]))[0].onReadyToLink)
      .toEqual(["() => setVideoMode(\"youtube\")"]);
    expect(studioOf(mutated(PAGE, [["setYoutubeId(videoId); pickTab(\"youtube\"); }}", "setYoutubeId(videoId); setVideoMode(\"youtube\"); }}"]]))[0].onVideoPosted)
      .toEqual(["(videoId) => { setYoutubeId(videoId); setVideoMode(\"youtube\"); }"]);
  });
});
