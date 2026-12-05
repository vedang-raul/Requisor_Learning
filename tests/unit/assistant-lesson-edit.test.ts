// The assistant's lesson edit and its confirmation card (plan task SW2). propose_update_lesson used
// to delete a lesson's text when it set a video, and the card named neither that nor the video a
// text takes away, so a confirmed edit could lose a lesson's whole reading with no history to
// restore it from. getCourses is the edit's only database read and is stubbed; validateCourse stays
// real, so every edit proposed here is one the course save accepts. These tests sit apart from
// assistant-actions.test.ts because main's copy of that file lacks the media branch's update tests.
// No rows by default: get_lesson_content asks which courses the tutor owns, and with none here this tutor reads the course as a learner does.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn().mockResolvedValue({ rows: [] }) } }));
jest.mock("@/lib/courses/course-catalog", () => ({
  getCourses: jest.fn(),
  validateCourse: jest.requireActual<typeof import("@/lib/courses/course-catalog")>("@/lib/courses/course-catalog").validateCourse,
}));

import { isDeepStrictEqual } from "node:util";
import { cardLines, cardPrompt } from "@/components/assistant/assistant-card-text";
import type { AssistantAction } from "@/lib/assistant/assistant-actions";
import { runAssistantTool, toolsForRole } from "@/lib/assistant/assistant-tools";
import { getCourses } from "@/lib/courses/course-catalog";
import type { Course, Lesson, Resource } from "@/lib/types";
import { isPlaceholder, PLACEHOLDER_VIDEO } from "@/lib/utils";

type LessonEdit = Extract<AssistantAction, { kind: "update_lesson" }>;

const tutor = { userId: 7, role: "tutor" as const };
const OLD_VIDEO = "dQw4w9WgXcQ";
const NEW_VIDEO = "M7lc1UVf-VE";
const LINK = { youtube_url: `https://youtu.be/${NEW_VIDEO}` } as const;
// Longer than the text lesson's own text, so that replacing that text doesn't shorten it.
const TEXT = { text_body: "Read this text instead of the video." } as const;
// Neither a link nor a text, so the lesson's video and text must stay as they are.
const RETITLE = { title: "A new title" } as const;
const UNGRADED = { requires_submission: false } as const;
// Every field the tool can change, the lesson's text among them, so that the card has the most lines it can.
const EVERY_FIELD = {
  title: "Intro", description: "New words", section: "Deep dive", duration_min: 15, ...TEXT,
  assignment: "Hand in a one-page summary.", ...UNGRADED, key_takeaways: ["Plan first", "Check twice"],
} as const;
type Change = Readonly<Record<string, string | number | boolean | readonly string[]>>;

const VIDEO_REPLACED = "Video replaced with the YouTube link";
const BECOMES_VIDEO = "Becomes a video lesson with the YouTube link";
const TEXT_STAYS = "Its text stays, as the reading below the video";
const BECOMES_TEXT = "Becomes a text lesson";
const VIDEO_GONE = "Removes the lesson's video";
const UPLOAD_GONE = "Removes the uploaded video";
const READING_GONE = "Removes the reading below the video";
const TUTORIAL_TEXT_GONE = "Removes the tutorial's text";
const FILE_GONE = "Removes the attached reading file";
const SUBMISSION_GONE = "Removes the graded submission requirement, with any points and due date";

const frozen = <T>(items: T[]): T[] => Object.freeze(items) as T[];
const GUIDE: Resource = Object.freeze({ label: "Guide", url: "https://example.com", type: "link" as const });

/**
 * A lesson as getCourses shows it, frozen so that an edit which changed the course it read would fail.
 * It holds every field a lesson of any format may have, so that the field check below sees an edit
 * that takes one away.
 */
const lesson = (fields: Partial<Lesson> & Pick<Lesson, "id" | "title" | "youtubeId">): Lesson => Object.freeze({
  description: "d", durationMin: 10, section: "Basics", assignment: "Write it up", thumbnailUrl: `/api/resources/${"b".repeat(32)}`,
  resources: frozen([GUIDE]), keyTakeaways: frozen(["Keep it"]), requiresSubmission: false, ...fields,
});

const youtube = lesson({ id: "demo-course-youtube", title: "Watch", format: "video", youtubeId: OLD_VIDEO });
// No format, which the Lesson type reads as video, as the lessons in assistant-actions.test.ts have.
const videoWithReading = lesson({ id: "demo-course-reading-below", title: "Watch and read", youtubeId: OLD_VIDEO, body: "Notes to read after watching." });
// A video, a reading below it and a graded submission: one edit can take away all three.
const gradedVideo = lesson({
  id: "demo-course-graded-video", title: "Watch, read, hand in", format: "video", youtubeId: OLD_VIDEO, body: "Notes to read after watching.",
  requiresSubmission: true, assignmentMarks: 20, assignmentDueDate: "2027-02-01",
});
// A live uploaded video shows only as media: its YouTube id is masked to the placeholder.
const uploaded = lesson({ id: "demo-course-uploaded", title: "Lecture", format: "video", youtubeId: PLACEHOLDER_VIDEO, media: { status: "ready", hasCaptions: false } });
// A draft still waiting for its video.
const waiting = lesson({ id: "demo-course-waiting", title: "Coming soon", format: "video", youtubeId: PLACEHOLDER_VIDEO, published: false });
// Graded, so that the field check covers the submission settings too.
const text = lesson({
  id: "demo-course-text", title: "Read", format: "reading", youtubeId: "", body: "The whole lesson, as text.",
  requiresSubmission: true, assignmentMarks: 10, assignmentDueDate: "2026-12-31",
});
// Scheduled, so that the field check covers its launch time too.
const file = lesson({ id: "demo-course-file", title: "Handout", format: "reading", youtubeId: "", bodyFileUrl: `/api/resources/${"a".repeat(32)}`, publishAt: "2027-01-05T09:00:00.000Z" });
// Only an imported or older code tutorial has neither starter code nor a language (the tutor's editor
// always sets a language), and the course save lets it become a video or text lesson.
const plainCode = lesson({ id: "demo-course-code-plain", title: "Try", format: "code-tutorial", youtubeId: "", body: "Run this." });
const code = lesson({ id: "demo-course-code", title: "Try it", format: "code-tutorial", youtubeId: "", body: "Run this.", starterCode: "print(1)", language: "python" });
/** The lessons a link or a text can change; the code tutorial with starter code refuses both. */
const EDITABLE: readonly Lesson[] = [youtube, videoWithReading, gradedVideo, uploaded, waiting, text, file, plainCode];

const course: Course = {
  slug: "demo-course", title: "Demo Course", tagline: "t", category: "product", level: "Beginner", tags: [],
  cover: "c", addedAt: "2026-09-01", revision: 3, published: true, lessons: [...EDITABLE, code],
};

const mockedGetCourses = getCourses as jest.Mock;
// A lasting value, not queued ones, as in assistant-actions.test.ts.
beforeEach(() => mockedGetCourses.mockResolvedValue([course]));

const askToEdit = (target: Lesson, change: Change) =>
  runAssistantTool("propose_update_lesson", JSON.stringify({ course_slug: course.slug, lesson_id: target.id, ...change }), tutor);

/** The edit the tool proposes; a refusal fails the test with the tool's reason. */
async function propose(target: Lesson, change: Change): Promise<LessonEdit> {
  const { action, content } = await askToEdit(target, change);
  if (action?.kind !== "update_lesson") throw new Error(`No lesson edit was proposed: ${content}`);
  return action;
}

/** The card lines that account for an edit changing or taking away a field: one that says it goes, or one that says where it went. */
const NAMED_BY: Readonly<Partial<Record<keyof Lesson, readonly string[]>>> = {
  body: ["Lesson text replaced", READING_GONE, TUTORIAL_TEXT_GONE],
  bodyFileUrl: [FILE_GONE],
  youtubeId: [VIDEO_REPLACED, VIDEO_GONE],
  // Not the link's first line: cardPrompt reads out only the lines that start with "Removes " or "Shortens ".
  media: [VIDEO_GONE, UPLOAD_GONE],
  requiresSubmission: [SUBMISSION_GONE],
  assignmentMarks: [SUBMISSION_GONE],
  assignmentDueDate: [SUBMISSION_GONE],
};
// A retitle's own change, and the format that the lines above describe.
const EXEMPT: ReadonlySet<keyof Lesson> = new Set<keyof Lesson>(["title", "format"]);

/** What the lesson holds in a field once the course save has run, or undefined for nothing. */
function held(target: Lesson, field: keyof Lesson): unknown {
  if (field === "youtubeId") return isPlaceholder(target.youtubeId) ? undefined : target.youtubeId;
  // media is read only and the save ignores it. The uploaded video stays unless removeVideo asks for
  // it to go or the lesson stops being a video lesson (lessonsToClean in src/lib/server/media/lesson-media.ts).
  if (field === "media") return (target.format ?? "video") === "video" && !target.removeVideo ? target.media : undefined;
  const value: unknown = target[field];
  return value === "" || (Array.isArray(value) && value.length === 0) ? undefined : value;
}

/** What a card gets wrong about an edit: a field it changes or takes away with no line naming that, or a removal that doesn't happen. */
function misnamed(before: Lesson, { lesson: after, summary }: LessonEdit): readonly string[] {
  const fields = (Object.keys(before) as (keyof Lesson)[]).filter((field) => !EXEMPT.has(field) && held(before, field) !== undefined);
  const lost = fields.filter((field) => !isDeepStrictEqual(held(after, field), held(before, field)));
  const namedBy = (field: keyof Lesson): readonly string[] => NAMED_BY[field] ?? [];
  const unnamed = lost.filter((field) => !namedBy(field).some((line) => summary.includes(line))).map((field) => `${field} changes, unnamed`);
  const untrue = summary.filter((line) => line.startsWith("Removes ") && !lost.some((field) => namedBy(field).includes(line))).map((line) => `"${line}", untrue`);
  return [...unnamed, ...untrue];
}

describe("the assistant's lesson edit", () => {
  it("a new YouTube link keeps the reading below a lesson's video", async () => {
    const { lesson: after, summary } = await propose(videoWithReading, LINK);
    expect(after).toMatchObject({ format: "video", youtubeId: NEW_VIDEO, body: videoWithReading.body, removeVideo: true });
    expect(summary).toEqual([VIDEO_REPLACED]);
  });

  it("a YouTube link on a text lesson keeps its text as the reading below the video", async () => {
    const { lesson: after, summary } = await propose(text, LINK);
    expect(after).toMatchObject({ format: "video", youtubeId: NEW_VIDEO, body: text.body });
    expect(summary).toEqual([BECOMES_VIDEO, TEXT_STAYS]);
  });

  it("a YouTube link on a reading with an attached file drops the file, and the card says so", async () => {
    const { lesson: after, summary } = await propose(file, LINK);
    expect(after).toMatchObject({ format: "video", youtubeId: NEW_VIDEO });
    // The course save takes a file only on a reading.
    expect(after).not.toHaveProperty("bodyFileUrl");
    expect(summary).toEqual([BECOMES_VIDEO, FILE_GONE]);
  });

  it("a YouTube link on a lesson with an uploaded video says it removes that video", async () => {
    const { lesson: after, summary } = await propose(uploaded, LINK);
    expect(after).toMatchObject({ format: "video", youtubeId: NEW_VIDEO, removeVideo: true });
    expect(summary).toEqual([VIDEO_REPLACED, UPLOAD_GONE]);
  });

  it("an edit that removes the uploaded video doesn't carry its media, and one that keeps the video does", async () => {
    // After a link or a text the save leaves no uploaded video, so the proposal must not claim one. A key
    // that holds undefined still counts as carried: toHaveProperty finds it.
    expect((await propose(uploaded, LINK)).lesson).not.toHaveProperty("media");
    expect((await propose(uploaded, TEXT)).lesson).not.toHaveProperty("media");
    // Any other edit leaves the video where it is, so its media stays true.
    expect((await propose(uploaded, RETITLE)).lesson.media).toEqual(uploaded.media);
  });

  it("text for a video lesson turns it into a text lesson, and the card says it removes the video", async () => {
    for (const before of [youtube, uploaded]) {
      const { lesson: after, summary } = await propose(before, TEXT);
      expect({ id: after.id, format: after.format, youtubeId: after.youtubeId, body: after.body, summary }).toEqual({
        id: before.id, format: "reading", youtubeId: "", body: TEXT.text_body, summary: [BECOMES_TEXT, VIDEO_GONE],
      });
    }
  });

  it("text for a video lesson with a reading below the video says it removes that reading", async () => {
    const { lesson: after, summary } = await propose(videoWithReading, TEXT);
    expect({ format: after.format, youtubeId: after.youtubeId, body: after.body, summary }).toEqual({
      format: "reading", youtubeId: "", body: TEXT.text_body, summary: [BECOMES_TEXT, VIDEO_GONE, READING_GONE],
    });
    // A shorter text says the same: the whole reading goes, which its own line says already.
    expect((await propose(videoWithReading, { text_body: "Short." })).summary).toEqual([BECOMES_TEXT, VIDEO_GONE, READING_GONE]);
  });

  it("text for a lesson with no video doesn't say it removes one", async () => {
    // A video lesson still waiting for its video (the placeholder id and no media), and a reading.
    expect((await propose(waiting, TEXT)).summary).toEqual([BECOMES_TEXT]);
    expect((await propose(text, TEXT)).summary).toEqual(["Lesson text replaced"]);
  });

  // get_lesson_content shows the model at most the first 6,000 characters of a lesson's text and the first
  // 2,000 of its assignment, and the chat cuts every tool result at 8,000. Asked to add a sentence, a model
  // may send what it saw plus the sentence, and confirming would lose the rest for good.
  it("text that makes a text lesson shorter says by how much, and is read out", async () => {
    const longRead = lesson({ id: "demo-course-long-read", title: "Long read", format: "reading", youtubeId: "", body: "a".repeat(9000) });
    mockedGetCourses.mockResolvedValue([{ ...course, lessons: [...course.lessons, longRead] }]);
    const edit = await propose(longRead, { text_body: `${"a".repeat(6000)} One more paragraph.` });
    expect(edit.lesson.body).toHaveLength(6020);
    expect(edit.summary).toEqual(["Lesson text replaced", "Shortens the lesson text from 9,000 to 6,020 characters"]);
    expect(cardPrompt(edit)).toBe(
      "Confirmation needed. Update lesson in Demo Course: Long read. Shortens the lesson text from 9,000 to 6,020 characters. Say yes to save changes, or no to cancel.");
  });

  it("a shorter assignment says by how much, and is read out", async () => {
    const briefed = lesson({ id: "demo-course-briefed", title: "Brief", format: "reading", youtubeId: "", body: "Read the brief.", assignment: "b".repeat(3400) });
    mockedGetCourses.mockResolvedValue([{ ...course, lessons: [...course.lessons, briefed] }]);
    const edit = await propose(briefed, { assignment: `${"b".repeat(2000)} Cite at least two sources.` });
    expect(edit.lesson.assignment).toHaveLength(2027);
    expect(edit.summary).toEqual(["Assignment updated", "Shortens the assignment from 3,400 to 2,027 characters"]);
    expect(cardPrompt(edit)).toBe(
      "Confirmation needed. Update lesson in Demo Course: Brief. Shortens the assignment from 3,400 to 2,027 characters. Say yes to save changes, or no to cancel.");
  });

  it("text or an assignment no shorter than before doesn't say it shortens anything", async () => {
    // The same length, and a longer assignment.
    expect((await propose(text, { text_body: "The whole lesson, as text!", assignment: "Write it up, please." })).summary)
      .toEqual(["Lesson text replaced", "Assignment updated"]);
    // The tool trims what it is sent, so a text saved with a line break at its end and sent back as it is isn't shorter.
    const saved = lesson({ id: "demo-course-saved", title: "Saved", format: "reading", youtubeId: "", body: "Notes.\n\n", assignment: "Hand it in.\n" });
    mockedGetCourses.mockResolvedValue([{ ...course, lessons: [...course.lessons, saved] }]);
    expect((await propose(saved, { text_body: "Notes.", assignment: "Hand it in!" })).summary).toEqual(["Lesson text replaced", "Assignment updated"]);
  });

  it("a code tutorial without starter code or a language can take a link or a text, and the card says what happens to its text", async () => {
    const linked = await propose(plainCode, LINK);
    expect(linked.lesson).toMatchObject({ format: "video", youtubeId: NEW_VIDEO, body: plainCode.body });
    expect(linked.summary).toEqual([BECOMES_VIDEO, TEXT_STAYS]);
    const written = await propose(plainCode, TEXT);
    expect(written.lesson).toMatchObject({ format: "reading", youtubeId: "", body: TEXT.text_body });
    expect(written.summary).toEqual([BECOMES_TEXT, TUTORIAL_TEXT_GONE]);
  });

  it("the card's lines name every field the edit removes", async () => {
    const cases = [
      ...EDITABLE.flatMap((before) => [LINK, TEXT, RETITLE].map((change) => [before, change] as const)),
      // Only a lesson with a graded submission has one to take away.
      ...[text, gradedVideo].map((before) => [before, UNGRADED] as const),
    ];
    const problems = await Promise.all(cases.map(async ([before, change]) =>
      misnamed(before, await propose(before, change)).map((problem) => `${before.id} given ${Object.keys(change)[0]}: ${problem}`)));
    expect(problems.flat()).toEqual([]);
  });

  it("removing a graded submission says so, and is read out", async () => {
    const edit = await propose(text, UNGRADED);
    expect(edit.summary).toEqual(["Removes the graded submission requirement, with any points and due date"]);
    expect(["requiresSubmission", "assignmentMarks", "assignmentDueDate"].filter((field) => field in edit.lesson)).toEqual([]);
    expect(cardPrompt(edit)).toBe(
      "Confirmation needed. Update lesson in Demo Course: Read. Removes the graded submission requirement, with any points and due date. Say yes to save changes, or no to cancel.");
  });

  it("a lesson with no graded submission isn't told it loses one", async () => {
    // A model may send requires_submission false with any edit: for such a lesson it changes nothing.
    const { lesson: after, summary } = await propose(youtube, { ...RETITLE, ...UNGRADED });
    expect({ after, summary }).toEqual({ after: { ...youtube, title: RETITLE.title }, summary: [`Title: ${RETITLE.title}`] });
    const { action, content } = await askToEdit(youtube, UNGRADED);
    expect({ action, content: JSON.parse(content) }).toEqual({
      action: undefined, content: { status: "no_change", note: "Nothing would change: the lesson already has those details." },
    });
  });

  it("the tool's descriptions say what a link, a text and an assignment do to a lesson", () => {
    const tool = toolsForRole("tutor").find((t) => t.function.name === "propose_update_lesson");
    const { properties } = tool?.function.parameters as { properties: Record<string, { description?: string }> };
    expect({
      youtube_url: properties.youtube_url.description, text_body: properties.text_body.description, assignment: properties.assignment.description,
    }).toEqual({
      youtube_url: "Makes it a video lesson with this video; its text stays as the reading below the video",
      text_body: "Makes it a text lesson with this content, which replaces all of its text; a video lesson loses its video",
      assignment: "The whole assignment text, which replaces the current one",
    });
  });

  // Its starter code and language are allowed only on a code tutorial, so the course save refuses either.
  it("a code tutorial given a link or a text is still refused, as before", async () => {
    for (const change of [LINK, TEXT]) {
      const { action, content } = await askToEdit(code, change);
      expect({ action, content: JSON.parse(content) }).toEqual({ action: undefined, content: { error: "Those changes aren't valid: Invalid lesson fields." } });
    }
  });
});

describe("the spoken confirmation", () => {
  it("a spoken confirmation reads out what the edit removes", async () => {
    expect(cardPrompt(await propose(uploaded, TEXT))).toBe(
      "Confirmation needed. Update lesson in Demo Course: Lecture. Removes the lesson's video. Say yes to save changes, or no to cancel.");
    expect(cardPrompt(await propose(file, LINK))).toBe(
      "Confirmation needed. Update lesson in Demo Course: Handout. Removes the attached reading file. Say yes to save changes, or no to cancel.");
    // A link takes the tutor's own upload away too, which its first line doesn't say aloud.
    expect(cardPrompt(await propose(uploaded, LINK))).toBe(
      "Confirmation needed. Update lesson in Demo Course: Lecture. Removes the uploaded video. Say yes to save changes, or no to cancel.");
    // Removals come after the lines of every other field the edit changes, and are still shown and read out.
    const busy = await propose(videoWithReading, { title: "Intro", description: "New words", section: "Deep dive", duration_min: 15, ...TEXT });
    expect(busy.summary).toEqual(["Title: Intro", "Description updated", "Section: Deep dive", "Length: 15 min", BECOMES_TEXT, VIDEO_GONE, READING_GONE]);
    expect(cardPrompt(busy)).toBe(
      "Confirmation needed. Update lesson in Demo Course: Intro. Removes the lesson's video. Removes the reading below the video. Say yes to save changes, or no to cancel.");
    // Each removal is its own sentence, in the card's order. The first line, the lesson's title, is read
    // once, as before, even when it happens to start with "Removes ".
    const twoRemovals: LessonEdit = {
      kind: "update_lesson", id: "a1", courseSlug: course.slug, courseTitle: course.title, lesson: { ...waiting, title: "Removes stains fast" },
      summary: [BECOMES_TEXT, VIDEO_GONE, FILE_GONE],
    };
    expect(cardPrompt(twoRemovals)).toBe(
      "Confirmation needed. Update lesson in Demo Course: Removes stains fast. Removes the lesson's video. Removes the attached reading file. Say yes to save changes, or no to cancel.");
  });

  it("an edit that changes every field shows every line on the card, and reads out every removal", async () => {
    const edit = await propose(gradedVideo, EVERY_FIELD);
    expect(edit.summary).toEqual([
      "Title: Intro", "Description updated", "Section: Deep dive", "Length: 15 min", BECOMES_TEXT, VIDEO_GONE, READING_GONE,
      "Assignment updated", SUBMISSION_GONE, "2 key takeaways",
    ]);
    expect(cardLines(edit)).toEqual(["Intro", ...edit.summary]);
    expect(cardPrompt(edit)).toBe(
      `Confirmation needed. Update lesson in Demo Course: Intro. ${VIDEO_GONE}. ${READING_GONE}. ${SUBMISSION_GONE}. Say yes to save changes, or no to cancel.`);
    // No save path writes a lesson with both a reading below its video and an attached file (validateCourse refuses
    // it), but the tool would still build its longest summary, 11 lines, from one, and the card must show them all.
    const readingAndFile = lesson({ ...gradedVideo, id: "demo-course-reading-and-file", bodyFileUrl: `/api/resources/${"c".repeat(32)}` });
    mockedGetCourses.mockResolvedValue([{ ...course, lessons: [...course.lessons, readingAndFile] }]);
    const longest = await propose(readingAndFile, EVERY_FIELD);
    expect(cardLines(longest)).toEqual([
      "Intro", "Title: Intro", "Description updated", "Section: Deep dive", "Length: 15 min", BECOMES_TEXT, VIDEO_GONE, READING_GONE, FILE_GONE,
      "Assignment updated", SUBMISSION_GONE, "2 key takeaways",
    ]);
    expect(cardPrompt(longest)).toBe(
      `Confirmation needed. Update lesson in Demo Course: Intro. ${VIDEO_GONE}. ${READING_GONE}. ${FILE_GONE}. ${SUBMISSION_GONE}. Say yes to save changes, or no to cancel.`);
  });

  it("a lesson edit's card shows every line however long its summary, and reads out a removal at its end", () => {
    // Built by hand, longer than any summary the tool builds, so that a cap on the card fails here even at a
    // length the tool's own summaries never reach.
    const long: LessonEdit = {
      kind: "update_lesson", id: "a5", courseSlug: course.slug, courseTitle: course.title, lesson: file,
      summary: [...Array.from({ length: 19 }, (_, i) => `Change ${i + 1}`), FILE_GONE],
    };
    expect(cardLines(long)).toEqual([file.title, ...long.summary]);
    expect(cardPrompt(long)).toBe(`Confirmation needed. Update lesson in Demo Course: Handout. ${FILE_GONE}. Say yes to save changes, or no to cancel.`);
  });

  it("a spoken confirmation without removals reads as before", async () => {
    // The sentences as cardPrompt words them today: the title and the card's first line, then the question.
    expect(cardPrompt(await propose(text, LINK))).toBe("Confirmation needed. Update lesson in Demo Course: Read. Say yes to save changes, or no to cancel.");
    // Only a line that starts with "Removes " is a removal, so a title line that contains the word is not read out.
    expect(cardPrompt(await propose(text, { title: "Stain Remover: Removes Grease" }))).toBe(
      "Confirmation needed. Update lesson in Demo Course: Stain Remover: Removes Grease. Say yes to save changes, or no to cancel.");
    expect(cardPrompt({ kind: "update_course", id: "a2", courseSlug: course.slug, courseTitle: course.title, changes: { title: "New title" }, summary: ["Title: New title", "Final assessment updated"] }))
      .toBe("Confirmation needed. Update Demo Course: Title: New title. Say yes to save changes, or no to cancel.");
    expect(cardPrompt({ kind: "open_page", id: "a3", href: "/app/tutor/", label: "Tutor Workspace" })).toBe("Confirmation needed. Go to Tutor Workspace. Say yes to go, or no to cancel.");
    // Only a lesson edit has removal lines. A Program Builder card's lines start with the model's words,
    // here an employer's name.
    expect(cardPrompt({ kind: "program_builder", id: "a4", run: "fill", form: { topic: "Safety", employer: "Removes Ltd" }, summary: ["Safety", "Removes Ltd"] }))
      .toBe("Confirmation needed. Fill in the Program Builder: Safety. Say yes to fill in, or no to cancel.");
  });
});

describe("what the assistant reads of a lesson", () => {
  it("get_lesson_content says when it cuts an assignment short, as it does a lesson's text", async () => {
    const briefed = lesson({ id: "demo-course-briefed", title: "Brief", format: "reading", youtubeId: "", body: "Read the brief.", assignment: "b".repeat(3400) });
    const fits = lesson({ id: "demo-course-fits", title: "Fits", format: "reading", youtubeId: "", body: "Read the brief.", assignment: "c".repeat(2000) });
    mockedGetCourses.mockResolvedValue([{ ...course, lessons: [...course.lessons, briefed, fits] }]);
    const read = async (target: Lesson): Promise<Record<string, unknown>> =>
      JSON.parse((await runAssistantTool("get_lesson_content", JSON.stringify({ lesson_id: target.id }), tutor)).content);
    expect(await read(briefed)).toMatchObject({ assignment: "b".repeat(2000), assignment_truncated: true });
    for (const target of [text, fits]) {
      const whole = await read(target);
      expect({ assignment: whole.assignment, cut: "assignment_truncated" in whole }).toEqual({ assignment: target.assignment, cut: false });
    }
  });
});
