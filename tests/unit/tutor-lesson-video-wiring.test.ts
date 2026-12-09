// What a lesson save sends for its video, as the lesson wizard wires it (plan task 3.2c). The wizard asks
// lessonVideoSave once per render, and buildLesson, the link check, the tracker, the gate, the refusal,
// step 2's publish row and the transcript all read that one answer, so a rule lives in one place:
// src/lib/courses/lesson-video.ts, which lesson-video.test.ts tests. Jest renders no page, so these tests
// read page.tsx with typescript, and each rule is shown to fail on mutated(): the built page with one
// change. The lines are checked, not run: the browser check (3.2e) runs them. 3.2d2 hands uploadUnderWay
// the render the provider follows, so a Try again on a failed first video makes the publish row wait.
import { join } from "node:path";
import * as ts from "typescript";
import { ancestorsOf, functionNamed, importedNames, mutated, nodesOf, parsePage, statementsOf, written } from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");
const DASH = String.fromCharCode(0x2014);

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The statements of the function with this name, declared once inside the wizard. */
const bodyOf = (source: Source, name: string): readonly string[] => statementsOf(functionNamed(wizardOf(source), source, name), source);
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));
/** Each const statement under root that declares this name, as written. */
const declared = (root: ts.Node, source: Source, name: string): readonly string[] => nodesOf(root).filter(ts.isVariableStatement)
  .filter((statement) => statement.declarationList.declarations.some((declaration) => declaration.name.getText(source) === name))
  .map((statement) => written(statement, source));

const WAS_PUBLISHED = "const wasPublished = savedLesson !== null && savedLesson.published !== false;";
const ON_ITS_WAY = "const videoOnItsWay = uploadOn && uploadUnderWay({ allowUploads, savedLesson: savedLesson !== null, entries, lesson: lessonEntry, renderSince });";
const VIDEO = "const video = lessonVideoSave({ tab: videoMode, uploadOn, allowUploads, saved: savedLesson, entry: lessonEntry, detectedId: detectedVideoId, "
  + "onItsWay: videoOnItsWay, remove: removal !== null, answeredSince: savedAt ?? openedAt, content: { body, bodyFileUrl, starterCode, language: codeLanguage } });";
const SAVED_AT = "const [savedAt, setSavedAt] = useState<number | null>(null);";

/** The two statements after wasPublished, how often the page calls the two helpers, and what it imports beside them. */
function answerSummary(source: Source) {
  const statements = statementsOf(wizardOf(source), source);
  const at = statements.indexOf(WAS_PUBLISHED);
  const calls = (name: string): number => nodesOf(source).filter(ts.isCallExpression).filter((call) => call.expression.getText(source) === name).length;
  return {
    after: at < 0 ? [] : statements.slice(at + 1, at + 3),
    calls: { lessonVideoSave: calls("lessonVideoSave"), uploadUnderWay: calls("uploadUnderWay") },
    imported: importedNames(source, "@/lib/courses/lesson-video"),
    utils: importedNames(source, "@/lib/utils"),
  };
}
const ANSWER = {
  after: [ON_ITS_WAY, VIDEO],
  calls: { lessonVideoSave: 1, uploadUnderWay: 1 },
  imported: ["lessonVideoSave", "transcriptToSave", "LESSON_VIDEO_WORDS"],
  // The placeholder is the save's to choose now, so the page no longer imports it (two imports name the module).
  utils: ["isLessonScheduled", "cn", "extractYouTubeId", "youTubeThumb"],
};

/** The fields the save sends for the video, which buildLesson must not write itself. */
const VIDEO_FIELDS: ReadonlySet<string> = new Set(["format", "youtubeId", "body", "bodyFileUrl", "starterCode", "language", "removeVideo"]);
/** buildLesson's returned object: its spreads, what follows the description, own properties named for the save's fields, and the thumbnail. */
function builtSummary(source: Source) {
  const built = functionNamed(wizardOf(source), source, "buildLesson");
  const properties: readonly ts.ObjectLiteralElementLike[] = nodesOf(built).filter(ts.isReturnStatement)
    .filter((statement) => ancestorsOf(statement).find((parent) => ts.isFunctionLike(parent)) === built)
    .flatMap(({ expression }) => (expression !== undefined && ts.isObjectLiteralExpression(expression) ? [...expression.properties] : []));
  const nameOf = (property: ts.ObjectLiteralElementLike): string => property.name?.getText(source) ?? "";
  const at = properties.findIndex((property) => nameOf(property) === "description");
  return {
    spreads: properties.filter(ts.isSpreadAssignment).map((property) => written(property, source)),
    afterDescription: at < 0 || at + 1 >= properties.length ? "" : written(properties[at + 1], source),
    own: properties.filter((property) => !ts.isSpreadAssignment(property) && VIDEO_FIELDS.has(nameOf(property))).map((property) => written(property, source)),
    thumbnail: properties.filter((property) => nameOf(property) === "thumbnailUrl").map((property) => written(property, source)),
  };
}
const BUILT = { spreads: ["...video.lesson"], afterDescription: "...video.lesson", own: [], thumbnail: ["thumbnailUrl: thumbnailUrl || undefined"] };

const LINK_CHECK = "if (video.choice === \"link\" && youtubeId.trim() && !detectedVideoId) throw new Error(\"Paste a valid YouTube URL or video ID (step 2).\");";

const CONTENT_OK = "const contentOk = video.contentOk;";
const TODAY_GATE = "const contentOk = format === \"video\" ? Boolean(detectedVideoId) : format === \"code-tutorial\" ? Boolean(body.trim() || starterCode.trim()) : Boolean(body.trim() || bodyFileUrl);";
const REFUSAL = "if (published && !contentOk) { throw new Error(video.refusal); }";
const TODAY_MESSAGE = `"Add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing ${DASH} or save it as a draft."`;
/** The gate, the tracker that ticks step 2 from it, the refusal, and any refusal words of the page's own. */
const gateSummary = (source: Source) => ({
  gate: wizardStatements(source, "const contentOk = "),
  tracker: declared(wizardOf(source), source, "completed"),
  refusal: bodyOf(source, "buildLesson").filter((statement) => statement.startsWith("if (published && !contentOk)")),
  words: nodesOf(source).filter(ts.isStringLiteral).filter((literal) => literal.text.includes("(step 2) before publishing")).map((literal) => literal.getText(source)),
});
const GATE = {
  gate: [CONTENT_OK],
  tracker: ["const completed = [ detailsOk, visited[1] && contentOk, visited[2] && assignmentOk, visited[3], false, ];"],
  refusal: [REFUSAL],
  words: [],
};

const CHECKLIST_TYPE = "{ label: string; ok: boolean; optional?: boolean; waiting?: boolean; step: number }[]";
const ROW = "{ ...video.row, ok: contentOk, step: 1 }";
const TODAY_ROW = "{ label: contentOk ? (format === \"video\" ? \"YouTube video\" : \"Text lesson\") : \"Video or text content\", ok: contentOk, step: 1 }";
const ROW_WORDS = ["item.waiting ? LESSON_VIDEO_WORDS.waiting : item.optional ? \"optional\" : \"missing\"", "item.waiting ? LESSON_VIDEO_WORDS.view : \"Add\""];
/** The checklist's item type and step 2's row, and the outermost choices that word a row that isn't met and its link. */
function checklistSummary(source: Source) {
  const wizard = wizardOf(source);
  const [list] = nodesOf(wizard).filter(ts.isVariableDeclaration).filter((declaration) => declaration.name.getText(source) === "checklist");
  const items = list?.initializer !== undefined && ts.isArrayLiteralExpression(list.initializer) ? list.initializer.elements : [];
  return {
    type: list?.type === undefined ? "" : written(list.type, source),
    row: items.length > 1 ? written(items[1], source) : "",
    words: nodesOf(wizard).filter(ts.isConditionalExpression).filter((choice) => !ts.isConditionalExpression(choice.parent))
      .map((choice) => written(choice, source)).filter((choice) => choice.includes("\"missing\"") || choice.endsWith(": \"Add\"")),
  };
}

const NEXT_TRANSCRIPT = "const nextTranscript = transcriptToSave(video.transcript, transcript, savedTranscript);";
const TODAY_TRANSCRIPT = "const nextTranscript = built.format === \"video\" ? transcript.trim() : \"\";";
const CHANGED = "const transcriptChanged = nextTranscript !== savedTranscript.trim();";
/** What a save sends as the transcript, and when it sends one. */
const transcriptLines = (source: Source): readonly string[] => {
  const saving = functionNamed(wizardOf(source), source, "save");
  return [...declared(saving, source, "nextTranscript"), ...declared(saving, source, "transcriptChanged")];
};

describe("what a lesson save sends for its video, in the lesson wizard", () => {
  it("the wizard works out what a save sends once per render", () => {
    expect(answerSummary(parsePage(PAGE))).toEqual(ANSWER);
    // With lecture video off the wizard knows nothing of uploads.
    expect(answerSummary(mutated(PAGE, [["const videoOnItsWay = uploadOn && uploadUnderWay(", "const videoOnItsWay = uploadUnderWay("]])).after)
      .toEqual([ON_ITS_WAY.replace("uploadOn && ", ""), VIDEO]);
    // Asking the lesson prop alone, a new lesson whose full save went through but whose quiz save failed
    // would read as never saved, and the Upload tab's next save would make its text a placeholder video.
    expect(answerSummary(mutated(PAGE, [["saved: savedLesson, entry", "saved: lesson, entry"]])).after).toEqual([ON_ITS_WAY, VIDEO.replace("saved: savedLesson", "saved: lesson")]);
    // Without the provider's read, a video that went live after the course loaded would never count, and a
    // read that found none would lose to the course read's media.
    expect(answerSummary(mutated(PAGE, [["entry: lessonEntry, detectedId", "entry: null, detectedId"]])).after).toEqual([ON_ITS_WAY, VIDEO.replace("entry: lessonEntry", "entry: null")]);
    // Without the followed render, a Try again on a failed first video would leave the row unmet until the next read.
    expect(answerSummary(mutated(PAGE, [["lesson: lessonEntry, renderSince });", "lesson: lessonEntry, renderSince: null });"]])).after)
      .toEqual([ON_ITS_WAY.replace("renderSince })", "renderSince: null })"), VIDEO]);
    // Without the course's say, an unsaved AI draft's Record tab would make an upload save and drop a link typed in
    // the link tab (3.3a's review, R3).
    expect(answerSummary(mutated(PAGE, [["uploadOn, allowUploads, saved", "uploadOn, saved"]])).after).toEqual([ON_ITS_WAY, VIDEO.replace("allowUploads, ", "")]);
    // Asked of the mark itself, a Remove that has lapsed (another video is on its way) would still remove at the save
    // (plan task 3.2d4a).
    expect(answerSummary(mutated(PAGE, [["remove: removal !== null", "remove: videoRemoval !== null"]])).after)
      .toEqual([ON_ITS_WAY, VIDEO.replace("remove: removal !== null", "remove: videoRemoval !== null")]);
    // Never asked, a chosen Remove would remove nothing: the save would keep the video the card says it removes.
    expect(answerSummary(mutated(PAGE, [["remove: removal !== null", "remove: false"]])).after).toEqual([ON_ITS_WAY, VIDEO.replace("remove: removal !== null", "remove: false")]);
  });

  it("the save sets aside a read sent before the wizard opened or last saved", () => {
    const source = parsePage(PAGE);
    expect(wizardStatements(source, "const [savedAt")).toEqual([SAVED_AT]);
    expect(bodyOf(source, "afterSave").slice(0, 2)).toEqual(["setSavedHere(built);", "setSavedAt(Date.now());"]);
    // From the open time alone, a Text save that unlinked a live upload would leave the old 'live and ready'
    // read in charge until the next one: the Upload tab's save would make the lesson a video with no video.
    expect(answerSummary(mutated(PAGE, [["answeredSince: savedAt ?? openedAt", "answeredSince: openedAt"]])).after)
      .toEqual([ON_ITS_WAY, VIDEO.replace("savedAt ?? openedAt", "openedAt")]);
    // Not noted, the save time stays null, which is the same mistake.
    expect(bodyOf(mutated(PAGE, [["        setSavedAt(Date.now());\n", ""]]), "afterSave")[1]).toBe("if (built.removeVideo === true) videoRemoved();");
  });

  it("buildLesson takes the lesson's format and video fields from the save", () => {
    expect(builtSummary(parsePage(PAGE))).toEqual(BUILT);
    // A field of its own after the spread would win over the save: a typed link over the video an Upload-tab
    // save keeps, or a video format for a text lesson whose upload isn't ready.
    expect(builtSummary(mutated(PAGE, [["...video.lesson,\n", "...video.lesson,\n      youtubeId: detectedVideoId ?? \"REPLACE_ME\",\n"]])).own)
      .toEqual(["youtubeId: detectedVideoId ?? \"REPLACE_ME\""]);
    expect(builtSummary(mutated(PAGE, [["...video.lesson,\n", "...video.lesson, format,\n"]])).own).toEqual(["format"]);
    // An order of its own would have every save remove the lesson's uploaded video, asked or not (plan task 3.2d4a).
    expect(builtSummary(mutated(PAGE, [["...video.lesson,\n", "...video.lesson,\n      removeVideo: true,\n"]])).own).toEqual(["removeVideo: true"]);
    // Without the spread, the lesson would carry no format and no video.
    expect(builtSummary(mutated(PAGE, [["      ...video.lesson,\n", ""]]))).toMatchObject({ spreads: [], afterDescription: "durationMin: lessonMinutes(duration)" });
  });

  it("a typed link is checked only when the link tab saves", () => {
    const linkChecks = (source: Source) => bodyOf(source, "buildLesson").filter((statement) => statement.includes("Paste a valid YouTube URL"));
    expect(linkChecks(parsePage(PAGE))).toEqual([LINK_CHECK]);
    // Checked on the format, a link left half typed would stop an Upload-tab save, which drops that link.
    expect(linkChecks(mutated(PAGE, [["if (video.choice === \"link\" && youtubeId", "if (format === \"video\" && youtubeId"]])))
      .toEqual([LINK_CHECK.replace("video.choice === \"link\"", "format === \"video\"")]);
  });

  it("the tracker, the gate and the refusal read the save", () => {
    expect(gateSummary(parsePage(PAGE))).toEqual(GATE);
    // Today's gate counts a YouTube id only: a ready upload would never count, and step 2 would never tick for it.
    expect(gateSummary(mutated(PAGE, [[CONTENT_OK, TODAY_GATE]])).gate).toEqual([TODAY_GATE]);
    // Today's message names no upload, and never says the video is still processing.
    expect(gateSummary(mutated(PAGE, [["throw new Error(video.refusal);", `throw new Error(${TODAY_MESSAGE});`]])))
      .toMatchObject({ refusal: [REFUSAL.replace("video.refusal", TODAY_MESSAGE)], words: [TODAY_MESSAGE] });
  });

  it("step 2's checklist row comes from the save, and a waiting row says waiting and View", () => {
    expect(checklistSummary(parsePage(PAGE))).toEqual({ type: CHECKLIST_TYPE, row: ROW, words: ROW_WORDS });
    // Today's row knows no upload: a ready one would read "YouTube video", and one on its way "Video or text content".
    expect(checklistSummary(mutated(PAGE, [[ROW, TODAY_ROW]])).row).toBe(TODAY_ROW);
    // A waiting row reading "missing" or "Add" would say the video isn't there while it processes (U7: waiting, View).
    expect(checklistSummary(mutated(PAGE, [["item.waiting ? LESSON_VIDEO_WORDS.waiting : item.optional", "item.optional"]])).words)
      .toEqual([ROW_WORDS[0].replace("item.waiting ? LESSON_VIDEO_WORDS.waiting : ", ""), ROW_WORDS[1]]);
    expect(checklistSummary(mutated(PAGE, [["item.waiting ? LESSON_VIDEO_WORDS.view : \"Add\"", "\"Add\""]])).words).toEqual([ROW_WORDS[0]]);
  });

  it("the transcript follows the save's rule", () => {
    expect(transcriptLines(parsePage(PAGE))).toEqual([NEXT_TRANSCRIPT, CHANGED]);
    // Today's rule sends the box's text for any video save: from the Upload tab, a transcript typed for a link
    // the tab dropped would be saved, and once an upload is ready a YouTube transcript would come back.
    expect(transcriptLines(mutated(PAGE, [[NEXT_TRANSCRIPT, TODAY_TRANSCRIPT]]))).toEqual([TODAY_TRANSCRIPT, CHANGED]);
  });
});
