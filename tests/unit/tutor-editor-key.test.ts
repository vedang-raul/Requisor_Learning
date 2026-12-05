// The course editor stays open through this tab's own saves (plan task 3.2b1, decisions 1 to 5 and 12).
// CourseEditor's key used to follow the course's revision, which every save of this tab moves on, so
// each lesson save remounted the editor: the "added to the course" note vanished, a failed quiz or
// rubric save lost the open lesson form and its message, and course details being typed were lost. The
// key now follows an editor epoch that only a change from outside the editor moves on, and the wizard
// makes its lesson id once, so a retry updates the lesson it saved instead of adding a second one.
// Jest renders no page, so these tests read page.tsx with typescript, and each rule is shown to fail on
// mutated(): the built page with one change. The browser check (3.2e) runs the lines themselves.
import { join } from "node:path";
import * as ts from "typescript";
import { attributesNamed, mutated, nodesOf, parsePage, tagged, written, writtenValue } from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");
const BUMP = "setEditorEpoch((epoch) => epoch + 1)";
const KEY = "`${selected.slug}-${aiDraft ? `ai-${aiDraftVersion}` : `saved-${editorEpoch}`}`";
const EPOCH_STATE = "const [editorEpoch, setEditorEpoch] = useState(0);";

type FunctionValue = ts.ArrowFunction | ts.FunctionExpression;
type FunctionLike = ts.FunctionDeclaration | FunctionValue;

const isFunctionValue = (node: ts.Node | undefined): node is FunctionValue =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** The function a const holds: const name = () => {}, or const name = useCallback(() => {}, deps). */
function functionOf(declaration: ts.VariableDeclaration): FunctionValue | undefined {
  const value = declaration.initializer;
  if (isFunctionValue(value)) return value;
  const first = value !== undefined && ts.isCallExpression(value) ? value.arguments[0] : undefined;
  return isFunctionValue(first) ? first : undefined;
}

/** The functions under root with this name, declared with function or held by a const. */
const functionsNamed = (root: ts.Node, source: ts.SourceFile, name: string): readonly FunctionLike[] => nodesOf(root).flatMap((node): FunctionLike[] => {
  if (ts.isFunctionDeclaration(node)) return node.name?.text === name ? [node] : [];
  if (!ts.isVariableDeclaration(node) || node.name.getText(source) !== name) return [];
  const held = functionOf(node);
  return held === undefined ? [] : [held];
});

function functionNamed(root: ts.Node, source: ts.SourceFile, name: string): FunctionLike {
  const found = functionsNamed(root, source, name);
  if (found.length !== 1) throw new Error(`${name} is declared ${found.length} times, not once`);
  return found[0];
}

/** A function's statements as written, or its one expression for an arrow without braces. */
function statementsOf(fn: FunctionLike, source: ts.SourceFile): readonly string[] {
  if (fn.body === undefined) return [];
  return ts.isBlock(fn.body) ? fn.body.statements.map((statement) => written(statement, source)) : [written(fn.body, source)];
}

/** A node's parents, nearest first. */
function ancestorsOf(node: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) found.push(parent);
  return found;
}

/** Whether an identifier is where its binding is made, or a member, attribute or property of the same name. */
function namesNoUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isBindingElement(parent)) return parent.name === node || parent.propertyName === node;
  if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isParameter(parent)) && parent.name === node) return true;
  return (ts.isJsxAttribute(parent) || ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent))
    && parent.name === node;
}

/** Every use of a name under root, in source order. */
const usesOf = (root: ts.Node, name: string): readonly ts.Identifier[] =>
  nodesOf(root).filter((node): node is ts.Identifier => ts.isIdentifier(node) && node.text === name && !namesNoUse(node));

/** Where a node sits: the JSX attribute whose handler holds it, as <Tag attribute>, or the nearest named function. */
function ownerOf(node: ts.Node, source: ts.SourceFile): string {
  for (const parent of ancestorsOf(node)) {
    if (ts.isJsxAttribute(parent)) return `<${parent.parent.parent.tagName.getText(source)} ${parent.name.getText(source)}>`;
    if (ts.isFunctionDeclaration(parent) && parent.name !== undefined) return parent.name.text;
    if (ts.isVariableDeclaration(parent) && functionOf(parent) !== undefined) return parent.name.getText(source);
  }
  return "the module";
}

/** The statement a node is in, with the if that guards it: "if (guard) call;" rather than "call;". */
function statementOf(node: ts.Node, source: ts.SourceFile): string {
  const statement = ancestorsOf(node).find((parent) => ts.isExpressionStatement(parent) || ts.isFunctionLike(parent));
  if (statement === undefined || !ts.isExpressionStatement(statement)) return written(node, source);
  return written(ts.isIfStatement(statement.parent) ? statement.parent : statement, source);
}

/** How many statements under root read exactly this. */
const countOf = (root: ts.Node, source: ts.SourceFile, text: string): number => nodesOf(root)
  .filter((node) => (ts.isVariableStatement(node) || ts.isExpressionStatement(node)) && written(node, source) === text).length;

/** The values a file imports from a module, by name, in the order written. */
const importedNames = (source: ts.SourceFile, from: string): readonly string[] => source.statements
  .filter(ts.isImportDeclaration)
  .filter(({ moduleSpecifier, importClause }) => ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === from && importClause?.isTypeOnly !== true)
  .flatMap(({ importClause }) => {
    const names = importClause?.namedBindings;
    return names !== undefined && ts.isNamedImports(names) ? names.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text) : [];
  });

/** Where a return sits in its function: in a try block, its catch or finally, or the body. */
function placeOf(node: ts.Node, fn: ts.Node): string {
  let child = node;
  for (const parent of ancestorsOf(node)) {
    if (parent === fn) break;
    if (ts.isTryStatement(parent)) return child === parent.tryBlock ? "try" : child === parent.catchClause ? "catch" : "finally";
    child = parent;
  }
  return "body";
}

/** A TutorPage function's own returns, as "place: return ...;", leaving out those of functions inside it. */
function returnsIn(source: ts.SourceFile, name: string): readonly string[] {
  const fn = functionNamed(functionNamed(source, source, "TutorPage"), source, name);
  return nodesOf(fn).filter(ts.isReturnStatement)
    .filter((statement) => ancestorsOf(statement).find((parent) => ts.isFunctionLike(parent)) === fn)
    .map((statement) => `${placeOf(statement, fn)}: ${written(statement, source)}`);
}

/** Every use of setEditorEpoch, as "owner: statement", in source order. */
const bumpsIn = (source: ts.SourceFile): readonly string[] =>
  usesOf(source, "setEditorEpoch").map((use) => `${ownerOf(use, source)}: ${statementOf(use, source)}`);

const BUMPS = [
  `reload: if (result && openCourseChanged(open, result.selected)) ${BUMP};`,
  // U6 j's variant (plan task 3.2b2): the course changed in another tab, so Reload course remounts the editor.
  `reloadCourse: if (await load(selected.slug)) ${BUMP};`,
  `<ImportCourseButton onImported>: ${BUMP};`,
  `<button onClick>: if (openCourseChanged(selected, item.course)) ${BUMP};`,
  `<CourseVisibilityBanner onChange>: if (await saveCourse({ ...selected, published })) ${BUMP};`,
];

/** The statements after a function's declaration in the block that declares it, such as an effect's body. */
function statementsAfter(fn: FunctionLike, source: ts.SourceFile): readonly string[] {
  const declared = ancestorsOf(fn).find(ts.isVariableStatement);
  const block = declared?.parent;
  if (declared === undefined || block === undefined || !ts.isBlock(block)) return [];
  return block.statements.slice(block.statements.indexOf(declared) + 1).map((statement) => written(statement, source));
}

/** What the assistant's reload reads and does: the open course is read before the load is awaited. */
function reloadSummary(source: ts.SourceFile) {
  const page = functionNamed(source, source, "TutorPage");
  const reload = functionNamed(page, source, "reload");
  return {
    imported: importedNames(source, "@/lib/courses/tutor-course-sync"),
    ref: countOf(page, source, "const openCourseRef = useRef<Course | null>(null);"),
    kept: countOf(page, source, "useEffect(() => { openCourseRef.current = selected; }, [selected]);"),
    slugRef: nodesOf(source).filter((node) => ts.isIdentifier(node) && node.text === "selectedSlugRef").length,
    reload: statementsOf(reload, source),
    // Its effect subscribes it to the assistant's event, and the cleanup removes that same listener.
    listened: statementsAfter(reload, source),
  };
}

const RELOADED = {
  imported: ["mergeSavedTutorCourse", "openCourseChanged", "reconcileTutorCourses"],
  ref: 1,
  kept: 1,
  slugRef: 0,
  reload: ["const open = openCourseRef.current;", "const result = await load(open?.slug ?? undefined);", `if (result && openCourseChanged(open, result.selected)) ${BUMP};`],
  listened: [
    "const listener = () => void reload();",
    "window.addEventListener(DATA_CHANGED_EVENT, listener);",
    "return () => window.removeEventListener(DATA_CHANGED_EVENT, listener);",
  ],
};

const WIZARD_ID = "const [wizardLessonId] = useState(() => lesson?.id ?? newLessonId(courseSlug, Date.now()));";

/** Where the wizard makes its lesson id, and what buildLesson puts in the lesson's id and minutes. */
function wizardIdSummary(source: ts.SourceFile) {
  const wizard = functionNamed(source, source, "LessonWizard");
  const built = functionNamed(wizard, source, "buildLesson");
  const properties: readonly ts.ObjectLiteralElementLike[] = nodesOf(built).filter(ts.isReturnStatement)
    .filter((statement) => ancestorsOf(statement).find((parent) => ts.isFunctionLike(parent)) === built)
    .flatMap(({ expression }) => (expression !== undefined && ts.isObjectLiteralExpression(expression) ? [...expression.properties] : []));
  const fields = (name: string): readonly string[] => properties.filter((property) => property.name?.getText(source) === name).map((property) => written(property, source));
  return {
    made: nodesOf(wizard).filter(ts.isVariableStatement)
      .filter((statement) => statement.declarationList.declarations.some(({ name }) => /\bwizardLessonId\b/.test(name.getText(source))))
      .map((statement) => written(statement, source)),
    id: fields("id"),
    durationMin: fields("durationMin"),
    imported: importedNames(source, "@/lib/courses/lesson-draft"),
  };
}

const WIZARD_IDS = {
  made: [WIZARD_ID],
  id: ["id: wizardLessonId"],
  durationMin: ["durationMin: lessonMinutes(duration)"],
  imported: ["draftLesson", "lessonMinutes", "newLessonId"],
};

const SAVED = "if (!saved) return;";
const AFTER_SAVE = "if (afterSave && !(await afterSave())) return;";
const NOTED = "setFormLessonId(lesson.id);";
const REFRESH = "setEditing((current) => (current?.id === lesson.id ? { ...current, ...lesson } : current));";
const REMOVAL = [
  "if (!(await onDeleteLesson?.(lesson))) return;",
  "if (lesson.id === editing?.id || lesson.id === formLessonId) closeForm();",
  "if (lesson.id === createdLesson?.id) setCreatedLesson(null);",
];

/** The statements of the onSave handler LessonsSection gives the wizard. */
function wizardOnSave(section: FunctionLike, source: ts.SourceFile): readonly string[] {
  const onSave = tagged(section, source, "LessonWizard").flatMap((wizard) => attributesNamed(wizard, "onSave", source))
    .map(({ initializer }) => (initializer !== undefined && ts.isJsxExpression(initializer) ? initializer.expression : undefined)).find(isFunctionValue);
  return onSave === undefined ? [] : statementsOf(onSave, source);
}

/** What the wizard's onSave does once the lesson saved and before afterSave, and every place in LessonsSection that sets editing. */
function refreshSummary(source: ts.SourceFile) {
  const section = functionNamed(source, source, "LessonsSection");
  const handler = wizardOnSave(section, source);
  const saved = handler.indexOf(SAVED);
  const after = handler.indexOf(AFTER_SAVE);
  return {
    beforeAfterSave: saved < 0 || after < saved ? [] : handler.slice(saved + 1, after),
    sets: usesOf(section, "setEditing").map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`),
  };
}

const REFRESHED = {
  beforeAfterSave: [NOTED, REFRESH],
  sets: ["openNew: setEditing(null)", "openEdit: setEditing(lesson)", "closeForm: setEditing(null)", `<LessonWizard onSave>: ${REFRESH.slice(0, -1)}`],
};

/** How LessonsSection deletes a lesson, and where it notes the lesson the open form has saved. */
function deleteSummary(source: ts.SourceFile) {
  const section = functionNamed(source, source, "LessonsSection");
  const handler = wizardOnSave(section, source);
  const noted = handler.indexOf(NOTED);
  return {
    state: countOf(section, source, "const [formLessonId, setFormLessonId] = useState<string | null>(null);"),
    removal: functionsNamed(section, source, "removeLesson").map((fn) => statementsOf(fn, source)),
    deleteClicks: tagged(section, source, "Button")
      .filter((button) => attributesNamed(button, "aria-label", source).some((label) => writtenValue(label, source) === "`Delete ${lesson.title}`"))
      .flatMap((button) => attributesNamed(button, "onClick", source).map((click) => writtenValue(click, source))),
    formIds: usesOf(section, "setFormLessonId").map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`),
    around: noted < 0 ? [] : [handler[noted - 1], handler[noted + 1]],
  };
}

const DELETES = {
  state: 1,
  removal: [REMOVAL],
  deleteClicks: ["() => void removeLesson(lesson)"],
  formIds: [
    "openNew: setFormLessonId(null)", "openEdit: setFormLessonId(null)", "closeForm: setFormLessonId(null)",
    // The automatic save's lesson counts as the form's own too (plan task 3.2b2), so deleting it closes the wizard.
    "saveWizardDraft: setFormLessonId(lesson.id)", "<LessonWizard onSave>: setFormLessonId(lesson.id)",
  ],
  around: [SAVED, REFRESH],
};

/** The lesson wizard's key and lesson, as LessonsSection gives them. */
const wizardElements = (source: ts.SourceFile) => tagged(functionNamed(source, source, "LessonsSection"), source, "LessonWizard").map((wizard) => ({
  key: attributesNamed(wizard, "key", source).map((attribute) => writtenValue(attribute, source)),
  lesson: attributesNamed(wizard, "lesson", source).map((attribute) => writtenValue(attribute, source)),
}));
const WIZARD_KEY = "`${editing?.id ?? \"new\"}-${lessonFormVersion}`";

const HOOK = /^use[A-Z]/;
/** What would keep a handler from when the wizard opened: a use other than a call, or a call inside a hook. */
const keptHandlerProblems = (source: ts.SourceFile): readonly string[] => ([["LessonWizard", "onSave"], ["LessonsSection", "onAddLesson"]] as const)
  .flatMap(([owner, handler]) => {
    const fn = functionNamed(source, source, owner);
    return usesOf(fn.body ?? fn, handler).flatMap((use) => {
      const call = use.parent;
      if (!ts.isCallExpression(call) || call.expression !== use) return [`${owner} uses ${handler} other than by calling it`];
      const hooks = ancestorsOf(call).slice(0, ancestorsOf(call).indexOf(fn))
        .filter((parent): parent is ts.CallExpression => ts.isCallExpression(parent) && HOOK.test(parent.expression.getText(source)));
      return hooks.map((hook) => `${owner} calls ${handler} inside ${hook.expression.getText(source)}`);
    });
  });

describe("the course editor through this tab's own saves", () => {
  it("keys the course editor on the slug and the editor epoch", () => {
    const keysOf = (source: ts.SourceFile) => tagged(source, source, "CourseEditor").flatMap((editor) => attributesNamed(editor, "key", source)).map((key) => writtenValue(key, source));
    const page = parsePage(PAGE);
    expect(keysOf(page)).toEqual([KEY]);
    expect(countOf(functionNamed(page, page, "TutorPage"), page, EPOCH_STATE)).toBe(1);
    // Keyed on the revision again, every save of this tab would remount the editor.
    const revision = "`${selected.slug}-${aiDraft ? `ai-${aiDraftVersion}` : `saved-${selected.revision ?? 0}`}`";
    expect(keysOf(mutated(PAGE, [["`saved-${editorEpoch}`", "`saved-${selected.revision ?? 0}`"]]))).toEqual([revision]);
  });

  it("bumps the epoch only for changes from outside the editor", () => {
    const page = parsePage(PAGE);
    expect(bumpsIn(page)).toEqual(BUMPS);
    expect(reloadSummary(page)).toEqual(RELOADED);
    // This tab's own saves never bump it: not saveCourse, updateLessons or load.
    expect(bumpsIn(mutated(PAGE, [["setCreating(false);\n      setAiDraft(false);", `setCreating(false);\n      setAiDraft(false);\n      ${BUMP};`]])))
      .toEqual([BUMPS[0], `saveCourse: ${BUMP};`, ...BUMPS.slice(1)]);
    expect(bumpsIn(mutated(PAGE, [["const refreshed = await load(updated.slug);", `const refreshed = await load(updated.slug);\n      ${BUMP};`]])))
      .toEqual([BUMPS[0], `updateLessons: ${BUMP};`, ...BUMPS.slice(1)]);
    expect(bumpsIn(mutated(PAGE, [["setItems(reconciled.items);", `setItems(reconciled.items); ${BUMP};`]]))).toEqual([`load: ${BUMP};`, ...BUMPS]);
    // A card, or the assistant's reload, bumps it only for the open course at another revision.
    expect(bumpsIn(mutated(PAGE, [[`if (openCourseChanged(selected, item.course)) ${BUMP};`, `${BUMP};`]])))
      .toEqual([...BUMPS.slice(0, 3), `<button onClick>: ${BUMP};`, BUMPS[4]]);
    expect(bumpsIn(mutated(PAGE, [["if (result && openCourseChanged(open, result.selected))", "if (result)"]]))).toEqual([`reload: if (result) ${BUMP};`, ...BUMPS.slice(1)]);
    // After the await, the ref may already hold the reloaded course, which never reads as changed.
    expect(bumpsIn(mutated(PAGE, [["openCourseChanged(open, result.selected)", "openCourseChanged(openCourseRef.current, result.selected)"]])))
      .toEqual([`reload: if (result && openCourseChanged(openCourseRef.current, result.selected)) ${BUMP};`, ...BUMPS.slice(1)]);
    const lateRead = mutated(PAGE, [[
      "const open = openCourseRef.current;\n      const result = await load(open?.slug ?? undefined);",
      "const result = await load(openCourseRef.current?.slug ?? undefined);\n      const open = openCourseRef.current;",
    ]]);
    expect(reloadSummary(lateRead).reload).toEqual(["const result = await load(openCourseRef.current?.slug ?? undefined);", "const open = openCourseRef.current;", RELOADED.reload[2]]);
    // Never subscribed, an assistant change would never reach the open course, and the next lesson
    // save would carry the old revision into a 409.
    const [listener, added, removed] = RELOADED.listened;
    expect(reloadSummary(mutated(PAGE, [[`    ${added}\n`, ""]])).listened).toEqual([listener, removed]);
    // Removing reload, which was never added, would leave the listener on after the page is left.
    expect(reloadSummary(mutated(PAGE, [["removeEventListener(DATA_CHANGED_EVENT, listener)", "removeEventListener(DATA_CHANGED_EVENT, reload)"]])).listened)
      .toEqual([listener, added, "return () => window.removeEventListener(DATA_CHANGED_EVENT, reload);"]);
    // The banner bumps it only once its save went through.
    expect(bumpsIn(mutated(PAGE, [[`if (await saveCourse({ ...selected, published })) ${BUMP};`, `await saveCourse({ ...selected, published }); ${BUMP};`]])))
      .toEqual([...BUMPS.slice(0, 4), `<CourseVisibilityBanner onChange>: ${BUMP};`]);
    // Reload course bumps it only once its load went through: a failed reload leaves the wizard open.
    expect(bumpsIn(mutated(PAGE, [[`if (await load(selected.slug)) ${BUMP};`, `await load(selected.slug); ${BUMP};`]])))
      .toEqual([BUMPS[0], `reloadCourse: ${BUMP};`, ...BUMPS.slice(2)]);
    // The automatic save is one of this tab's own saves, so it never bumps it either.
    expect(bumpsIn(mutated(PAGE, [["return \"saved\";", `${BUMP}; return "saved";`]])))
      .toEqual([BUMPS[0], `saveDraftLesson: ${BUMP};`, ...BUMPS.slice(1)]);
  });

  it("saveCourse says whether the save went through, and load hands back what it loaded", () => {
    const page = parsePage(PAGE);
    expect(returnsIn(page, "saveCourse")).toEqual(["try: return true;", "catch: return false;"]);
    expect(returnsIn(page, "load")).toEqual(["try: return reconciled;", "catch: return false;"]);
    expect(returnsIn(mutated(PAGE, [["\"Couldn't save the course.\"); return false;", "\"Couldn't save the course.\"); return true;"]]), "saveCourse"))
      .toEqual(["try: return true;", "catch: return true;"]);
    expect(returnsIn(mutated(PAGE, [["return reconciled;", "return true;"]]), "load")).toEqual(["try: return true;", "catch: return false;"]);
  });

  it("the wizard makes its lesson id once, when it opens", () => {
    expect(wizardIdSummary(parsePage(PAGE))).toEqual(WIZARD_IDS);
    // Made at save, a retry after a failed quiz save would add a second lesson. (buildLesson's own line:
    // the automatic save's draft names wizardLessonId too, plan task 3.2b2.)
    expect(wizardIdSummary(mutated(PAGE, [["return {\n      id: wizardLessonId,", "return {\n      id: lesson?.id ?? newLessonId(courseSlug, Date.now()),"]])))
      .toEqual({ ...WIZARD_IDS, id: ["id: lesson?.id ?? newLessonId(courseSlug, Date.now())"] });
    // Outside useState, it would be made again on every render.
    expect(wizardIdSummary(mutated(PAGE, [[WIZARD_ID, "const wizardLessonId = lesson?.id ?? newLessonId(courseSlug, Date.now());"]])))
      .toEqual({ ...WIZARD_IDS, made: ["const wizardLessonId = lesson?.id ?? newLessonId(courseSlug, Date.now());"] });
    // The minutes come from the shared rule, so the draft and the full save can't drift.
    const inline = "durationMin: Math.min(1440, Math.max(1, Math.round(Number(duration) || 20)))";
    expect(wizardIdSummary(mutated(PAGE, [["durationMin: lessonMinutes(duration),", `${inline},`]]))).toEqual({ ...WIZARD_IDS, durationMin: [inline] });
  });

  it("deleting the lesson the open wizard edits or saved closes it after the delete went through, and clears its added note", () => {
    expect(deleteSummary(parsePage(PAGE))).toEqual(DELETES);
    const removal = (changes: readonly (readonly [string, string])[]) => deleteSummary(mutated(PAGE, changes)).removal;
    // Closing before the delete answers, or after a failed delete.
    expect(removal([[`${REMOVAL[0]}\n    ${REMOVAL[1]}`, `${REMOVAL[1]}\n    ${REMOVAL[0]}`]])).toEqual([[REMOVAL[1], REMOVAL[0], REMOVAL[2]]]);
    expect(removal([[REMOVAL[0], "await onDeleteLesson?.(lesson);"]])).toEqual([["await onDeleteLesson?.(lesson);", REMOVAL[1], REMOVAL[2]]]);
    // Closing for another lesson, or not for the lesson the form saved.
    expect(removal([[REMOVAL[1], "closeForm();"]])).toEqual([[REMOVAL[0], "closeForm();", REMOVAL[2]]]);
    expect(removal([[" || lesson.id === formLessonId", ""]])).toEqual([[REMOVAL[0], "if (lesson.id === editing?.id) closeForm();", REMOVAL[2]]]);
    // The added note kept after its lesson is deleted.
    expect(removal([[`    ${REMOVAL[2]}\n`, ""]])).toEqual([[REMOVAL[0], REMOVAL[1]]]);
    // The Delete button skipping removeLesson.
    expect(deleteSummary(mutated(PAGE, [["onClick={() => void removeLesson(lesson)}", "onClick={() => void onDeleteLesson?.(lesson)}"]])))
      .toEqual({ ...DELETES, deleteClicks: ["() => void onDeleteLesson?.(lesson)"] });
    // The saved lesson noted only after afterSave, so a failed quiz save leaves it unnoted, or never noted.
    expect(deleteSummary(mutated(PAGE, [[`        ${NOTED}\n`, ""], [`        ${AFTER_SAVE}\n`, `        ${AFTER_SAVE}\n        ${NOTED}\n`]])))
      .toEqual({ ...DELETES, around: [AFTER_SAVE, expect.stringMatching(/^if \(isNew\) \{/)] });
    expect(deleteSummary(mutated(PAGE, [[`${NOTED}\n        `, ""]]))).toEqual({ ...DELETES, formIds: DELETES.formIds.slice(0, 4), around: [] });
  });

  it("an edit's save hands the open form what was saved, before afterSave", () => {
    // Before afterSave's first wait, so the reload and this land in one render: the form's title,
    // status pill and buttons follow the save, and a form whose save moved its lesson to another
    // module mounts again from the saved lesson, never from the copy openEdit took.
    expect(refreshSummary(parsePage(PAGE))).toEqual(REFRESHED);
    const kept = REFRESHED.sets.slice(0, 3);
    // Never refreshed, a failed quiz or rubric save shows the old title and status, and a save from
    // a remounted form would send the old values back.
    expect(refreshSummary(mutated(PAGE, [[`        ${REFRESH}\n`, ""]]))).toEqual({ beforeAfterSave: [NOTED], sets: kept });
    // Refreshed only after afterSave, the form stays stale exactly when afterSave fails.
    expect(refreshSummary(mutated(PAGE, [[`        ${REFRESH}\n`, ""], [`        ${AFTER_SAVE}\n`, `        ${AFTER_SAVE}\n        ${REFRESH}\n`]])))
      .toEqual({ ...REFRESHED, beforeAfterSave: [NOTED] });
    // Set outright, it would reopen a form closed during the save, and give a new lesson's wizard a
    // new key, so its afterSave message would go with the old instance.
    expect(refreshSummary(mutated(PAGE, [[REFRESH, "setEditing(lesson);"]])))
      .toEqual({ beforeAfterSave: [NOTED, "setEditing(lesson);"], sets: [...kept, "<LessonWizard onSave>: setEditing(lesson)"] });
  });

  // Guards, green before and after: what the steady editor key relies on.
  it("the wizard keeps its key and lesson", () => {
    expect(wizardElements(parsePage(PAGE))).toEqual([{ key: [WIZARD_KEY], lesson: ["editing"] }]);
    expect(wizardElements(mutated(PAGE, [["lesson={editing}", "lesson={null}"]]))).toEqual([{ key: [WIZARD_KEY], lesson: ["null"] }]);
    const revisioned = "`${editing?.id ?? \"new\"}-${lessonFormVersion}-${course.revision ?? 0}`";
    expect(wizardElements(mutated(PAGE, [[`key={${WIZARD_KEY}}`, `key={${revisioned}}`]]))).toEqual([{ key: [revisioned], lesson: ["editing"] }]);
  });

  it("nothing keeps a handler from when the wizard opened", () => {
    // With the key steady, the handlers are made again on every render with the newest course, so a
    // save after this tab's own save carries the new revision. A kept copy would carry the old one.
    expect(keptHandlerProblems(parsePage(PAGE))).toEqual([]);
    const refKept = mutated(PAGE, [
      ["const [stepIndex, setStepIndex] = useState(0);", "const savedOnSave = useRef(onSave);\n  const [stepIndex, setStepIndex] = useState(0);"],
      ["void onSave(built, afterSave)", "void savedOnSave.current(built, afterSave)"],
    ]);
    expect(keptHandlerProblems(refKept)).toEqual(["LessonWizard uses onSave other than by calling it"]);
    const callbackKept = mutated(PAGE, [
      ["const formRef = useRef<HTMLDivElement>(null);", "const addLesson = useCallback((lesson: Lesson) => onAddLesson(lesson), []);\n  const formRef = useRef<HTMLDivElement>(null);"],
      ["const saved = await onAddLesson(lesson);", "const saved = await addLesson(lesson);"],
    ]);
    expect(keptHandlerProblems(callbackKept)).toEqual(["LessonsSection calls onAddLesson inside useCallback"]);
  });
});
