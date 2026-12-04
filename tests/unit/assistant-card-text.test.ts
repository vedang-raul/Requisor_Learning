// What each assistant confirmation card says: its title, its lines and the sentence read out for it
// (cardLines and cardPrompt), for every kind of action and each way a kind can read. These pin the
// wording as it is, so that the card's text can live in a module of its own, apart from the card's
// React code and the store it loads (plan task SW2). update_lesson's own lines are pinned in
// assistant-lesson-edit.test.ts. Plan task 3.8 added rows a25 and a26 and the source check at the end:
// a new lesson's label uses the shared placeholder rule and ignores media, which the save drops.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cardLines, cardPrompt } from "@/components/assistant/assistant-card-text";
import type { AssistantAction } from "@/lib/assistant/assistant-actions";
import type { Course, Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

const lesson = (fields: Partial<Lesson> = {}): Lesson => ({
  id: "safety-ladders", title: "Ladders", description: "d", youtubeId: "dQw4w9WgXcQ", durationMin: 12,
  keyTakeaways: ["Three points of contact"], resources: [{ label: "Guide", url: "https://example.com", type: "link" }], ...fields,
});

const course = (lessons: Lesson[], tags: string[] = []): Course => ({
  slug: "safety", title: "Site Safety", tagline: "t", category: "product", level: "Beginner", tags, cover: "c", addedAt: "2026-09-01", lessons,
});

type Case = { readonly name: string; readonly action: AssistantAction; readonly prompt: string; readonly lines: readonly string[] };

const ask = (detail: string, confirm: string) => `Confirmation needed. ${detail}. Say yes to ${confirm}, or no to cancel.`;
const ANN = { userId: 4, personName: "Ann", personEmail: "ann@example.edu" } as const;

const CASES: readonly Case[] = [
  {
    name: "a practice assignment", action: { kind: "generate_assignment", id: "a1", lessonId: "l1", lessonTitle: "Ladders", courseSlug: "safety" },
    prompt: ask("Create my practice assignment: Ladders", "create it"), lines: ["Ladders"],
  },
  {
    name: "a quiz", action: { kind: "open_quiz", id: "a2", lessonId: "l1", lessonTitle: "Ladders", courseSlug: "safety" },
    prompt: ask("Take the quiz: Ladders", "open quiz"), lines: ["Ladders"],
  },
  {
    name: "a page", action: { kind: "open_page", id: "a3", href: "/app/tutor/", label: "Tutor Workspace" },
    prompt: ask("Go to Tutor Workspace", "go"), lines: [],
  },
  {
    name: "approving a member", action: { kind: "review_person", id: "a4", ...ANN, universityName: "University One", decision: "approve" },
    prompt: ask("Approve to join: Ann · ann@example.edu", "approve"), lines: ["Ann · ann@example.edu", "They get access to University One."],
  },
  {
    name: "approving a member with no university name", action: { kind: "review_person", id: "a5", ...ANN, universityName: "", decision: "approve" },
    prompt: ask("Approve to join: Ann · ann@example.edu", "approve"), lines: ["Ann · ann@example.edu", "They get access."],
  },
  {
    name: "making a tutor", action: { kind: "review_person", id: "a6", ...ANN, universityName: "University One", decision: "approve-tutor" },
    prompt: ask("Make a tutor: Ann · ann@example.edu", "make tutor"), lines: ["Ann · ann@example.edu", "They get the tutor workspace."],
  },
  {
    name: "declining a tutor request", action: { kind: "review_person", id: "a7", ...ANN, universityName: "University One", decision: "decline-tutor" },
    prompt: ask("Decline tutor request: Ann · ann@example.edu", "decline"), lines: ["Ann · ann@example.edu", "They stay a student."],
  },
  {
    name: "removing a course's tutor", action: { kind: "assign_tutor", id: "a8", courseSlug: "safety", courseTitle: "Site Safety", tutorId: null, tutorName: "" },
    prompt: ask("Remove the course's tutor: Site Safety", "remove tutor"), lines: ["Site Safety", "The course will have no tutor."],
  },
  {
    name: "assigning a tutor", action: { kind: "assign_tutor", id: "a9", courseSlug: "safety", courseTitle: "Site Safety", tutorId: 5, tutorName: "Bea" },
    prompt: ask("Assign tutor: Bea → Site Safety", "assign"), lines: ["Bea → Site Safety", "They'll get an email that they've been assigned."],
  },
  {
    name: "a grade", action: { kind: "grade_submission", id: "a10", submissionId: 3, studentName: "Ann", lessonTitle: "Ladders", points: 8, maxPoints: 10, status: "None" },
    prompt: ask("Save this grade: Ann · Ladders", "save grade"), lines: ["Ann · Ladders", "8 / 10 points"],
  },
  {
    name: "a late grade", action: { kind: "grade_submission", id: "a11", submissionId: 3, studentName: "Ann", lessonTitle: "Ladders", points: 8, maxPoints: 10, status: "Late" },
    prompt: ask("Save this grade: Ann · Ladders", "save grade"), lines: ["Ann · Ladders", "8 / 10 points · Late"],
  },
  {
    name: "publishing a course", action: { kind: "set_course_published", id: "a12", courseSlug: "safety", courseTitle: "Site Safety", published: true },
    prompt: ask("Publish course: Site Safety", "publish"), lines: ["Site Safety", "It becomes visible to all students."],
  },
  {
    name: "unpublishing a course", action: { kind: "set_course_published", id: "a13", courseSlug: "safety", courseTitle: "Site Safety", published: false },
    prompt: ask("Unpublish course: Site Safety", "unpublish"), lines: ["Site Safety", "Students won't see it until it's published again."],
  },
  {
    name: "publishing a lesson",
    action: { kind: "set_lesson_published", id: "a14", courseSlug: "safety", courseTitle: "Site Safety", lessonId: "l1", lessonTitle: "Ladders", published: true },
    prompt: ask("Publish lesson: Ladders · Site Safety", "publish"), lines: ["Ladders · Site Safety"],
  },
  {
    name: "moving a lesson to drafts",
    action: { kind: "set_lesson_published", id: "a15", courseSlug: "safety", courseTitle: "Site Safety", lessonId: "l1", lessonTitle: "Ladders", published: false },
    prompt: ask("Move lesson to drafts: Ladders · Site Safety", "move to drafts"), lines: ["Ladders · Site Safety"],
  },
  {
    name: "a video lesson to publish, graded",
    action: {
      kind: "create_lesson", id: "a16", courseSlug: "safety", courseTitle: "Site Safety",
      lesson: lesson({ section: "Basics", requiresSubmission: true, assignmentMarks: 20, assignmentDueDate: "2027-02-01" }),
    },
    prompt: ask("Add lesson to Site Safety: Ladders", "add & publish"),
    lines: ["Ladders", "YouTube video · 12 min · Basics", "Graded submission · 20 points · due 2027-02-01", "1 takeaway · 1 resource link", "Published — visible to students"],
  },
  {
    name: "a text lesson saved as a draft, with an assignment",
    action: {
      kind: "create_lesson", id: "a17", courseSlug: "safety", courseTitle: "Site Safety",
      lesson: lesson({ format: "reading", youtubeId: "", body: "Read me.", assignment: "Write it up", published: false, keyTakeaways: ["One", "Two"], resources: [] }),
    },
    prompt: ask("Add lesson to Site Safety: Ladders", "save draft"),
    lines: ["Ladders", "Text lesson · 12 min", "Assignment text (AI practice available)", "2 takeaways · 0 resource links", "Saved as a draft (only you can see it)"],
  },
  {
    name: "a lesson still waiting for its video",
    action: { kind: "create_lesson", id: "a18", courseSlug: "safety", courseTitle: "Site Safety", lesson: lesson({ youtubeId: "REPLACE_ME" }) },
    prompt: ask("Add lesson to Site Safety: Ladders", "add & publish"),
    lines: ["Ladders", "No video or text yet · 12 min", "No assignment", "1 takeaway · 1 resource link", "Published — visible to students"],
  },
  // The save drops media, and only an upload to a lesson that exists links a video, so a new lesson saved
  // from this card has none: "Uploaded video" would be untrue here.
  {
    name: "a new lesson carrying an uploaded video's media still has no video",
    action: {
      kind: "create_lesson", id: "a25", courseSlug: "safety", courseTitle: "Site Safety",
      lesson: lesson({ youtubeId: PLACEHOLDER_VIDEO, media: { status: "ready", hasCaptions: false } }),
    },
    prompt: ask("Add lesson to Site Safety: Ladders", "add & publish"),
    lines: ["Ladders", "No video or text yet · 12 min", "No assignment", "1 takeaway · 1 resource link", "Published — visible to students"],
  },
  // The save stores an empty id on a video lesson as the placeholder.
  {
    name: "a video lesson with an empty video id has no video",
    action: { kind: "create_lesson", id: "a26", courseSlug: "safety", courseTitle: "Site Safety", lesson: lesson({ youtubeId: "" }) },
    prompt: ask("Add lesson to Site Safety: Ladders", "add & publish"),
    lines: ["Ladders", "No video or text yet · 12 min", "No assignment", "1 takeaway · 1 resource link", "Published — visible to students"],
  },
  {
    name: "a course with no lessons", action: { kind: "create_course", id: "a19", course: course([]) },
    prompt: ask("Create course: Site Safety", "create course"), lines: ["Site Safety", "Beginner", "No lessons yet", "Saved as a private draft until you publish it"],
  },
  {
    name: "a course with one written lesson", action: { kind: "create_course", id: "a20", course: course([lesson({ format: "reading", youtubeId: "", body: "x" })], ["ladders"]) },
    prompt: ask("Create course: Site Safety", "create course"),
    lines: ["Site Safety", "Beginner · ladders", "1 lesson: 1 written", "1. Ladders", "Saved as a private draft until you publish it"],
  },
  {
    name: "a course with more lessons than the card lists",
    action: {
      kind: "create_course", id: "a21",
      course: course(Array.from({ length: 7 }, (_, i) => lesson({ id: `l${i}`, title: `Lesson ${i + 1}`, ...(i < 2 ? { format: "reading" as const, youtubeId: "", body: "x" } : {}) })), ["a", "b", "c", "d", "e"]),
    },
    prompt: ask("Create course: Site Safety", "create course"),
    lines: [
      "Site Safety", "Beginner · a, b, c, d", "7 lessons: 2 written, 5 waiting for a video",
      "1. Lesson 1", "2. Lesson 2", "3. Lesson 3", "4. Lesson 4", "5. Lesson 5", "6. Lesson 6", "…and 1 more", "Saved as a private draft until you publish it",
    ],
  },
  ...([
    ["fill", "Fill in the Program Builder", "fill in"],
    ["generate", "Build the program curriculum", "build curriculum"],
    ["proposal", "Create the employer proposal", "create proposal"],
    ["open-curriculum", "Back to the curriculum", "open curriculum"],
  ] as const).map(([run, title, confirm], i): Case => ({
    name: `the Program Builder's ${run}`,
    action: { kind: "program_builder", id: `p${i}`, run, form: { topic: "Safety" }, summary: ["Safety", "Acme", "Site managers", "4 weeks", "Cut"] },
    prompt: ask(`${title}: Safety`, confirm), lines: ["Safety", "Acme", "Site managers", "4 weeks", "Opens the Program Builder"],
  })),
  {
    name: "a course update with more than eight changes",
    action: {
      kind: "update_course", id: "a22", courseSlug: "safety", courseTitle: "Site Safety", changes: { title: "Safety" },
      summary: Array.from({ length: 9 }, (_, i) => `Change ${i + 1}`),
    },
    prompt: ask("Update Site Safety: Change 1", "save changes"), lines: Array.from({ length: 8 }, (_, i) => `Change ${i + 1}`),
  },
];

describe("what each confirmation card says", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", (_name, { action, prompt, lines }) => {
    expect({ prompt: cardPrompt(action), lines: cardLines(action) }).toEqual({ prompt, lines });
  });

  it("a scheduled lesson says when it goes live, in the reader's own time", () => {
    const publishAt = "2027-01-05T09:00:00.000Z";
    const when = new Date(publishAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const scheduled: AssistantAction = {
      kind: "set_lesson_published", id: "a23", courseSlug: "safety", courseTitle: "Site Safety", lessonId: "l1", lessonTitle: "Ladders", published: true, publishAt,
    };
    expect({ prompt: cardPrompt(scheduled), lines: cardLines(scheduled) }).toEqual({
      prompt: ask("Schedule lesson: Ladders · Site Safety", "schedule"),
      lines: ["Ladders · Site Safety", `Goes live ${when} (your time). Hidden from students until then.`],
    });
    const added: AssistantAction = { kind: "create_lesson", id: "a24", courseSlug: "safety", courseTitle: "Site Safety", lesson: lesson({ publishAt }) };
    expect({ prompt: cardPrompt(added), last: cardLines(added).at(-1) }).toEqual({
      prompt: ask("Add lesson to Site Safety: Ladders", "add & schedule"), last: `Scheduled — goes live ${when} (your time)`,
    });
  });
});

// The label follows the shared rule (isPlaceholder in src/lib/utils.ts), not a copy of the placeholder's
// value that could drift from it. Both are checks on the file's text: it must call isPlaceholder on a video id,
// and the literal can't come back, in the code or in a comment.
it("the card's text uses the shared placeholder rule, not its own copy of the value", () => {
  const source = readFileSync(resolve(__dirname, "..", "..", "src", "components", "assistant", "assistant-card-text.ts"), "utf8");
  expect(source).toMatch(/isPlaceholder\([\w.]*youtubeId\)/);
  expect(source).not.toContain("REPLACE_ME");
});
