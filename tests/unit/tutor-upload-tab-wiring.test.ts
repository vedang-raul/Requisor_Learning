// The Upload video tab's wiring in the lesson wizard (plan task 3.2b2, decisions 1, 2, 4 and 8, and the
// main session's overrides 4 and 6). Jest renders no page, so these tests read page.tsx with
// typescript, and each rule is shown to fail on mutated(): the built page with one change. The page's
// lines are checked, not run: the browser check (3.2e) runs them. 3.2c watches the lesson on step 5 too,
// follows its video on step 2 only, from a read sent since the wizard opened, and hands the tab keeps.
// 3.2d1 wires Retry, Cancel upload and OK to the provider, and has an end card's pick replace its upload.
// 3.2d2 wires Try again and Remove to the provider, has Replace video ask U6 m once before its pick, sends
// replaces from a replacement's pick and from U6 k's card, has a card's own pick carry on what the pick that left
// the card was for, and hands the frame the render the provider follows. 5.1g hands U5 the Captions area. E2e hands
// the tab E4's Try again and the day's limit it met (tutor-version-wiring.test.ts).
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
  "const renderSince = uploads === null ? null : renderSinceOf(uploads.state, wizardLessonId);",
];
const startOf = (source: Source): readonly string[] => statementsOf(wizardOf(source), source)
  .filter((statement) => /^const (\[(savedHere|draftMade|preparing|durationTouched),|(followedRef|lessonEntry|entries|renderSince) = )/.test(statement));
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
const REMOVAL_WATCH = "useEffect(() => (watchLesson && videoRemoval !== null ? watchLesson(wizardLessonId) : undefined), [watchLesson, videoRemoval, wizardLessonId]);";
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

/** U6 m's question, and when a pick asks it: only for a lesson learners would switch from (S1, 3.2d2). */
const ASK = [
  "const askToReplace = () => askConfirm(REPLACE_QUESTION.message, { title: REPLACE_QUESTION.title, confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel });",
  "const pickAsk = lessonHasVideo(savedLesson, lessonEntry?.status ?? null) ? askToReplace : null;",
];
const PICK_DEPS = {
  limits: "lectureVideo",
  lessonId: "wizardLessonId",
  readSeconds: "readVideoSeconds",
  onLength: "(seconds) => { setChosenSeconds(seconds); setDuration((current) => filledDuration(current, durationTouched, seconds)); }",
  isOpen: "() => openRef.current",
  askReplace: "pick.asked ? null : pickAsk",
  saveDraft: "needsDraft ? saveDraft : null",
  start: "uploads.start",
  replaces: "pick.replaces",
};
const PICK = [
  "if (preparing || saving || uploads === null || lectureVideo === null) return;",
  "setUploadCard(null);",
  "setFormError(null);",
  "setPreparing(true);",
  "const outcome = await run(...);",
  "if (!openRef.current) return;",
  "setPreparing(false);",
  "const card = cardOf(outcome);",
  "setUploadCard(card);",
  "setCardPick(card === null ? null : pick);",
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
    ask: wizardStatements(source, "const askToReplace").concat(wizardStatements(source, "const pickAsk")),
  };
}
const CALLERS = [
  "const chooseFile = (file: File) => void prepareUpload(file, (deps) => chooseVideo(file, deps), cardPick ?? { replaces: replacesOf(entries), asked: false });",
  "const retryFile = () => { if (held) void prepareUpload(held.file, (deps) => retryChosen(held, deps), { replaces: replacesOf(entries), asked: true }); };",
];

/**
 * The Captions area U5 is handed (plan task 5.1g), as the page writes it, on one line. Changed on purpose for the owner's ask
 * of 10 Dec (a trim for recorded video): the element was written inside this prop; it is now one const of the wizard's,
 * which the Record tab's ready recording is handed too (tutor-record-tab-wiring.test.ts), so the two can't differ. Changed on
 * purpose again for board row FB-LANGS (task D5, the main session's option (a) of task D6's note): the area is handed the
 * caption languages' two calls, without which it leaves the caption languages out, as while translation is off, so their
 * settings, lines and cards would never show.
 */
const CAPTIONS_AREA = "const captionsArea = ( <LessonCaptions lessonId={wizardLessonId} live={lessonEntry?.status?.live ?? null} readAt={lessonEntry?.sentAt ?? null} "
  + "now={Date.now()} waiting={busy || tryingAgain || discarding} confirmRemove={askRemoval} onReload={() => void onReloadCourse?.()} onEdit={(target) => setCaptionEdit((open) => open ?? target)} "
  + "languageRequests={CAPTION_LANGUAGE_REQUESTS} /> );";
const CAPTIONS_PROP = "captions=captionsArea";
const PANEL_PROPS = [
  "frame=uploadTabFrame({ allowUploads, card: uploadCard, preparing, saving, savedLesson: savedLesson !== null, entries, lesson: lessonEntry, renderSince })",
  "limits=lectureVideo",
  "now=Date.now()",
  "draftMade=draftMade",
  "lessonPublished=wasPublished",
  "keeps=video.keeps",
  CAPTIONS_PROP,
  "seconds=chosenSeconds",
  "versionLimit=versionLimit",
  "onTryVersionAgain=(assetId) => void tryVersionAgain(assetId)",
  "onFile=chooseFile",
  "onRetry=retryFile",
  "onReload=() => void onReloadCourse?.()",
  "onRetryUpload=retryUpload",
  "onCancelUpload=(assetId) => void cancelUpload(assetId)",
  "onDismiss=dismissUpload",
  "discarding=discarding",
  "onEditVideo=(assetId) => setEditingAsset((open) => open ?? assetId)",
  "removing=removal === \"remove\" ? removingLines(uploadedVideo) : null",
  "onRemoveVideo=() => void askRemove()",
  "onKeepVideo=keepVideo",
  "askReplace=askToReplace",
  "onReplaceFile=replaceFile",
  "onReplaceOther=replaceOtherFile",
  "onKeepOther=keepOther",
  "onTryAgain=(assetId) => void tryAgain(assetId)",
  "onRemove=(assetId) => void cancelUpload(assetId)",
  "busy=busy || tryingAgain",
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

/** Cancel upload's handler, a refused cancel's red line, Retry's and OK's handlers, what the tab is handed for them, and a pick's replaces. */
const CANCEL = [
  "if (uploads === null || discarding) return;",
  "setDiscarding(true);",
  "setFormError(null);",
  "const answer = await uploads.discard(assetId, wizardLessonId);",
  "if (!openRef.current) return;",
  "setDiscarding(false);",
  "if (answer !== \"discarded\") setFormError(DISCARD_REFUSED[answer]);",
];
const ACTION_LINES = [
  "const [discarding, setDiscarding] = useState(false);",
  "const retryUpload = (assetId: string) => { setFormError(null); uploads?.retry(assetId); };",
  "const dismissUpload = (assetId: string) => uploads?.dismiss(assetId);",
];
const ACTION_PROPS = ["onRetryUpload=retryUpload", "onCancelUpload=(assetId) => void cancelUpload(assetId)", "onDismiss=dismissUpload", "discarding=discarding"];
const actionsOf = (source: Source) => ({
  cancel: bodyOf(source, "LessonWizard", "cancelUpload"),
  lines: statementsOf(wizardOf(source), source).filter((statement) => /^const (\[discarding,|retryUpload = |dismissUpload = )/.test(statement)),
  props: panelOf(source).flatMap(({ props }) => props.filter((prop) => /^(onRetryUpload|onCancelUpload|onDismiss|discarding)=/.test(prop))),
  replaces: pickSummary(source).callers[0],
});
const ACTIONS = { cancel: CANCEL, lines: ACTION_LINES, props: ACTION_PROPS, replaces: CALLERS[0] };

/** 3.2d2's wiring: the replacement callers, Try again's handler and state, and what the tab is handed for them. */
const REPLACE_CALLERS = [
  "const replaceFile = (file: File, replaces: string | null, asked: boolean) => void prepareUpload(file, (deps) => chooseVideo(file, deps), { replaces, asked });",
  "const replaceOtherFile = (chosen: ChosenVideo, otherAssetId: string) => void prepareUpload(chosen.file, (deps) => replaceOther(chosen, otherAssetId, deps), { replaces: otherAssetId, asked: true });",
  "const keepOther = () => { setUploadCard(null); setCardPick(null); };",
];
const TRY_AGAIN = [
  "if (uploads === null || tryingAgain) return;",
  "setTryingAgain(true);",
  "setFormError(null);",
  "const outcome = await uploads.retryRender(assetId, wizardLessonId);",
  "if (!openRef.current) return;",
  "setTryingAgain(false);",
  "setFormError(tryAgainLine(outcome, Date.now()));",
];
const REPLACE_PROPS = PANEL_PROPS.slice(-7);
const replaceSummary = (source: Source) => ({
  callers: statementsOf(wizardOf(source), source).filter((statement) => /^const (replaceFile|replaceOtherFile|keepOther) = /.test(statement)),
  tryAgain: bodyOf(source, "LessonWizard", "tryAgain"),
  state: wizardStatements(source, "const [tryingAgain"),
  props: panelOf(source).flatMap(({ props }) => props.filter((prop) => /^(askReplace|onReplaceFile|onReplaceOther|onKeepOther|onTryAgain|onRemove|busy)=/.test(prop))),
  deps: [pickSummary(source).deps.askReplace, pickSummary(source).deps.replaces],
});
const REPLACING = {
  callers: REPLACE_CALLERS,
  tryAgain: TRY_AGAIN,
  state: ["const [tryingAgain, setTryingAgain] = useState(false);"],
  props: REPLACE_PROPS,
  deps: [PICK_DEPS.askReplace, PICK_DEPS.replaces],
};

/** What a card's own pick carries on (decision 5): the state, where it is set, and where it is read. */
const cardPickOf = (source: Source) => ({
  state: wizardStatements(source, "const [cardPick"),
  set: usesIn(source, "setCardPick"),
  read: usesIn(source, "cardPick"),
});
const CARD_PICK = {
  state: ["const [cardPick, setCardPick] = useState<PickPurpose | null>(null);"],
  set: ["prepareUpload: setCardPick(card === null ? null : pick)", "keepOther: setCardPick(null)"],
  read: ["chooseFile: cardPick ?? { replaces: replacesOf(entries), asked: false }"],
};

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
      // Followed under another id, a Try again's render would never show U4 until the next read (3.2d2).
      ["renderSinceOf(uploads.state, wizardLessonId)", "renderSinceOf(uploads.state, lesson?.id ?? \"\")"],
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
    // 3.2d4b asks there before a switch to another source, and undoes a switch on the way back to Upload video or Record:
    // tutor-video-removal-wiring.test.ts pins those lines.
    expect(bodyOf(parsePage(PAGE), "LessonWizard", "pickTab")).toEqual([
      "followedRef.current = true;",
      "const choice = tabPick(mode, removal, uploadedVideo);",
      "if (choice.kind === \"ask\") { if (!(await askRemoval(choice.question)) || !openRef.current) return; setVideoRemoval(\"switch\"); uploads?.pause(wizardLessonId); }",
      "if (choice.kind === \"undo\") { setVideoRemoval(null); uploads?.resume(wizardLessonId); }",
      "setVideoMode(mode);",
    ]);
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
    // The second effect is 3.2d4a's, which watches on every step while a removal is marked: tutor-video-removal-wiring.test.ts pins it.
    expect(watches(parsePage(PAGE))).toEqual([WATCH, REMOVAL_WATCH]);
    // Without step 5, the publish row would read a status from whenever step 2 last showed, and a tutor who
    // jumps there from the tracker would get none.
    expect(watches(mutated(PAGE, [[" && step !== \"publish\")", ")"]]))).toEqual([WATCH.replace(" && step !== \"publish\"", ""), REMOVAL_WATCH]);
    // Off steps 2 and 5 it would keep reading the status, and without returning the unwatch, it would never stop.
    expect(watches(mutated(PAGE, [[" || (step !== \"video\" && step !== \"publish\")) return undefined;", ") return undefined;"]])))
      .toEqual([WATCH.replace(" || (step !== \"video\" && step !== \"publish\")", ""), REMOVAL_WATCH]);
    expect(watches(mutated(PAGE, [["return watchLesson(wizardLessonId);", "watchLesson(wizardLessonId); return undefined;"]])))
      .toEqual([WATCH.replace("return watchLesson(wizardLessonId);", "watchLesson(wizardLessonId); return undefined;"), REMOVAL_WATCH]);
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
    // The pick and the recorder's opener (plan task 3.3a), each only for a never-saved lesson.
    expect(usesIn(page, "saveDraft")).toEqual(["openRecorder: saveDraft(null)", "prepareUpload: needsDraft ? saveDraft : null"]);
    // Handed on for every lesson, it would save a saved lesson's step 1 over it as a draft.
    expect(usesIn(mutated(PAGE, [["saveDraft: needsDraft ? saveDraft : null,", "saveDraft,"]]), "saveDraft")).toEqual(["openRecorder: saveDraft(null)", "prepareUpload: saveDraft"]);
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

  it("the ready card is handed the captions area for the wizard's own lesson, its last status read, U5's own wait and the wizard's confirm box", () => {
    // The wizard's one area, then what the tab is handed.
    const captionsOf = (source: Source): readonly string[] => [
      ...wizardStatements(source, "const captionsArea = "), ...panelOf(source).flatMap(({ props }) => props.filter((prop) => prop.startsWith("captions="))),
    ];
    const page = parsePage(PAGE);
    expect(captionsOf(page)).toEqual([CAPTIONS_AREA, CAPTIONS_PROP]);
    expect(tagged(wizardOf(page), page, "LessonCaptions").length).toBe(1);
    expect(importedNames(page, "@/components/tutor/lesson-captions")).toEqual(["LessonCaptions"]);
    // The caption languages' two calls, from their own module (FB-LANGS, task D5).
    expect(importedNames(page, "@/lib/captions/caption-language-requests")).toEqual(["CAPTION_LANGUAGE_REQUESTS"]);
    // An area of its own, or none, and U5 would no longer show the one the Record tab shows.
    expect(captionsOf(mutated(PAGE, [["captions={captionsArea}", "captions={null}"]]))).toEqual([CAPTIONS_AREA, "captions=null"]);
    const changed = (from: string, to: string): readonly string[] => captionsOf(mutated(PAGE, [[from, to]]));
    const changes: readonly (readonly [from: string, to: string])[] = [
      // With no live video the area would never show, and with no read time no read would reach its rules.
      ["live={lessonEntry?.status?.live ?? null}", "live={null}"],
      ["readAt={lessonEntry?.sentAt ?? null}", "readAt={null}"],
      // U5's own wait: the page saves, Try again's call is out, or a Cancel's is.
      ["waiting={busy || tryingAgain || discarding}", "waiting={false}"],
      ["waiting={busy || tryingAgain || discarding}", "waiting={busy}"],
      // Remove would not ask C5's question.
      ["confirmRemove={askRemoval}", "confirmRemove={async () => true}"],
      // With no calls the area leaves the caption languages out, even with translation on (FB-LANGS, task D5).
      ["languageRequests={CAPTION_LANGUAGE_REQUESTS}", "languageRequests={undefined}"],
    ];
    expect(changes.map(([from, to]) => changed(from, to))).toEqual(changes.map(([from, to]) => [CAPTIONS_AREA.replace(from, to), CAPTIONS_PROP]));
    // A lesson the automatic save made has no lesson prop, so its captions would go under no id. The piece holds the
    // line before too, so it stays one of a kind if another element is handed the same id.
    expect(changed("<LessonCaptions\n      lessonId={wizardLessonId}", "<LessonCaptions\n      lessonId={lesson?.id ?? \"\"}"))
      .toEqual([CAPTIONS_AREA.replace("lessonId={wizardLessonId}", "lessonId={lesson?.id ?? \"\"}"), CAPTIONS_PROP]);
  });

  it("a pick clears the last card and red line, runs once at a time, and asks U6 m's question only for a lesson with a video", () => {
    const page = parsePage(PAGE);
    expect(pickSummary(page)).toEqual({ statements: PICK, deps: PICK_DEPS, callers: CALLERS, ask: ASK });
    // A second pick while one prepares would start a second draft save beside the first.
    expect(pickSummary(mutated(PAGE, [["if (preparing || saving || uploads === null", "if (saving || uploads === null"]])).statements[0])
      .toBe("if (saving || uploads === null || lectureVideo === null) return;");
    // A card's Try again, or another file, while the page saves would send a draft beside that save: one
    // of the two is refused as stale, or the draft lands over the lesson that save just made.
    expect(pickSummary(mutated(PAGE, [["if (preparing || saving || uploads === null", "if (preparing || uploads === null"]])).statements[0])
      .toBe("if (preparing || uploads === null || lectureVideo === null) return;");
    // Cancel is "Keep the current video", the confirm is "Replace", never the other way round.
    expect(pickSummary(mutated(PAGE, [["confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel", "confirmLabel: REPLACE_QUESTION.cancel, cancelLabel: REPLACE_QUESTION.confirm"]])).ask[0])
      .toBe(ASK[0].replace("confirmLabel: REPLACE_QUESTION.confirm, cancelLabel: REPLACE_QUESTION.cancel", "confirmLabel: REPLACE_QUESTION.cancel, cancelLabel: REPLACE_QUESTION.confirm"));
    // Never asked, a pick would replace a lesson's video silently; asked for any lesson, every first video would ask.
    expect(pickSummary(mutated(PAGE, [["const pickAsk = lessonHasVideo(", "const pickAsk = null && lessonHasVideo("]])).ask[1]).toMatch(/^const pickAsk = null && lessonHasVideo/);
    expect(pickSummary(mutated(PAGE, [["? askToReplace : null;", "? askToReplace : askToReplace;"]])).ask[1]).toMatch(/\? askToReplace : askToReplace;$/);
    // A plain pick taken as asked already, or a pick that never asks, would replace a video silently too.
    expect(pickSummary(mutated(PAGE, [["cardPick ?? { replaces: replacesOf(entries), asked: false }", "cardPick ?? { replaces: replacesOf(entries), asked: true }"]])).callers[0])
      .toBe(CALLERS[0].replace("asked: false", "asked: true"));
    expect(pickSummary(mutated(PAGE, [["askReplace: pick.asked ? null : pickAsk,", "askReplace: null,"]])).deps.askReplace).toBe("null");
  });

  it("Retry, Cancel upload and OK reach the provider; a refused cancel shows in the red line; an end card's pick sends its asset as replaces", () => {
    expect(actionsOf(parsePage(PAGE))).toEqual(ACTIONS);
    // A refused cancel that set no red line would leave the tutor thinking the upload had gone while it runs on.
    expect(actionsOf(mutated(PAGE, [["    if (answer !== \"discarded\") setFormError(DISCARD_REFUSED[answer]);\n", ""]])).cancel).toEqual(CANCEL.slice(0, -1));
    // Discarded under the lesson prop's id, a new lesson's status wouldn't be read again after the DELETE.
    expect(actionsOf(mutated(PAGE, [["uploads.discard(assetId, wizardLessonId)", "uploads.discard(assetId, lesson?.id ?? \"\")"]])).cancel[3])
      .toBe("const answer = await uploads.discard(assetId, lesson?.id ?? \"\");");
    // A second Cancel while the first is out would send a second DELETE.
    expect(actionsOf(mutated(PAGE, [["if (uploads === null || discarding) return;", "if (uploads === null) return;"]])).cancel[0]).toBe("if (uploads === null) return;");
    // Retry restarts the upload; wired to OK's call, it would drop it instead.
    expect(actionsOf(mutated(PAGE, [["uploads?.retry(assetId); };", "uploads?.dismiss(assetId); };"]])).lines[1])
      .toBe("const retryUpload = (assetId: string) => { setFormError(null); uploads?.dismiss(assetId); };");
    // OK that never reached the provider would leave the end card up for good, and a Cancel the tab can't
    // call would leave U2 and U6 d without one.
    expect(actionsOf(mutated(PAGE, [["onDismiss={dismissUpload}", "onDismiss={() => undefined}"]])).props).toEqual([ACTION_PROPS[0], ACTION_PROPS[1], "onDismiss=() => undefined", ACTION_PROPS[3]]);
    expect(actionsOf(mutated(PAGE, [["onCancelUpload={(assetId) => void cancelUpload(assetId)}", "onCancelUpload={() => undefined}"]])).props[1]).toBe("onCancelUpload=() => undefined");
    // Started as out, every Cancel would return at once.
    expect(actionsOf(mutated(PAGE, [[ACTION_LINES[0], ACTION_LINES[0].replace("useState(false)", "useState(true)")]])).lines[0]).toBe(ACTION_LINES[0].replace("useState(false)", "useState(true)"));
    // An end card's pick sending null would meet 409 upload_exists on the upload that ended (S4).
    expect(actionsOf(mutated(PAGE, [["cardPick ?? { replaces: replacesOf(entries)", "cardPick ?? { replaces: null"]])).replaces)
      .toBe(CALLERS[0].replace("replaces: replacesOf(entries)", "replaces: null"));
  });

  it("m is asked once; replaces reaches the start; Try again and Remove reach the provider", () => {
    expect(replaceSummary(parsePage(PAGE))).toEqual(REPLACING);
    // Asked again after Replace video's own question, the tutor would answer U6 m twice for one pick.
    const REPLACE_PICK = "(deps) => chooseVideo(file, deps), { replaces, asked });";
    expect(replaceSummary(mutated(PAGE, [[REPLACE_PICK, REPLACE_PICK.replace("asked }", "asked: false }")]])).callers[0])
      .toBe(REPLACE_CALLERS[0].replace("{ replaces, asked }", "{ replaces, asked: false }"));
    expect(replaceSummary(mutated(PAGE, [["askReplace: pick.asked ? null : pickAsk,", "askReplace: pickAsk,"]])).deps).toEqual(["pickAsk", PICK_DEPS.replaces]);
    // A replacement that sent null would meet 409 upload_exists on the upload the tab shows; and the start would never get
    // what a pick replaces if prepareUpload dropped it.
    expect(replaceSummary(mutated(PAGE, [[REPLACE_PICK, REPLACE_PICK.replace("{ replaces,", "{ replaces: null,")]])).callers[0])
      .toBe(REPLACE_CALLERS[0].replace("{ replaces, asked }", "{ replaces: null, asked }"));
    expect(replaceSummary(mutated(PAGE, [["      replaces: pick.replaces,\n", "      replaces: null,\n"]])).deps).toEqual([PICK_DEPS.askReplace, "null"]);
    // U6 k's Replace it with this file through chooseVideo would read the length and ask U6 m again (k asks itself), and so
    // would one taken as not asked yet.
    expect(replaceSummary(mutated(PAGE, [["(deps) => replaceOther(chosen, otherAssetId, deps)", "(deps) => chooseVideo(chosen.file, deps)"]])).callers[1])
      .toBe(REPLACE_CALLERS[1].replace("replaceOther(chosen, otherAssetId, deps)", "chooseVideo(chosen.file, deps)"));
    expect(replaceSummary(mutated(PAGE, [["{ replaces: otherAssetId, asked: true }", "{ replaces: otherAssetId, asked: false }"]])).callers[1])
      .toBe(REPLACE_CALLERS[1].replace("asked: true", "asked: false"));
    // Try again under the lesson prop's id would follow a new lesson's render under "", one at a time, and say why it was refused.
    // Both cuts take Try again's own lines with them, as E2e's tryVersionAgain repeats the call and the guard.
    const TRY_CALL = "    const outcome = await uploads.retryRender(assetId, wizardLessonId);\n    if (!openRef.current) return;\n    setTryingAgain(false);\n    setFormError(tryAgainLine(";
    expect(replaceSummary(mutated(PAGE, [[TRY_CALL, TRY_CALL.replace("wizardLessonId", "lesson?.id ?? \"\"")]])).tryAgain[3])
      .toBe("const outcome = await uploads.retryRender(assetId, lesson?.id ?? \"\");");
    const TRY_GUARD = "async function tryAgain(assetId: string) {\n    if (uploads === null || tryingAgain) return;";
    expect(replaceSummary(mutated(PAGE, [[TRY_GUARD, TRY_GUARD.replace(" || tryingAgain", "")]])).tryAgain[0]).toBe("if (uploads === null) return;");
    expect(replaceSummary(mutated(PAGE, [["    setFormError(tryAgainLine(outcome, Date.now()));\n", ""]])).tryAgain).toEqual(TRY_AGAIN.slice(0, -1));
    // Remove that never reached the provider would look done and change nothing; busy without the page's own would let
    // Replace video and Try again run beside a save or a pick.
    expect(replaceSummary(mutated(PAGE, [["onRemove={(assetId) => void cancelUpload(assetId)}", "onRemove={() => undefined}"]])).props[5]).toBe("onRemove=() => undefined");
    expect(replaceSummary(mutated(PAGE, [["busy={busy || tryingAgain}", "busy={tryingAgain}"]])).props[6]).toBe("busy=tryingAgain");
    // Without the followed render, Try again's U4 would wait for the next read.
    expect(panelOf(mutated(PAGE, [["entries, lesson: lessonEntry, renderSince })}", "entries, lesson: lessonEntry, renderSince: null })}"]]))[0].props[0])
      .toBe(PANEL_PROPS[0].replace("renderSince })", "renderSince: null })"));
  });

  it("a card's own pick carries on what the pick that left the card was for", () => {
    expect(cardPickOf(parsePage(PAGE))).toEqual(CARD_PICK);
    // Not read, or never kept, a replacement whose file the browser refused (U6 a, b or c) or whose start found too many
    // uploads (U6 f) would leave a card whose next pick asks U6 m again and replaces nothing: its create would meet 409
    // upload_exists on the very upload the tutor chose to replace, and U6 k would say another tab started it.
    expect(cardPickOf(mutated(PAGE, [["cardPick ?? { replaces: replacesOf(entries), asked: false }", "{ replaces: replacesOf(entries), asked: false }"]])).read).toEqual([]);
    expect(cardPickOf(mutated(PAGE, [["setCardPick(card === null ? null : pick);", "setCardPick(null);"]])).set).toEqual(["prepareUpload: setCardPick(null)", CARD_PICK.set[1]]);
    // Kept with no card, a later plain pick on U1 would replace and skip U6 m; kept past Keep the other one, the next
    // card's pick would carry the purpose of the file the tutor dropped.
    expect(cardPickOf(mutated(PAGE, [["setCardPick(card === null ? null : pick);", "setCardPick(pick);"]])).set).toEqual(["prepareUpload: setCardPick(pick)", CARD_PICK.set[1]]);
    expect(cardPickOf(mutated(PAGE, [[REPLACE_CALLERS[2], "const keepOther = () => setUploadCard(null);"]])).set).toEqual([CARD_PICK.set[0]]);
    // Begun as one, the wizard's first plain pick would skip U6 m too.
    expect(cardPickOf(mutated(PAGE, [["useState<PickPurpose | null>(null)", "useState<PickPurpose | null>({ replaces: null, asked: true })"]])).state)
      .toEqual(["const [cardPick, setCardPick] = useState<PickPurpose | null>({ replaces: null, asked: true });"]);
  });

  it("the wizard knows when it has closed, on every mount", () => {
    const openLines = (source: Source) => statementsOf(wizardOf(source), source).filter((statement) => statement.includes("openRef = ") || statement.includes("openRef.current = true"));
    expect(openLines(parsePage(PAGE))).toEqual(["const openRef = useRef(false);", "useEffect(() => { openRef.current = true; return () => { openRef.current = false; }; }, []);"]);
    // Set only by useRef(true), Strict Mode's second mount would leave it false and every pick would read as closed.
    expect(openLines(mutated(PAGE, [["    openRef.current = true;\n    return", "    return"]]))).toEqual(["const openRef = useRef(false);"]);
  });
});
