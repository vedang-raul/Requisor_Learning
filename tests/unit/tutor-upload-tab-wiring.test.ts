// The Upload video tab's wiring in the lesson wizard (plan task 3.2b2, decisions 1, 2, 4 and 8, and the
// main session's overrides 4 and 6). Jest renders no page, so these tests read page.tsx with
// typescript, and each rule is shown to fail on mutated(): the built page with one change. The page's
// lines are checked, not run: the browser check (3.2e) runs them. 3.2c watches the lesson on step 5 too,
// follows its video on step 2 only, from a read sent since the wizard opened, and hands the tab keeps.
import { join } from "node:path";
import * as ts from "typescript";
import {
  ancestorsOf, attributesNamed, functionNamed, importedNames, mutated, nodesOf, ownerOf, parsePage, statementsOf, tagged, usesOf,
  written, writtenValue,
} from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");
const LEFT = String.fromCharCode(0x201c);
const RIGHT = String.fromCharCode(0x201d);
const BUMP = "setEditorEpoch((epoch) => epoch + 1)";

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The statements of the function with this name, declared once inside the named outer function. */
const bodyOf = (source: Source, outer: string, name: string): readonly string[] =>
  statementsOf(functionNamed(functionNamed(source, source, outer), source, name), source);
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));
/** Every use of a name in the wizard, as "owner: what uses it". */
const usesIn = (source: Source, name: string): readonly string[] =>
  usesOf(wizardOf(source), name).map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`);

/** The condition of the nearest && or ?: between a node and the container, as written; !(...) for a ?:'s else. */
function guardOf(node: ts.Node, container: ts.Node, source: Source): string | null {
  let child: ts.Node = node;
  for (const parent of ancestorsOf(node)) {
    if (parent === container) return null;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && child === parent.right) {
      return written(parent.left, source);
    }
    if (ts.isConditionalExpression(parent) && child !== parent.condition) {
      return child === parent.whenTrue ? written(parent.condition, source) : `!(${written(parent.condition, source)})`;
    }
    child = parent;
  }
  return null;
}

const HOOKS = [
  "const lectureVideo = useLectureVideo();",
  "const uploads = useUploads();",
  "const uploadOn = lectureVideo !== null && uploads !== null;",
  "const watchLesson = uploads?.watchLesson ?? null;",
];

/** Each hook call in the wizard, as the wizard's own statement that holds it, so a call under a condition or in a function shows. */
function hookSummary(source: Source) {
  const wizard = wizardOf(source);
  const body = wizard.body as ts.Block;
  const statements = statementsOf(wizard, source);
  const first = statements.indexOf(HOOKS[0]);
  return {
    calls: nodesOf(wizard).filter(ts.isCallExpression)
      .filter((call) => ["useLectureVideo", "useUploads"].includes(call.expression.getText(source)))
      .map((call) => written(ancestorsOf(call).find((parent) => parent.parent === body) ?? call, source)),
    declared: first < 0 ? [] : statements.slice(first, first + HOOKS.length),
    imported: [...importedNames(source, "@/components/tutor/lecture-video-context"), ...importedNames(source, "@/components/layout/uploads-provider")],
  };
}

/** How the wizard starts for a pick, and the two lines that read the uploads provider for its lesson. */
const START = [
  "const [savedHere, setSavedHere] = useState<Lesson | null>(null);",
  "const [draftMade, setDraftMade] = useState(false);",
  "const [preparing, setPreparing] = useState(false);",
  "const [durationTouched, setDurationTouched] = useState(false);",
  "const followedRef = useRef(false);",
  "const lessonEntry = uploads === null ? null : lessonEntryOf(uploads.state, wizardLessonId);",
  "const entries = uploads === null ? [] : uploadsOf(uploads.state, wizardLessonId);",
];
const startOf = (source: Source): readonly string[] => statementsOf(wizardOf(source), source)
  .filter((statement) => /^const (\[(savedHere|draftMade|preparing|durationTouched),|(followedRef|lessonEntry|entries) = )/.test(statement));
/** START as a mutant changes it. */
const startWith = (from: string, to: string): readonly string[] => START.map((line) => line.replace(from, to));

/** Each step-2 tab: the condition it shows under, if any, then its click. */
function tabsOf(source: Source): readonly string[] {
  const wizard = wizardOf(source);
  const list = tagged(wizard, source, "div").find((element) => attributesNamed(element, "role", source).some((role) => writtenValue(role, source) === "\"tablist\""));
  if (list === undefined) return [];
  return tagged(list.parent, source, "button").map((button) => {
    const click = attributesNamed(button, "onClick", source).map((attribute) => writtenValue(attribute, source))[0] ?? "no click";
    const guard = guardOf(button, list.parent, source);
    return guard === null ? click : `${guard}: ${click}`;
  });
}

const TABS = [
  "() => pickTab(\"youtube\")",
  "uploadOn: () => pickTab(\"upload\")",
  "() => pickTab(\"edit\")",
  "aiVideoAllowed: () => pickTab(\"ai\")",
  "!(aiVideoAllowed): no click",
  "() => pickTab(\"text\")",
  "() => pickTab(\"code\")",
];
const UPLOAD_TAB = "<button type=\"button\" role=\"tab\" aria-selected={videoMode === \"upload\"} onClick={() => pickTab(\"upload\")} "
  + "className={cn(\"flex items-center gap-1.5 rounded-lg px-3 py-1.5\", videoMode === \"upload\" ? \"bg-white text-zinc-900 shadow-sm\" : \"text-zinc-600\")}>"
  + "<Upload className=\"h-3.5 w-3.5\" />{CHOOSE_FRAME.tab}</button>";
/** The Upload tab's button as written. */
const uploadTabOf = (source: Source): readonly string[] => tagged(wizardOf(source), source, "button")
  .filter((button) => attributesNamed(button, "onClick", source).some((click) => writtenValue(click, source) === "() => pickTab(\"upload\")"))
  .map((button) => written(button.parent, source));

const OLD_INTRO = "\"Paste a YouTube link, record your video here, generate one with AI, write a text lesson, or write a live Python tutorial. You only need one.\"";
/** Each choice in the wizard between the new intro and another line, as written. */
const introOf = (source: Source): readonly string[] => nodesOf(wizardOf(source)).filter(ts.isConditionalExpression)
  .filter((choice) => written(choice.whenTrue, source) === "CHOOSE_FRAME.intro")
  .map((choice) => written(choice, source));

const TITLE = `savedLesson ? \`Edit ${LEFT}\${savedLesson.title}${RIGHT}\` : "New lesson"`;
/** What the header's title and pill read, the wizard's lines they follow, and who sets the lesson it saved. */
function headerSummary(source: Source) {
  const expressions = nodesOf(wizardOf(source)).filter(ts.isJsxExpression).flatMap(({ expression }) => (expression === undefined ? [] : [expression]));
  return {
    title: expressions.filter((expression) => written(expression, source).endsWith(": \"New lesson\"")).map((expression) => written(expression, source)),
    pill: expressions.filter((expression): expression is ts.BinaryExpression => ts.isBinaryExpression(expression)
      && written(expression.right, source).includes("{wasPublished ? \"Published\" : \"Draft\"}")).map((expression) => written(expression.left, source)),
    lines: statementsOf(wizardOf(source), source).filter((statement) => /^const (savedLesson|needsDraft|wasPublished) = /.test(statement)),
    saved: usesIn(source, "setSavedHere"),
    afterSave: bodyOf(source, "LessonWizard", "afterSave")[0],
  };
}
const HEADER = {
  title: [TITLE],
  pill: ["savedLesson"],
  lines: [
    "const savedLesson = lesson ?? savedHere;",
    "const needsDraft = savedLesson === null;",
    "const wasPublished = savedLesson !== null && savedLesson.published !== false;",
  ],
  saved: ["saveDraft: setSavedHere(draft)", "afterSave: setSavedHere(built)"],
  afterSave: "setSavedHere(built);",
};

const WATCH = "useEffect(() => { if (!watchLesson || !uploadOn || !allowUploads || (step !== \"video\" && step !== \"publish\")) return undefined; "
  + "return watchLesson(wizardLessonId); }, [watchLesson, uploadOn, allowUploads, step, wizardLessonId]);";
const FOLLOW = "useEffect(() => { if (followedRef.current || !uploadOn || step !== \"video\" || lessonEntry === null || lessonEntry.sentAt === null "
  + "|| lessonEntry.sentAt < openedAt) return; followedRef.current = true; const tab = videoTabFor(newestUpload(entries), lessonEntry.status); "
  + "if (tab !== null) setVideoMode(tab); });";
const OPENED = "const [openedAt] = useState(() => Date.now());";

/** The duration input's onChange, and every use of what it sets. */
const durationSummary = (source: Source) => ({
  change: tagged(wizardOf(source), source, "Input")
    .filter((input) => attributesNamed(input, "max", source).some((max) => writtenValue(max, source) === "\"1440\""))
    .flatMap((input) => attributesNamed(input, "onChange", source).map((change) => writtenValue(change, source))),
  touched: usesIn(source, "setDurationTouched"),
  read: usesIn(source, "durationTouched"),
});
const DURATION = {
  change: ["(e) => { setDuration(e.target.value); setDurationTouched(true); }"],
  touched: ["<Input onChange>: setDurationTouched(true)"],
  read: [
    "saveDraft: filledDuration(duration, durationTouched, seconds)",
    "prepareUpload: filledDuration(current, durationTouched, seconds)",
  ],
};

const SAVE_DRAFT_LESSON = [
  "if (!selected) return \"failed\";",
  "setSaving(true);",
  "try { const savedCourse = await upsertLesson(selected.slug, lesson, selected); if (!(await load(savedCourse.slug))) { "
    + "setItems((current) => mergeSavedTutorCourse(current, savedCourse)); setSelected(savedCourse); } return \"saved\"; } "
    + "catch (cause) { return failedSaveOutcome(cause); } finally { setSaving(false); }",
];
/** Where onSaveDraft and onReloadCourse go: TutorPage, then CourseEditor, then LessonsSection, then LessonWizard. */
function threadingOf(source: Source) {
  const handed = (owner: string, tag: string): readonly string[] => tagged(functionNamed(source, source, owner), source, tag)
    .flatMap((element) => ["onSaveDraft", "onReloadCourse"].flatMap((name) => attributesNamed(element, name, source).map((attribute) => `${name}=${writtenValue(attribute, source)}`)));
  return {
    page: handed("TutorPage", "CourseEditor"),
    editor: handed("CourseEditor", "LessonsSection"),
    section: handed("LessonsSection", "LessonWizard"),
    kept: statementsOf(wizardOf(source), source).filter((statement) => statement.includes("saveDraftRef") && !statement.startsWith("async function")),
    uses: usesIn(source, "onSaveDraft"),
  };
}
const THREADED = {
  page: ["onSaveDraft=aiDraft ? undefined : saveDraftLesson", "onReloadCourse=aiDraft ? undefined : reloadCourse"],
  editor: ["onSaveDraft=onSaveDraft", "onReloadCourse=onReloadCourse"],
  section: ["onSaveDraft=onSaveDraft ? saveWizardDraft : undefined", "onReloadCourse=onReloadCourse"],
  kept: ["const saveDraftRef = useRef(onSaveDraft);", "useEffect(() => { saveDraftRef.current = onSaveDraft; });"],
  uses: ["LessonWizard: useRef(onSaveDraft)", "LessonWizard: saveDraftRef.current = onSaveDraft"],
};

const SAVE_DRAFT = [
  "const saveLesson = saveDraftRef.current;",
  "if (!saveLesson) return \"failed\";",
  "const draft = draftLesson({ id: wizardLessonId, title, description, durationText: filledDuration(duration, durationTouched, seconds), section });",
  "const outcome = await saveLesson(draft);",
  "if (outcome === \"saved\" && openRef.current) { setSavedHere(draft); setDraftMade(true); }",
  "return outcome;",
];
const WRAPPER = [
  "if (!onSaveDraft) return \"failed\";",
  "const outcome = await onSaveDraft(lesson);",
  "if (outcome === \"saved\") setFormLessonId(lesson.id);",
  "return outcome;",
];

const ASK = "lessonHasVideo(savedLesson, lessonEntry?.status ?? null) ? () => askConfirm(REPLACE_QUESTION.message, "
  + "{ title: REPLACE_QUESTION.title, confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel }) : null";
const PICK_DEPS = {
  limits: "lectureVideo",
  lessonId: "wizardLessonId",
  readSeconds: "readVideoSeconds",
  onLength: "(seconds) => { setChosenSeconds(seconds); setDuration((current) => filledDuration(current, durationTouched, seconds)); }",
  isOpen: "() => openRef.current",
  askReplace: ASK,
  saveDraft: "needsDraft ? saveDraft : null",
  start: "uploads.start",
};
const PICK = [
  "if (preparing || saving || uploads === null || lectureVideo === null) return;",
  "setUploadCard(null);",
  "setFormError(null);",
  "setPreparing(true);",
  "const outcome = await run(...);",
  "if (!openRef.current) return;",
  "setPreparing(false);",
  "setUploadCard(cardOf(outcome));",
  "if (outcome.kind === \"draft_failed\") setHeld({ file, seconds: outcome.seconds });",
  "if (outcome.kind === \"start_failed\") setFormError(outcome.message);",
];
/** The file handler's statements, with the deps it hands chooseVideo or retryChosen read out by name, and its two callers. */
function pickSummary(source: Source) {
  const prepare = functionNamed(wizardOf(source), source, "prepareUpload");
  const deps = nodesOf(prepare).filter(ts.isCallExpression).filter((call) => call.expression.getText(source) === "run")
    .flatMap((call) => call.arguments.filter(ts.isObjectLiteralExpression))
    .flatMap((object) => object.properties.filter(ts.isPropertyAssignment).map((property) => [property.name.getText(source), written(property.initializer, source)] as const));
  return {
    statements: statementsOf(prepare, source).map((statement) => statement.replace(/^const outcome = await run\(.*\);$/, "const outcome = await run(...);")),
    deps: Object.fromEntries(deps),
    callers: wizardStatements(source, "const chooseFile").concat(wizardStatements(source, "const retryFile")),
  };
}
const CALLERS = [
  "const chooseFile = (file: File) => void prepareUpload(file, (deps) => chooseVideo(file, deps));",
  "const retryFile = () => { if (held) void prepareUpload(held.file, (deps) => retryChosen(held, deps)); };",
];

const PANEL_PROPS = [
  "frame=uploadTabFrame({ allowUploads, card: uploadCard, preparing, saving, savedLesson: savedLesson !== null, entries, lesson: lessonEntry })",
  "limits=lectureVideo",
  "now=Date.now()",
  "draftMade=draftMade",
  "lessonPublished=wasPublished",
  "keeps=video.keeps",
  "seconds=chosenSeconds",
  "onFile=chooseFile",
  "onRetry=retryFile",
  "onReload=() => void onReloadCourse?.()",
];
const NEXT = "{format === \"video\" && ( <Field label=\"Reading below the video (optional)\">";
/** The tab's element: the condition it shows under, its props, and what comes after it. */
const panelOf = (source: Source) => tagged(wizardOf(source), source, "UploadVideoTab").map((tab) => {
  const holder = ancestorsOf(tab).find(ts.isJsxExpression);
  const parent = holder?.parent;
  const siblings = parent !== undefined && ts.isJsxElement(parent) ? parent.children.filter((child) => !ts.isJsxText(child) || child.text.trim() !== "") : [];
  const next = holder === undefined ? undefined : siblings[siblings.indexOf(holder) + 1];
  return {
    guard: guardOf(tab, wizardOf(source), source),
    props: tab.attributes.properties.filter(ts.isJsxAttribute).map((attribute) => `${attribute.name.getText(source)}=${writtenValue(attribute, source)}`),
    next: next === undefined ? "" : written(next, source).slice(0, NEXT.length),
  };
});
const PANEL = [{ guard: "videoMode === \"upload\" && uploadOn", props: PANEL_PROPS, next: NEXT }];

describe("the Upload video tab in the lesson wizard", () => {
  it("the wizard calls useLectureVideo and useUploads on every render", () => {
    const summary = { calls: HOOKS.slice(0, 2), declared: HOOKS, imported: ["useLectureVideo", "useUploads"] };
    expect(hookSummary(parsePage(PAGE))).toEqual(summary);
    // Under a condition, the hooks' order would change between renders.
    expect(hookSummary(mutated(PAGE, [["const uploads = useUploads();", "const uploads = allowUploads ? useUploads() : null;"]])).calls)
      .toEqual([HOOKS[0], "const uploads = allowUploads ? useUploads() : null;"]);
    expect(hookSummary(mutated(PAGE, [["const lectureVideo = useLectureVideo();", "const lectureVideo = allowUploads && useLectureVideo();"]])).calls)
      .toEqual(["const lectureVideo = allowUploads && useLectureVideo();", HOOKS[1]]);
  });

  it("the wizard opens with no pick, draft or typed duration, and reads the provider by its own lesson id", () => {
    expect(startOf(parsePage(PAGE))).toEqual(START);
    const flips: readonly (readonly [from: string, to: string])[] = [
      // Touched from the start, the video's length would never fill the duration: a 42-minute file on a
      // new lesson would save 20 minutes.
      [START[3], START[3].replace("useState(false)", "useState(true)")],
      // Followed from the start, a reopened lesson whose video came from an upload would stay on YouTube link.
      [START[4], START[4].replace("useRef(false)", "useRef(true)")],
      // U2 and U6 f would say the automatic save made a lesson that was saved weeks ago.
      [START[1], START[1].replace("useState(false)", "useState(true)")],
      // Every pick would return at once, and busy would hold the footer's buttons off for every tutor.
      [START[2], START[2].replace("useState(false)", "useState(true)")],
      // Read by the lesson prop, a new lesson's entry and uploads are looked up under "": its upload stays at
      // U4's "uploaded", the tab never follows and U6 m never sees its video. Read only by the wizard's own
      // key (3.2a-L4), never by a plain index, which finds an id such as "constructor" on the prototype.
      ["lessonEntryOf(uploads.state, wizardLessonId)", "lessonEntryOf(uploads.state, lesson?.id ?? \"\")"],
      ["uploadsOf(uploads.state, wizardLessonId)", "uploadsOf(uploads.state, lesson?.id ?? \"\")"],
      ["lessonEntryOf(uploads.state, wizardLessonId)", "uploads.state.lessons[wizardLessonId] ?? null"],
    ];
    for (const [from, to] of flips) expect(startOf(mutated(PAGE, [[from, to]]))).toEqual(startWith(from, to));
  });

  it("the Upload tab sits between YouTube link and Record, only with lecture video on", () => {
    const page = parsePage(PAGE);
    expect(tabsOf(page)).toEqual(TABS);
    expect(uploadTabOf(page)).toEqual([UPLOAD_TAB]);
    // Without the guard, it would show with lecture video off.
    expect(tabsOf(mutated(PAGE, [["{uploadOn && (\n", "{(\n"]]))).toEqual([TABS[0], "() => pickTab(\"upload\")", ...TABS.slice(2)]);
  });

  it("every tab goes through pickTab", () => {
    expect(bodyOf(parsePage(PAGE), "LessonWizard", "pickTab")).toEqual(["followedRef.current = true;", "setVideoMode(mode);"]);
    // A tab that sets the mode itself would leave the follow free to move the tutor off it.
    expect(tabsOf(mutated(PAGE, [["onClick={() => pickTab(\"youtube\")}", "onClick={() => setVideoMode(\"youtube\")}"]])))
      .toEqual(["() => setVideoMode(\"youtube\")", ...TABS.slice(1)]);
  });

  it("the intro names uploading only with the tab", () => {
    expect(introOf(parsePage(PAGE))).toEqual([`uploadOn ? CHOOSE_FRAME.intro : ${OLD_INTRO}`]);
    expect(introOf(mutated(PAGE, [["{uploadOn ? CHOOSE_FRAME.intro :", "{allowUploads ? CHOOSE_FRAME.intro :"]]))).toEqual([`allowUploads ? CHOOSE_FRAME.intro : ${OLD_INTRO}`]);
  });

  it("the header and pill follow the automatic save", () => {
    expect(headerSummary(parsePage(PAGE))).toEqual(HEADER);
    // Following the lesson prop alone, a lesson the automatic save made would still read "New lesson".
    expect(headerSummary(mutated(PAGE, [["{savedLesson ? `Edit", "{lesson ? `Edit"]])).title).toEqual([TITLE.replace(/^savedLesson/, "lesson")]);
    expect(headerSummary(mutated(PAGE, [["{savedLesson && <span", "{lesson && <span"]])).pill).toEqual(["lesson"]);
    // A save the wizard didn't record leaves the header behind it.
    expect(headerSummary(mutated(PAGE, [["      setSavedHere(draft);\n", ""]])).saved).toEqual([HEADER.saved[1]]);
  });

  it("a full save that went through counts as saved, even when only its quiz or rubric save failed (R2)", () => {
    // afterSave runs only after the lesson save answered true (LessonsSection's onSave), so its first line
    // records the lesson: the wizard then makes no second draft, and its header and pill follow that save.
    const withoutRecord = headerSummary(mutated(PAGE, [["        setSavedHere(built);\n", ""]]));
    expect(withoutRecord.saved).toEqual([HEADER.saved[0]]);
    expect(withoutRecord.afterSave).toBe("setSavedAt(Date.now());");
    // Asking the lesson prop alone, a new lesson saved this way would make a second draft on the next pick.
    expect(headerSummary(mutated(PAGE, [["const needsDraft = savedLesson === null;", "const needsDraft = lesson === null;"]])).lines)
      .toEqual([HEADER.lines[0], "const needsDraft = lesson === null;", HEADER.lines[2]]);
    // And the pill would say Draft for a lesson that save published.
    expect(headerSummary(mutated(PAGE, [["const wasPublished = savedLesson !== null && savedLesson.published !== false;", "const wasPublished = lesson !== null && lesson.published !== false;"]])).lines)
      .toEqual([...HEADER.lines.slice(0, 2), "const wasPublished = lesson !== null && lesson.published !== false;"]);
  });

  it("the save buttons wait while preparing", () => {
    expect(wizardStatements(parsePage(PAGE), "const busy = ")).toEqual(["const busy = saving || uploading || preparing;"]);
    expect(wizardStatements(mutated(PAGE, [["const busy = saving || uploading || preparing;", "const busy = saving || uploading;"]]), "const busy = "))
      .toEqual(["const busy = saving || uploading;"]);
  });

  it("the wizard watches its lesson on steps 2 and 5", () => {
    const watches = (source: Source) => wizardStatements(source, "useEffect(").filter((statement) => statement.includes("watchLesson(wizardLessonId)"));
    expect(watches(parsePage(PAGE))).toEqual([WATCH]);
    // Without step 5, the publish row would read a status from whenever step 2 last showed, and a tutor who
    // jumps there from the tracker would get none.
    expect(watches(mutated(PAGE, [[" && step !== \"publish\")", ")"]]))).toEqual([WATCH.replace(" && step !== \"publish\"", "")]);
    // Off steps 2 and 5 it would keep reading the status, and without returning the unwatch, it would never stop.
    expect(watches(mutated(PAGE, [[" || (step !== \"video\" && step !== \"publish\")) return undefined;", ") return undefined;"]])))
      .toEqual([WATCH.replace(" || (step !== \"video\" && step !== \"publish\")", "")]);
    expect(watches(mutated(PAGE, [["return watchLesson(wizardLessonId);", "watchLesson(wizardLessonId); return undefined;"]])))
      .toEqual([WATCH.replace("return watchLesson(wizardLessonId);", "watchLesson(wizardLessonId); return undefined;")]);
  });

  it("the tab follows the lesson's video once, on step 2, after the first read answers", () => {
    const follows = (source: Source) => wizardStatements(source, "useEffect(").filter((statement) => statement.includes("videoTabFor("));
    expect(follows(parsePage(PAGE))).toEqual([FOLLOW]);
    // Before a read answers there's no source to follow, and the check says so. It also lets TypeScript narrow
    // sentAt for the open-time check: without it that check compares null, which still returns early at run
    // time (null counts as 0), so only this pin and the type-check catch its loss.
    expect(follows(mutated(PAGE, [[" || lessonEntry.sentAt === null", ""]]))).toEqual([FOLLOW.replace(" || lessonEntry.sentAt === null", "")]);
    // Off step 2, a text or code lesson opened on step 5 would follow to the Upload tab out of sight, and once
    // its video is ready its next save would make it a video lesson without U5's line ever showing.
    expect(follows(mutated(PAGE, [[" || step !== \"video\" || lessonEntry", " || lessonEntry"]]))).toEqual([FOLLOW.replace(" || step !== \"video\"", "")]);
    // The provider keeps a lesson's last read after its wizard closes, so a reopened wizard would follow the
    // status an earlier visit read: a lesson saved as Text over its live upload would open on U5.
    expect(follows(mutated(PAGE, [[" || lessonEntry.sentAt < openedAt", ""]]))).toEqual([FOLLOW.replace(" || lessonEntry.sentAt < openedAt", "")]);
    // Given the format again, a text or code lesson would keep its tab, and its upload would never show.
    expect(follows(mutated(PAGE, [["videoTabFor(newestUpload(entries), lessonEntry.status)", "videoTabFor(newestUpload(entries), lessonEntry.status, savedLesson?.format)"]])))
      .toEqual([FOLLOW.replace("lessonEntry.status)", "lessonEntry.status, savedLesson?.format)")]);
  });

  it("the wizard notes once when it opened, for the follow", () => {
    const opened = (source: Source) => statementsOf(wizardOf(source), source).filter((statement) => /^const (\[openedAt\]|openedAt) = /.test(statement));
    expect(opened(parsePage(PAGE))).toEqual([OPENED]);
    // Taken on every render, the time would be later than every read the render shows, so the tab would never follow.
    expect(opened(mutated(PAGE, [[OPENED, "const openedAt = Date.now();"]]))).toEqual(["const openedAt = Date.now();"]);
  });

  it("typing a duration stops the fill", () => {
    expect(durationSummary(parsePage(PAGE))).toEqual(DURATION);
    expect(durationSummary(mutated(PAGE, [["setDuration(e.target.value); setDurationTouched(true);", "setDuration(e.target.value);"]])))
      .toEqual({ ...DURATION, change: ["(e) => { setDuration(e.target.value); }"], touched: [] });
  });

  it("the automatic save goes through onSaveDraft, which closes nothing and sets no page error in saveDraftLesson's own body", () => {
    const page = parsePage(PAGE);
    expect(bodyOf(page, "TutorPage", "saveDraftLesson")).toEqual(SAVE_DRAFT_LESSON);
    expect(threadingOf(page)).toEqual(THREADED);
    // A page error beside U6 j would say it twice.
    expect(bodyOf(mutated(PAGE, [["    setSaving(true);\n    try {\n      const savedCourse", "    setSaving(true); setError(null);\n    try {\n      const savedCourse"]]), "TutorPage", "saveDraftLesson"))
      .toEqual([SAVE_DRAFT_LESSON[0], "setSaving(true);", "setError(null);", SAVE_DRAFT_LESSON[2]]);
    // updateLessons sets the page error and is the full save's path, not the automatic save's.
    expect(threadingOf(mutated(PAGE, [["onSaveDraft={aiDraft ? undefined : saveDraftLesson}", "onSaveDraft={aiDraft ? undefined : updateLessons}"]])).page)
      .toEqual(["onSaveDraft=aiDraft ? undefined : updateLessons", THREADED.page[1]]);
    // Kept from the render the file was picked in, the save could carry an older course revision.
    expect(threadingOf(mutated(PAGE, [["useEffect(() => { saveDraftRef.current = onSaveDraft; });", "useEffect(() => { saveDraftRef.current = onSaveDraft; }, []);"]])).kept)
      .toEqual([THREADED.kept[0], "useEffect(() => { saveDraftRef.current = onSaveDraft; }, []);"]);
  });

  it("the automatic save is one wizard function, used only for a never-saved lesson", () => {
    const page = parsePage(PAGE);
    expect(bodyOf(page, "LessonWizard", "saveDraft")).toEqual(SAVE_DRAFT);
    expect(usesIn(page, "saveDraft")).toEqual(["prepareUpload: needsDraft ? saveDraft : null"]);
    // Handed on for every lesson, it would save a saved lesson's step 1 over it as a draft.
    expect(usesIn(mutated(PAGE, [["saveDraft: needsDraft ? saveDraft : null,", "saveDraft,"]]), "saveDraft")).toEqual(["prepareUpload: saveDraft"]);
    // A save that answers after the wizard closed changes nothing on it.
    expect(bodyOf(mutated(PAGE, [["if (outcome === \"saved\" && openRef.current) {", "if (outcome === \"saved\") {"]]), "LessonWizard", "saveDraft")[4])
      .toBe("if (outcome === \"saved\") { setSavedHere(draft); setDraftMade(true); }");
  });

  it("deleting the draft the automatic save made closes the wizard", () => {
    // The wrapper notes the lesson as the form's own once its save went through; removeLesson then
    // closes the form for it (tutor-editor-key.test.ts pins removeLesson).
    expect(bodyOf(parsePage(PAGE), "LessonsSection", "saveWizardDraft")).toEqual(WRAPPER);
    expect(bodyOf(mutated(PAGE, [["    if (outcome === \"saved\") setFormLessonId(lesson.id);\n", ""]]), "LessonsSection", "saveWizardDraft"))
      .toEqual([WRAPPER[0], WRAPPER[1], WRAPPER[3]]);
    expect(bodyOf(mutated(PAGE, [["if (outcome === \"saved\") setFormLessonId", "setFormLessonId"]]), "LessonsSection", "saveWizardDraft"))
      .toEqual([WRAPPER[0], WRAPPER[1], "setFormLessonId(lesson.id);", WRAPPER[3]]);
    // Closing the form here would close the wizard the save was meant to keep open.
    expect(bodyOf(mutated(PAGE, [["if (outcome === \"saved\") setFormLessonId(lesson.id);", "if (outcome === \"saved\") { setFormLessonId(lesson.id); closeForm(); }"]]), "LessonsSection", "saveWizardDraft")[2])
      .toBe("if (outcome === \"saved\") { setFormLessonId(lesson.id); closeForm(); }");
  });

  it("Reload course bumps the editor epoch", () => {
    const page = parsePage(PAGE);
    expect(bodyOf(page, "TutorPage", "reloadCourse")).toEqual(["if (!selected) return;", `if (await load(selected.slug)) ${BUMP};`]);
    expect(panelOf(page).map(({ props }) => props.filter((prop) => prop.startsWith("onReload=")))).toEqual([["onReload=() => void onReloadCourse?.()"]]);
    expect(bodyOf(mutated(PAGE, [[`if (await load(selected.slug)) ${BUMP};`, `await load(selected.slug); ${BUMP};`]]), "TutorPage", "reloadCourse"))
      .toEqual(["if (!selected) return;", "await load(selected.slug);", `${BUMP};`]);
  });

  it("draws the tab before the reading field, only with lecture video on", () => {
    expect(panelOf(parsePage(PAGE))).toEqual(PANEL);
    expect(panelOf(mutated(PAGE, [["{videoMode === \"upload\" && uploadOn && (", "{videoMode === \"upload\" && ("]]))).toEqual([{ ...PANEL[0], guard: "videoMode === \"upload\"" }]);
    // Without keeps, U4 and U5 would never say what learners keep, or that a save switches the lesson.
    expect(panelOf(mutated(PAGE, [["\n                    keeps={video.keeps}", ""]]))).toEqual([{ ...PANEL[0], props: PANEL_PROPS.filter((prop) => prop !== "keeps=video.keeps") }]);
  });

  it("a pick clears the last card and red line, runs once at a time, and asks U6 m's question only for a lesson with a video", () => {
    const page = parsePage(PAGE);
    expect(pickSummary(page)).toEqual({ statements: PICK, deps: PICK_DEPS, callers: CALLERS });
    // A second pick while one prepares would start a second draft save beside the first.
    expect(pickSummary(mutated(PAGE, [["if (preparing || saving || uploads === null", "if (saving || uploads === null"]])).statements[0])
      .toBe("if (saving || uploads === null || lectureVideo === null) return;");
    // A card's Try again, or another file, while the page saves would send a draft beside that save: one
    // of the two is refused as stale, or the draft lands over the lesson that save just made.
    expect(pickSummary(mutated(PAGE, [["if (preparing || saving || uploads === null", "if (preparing || uploads === null"]])).statements[0])
      .toBe("if (preparing || uploads === null || lectureVideo === null) return;");
    // Cancel is "Keep the current video", the confirm is "Replace", never the other way round.
    expect(pickSummary(mutated(PAGE, [["confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel", "confirmLabel: REPLACE_QUESTION.cancel, cancelLabel: REPLACE_QUESTION.confirm"]])).deps.askReplace)
      .toBe(ASK.replace("confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel", "confirmLabel: REPLACE_QUESTION.cancel, cancelLabel: REPLACE_QUESTION.confirm"));
    // Never asked, a pick would replace a lesson's video silently.
    expect(pickSummary(mutated(PAGE, [["askReplace: lessonHasVideo(", "askReplace: null && lessonHasVideo("]])).deps.askReplace).toMatch(/^null && lessonHasVideo/);
  });

  it("the wizard knows when it has closed, on every mount", () => {
    const openLines = (source: Source) => statementsOf(wizardOf(source), source).filter((statement) => statement.includes("openRef = ") || statement.includes("openRef.current = true"));
    expect(openLines(parsePage(PAGE))).toEqual(["const openRef = useRef(false);", "useEffect(() => { openRef.current = true; return () => { openRef.current = false; }; }, []);"]);
    // Set only by useRef(true), Strict Mode's second mount would leave it false and every pick would read as closed.
    expect(openLines(mutated(PAGE, [["    openRef.current = true;\n    return", "    return"]]))).toEqual(["const openRef = useRef(false);"]);
  });
});
