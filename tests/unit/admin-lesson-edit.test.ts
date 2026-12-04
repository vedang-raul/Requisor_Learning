// The lesson the admin Courses & Lessons tab's lesson form saves (plan task F2c3-N7). The course save
// replaces every lesson row with what it is sent, so a field the form left out was lost: a save took
// a lesson out of its module, deleted a video's reading for good, and published a draft or launched a
// scheduled lesson at once. These tests save each kind of loaded lesson through lessonFromAdminForm
// and check that only what the form edits changes, and that what it builds passes the course save's
// own checks. The page has no component tests (Jest runs in node, with no DOM), so its Save button is
// held to the helper, and the form's text to the loaded lesson's, by a parse of the page, as
// learn-page-video.test.ts holds the lesson page's VideoEmbed, and each rule of those checks is shown
// to fail on a fixture.
//
// course-catalog imports the database pool. validateCourse never queries it, and the stand-in keeps
// the test from making a pool at all.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { lessonFromAdminForm, type AdminLessonForm } from "@/lib/courses/admin-lesson-edit";
import { validateCourse } from "@/lib/courses/course-catalog";
import type { Lesson } from "@/lib/types";
import { extractYouTubeId, isPlaceholder, PLACEHOLDER_VIDEO } from "@/lib/utils";

const SLUG = "admin-course";
/** An id as the page's new-id expression makes one: the course, the lesson's place, the time in base 36. */
const NEW_ID = `${SLUG}-06-mi4x2k9a`;
/** The id the form finds in a newly pasted YouTube link. */
const PASTED = "9bZkp7q19f0";
const MODULE_1 = "Module 1: Planning";
const MODULE_2 = "Module 2: Building";
const READING_BELOW = "Read this after the video.";
const LAUNCH = "2030-01-15T09:00:00.000Z";
/** An uploaded file's address, as the resource route serves it. */
const file = (digit: string): string => `/api/resources/${digit.repeat(32)}`;

/**
 * Freezes a fixture all the way down. A helper that changed a loaded lesson would otherwise change
 * the fixture every later test reads, and the tests would compare its output with the changed copy.
 */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

/** What the form never edits, as getCourses loads it: every assignment field, resources, takeaways and a thumbnail. */
const UNEDITED = {
  resources: [{ label: "Slides", url: "https://example.com/slides.pdf", type: "pdf" }],
  keyTakeaways: ["Plan before you build."],
  assignment: "Write a one-page plan for your product.",
  requiresSubmission: true,
  assignmentMarks: 20,
  assignmentDueDate: "2026-12-31",
  assignmentAi: { guardrails: "One page, one product, plain words.", use: ["background", "goal"] },
  assignmentBrand: { name: "Acme Labs", accent: "#7a0019", links: [{ label: "Website", url: "https://acme.example" }] },
  thumbnailUrl: file("a"),
} satisfies Partial<Lesson>;

// The loaded lessons, shaped as getCourses returns them (course-catalog.ts): a live uploaded video
// comes with the placeholder id and media, and publishAt comes only on a published lesson whose
// launch is still ahead, so the draft and the scheduled lesson are two lessons.
/** A video lesson playing an uploaded video, with a reading below it, in a module, still a draft. */
const VIDEO: Lesson = frozen({
  id: `${SLUG}-01`, title: "Why plans fail", description: "The usual ways a plan goes wrong.", youtubeId: PLACEHOLDER_VIDEO,
  media: { status: "ready", hasCaptions: true }, durationMin: 12, ...UNEDITED, format: "video", body: READING_BELOW,
  section: MODULE_1, published: false,
});
/** A reading with its text, scheduled to go live later. */
const READING: Lesson = frozen({
  id: `${SLUG}-02`, title: "A plan on one page", description: "What goes on the page.", youtubeId: "", durationMin: 8,
  ...UNEDITED, format: "reading", body: "Start with the problem.\n\nThen the people it hurts.", section: MODULE_1, publishAt: LAUNCH,
});
/** A reading that is an attached file, with no text. */
const READING_FILE: Lesson = frozen({
  id: `${SLUG}-03`, title: "The plan template", description: "Fill this in.", youtubeId: "", durationMin: 5,
  ...UNEDITED, format: "reading", bodyFileUrl: file("b"), section: MODULE_2,
});
/** A code tutorial with its text, starter code and language. */
const CODE: Lesson = frozen({
  id: `${SLUG}-04`, title: "Count the tasks", description: "A first loop.", youtubeId: "", durationMin: 15,
  ...UNEDITED, format: "code-tutorial", body: "# Loops\n\nCount to three.",
  starterCode: "for (let i = 1; i <= 3; i++) console.log(i);", language: "javascript", section: MODULE_2,
});
/** A video lesson playing a YouTube video, with no reading below it, live. */
const YOUTUBE: Lesson = frozen({
  id: `${SLUG}-05`, title: "Plans that shipped", description: "Three teams and the plans they kept.", youtubeId: "M7lc1UVf-VE",
  durationMin: 9, ...UNEDITED, format: "video", section: MODULE_2,
});
const LOADED: readonly Lesson[] = [VIDEO, READING, READING_FILE, CODE, YOUTUBE];

/** The form for a new lesson of each format. The video's blank description, duration and link get the form's stand-ins. */
const NEW_VIDEO: AdminLessonForm = {
  title: "  Kick-off  ", description: "", mode: "video", videoId: null, duration: "", body: "", starterCode: "", codeLanguage: "python",
};
const NEW_READING: AdminLessonForm = { ...NEW_VIDEO, title: "Read first", description: " What to read. ", mode: "reading", duration: "7", body: " Start here. " };
const NEW_CODE: AdminLessonForm = { ...NEW_VIDEO, title: "Print it", description: "One line.", mode: "code-tutorial", duration: "45", starterCode: " print(1) " };
const NEW_FORMS: readonly AdminLessonForm[] = [NEW_VIDEO, NEW_READING, NEW_CODE];

/**
 * The form as LessonForm fills it from a lesson: its useState calls in src/app/app/admin/page.tsx.
 * The text's start, which a video's reading depends on, is checked against the page itself below.
 */
function formOf(lesson: Lesson): AdminLessonForm {
  const url = isPlaceholder(lesson.youtubeId) ? "" : `https://youtu.be/${lesson.youtubeId}`;
  return {
    title: lesson.title,
    description: lesson.description,
    mode: lesson.format ?? "video",
    videoId: url ? extractYouTubeId(url) : null,
    duration: String(lesson.durationMin),
    body: lesson.body ?? "",
    starterCode: lesson.starterCode ?? "",
    codeLanguage: lesson.language ?? "python",
  };
}

/** Saves a loaded lesson through the form, after changing the given fields in it. */
const save = (lesson: Lesson, change: Partial<AdminLessonForm> = {}): Lesson =>
  lessonFromAdminForm(lesson, { ...formOf(lesson), ...change }, NEW_ID);

/** The loaded lesson less its read-only media, which a save must not send back. */
function withoutMedia({ media: _media, ...lesson }: Lesson): Lesson {
  return lesson;
}

/** The lesson less the given keys. */
function without(lesson: Lesson, ...keys: readonly (keyof Lesson)[]): Lesson {
  return Object.fromEntries(Object.entries(lesson).filter(([key]) => !keys.some((cleared) => cleared === key))) as Lesson;
}

/** A change to every field of the code tutorial's form but its format, each with white space to trim. */
const CODE_EDIT: Partial<AdminLessonForm> = {
  title: " Count to ten ", description: " Loops again. ", duration: "25", body: " # Loops\n\nCount to ten. ",
  starterCode: " for i in range(1, 11): print(i) ", codeLanguage: "python",
};

/** A course holding just this lesson, as the course save receives it. */
const courseOf = (lesson: Lesson): unknown => ({
  slug: SLUG, title: "Plans that work", tagline: "Plan, then build.", category: "product", level: "Beginner", tags: [],
  cover: "from-indigo-500 to-violet-500", addedAt: "2026-11-01", revision: 3, lessons: [lesson],
});

describe("lessonFromAdminForm", () => {
  it("saving a video lesson without changes keeps the reading below its video", () => {
    expect(save(VIDEO).body).toBe(READING_BELOW);
  });

  it("saving a lesson of any format keeps the module it is in", () => {
    expect(LOADED.map((lesson) => save(lesson).section)).toEqual([MODULE_1, MODULE_1, MODULE_2, MODULE_2, MODULE_2]);
  });

  it("pasting a new YouTube link keeps the lesson's reading and its module", () => {
    const saved = save(VIDEO, { videoId: PASTED });
    expect(saved.youtubeId).toBe(PASTED);
    expect(saved.body).toBe(READING_BELOW);
    expect(saved.section).toBe(MODULE_1);
  });

  // The form shows a YouTube lesson's link, and an empty field is allowed: it holds no id, so the lesson
  // keeps the video it has, as the form always kept it.
  it("emptying the link field keeps the lesson's YouTube video", () => {
    expect(save(YOUTUBE, { videoId: null })).toStrictEqual(YOUTUBE);
  });

  it("a draft stays a draft and a scheduled lesson keeps its launch time", () => {
    const draft = save(VIDEO, { title: "Why most plans fail" });
    const scheduled = save(READING, { body: "Start with the people it hurts." });
    expect([draft.published, scheduled.publishAt]).toEqual([false, LAUNCH]);
    // Compared whole too, so each edit lands and nothing else moves.
    expect([draft, scheduled]).toStrictEqual([
      { ...withoutMedia(VIDEO), title: "Why most plans fail" },
      { ...READING, body: "Start with the people it hurts." },
    ]);
  });

  it("saving without changes sends back the loaded lesson, less its read-only media", () => {
    expect(LOADED.map((lesson) => save(lesson))).toStrictEqual(LOADED.map(withoutMedia));
  });

  it("a field the form doesn't know is kept", () => {
    const loaded = { ...READING, addedLater: "kept as it is" } as Lesson;
    expect(save(loaded)).toHaveProperty("addedLater", "kept as it is");
  });

  it("an edit to a loaded lesson lands, trimmed, and nothing else changes", () => {
    expect(save(CODE, CODE_EDIT)).toStrictEqual({
      ...CODE, title: "Count to ten", description: "Loops again.", durationMin: 25, body: "# Loops\n\nCount to ten.",
      starterCode: "for i in range(1, 11): print(i)", language: "python",
    });
  });

  // A code tutorial needs only one of its text and its starter code, so the form lets either be cleared.
  it("a field cleared in the form is left out, and a cleared description gets the stand-in", () => {
    expect(save(CODE, { body: "  ", description: "" })).toStrictEqual({ ...without(CODE, "body"), description: "New lesson." });
    expect(save(CODE, { starterCode: " \n " })).toStrictEqual(without(CODE, "starterCode"));
  });

  // The form invites it ("Type here to replace it with written text instead"), and the course save
  // refuses a lesson with both text and a file.
  it("typing text into a reading with an attached file replaces the file", () => {
    expect(save(READING_FILE, { body: " Fill in the four boxes. " })).toStrictEqual({
      ...without(READING_FILE, "bodyFileUrl"), body: "Fill in the four boxes.",
    });
  });

  // The field is a number input with a minimum of 1, which doesn't stop anyone typing -5 or 12.5, and
  // the course save refuses a duration below 1 or not whole.
  it("the duration is saved in whole minutes, at least 1, and 20 when blank or zero", () => {
    expect(["-5", "12.5", "0", ""].map((duration) => save(READING, { duration }).durationMin)).toEqual([1, 12, 20, 20]);
  });

  it("switching a code tutorial to video drops its starter code and language", () => {
    const saved = save(CODE, { mode: "video", videoId: PASTED });
    expect(saved).not.toHaveProperty("starterCode");
    expect(saved).not.toHaveProperty("language");
    expect([saved.format, saved.youtubeId]).toEqual(["video", PASTED]);
    // Its text stays, as the reading below the video, as the tutor's editor keeps it (tutor/page.tsx, buildLesson).
    expect(saved.body).toBe(CODE.body);
  });

  // The course save takes starter code and a language only on a code tutorial.
  it("switching a code tutorial to a reading drops its starter code and language", () => {
    expect(save(CODE, { mode: "reading" })).toStrictEqual({ ...without(CODE, "starterCode", "language"), format: "reading" });
  });

  it("switching a reading with an attached file to video drops the file", () => {
    const saved = save(READING_FILE, { mode: "video", videoId: PASTED });
    expect(saved).not.toHaveProperty("bodyFileUrl");
    expect([saved.format, saved.youtubeId]).toEqual(["video", PASTED]);
  });

  // The course save takes a file only on a reading.
  it("switching a reading with an attached file to a code tutorial drops the file", () => {
    expect(save(READING_FILE, { mode: "code-tutorial", starterCode: " print(1) " })).toStrictEqual({
      ...without(READING_FILE, "bodyFileUrl"), format: "code-tutorial", starterCode: "print(1)", language: "python",
    });
  });

  it("a new lesson gets the form's fields, empty resources and takeaways, and the new id", () => {
    const fresh = { id: NEW_ID, resources: [], keyTakeaways: [] };
    expect(NEW_FORMS.map((form) => lessonFromAdminForm(null, form, NEW_ID))).toStrictEqual([
      { ...fresh, title: "Kick-off", description: "New lesson.", youtubeId: PLACEHOLDER_VIDEO, durationMin: 20, format: "video" },
      { ...fresh, title: "Read first", description: "What to read.", youtubeId: "", durationMin: 7, format: "reading", body: "Start here." },
      {
        ...fresh, title: "Print it", description: "One line.", youtubeId: "", durationMin: 45, format: "code-tutorial",
        starterCode: "print(1)", language: "python",
      },
    ]);
  });

  // Every save in this file but the one with a field Lesson doesn't have: the course save refuses a
  // key it doesn't know (lessonKeys in validateCourse), and a field added to Lesson is added there too.
  it("every lesson the form builds passes the course save's checks", () => {
    const built = [
      ...LOADED.map((lesson) => save(lesson)),
      save(VIDEO, { videoId: PASTED }),
      save(YOUTUBE, { videoId: null }),
      save(VIDEO, { title: "Why most plans fail" }),
      save(READING, { body: "Start with the people it hurts." }),
      save(CODE, CODE_EDIT),
      save(CODE, { body: "  ", description: "" }),
      save(CODE, { starterCode: " \n " }),
      save(READING_FILE, { body: " Fill in the four boxes. " }),
      ...["-5", "12.5", "0"].map((duration) => save(READING, { duration })),
      save(CODE, { mode: "video", videoId: PASTED }),
      save(CODE, { mode: "reading" }),
      save(READING_FILE, { mode: "video", videoId: PASTED }),
      save(READING_FILE, { mode: "code-tutorial", starterCode: " print(1) " }),
      save({ ...VIDEO, removeVideo: true }),
      ...NEW_FORMS.map((form) => lessonFromAdminForm(null, form, NEW_ID)),
    ];
    const verdicts = built.map((lesson) => {
      const result = validateCourse(courseOf(lesson));
      return result.ok ? "accepted" : result.error;
    });
    expect(verdicts).toEqual(built.map(() => "accepted"));
  });

  // The loaded lesson is the store's own object, so building the saved one must not change it. The
  // fixtures are frozen, so a change throws in every test; this one saves fresh copies that aren't
  // frozen, so it holds even without the freezing.
  it("leaves the loaded lesson as it was", () => {
    const video = structuredClone(VIDEO);
    const code = structuredClone(CODE);
    save(video, { videoId: PASTED });
    save(code, { mode: "video", videoId: PASTED });
    expect([video, code]).toStrictEqual([VIDEO, CODE]);
  });

  // removeVideo is an order for one save (validateCourse), so a copy left on a loaded lesson must not
  // detach the lesson's video again on the next save.
  it("a removeVideo order left on the loaded lesson isn't sent again", () => {
    expect(save({ ...VIDEO, removeVideo: true })).not.toHaveProperty("removeVideo");
  });
});

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "admin", "page.tsx");
const HELPER = "lessonFromAdminForm";
const HELPER_MODULE = "@/lib/courses/admin-lesson-edit";
// The loaded lesson, the form's state by name and the new id, as LessonForm must pass them, compared
// as written with runs of white space made one space. The new id is held to today's expression: a
// wrong one (the course's slug alone, say) type-checks, but the course save refuses a lesson id that
// doesn't start with the course's slug and a dash, so every Add lesson would fail.
const LESSON_ARGUMENT = "lesson";
const FORM_ARGUMENT = "{ title, description, mode, videoId, duration, body, starterCode, codeLanguage }";
const NEW_ID_ARGUMENT = '`${courseSlug}-${String(nextIndex).padStart(2, "0")}-${Date.now().toString(36)}`';
// The form saves its text for every format but shows it only on a reading or a code tutorial: a
// video's text is the reading below the video, which the admin never sees in this form. So the text
// must start as the loaded lesson's. Text that started empty for a video would delete the reading on
// the next save, unseen, and every test above would still pass, since they build the form with formOf.
const BODY_STATE = 'useState(lesson?.body ?? "")';

const parse = (text: string): ts.SourceFile => ts.createSourceFile(PAGE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** A node as written, with runs of white space made one space; "nothing" for no node. */
function written(node: ts.Node | undefined, source: ts.SourceFile): string {
  return node === undefined ? "nothing" : node.getText(source).replace(/\s+/g, " ");
}

/** LessonForm's declaration in the page, if it has one. */
function lessonFormIn(source: ts.SourceFile): ts.FunctionDeclaration | undefined {
  return source.statements.filter(ts.isFunctionDeclaration).find((declaration) => declaration.name?.text === "LessonForm");
}

/** Every node under root, root included, in source order. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** Whether the page imports the helper, under its own name, from its module. */
function importsHelper(source: ts.SourceFile): boolean {
  return source.statements.filter(ts.isImportDeclaration).some(({ moduleSpecifier, importClause }) => {
    const names = importClause?.namedBindings;
    return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === HELPER_MODULE && names !== undefined && ts.isNamedImports(names)
      && names.elements.some((element) => element.propertyName === undefined && element.name.text === HELPER);
  });
}

/** What is wrong with a value LessonForm passes to onSave, or null when it is the helper's call as written. */
function savedValueProblem(value: ts.Expression, source: ts.SourceFile): string | null {
  if (ts.isObjectLiteralExpression(value)) return "passes onSave an object literal";
  if (!ts.isCallExpression(value) || written(value.expression, source) !== HELPER) {
    return `passes onSave ${written(value, source)}, not a ${HELPER} call`;
  }
  const [lesson, form, newId] = [0, 1, 2].map((place) => written(value.arguments[place], source));
  if (lesson !== LESSON_ARGUMENT) return `passes ${HELPER} ${lesson} as the lesson, not ${LESSON_ARGUMENT}`;
  if (form !== FORM_ARGUMENT) return `passes ${HELPER} ${form} as the form, not ${FORM_ARGUMENT}`;
  if (newId !== NEW_ID_ARGUMENT) return `passes ${HELPER} ${newId} as the new id, not ${NEW_ID_ARGUMENT}`;
  return null;
}

/** What breaks the rule that LessonForm saves only through lessonFromAdminForm; empty when it keeps it. */
function saveProblems(source: ts.SourceFile): readonly string[] {
  const imported = importsHelper(source) ? [] : [`doesn't import ${HELPER} from ${HELPER_MODULE}`];
  const form = lessonFormIn(source);
  if (form === undefined) return [...imported, "has no LessonForm"];
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const saves = nodesOf(form).filter(ts.isCallExpression).filter((call) => call.expression.getText(source) === "onSave");
  if (saves.length === 0) return [...imported, "never calls onSave in LessonForm"];
  return [
    ...imported,
    ...saves.flatMap((call) => {
      if (call.arguments.length !== 1) return [`calls onSave with ${call.arguments.length} arguments on line ${lineOf(call)}`];
      const problem = savedValueProblem(call.arguments[0], source);
      return problem === null ? [] : [`${problem} on line ${lineOf(call)}`];
    }),
  ];
}

/** What is wrong with how LessonForm makes its text state, or null when it starts as the loaded lesson's. */
function bodyStateProblem(source: ts.SourceFile): string | null {
  const form = lessonFormIn(source);
  if (form === undefined) return "has no LessonForm";
  const made = nodesOf(form).filter(ts.isVariableDeclaration)
    .filter(({ name }) => ts.isArrayBindingPattern(name) && name.elements[0]?.getText(source) === "body");
  if (made.length !== 1) return `has ${made.length} body states in LessonForm`;
  const state = written(made[0].initializer, source);
  return state === BODY_STATE ? null : `makes body with ${state}, not ${BODY_STATE}`;
}

describe("the admin lesson form's Save button", () => {
  it("the admin lesson form saves through lessonFromAdminForm", () => {
    expect(saveProblems(parse(readFileSync(PAGE, "utf8")))).toEqual([]);
  });
});

describe("the Save button check itself", () => {
  const IMPORT = `import { ${HELPER} } from "${HELPER_MODULE}";`;
  const RIGHT = `onSave(${HELPER}(${LESSON_ARGUMENT}, ${FORM_ARGUMENT}, ${NEW_ID_ARGUMENT}))`;
  /** A page whose LessonForm's Save button makes the given call, on line 3, under the given import. */
  const page = (call: string, imports = IMPORT): ts.SourceFile =>
    parse([imports, "function LessonForm({ lesson, onSave }) {", `  return <Button onClick={() => ${call}} />;`, "}"].join("\n"));

  it("accepts the call as the page makes it", () => {
    expect(saveProblems(page(RIGHT))).toEqual([]);
  });

  it.each([
    ["an object literal, as before this task", "onSave({ id: lesson?.id ?? newId, title: title.trim() })",
      ["passes onSave an object literal on line 3"]],
    ["a lesson built somewhere else", "onSave(built)", [`passes onSave built, not a ${HELPER} call on line 3`]],
    ["a second argument", `onSave(${HELPER}(lesson, ${FORM_ARGUMENT}, ${NEW_ID_ARGUMENT}), lesson)`, ["calls onSave with 2 arguments on line 3"]],
    ["a new lesson in place of the loaded one", `onSave(${HELPER}(null, ${FORM_ARGUMENT}, ${NEW_ID_ARGUMENT}))`,
      [`passes ${HELPER} null as the lesson, not lesson on line 3`]],
    ["a form field changed on the way",
      `onSave(${HELPER}(lesson, { title, description, mode, videoId, duration, body: "", starterCode, codeLanguage }, ${NEW_ID_ARGUMENT}))`,
      [`passes ${HELPER} { title, description, mode, videoId, duration, body: "", starterCode, codeLanguage } as the form, not ${FORM_ARGUMENT} on line 3`]],
    ["a new id other than the page's", `onSave(${HELPER}(lesson, ${FORM_ARGUMENT}, courseSlug))`,
      [`passes ${HELPER} courseSlug as the new id, not ${NEW_ID_ARGUMENT} on line 3`]],
  ])("refuses a Save button that passes onSave %s", (_label, call, problems) => {
    expect(saveProblems(page(call))).toEqual(problems);
  });

  it("refuses a page without the import, without LessonForm, or whose LessonForm never saves", () => {
    expect(saveProblems(page(RIGHT, ""))).toEqual([`doesn't import ${HELPER} from ${HELPER_MODULE}`]);
    expect(saveProblems(parse(IMPORT))).toEqual(["has no LessonForm"]);
    expect(saveProblems(page("onClose()"))).toEqual(["never calls onSave in LessonForm"]);
  });
});

describe("the admin lesson form's text", () => {
  it("the admin lesson form starts its text from the loaded lesson", () => {
    expect(bodyStateProblem(parse(readFileSync(PAGE, "utf8")))).toBeNull();
  });
});

describe("the text check itself", () => {
  /** A page whose LessonForm makes its text state with the given expression. */
  const pageMakingBody = (state: string): ts.SourceFile =>
    parse(["function LessonForm({ lesson, onSave }) {", `  const [body, setBody] = ${state};`, "  return null;", "}"].join("\n"));

  it("accepts the text state as the page makes it", () => {
    expect(bodyStateProblem(pageMakingBody(BODY_STATE))).toBeNull();
  });

  it.each([
    ["empty for a video, which would delete its reading", 'useState(lesson?.format === "video" ? "" : lesson?.body ?? "")'],
    ["empty for every lesson", 'useState("")'],
  ])("refuses text that starts %s", (_label, state) => {
    expect(bodyStateProblem(pageMakingBody(state))).toBe(`makes body with ${state}, not ${BODY_STATE}`);
  });

  it("refuses a LessonForm with no text state, and a page with no LessonForm", () => {
    expect(bodyStateProblem(parse("function LessonForm() {\n  return null;\n}"))).toBe("has 0 body states in LessonForm");
    expect(bodyStateProblem(parse(""))).toBe("has no LessonForm");
  });
});
