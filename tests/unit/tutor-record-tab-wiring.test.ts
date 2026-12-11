// The Record tab's wiring in the lesson wizard (plan task 3.3a, decisions 9 to 11). With lecture video on, the tab
// hands the recorder the wizard's lesson id and whether the lesson as saved has a YouTube video, and opening the
// recorder saves a never-saved lesson as a draft while the recorder's tab opens at once from its link (a window
// opened after a wait is blocked as a pop-up). Record's switches to the link tab go through pickTab, as every tab
// does. Jest renders no page, so these tests read page.tsx with typescript, and each rule is shown to fail on
// mutated(): the built page with one change. The browser check runs the lines. 3.3b hands the tab a box for the
// lesson's recording, drawn in the launcher's place from the lesson's status, and keeps what the opener's draft save
// came to, for the card a failed one leaves. Since the owner's ask of 10 Dec (a trim for recorded video), the box's
// ready recording is the Upload tab's ready box (frames E3 and C1 b), so it gets what U5 gets: the render the wizard
// asked for, Edit video's opener with the editor's guard, E4's Try again and limit, Remove's lines and handlers, and
// the one Captions area both tabs show.
import { join } from "node:path";
import * as ts from "typescript";
import {
  attributesNamed, functionNamed, functionsNamed, importedNames, mutated, ownerOf, parsePage, statementsOf, tagged, usesOf, written, writtenValue,
} from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
const STUDIO_PROPS = ["lessonId", "savedYoutube", "onOpen", "onReadyToLink", "onVideoPosted", "box"] as const;
/** The Record tab's element: the props this task wires, as written, and none twice. */
const studioOf = (source: Source) => tagged(wizardOf(source), source, "RecordStudio").map((element) =>
  Object.fromEntries(STUDIO_PROPS.map((name) => [name, attributesNamed(element, name, source).map((attribute) => writtenValue(attribute, source))])));
/**
 * The box for the lesson's recording (plan task 3.3b): the tab's frame from the status read, and the wizard's own handlers.
 * Changed on purpose for the owner's ask of 10 Dec (a trim for recorded video): the box ended at onReload, which left the
 * ready recording no Edit video, no new-version states, no Remove and no Captions area. It now also gets, as U5 does, the
 * render the wizard asked for, the wizard's render time, the one Captions area, E4's limit and Try again, Edit video's
 * opener, Remove's lines, Remove and Keep the video.
 */
const BOX = "uploadOn ? (link) => recordTabVideo({ frame: recordTabFrame({ allowUploads, savedLesson: savedLesson !== null, card: recordCard, lesson: lessonEntry, renderSince }), "
  + "link, draftMade, lessonPublished: wasPublished, keeps: video.keeps, busy: busy || tryingAgain, discarding, "
  + "onRemove: (assetId) => void cancelUpload(assetId), onRetryDraft: () => void openRecorder(), onReload: () => void onReloadCourse?.(), "
  + "now: Date.now(), captions: captionsArea, versionLimit, onTryVersionAgain: (assetId) => void tryVersionAgain(assetId), "
  + "onEditVideo: (assetId) => setEditingAsset((open) => open ?? assetId), removing: removal === \"remove\" ? removingLines(uploadedVideo) : null, "
  + "onRemoveVideo: () => void askRemove(), onKeepVideo: keepVideo }) : undefined";
const STUDIO = {
  lessonId: ["uploadOn && allowUploads ? wizardLessonId : undefined"],
  savedYoutube: ["savedYoutubeVideo(savedLesson)"],
  onOpen: ["() => void openRecorder()"],
  onReadyToLink: ["() => pickTab(\"youtube\")"],
  onVideoPosted: ["(videoId) => { setYoutubeId(videoId); pickTab(\"youtube\"); }"],
  box: [BOX],
};

const OPEN_RECORDER = [
  "if (!needsDraft || !uploadOn || !allowUploads || preparing || saving) return;",
  "setPreparing(true);",
  "const outcome = await saveDraft(null);",
  "if (!openRef.current) return;",
  "setPreparing(false);",
  "setRecordCard(recordCardOf(outcome));",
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
    // The plan's rule for the link (task 3.3, "The link"): it carries the lesson id only while lecture video is on and the
    // course takes uploads. Handed the id with lecture video off, the launcher would lose its YouTube steps. In an unsaved
    // AI-draft course the off state draws no link since 3.3b, so there the pin only keeps the plan's rule.
    expect(studioOf(mutated(PAGE, [["lessonId={uploadOn && allowUploads ? wizardLessonId : undefined}", "lessonId={uploadOn ? wizardLessonId : undefined}"]])))
      .toEqual([{ ...STUDIO, lessonId: ["uploadOn ? wizardLessonId : undefined"] }]);
    expect(studioOf(mutated(PAGE, [["lessonId={uploadOn && allowUploads ? wizardLessonId : undefined}", "lessonId={wizardLessonId}"]])))
      .toEqual([{ ...STUDIO, lessonId: ["wizardLessonId"] }]);
    // Read from the lesson prop alone, a lesson the automatic save made would never ask; asked of the link tab's field, a
    // link typed since would ask about a video learners don't see.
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
    const SAVE = "    const outcome = await saveDraft(null);";
    const KEEP = "    setRecordCard(recordCardOf(outcome));";
    const without = (line: string): readonly string[] => OPEN_RECORDER.filter((statement) => statement !== line);
    expect(openerOf(mutated(PAGE, [[`    setPreparing(true);\n${SAVE}`, SAVE]]))[0].statements).toEqual(without("setPreparing(true);"));
    expect(openerOf(mutated(PAGE, [[`    setPreparing(false);\n${KEEP}`, KEEP]]))[0].statements).toEqual(without("setPreparing(false);"));
    expect(openerOf(mutated(PAGE, [[`${SAVE}\n    if (!openRef.current) return;`, SAVE]]))[0].statements).toEqual(without("if (!openRef.current) return;"));
    // Not waiting for the save, preparing would clear before the draft exists, and there would be no outcome to keep.
    expect(openerOf(mutated(PAGE, [["const outcome = await saveDraft(null);", "const outcome = saveDraft(null);"]]))[0].statements[2]).toBe("const outcome = saveDraft(null);");
    // The outcome dropped, a failed save would show nothing on the Record tab (plan task 3.3b); a card for every outcome
    // would say the draft couldn't be saved over a lesson the save had just made.
    expect(openerOf(mutated(PAGE, [[`${KEEP}\n`, ""]]))[0].statements).toEqual(OPEN_RECORDER.slice(0, 5));
    expect(openerOf(mutated(PAGE, [["setRecordCard(recordCardOf(outcome));", "setRecordCard({ stale: false });"]]))[0].statements[5]).toBe("setRecordCard({ stale: false });");
  });

  it("the wizard hands the Record tab its frame and keeps the opener's outcome for the card", () => {
    const page = parsePage(PAGE);
    expect(studioOf(page).map(({ box }) => box)).toEqual([[BOX]]);
    // The view and the frame come from their own modules; RecordCard is a type, which the list leaves out.
    expect(importedNames(page, "@/components/tutor/record-tab-video")).toEqual(["recordTabVideo"]);
    expect(importedNames(page, "@/lib/uploads/record-tab-frame")).toEqual(["recordCardOf", "recordTabFrame"]);
    // The card is kept beside the Upload tab's, and only the opener sets it: the frame drops it once the lesson is saved.
    const cardOf = (source: Source) => ({
      state: statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith("const [recordCard")),
      set: usesOf(wizardOf(source), "setRecordCard").map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`),
    });
    expect(cardOf(page)).toEqual({
      state: ["const [recordCard, setRecordCard] = useState<RecordCard | null>(null);"], set: ["openRecorder: setRecordCard(recordCardOf(outcome))"],
    });
    const boxWith = (changes: readonly (readonly [string, string])[]): string => studioOf(mutated(PAGE, changes))[0].box[0];
    // Handed over whatever lecture video says, the tab would draw the lesson's status with the pipeline off.
    expect(boxWith([["box={uploadOn ? (link) => recordTabVideo({", "box={(link) => recordTabVideo({"], [" }) : undefined}", " })}"]]))
      .toBe(BOX.replace("uploadOn ? ", "").replace(" : undefined", ""));
    // Read from the lesson prop alone, a lesson the wizard saved itself would keep a failed draft's card for good; with no
    // card, a failed draft save would show only in the recorder; and without the read, no recording would show.
    expect(boxWith([["savedLesson: savedLesson !== null, card", "savedLesson: lesson !== null, card"]])).toBe(BOX.replace("savedLesson !== null, card", "lesson !== null, card"));
    expect(boxWith([["card: recordCard, lesson", "card: null, lesson"]])).toBe(BOX.replace("card: recordCard", "card: null"));
    // The piece holds renderSince since the box hands the frame the render the wizard asked for (the owner's ask of 10 Dec).
    expect(boxWith([["card: recordCard, lesson: lessonEntry, renderSince })", "card: recordCard, lesson: null, renderSince })"]]))
      .toBe(BOX.replace("lesson: lessonEntry, renderSince })", "lesson: null, renderSince })"));
    // Try again saves the draft again through the opener, which opens no tab; and Remove is 3.2d2's, so its DELETE goes
    // first and a refused one says why in the red line.
    expect(boxWith([["onRetryDraft: () => void openRecorder()", "onRetryDraft: () => { window.open(link.href); }"]]))
      .toBe(BOX.replace("() => void openRecorder()", "() => { window.open(link.href); }"));
    expect(boxWith([["onRemove: (assetId) => void cancelUpload(assetId)", "onRemove: (assetId) => void uploads?.dismiss(assetId)"]]))
      .toBe(BOX.replace("void cancelUpload(assetId)", "void uploads?.dismiss(assetId)"));
    // Remove and the card's Try again wait on the page's own busy, so neither runs beside a save or a pick.
    expect(boxWith([["busy: busy || tryingAgain, discarding", "busy: tryingAgain, discarding"]])).toBe(BOX.replace("busy: busy || tryingAgain", "busy: tryingAgain"));
  });

  it("the ready recording is handed what U5 is: Edit video's opener, E4's Try again and limit, Remove and the one Captions area", () => {
    expect(studioOf(parsePage(PAGE)).map(({ box }) => box)).toEqual([[BOX]]);
    const changes: readonly (readonly [from: string, to: string])[] = [
      // Without the render the wizard asked for, E3 would wait for the next read after Save new version or E4's Try
      // again, and the Failed card's Try again could be pressed twice.
      ["card: recordCard, lesson: lessonEntry, renderSince })", "card: recordCard, lesson: lessonEntry })"],
      // Without the opener the box draws no Edit video, the gap the owner met in the demo; without the editor's guard, a
      // second Edit video under the open editor would send its cuts for another video.
      ["onEditVideo: (assetId) => setEditingAsset((open) => open ?? assetId), ", ""],
      ["setEditingAsset((open) => open ?? assetId), removing", "setEditingAsset(assetId), removing"],
      // U6 g's Try again would process a failed first video again, not the version.
      ["onTryVersionAgain: (assetId) => void tryVersionAgain(assetId)", "onTryVersionAgain: (assetId) => void tryAgain(assetId)"],
      // With no lines the Record tab would still read Ready after Remove (board 3.3b-L1); for any mark it would stand in
      // after a confirmed switch too, which has no Remove to undo.
      ["removing: removal === \"remove\" ? removingLines(uploadedVideo) : null", "removing: null"],
      ["removing: removal === \"remove\" ?", "removing: removal !== null ?"],
      // A Remove that marks the save without asking, and a Keep the video that asks to remove it again.
      ["onRemoveVideo: () => void askRemove()", "onRemoveVideo: () => setVideoRemoval(\"remove\")"],
      ["onKeepVideo: keepVideo", "onKeepVideo: () => void askRemove()"],
      // A recording's captions would be reached only from the Upload video tab, as before.
      ["captions: captionsArea", "captions: null"],
    ];
    const boxWith = (from: string, to: string): string => studioOf(mutated(PAGE, [[from, to]]))[0].box[0];
    expect(changes.map(([from, to]) => boxWith(from, to))).toEqual(changes.map(([from, to]) => BOX.replace(from, to)));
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
