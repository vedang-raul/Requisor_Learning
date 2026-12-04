// The lesson the admin Courses & Lessons tab's lesson form saves (plan task F2c3-N7), and what the
// form says about an uploaded video (plan task 3.7). The course save replaces every lesson row with
// what it is sent, so a field the form left out was lost: a save took a lesson out of its module,
// deleted a video's reading for good, and published a draft or launched a scheduled lesson at once.
// These tests save each kind of loaded lesson through lessonFromAdminForm and check that only what
// the form edits changes, that a newly pasted link orders the uploaded video removed, and that what
// it builds passes the course save's own checks. The page has no component tests (Jest runs in node,
// with no DOM), so its Save button is held to the helper, the form's text to the loaded lesson's, its
// video block's note to uploadedVideoNote and its key to the lesson's id and video id, by a parse of
// the page, as learn-page-video.test.ts holds the lesson page's VideoEmbed, and each rule of those
// checks is shown to fail on a fixture.
//
// course-catalog imports the database pool. validateCourse never queries it, and the stand-in keeps
// the test from making a pool at all.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { lessonFromAdminForm, uploadedVideoNote, type AdminLessonForm } from "@/lib/courses/admin-lesson-edit";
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
      save(withoutMedia(VIDEO), { videoId: PASTED }),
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
      save(YOUTUBE, { videoId: PASTED }),
      save(YOUTUBE, { title: "Plans that worked" }),
      save(YOUTUBE, { videoId: YOUTUBE.youtubeId }),
      save(READING, { videoId: PASTED }),
      save(CODE, { videoId: PASTED }),
      save(VIDEO, { mode: "reading", body: "Text.", videoId: PASTED }),
      ...NEW_FORMS.map((form) => lessonFromAdminForm(null, form, NEW_ID)),
      lessonFromAdminForm(null, { ...NEW_VIDEO, videoId: PASTED }, NEW_ID),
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

  // Plan task 3.7. Before it, the course save stored a pasted link but kept the uploaded video beside
  // it, every read hid the link again, and the next save of the course wrote the placeholder over it.
  it("pasting a YouTube link on a lesson that plays an uploaded video sends removeVideo", () => {
    expect(save(VIDEO, { videoId: PASTED })).toStrictEqual({ ...withoutMedia(VIDEO), youtubeId: PASTED, removeVideo: true });
    // The form's copy shows the placeholder and no media for a live video whose asset isn't ready
    // (lesson-video-mask.ts), and for a lesson with no video yet whose first upload went live, or is still
    // running, after Edit was clicked. The paste must replace that video too, as it does with media.
    expect(save(withoutMedia(VIDEO), { videoId: PASTED })).toStrictEqual({ ...withoutMedia(VIDEO), youtubeId: PASTED, removeVideo: true });
  });

  it("the course save takes a pasted link as an order to remove the uploaded video", () => {
    const pasted = validateCourse(courseOf(save(VIDEO, { videoId: PASTED })));
    expect(pasted.ok && pasted.removeVideoIds).toEqual([VIDEO.id]);
    // The order and media go no further than the save.
    expect(pasted.ok && pasted.course.lessons.map((saved) => [saved.youtubeId, "removeVideo" in saved, "media" in saved]))
      .toEqual([[PASTED, false, false]]);
    // The field left alone, on a plain save or a title edit, orders nothing.
    const kept = [save(VIDEO), save(VIDEO, { title: "Why most plans fail" })].map((lesson) => validateCourse(courseOf(lesson)));
    expect(kept.map((result) => result.ok && result.removeVideoIds)).toEqual([[], []]);
  });

  // A course read never shows a pending upload, so the form can't know whether a YouTube lesson has one.
  it("pasting a new link on a YouTube lesson sends removeVideo too, so an upload still running can't take over later", () => {
    expect(save(YOUTUBE, { videoId: PASTED })).toStrictEqual({ ...YOUTUBE, youtubeId: PASTED, removeVideo: true });
  });

  it("switching a reading or a code tutorial to video with a pasted link sends removeVideo", () => {
    const switched = [save(READING_FILE, { mode: "video", videoId: PASTED }), save(CODE, { mode: "video", videoId: PASTED })];
    expect(switched.map((saved) => saved.removeVideo)).toEqual([true, true]);
  });

  // The field holds the lesson's own link on every save of a YouTube lesson, and nothing on every save
  // of a lesson with an uploaded video, whose id is the placeholder. An order then would cancel a
  // tutor's upload, or detach the lesson's video, on a title edit.
  it("a save that keeps the lesson's own video sends no removeVideo", () => {
    const saves = [
      save(VIDEO),
      save(VIDEO, { title: "Why most plans fail" }),
      save(YOUTUBE),
      save(YOUTUBE, { title: "Plans that worked" }),
      save(YOUTUBE, { videoId: YOUTUBE.youtubeId }),
      save(YOUTUBE, { videoId: null }),
    ];
    expect(saves.map((saved) => "removeVideo" in saved)).toEqual(saves.map(() => false));
    expect([saves[0].youtubeId, saves[1].youtubeId]).toEqual([PLACEHOLDER_VIDEO, PLACEHOLDER_VIDEO]);
  });

  // The page's videoId follows the field in every tab. A video lesson saved as text loses its uploaded
  // video by the format rule anyway (lessonsToClean in lesson-media.ts), and a reading or code lesson
  // saved as text keeps a first video still uploading, which the order would cancel.
  it("a link left in the field sends no removeVideo when the lesson is saved as a reading or a code tutorial", () => {
    const saves = [
      save(READING, { videoId: PASTED }),
      save(CODE, { videoId: PASTED }),
      save(VIDEO, { mode: "reading", body: "Text.", videoId: PASTED }),
    ];
    expect(saves.map((saved) => "removeVideo" in saved)).toEqual([false, false, false]);
  });

  // A new lesson's id is made at save, so nothing can be attached to it yet.
  it("a new lesson sends no removeVideo, even with a link", () => {
    expect(lessonFromAdminForm(null, { ...NEW_VIDEO, videoId: PASTED }, NEW_ID)).toStrictEqual({
      id: NEW_ID, resources: [], keyTakeaways: [], title: "Kick-off", description: "New lesson.", youtubeId: PASTED, durationMin: 20,
      format: "video",
    });
  });
});

describe("uploadedVideoNote", () => {
  // VIDEO's media has captions. Every course read gives hasCaptions false today (lessonMediaOf in
  // lesson-video-mask.ts), so the note can't depend on captions.
  it("a lesson that plays an uploaded video says so under the link field", () => {
    const note = "Plays an uploaded video. A YouTube link pasted here replaces it when you save.";
    expect(uploadedVideoNote(VIDEO)).toBe(note);
    expect(uploadedVideoNote({ ...VIDEO, media: { status: "ready", hasCaptions: false } })).toBe(note);
  });

  // withoutMedia(VIDEO) is a video lesson with the placeholder and no media, as a course read gives a
  // lesson with no video yet, or one whose live video isn't ready (lesson-video-mask.ts).
  it("a lesson without an uploaded video, and a new lesson, get no note", () => {
    const lessons = [READING, READING_FILE, CODE, YOUTUBE, withoutMedia(VIDEO), null];
    expect(lessons.map((lesson) => uploadedVideoNote(lesson))).toEqual(lessons.map(() => null));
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
// The note the video block shows about an uploaded video (plan task 3.7), made and shown as written
// here, with runs of white space made one space. It sits straight in the video block's outer div,
// under the link field it explains and above the found-video preview: inside {videoId && (...)} it
// would show only once a link is pasted, and outside the video block the Reading and Code tutorial
// tabs would show it too.
const NOTE_HELPER = "uploadedVideoNote";
const NOTE = "videoNote";
const NOTE_STATE = `${NOTE_HELPER}(lesson)`;
const NOTE_LINE = `{${NOTE} && <p className="mt-1 text-[11px] text-zinc-500">{${NOTE}}</p>}`;
const VIDEO_MODE = 'mode === "video"';
/** The link field's value and the found-video preview's condition, as the video block writes them. */
const FIELD_VALUE = "value={url}";
const PREVIEW_CONDITION = "videoId";
// LessonForm fills its link field from the lesson it gets when it mounts, and its save reads a field
// that differs from that lesson's YouTube id as a newly pasted link, which orders the lesson's uploaded
// video removed (plan task 3.7). So the page keys the form by the lesson's video id as well as its id.
// Under a key of the id alone, a second click on a lesson's Edit after a reload in which its uploaded
// video went live, or reopening it while the closed form still animates out, hands the mounted form
// that newer copy: the field keeps the old link, and a title edit removes the video.
const FORM_LESSON = "{editingLesson}";
const FORM_KEY = '{editingLesson ? `${editingLesson.id}:${editingLesson.youtubeId}` : "new"}';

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

/** Whether the page imports the named helper, under its own name, from the helpers' module. */
function importsHelper(source: ts.SourceFile, name: string): boolean {
  return source.statements.filter(ts.isImportDeclaration).some(({ moduleSpecifier, importClause }) => {
    const names = importClause?.namedBindings;
    return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === HELPER_MODULE && names !== undefined && ts.isNamedImports(names)
      && names.elements.some((element) => element.propertyName === undefined && element.name.text === name);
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
  const imported = importsHelper(source, HELPER) ? [] : [`doesn't import ${HELPER} from ${HELPER_MODULE}`];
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

/** Whether an expression is `left && right`, as a JSX expression that shows something only sometimes. */
function isAnd(node: ts.Expression): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
}

/** The expression inside any parentheses around it. */
function unparenthesized(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? unparenthesized(node.expression) : node;
}

/** The outer element of each JSX expression {mode === "video" && (...)} under root. */
function videoBlocksIn(root: ts.Node, source: ts.SourceFile): readonly ts.Node[] {
  return nodesOf(root).filter(ts.isJsxExpression).flatMap(({ expression }) =>
    expression !== undefined && isAnd(expression) && written(expression.left, source) === VIDEO_MODE ? [unparenthesized(expression.right)] : []);
}

/** The condition of the nearest JSX expression {condition && ...} around a node, as written. */
function conditionAround(node: ts.Node, source: ts.SourceFile): string {
  const around: ts.Node | undefined = node.parent;
  if (around === undefined) return "no condition";
  if (ts.isJsxExpression(around) && around.expression !== undefined && isAnd(around.expression)) return written(around.expression.left, source);
  return conditionAround(around, source);
}

/** Where a note straight in a video block sits wrong, above its link field or below its found-video preview; null when between them. */
function misordered(note: ts.Node, block: ts.Node, source: ts.SourceFile): string | null {
  const inBlock = nodesOf(block);
  const field = inBlock.find((node) => ts.isJsxAttribute(node) && written(node, source) === FIELD_VALUE);
  const preview = inBlock.find((node) => ts.isJsxExpression(node) && node.expression !== undefined && isAnd(node.expression)
    && written(node.expression.left, source) === PREVIEW_CONDITION);
  if (field === undefined || note.getStart(source) < field.getEnd()) return "above the link field, not under it";
  if (preview !== undefined && preview.getStart(source) < note.getStart(source)) return "below the found-video preview, not above it";
  return null;
}

/** What breaks the rule that LessonForm's video block shows uploadedVideoNote's line; empty when it keeps it. */
function noteProblems(source: ts.SourceFile): readonly string[] {
  const imported = importsHelper(source, NOTE_HELPER) ? [] : [`doesn't import ${NOTE_HELPER} from ${HELPER_MODULE}`];
  const form = lessonFormIn(source);
  if (form === undefined) return [...imported, "has no LessonForm"];
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const nodes = nodesOf(form);
  const declared = nodes.filter(ts.isVariableDeclaration).filter(({ name }) => ts.isIdentifier(name) && name.text === NOTE);
  const states = declared.map(({ initializer }) => written(initializer, source));
  const made = states.length === 1 && states[0] === NOTE_STATE ? [] : [`makes ${NOTE} with ${states.join(" and ") || "nothing"}, not ${NOTE_STATE}`];
  const shown = nodes.filter(ts.isJsxExpression).filter((expression) => written(expression, source) === NOTE_LINE);
  const counted = shown.length === 1 ? [] : [`shows ${NOTE_LINE} ${shown.length} times in LessonForm, not once`];
  const blocks = videoBlocksIn(form, source);
  const placed = shown.filter((note) => !blocks.includes(note.parent)).map((note) =>
    `shows ${NOTE} behind ${conditionAround(note, source)}, not straight in the video block's outer div, on line ${lineOf(note)}`);
  const ordered = shown.filter((note) => blocks.includes(note.parent)).flatMap((note) => {
    const where = misordered(note, note.parent, source);
    return where === null ? [] : [`shows ${NOTE} ${where}, on line ${lineOf(note)}`];
  });
  // Any other use: the note written another way, or videoNote shown or passed somewhere else.
  const accounted = new Set<ts.Node>([...declared.map(({ name }) => name), ...shown.flatMap((note) => nodesOf(note))]);
  const strayLines = new Set(nodes.filter(ts.isIdentifier).filter((node) => node.text === NOTE && !accounted.has(node)).map(lineOf));
  const strays = [...strayLines].map((line) => `uses ${NOTE} outside its note line, on line ${line}`);
  return [...imported, ...made, ...counted, ...placed, ...ordered, ...strays];
}

/** What breaks the rule that the page keys each LessonForm by its lesson's id and video id; empty when it keeps it. */
function formKeyProblems(source: ts.SourceFile): readonly string[] {
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const forms = nodesOf(source).filter((node): node is ts.JsxOpeningLikeElement =>
    (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === "LessonForm");
  if (forms.length === 0) return ["never renders LessonForm"];
  return forms.flatMap((form) => {
    const value = (name: string): string => written(form.attributes.properties
      .find((property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText(source) === name)?.initializer, source);
    const [lesson, key] = [value("lesson"), value("key")];
    return [
      ...(lesson === FORM_LESSON ? [] : [`gives LessonForm ${lesson} as its lesson, not ${FORM_LESSON}, on line ${lineOf(form)}`]),
      ...(key === FORM_KEY ? [] : [`keys LessonForm with ${key}, not ${FORM_KEY}, on line ${lineOf(form)}`]),
    ];
  });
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

describe("the admin lesson form's uploaded-video note", () => {
  it("the admin lesson form shows the uploaded-video note in its video block", () => {
    expect(noteProblems(parse(readFileSync(PAGE, "utf8")))).toEqual([]);
  });
});

describe("the note check itself", () => {
  const IMPORT = `import { ${NOTE_HELPER} } from "${HELPER_MODULE}";`;
  /**
   * A page whose LessonForm, cut down to its video and reading blocks, makes its note with the given
   * expression, as many times as declarations says, and holds the given text in five places: first in
   * the video block, above the link field (line 7), under the bad-link line (line 10), inside the
   * found-video preview (line 14), after that preview (line 16) and in the reading block (line 22).
   * Those lines hold with one declaration.
   */
  const notePage = ({
    imports = IMPORT, state = NOTE_STATE, declarations = 1, above = "", video = NOTE_LINE, pasted = "", below = "", reading = "",
  } = {}): ts.SourceFile =>
    parse([
      imports,
      "function LessonForm({ lesson }) {",
      ...Array.from({ length: declarations }, () => `  const ${NOTE} = ${state};`),
      "  return (",
      "    <Card>",
      `      {${VIDEO_MODE} && (`,
      `        <div>${above}`,
      "          <Input value={url} onChange={(e) => setUrl(e.target.value)} />",
      '          {urlInvalid && <p className="mt-1 text-[11px] text-red-600">Couldn&apos;t find a video ID in that URL.</p>}',
      `          ${video}`,
      "          {videoId && (",
      "            <motion.div>",
      '              <img src={youTubeThumb(videoId)} alt="" />',
      `              ${pasted}`,
      "            </motion.div>",
      `          )}${below}`,
      "        </div>",
      "      )}",
      '      {mode === "reading" && (',
      "        <div>",
      "          <Textarea value={body} onChange={(e) => setBody(e.target.value)} />",
      `          ${reading}`,
      "        </div>",
      "      )}",
      "    </Card>",
      "  );",
      "}",
    ].join("\n"));
  const misplaced = (condition: string, line: number): string =>
    `shows ${NOTE} behind ${condition}, not straight in the video block's outer div, on line ${line}`;

  it("accepts the note as the page shows it", () => {
    expect(noteProblems(notePage())).toEqual([]);
  });

  it.each([
    ["is shown in the reading block", notePage({ video: "", reading: NOTE_LINE }), [misplaced('mode === "reading"', 22)]],
    ["is shown inside {videoId && (...)}, so only after a paste", notePage({ video: "", pasted: NOTE_LINE }), [misplaced("videoId", 14)]],
    ["is shown above the link field", notePage({ video: "", above: NOTE_LINE }), [`shows ${NOTE} above the link field, not under it, on line 7`]],
    ["is shown below the found-video preview", notePage({ video: "", below: NOTE_LINE }),
      [`shows ${NOTE} below the found-video preview, not above it, on line 16`]],
    [`is made from ${NOTE_HELPER}(null)`, notePage({ state: `${NOTE_HELPER}(null)` }), [`makes ${NOTE} with ${NOTE_HELPER}(null), not ${NOTE_STATE}`]],
    // Made once: tsc would refuse a page with none, or two in one scope, but this check holds the rule itself.
    ["is never made", notePage({ declarations: 0 }), [`makes ${NOTE} with nothing, not ${NOTE_STATE}`]],
    ["is made twice", notePage({ declarations: 2 }), [`makes ${NOTE} with ${NOTE_STATE} and ${NOTE_STATE}, not ${NOTE_STATE}`]],
    ["is declared but never shown", notePage({ video: "" }), [`shows ${NOTE_LINE} 0 times in LessonForm, not once`]],
    ["is shown twice", notePage({ video: `${NOTE_LINE}\n          ${NOTE_LINE}` }), [`shows ${NOTE_LINE} 2 times in LessonForm, not once`]],
    ["comes from a helper the page doesn't import", notePage({ imports: "" }), [`doesn't import ${NOTE_HELPER} from ${HELPER_MODULE}`]],
    // The last two show the check's other rules failing: the line compared as written, videoNote used
    // nowhere else, and LessonForm found at all.
    ["is written with another class", notePage({ video: NOTE_LINE.replace("text-zinc-500", "text-red-600") }),
      [`shows ${NOTE_LINE} 0 times in LessonForm, not once`, `uses ${NOTE} outside its note line, on line 10`]],
    ["has no LessonForm to be shown in", parse(IMPORT), ["has no LessonForm"]],
  ])("refuses a page whose note %s", (_label, page, problems) => {
    expect(noteProblems(page)).toEqual(problems);
  });
});

describe("the admin lesson form's key", () => {
  it("the page keys the admin lesson form by its lesson's id and video id", () => {
    expect(formKeyProblems(parse(readFileSync(PAGE, "utf8")))).toEqual([]);
  });
});

describe("the form key check itself", () => {
  /** A page that renders LessonForm, on line 2, with the given attributes. */
  const keyPage = (attributes: string): ts.SourceFile =>
    parse(["function ContentManager() {", `  return <LessonForm ${attributes} courseSlug={course.slug} />;`, "}"].join("\n"));

  it("accepts the key as the page writes it", () => {
    expect(formKeyProblems(keyPage(`key=${FORM_KEY} lesson=${FORM_LESSON}`))).toEqual([]);
  });

  it.each([
    ["keyed by its lesson's id alone, as before", `key={editingLesson?.id ?? "new"} lesson=${FORM_LESSON}`,
      [`keys LessonForm with {editingLesson?.id ?? "new"}, not ${FORM_KEY}, on line 2`]],
    ["with no key", `lesson=${FORM_LESSON}`, [`keys LessonForm with nothing, not ${FORM_KEY}, on line 2`]],
    ["given another lesson than its key names", `key=${FORM_KEY} lesson={course.lessons[0]}`,
      [`gives LessonForm {course.lessons[0]} as its lesson, not ${FORM_LESSON}, on line 2`]],
  ])("refuses a LessonForm %s", (_label, attributes, problems) => {
    expect(formKeyProblems(keyPage(attributes))).toEqual(problems);
  });

  it("refuses a page that never renders LessonForm", () => {
    expect(formKeyProblems(parse("function ContentManager() {\n  return null;\n}"))).toEqual(["never renders LessonForm"]);
  });
});
