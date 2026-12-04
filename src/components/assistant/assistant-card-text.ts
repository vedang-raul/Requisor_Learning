import {
  ArrowRight, BookOpen, BookPlus, Briefcase, ClipboardCheck, Eye, EyeOff, GraduationCap, Pencil, Sparkles, UserCheck, UserX,
} from "lucide-react";
import type { AssistantAction } from "@/lib/assistant/assistant-actions";
import { isPlaceholder } from "@/lib/utils";

/**
 * What an assistant confirmation card says: its icon, title, lines and confirm button, and the sentence read
 * out for it. Kept apart from the card's React code (assistant-action-card.tsx), so that it can be checked
 * without loading the card or the store.
 */
export function describeAction(action: AssistantAction): { icon: typeof Sparkles; title: string; lines: string[]; confirm: string } {
  switch (action.kind) {
    case "generate_assignment":
      return { icon: Sparkles, title: "Create my practice assignment", lines: [action.lessonTitle], confirm: "Create it" };
    case "open_quiz":
      return { icon: GraduationCap, title: "Take the quiz", lines: [action.lessonTitle], confirm: "Open quiz" };
    case "open_page":
      return { icon: ArrowRight, title: `Go to ${action.label}`, lines: [], confirm: "Go" };
    case "review_person":
      return action.decision === "approve"
        ? { icon: UserCheck, title: "Approve to join", lines: [`${action.personName} · ${action.personEmail}`, action.universityName ? `They get access to ${action.universityName}.` : "They get access."], confirm: "Approve" }
        : action.decision === "approve-tutor"
          ? { icon: UserCheck, title: "Make a tutor", lines: [`${action.personName} · ${action.personEmail}`, "They get the tutor workspace."], confirm: "Make tutor" }
          : { icon: UserX, title: "Decline tutor request", lines: [`${action.personName} · ${action.personEmail}`, "They stay a student."], confirm: "Decline" };
    case "assign_tutor":
      return action.tutorId === null
        ? { icon: UserX, title: "Remove the course's tutor", lines: [action.courseTitle, "The course will have no tutor."], confirm: "Remove tutor" }
        : { icon: UserCheck, title: "Assign tutor", lines: [`${action.tutorName} → ${action.courseTitle}`, "They'll get an email that they've been assigned."], confirm: "Assign" };
    case "grade_submission":
      return {
        icon: ClipboardCheck, title: "Save this grade",
        lines: [`${action.studentName} · ${action.lessonTitle}`, `${action.points} / ${action.maxPoints} points${action.status && action.status !== "None" ? ` · ${action.status}` : ""}`],
        confirm: "Save grade",
      };
    case "set_course_published":
      return {
        icon: action.published ? Eye : EyeOff,
        title: action.published ? "Publish course" : "Unpublish course",
        lines: [action.courseTitle, action.published ? "It becomes visible to all students." : "Students won't see it until it's published again."],
        confirm: action.published ? "Publish" : "Unpublish",
      };
    case "set_lesson_published":
      return {
        icon: action.published ? Eye : EyeOff,
        title: action.publishAt ? "Schedule lesson" : action.published ? "Publish lesson" : "Move lesson to drafts",
        lines: [
          `${action.lessonTitle} · ${action.courseTitle}`,
          ...(action.publishAt ? [`Goes live ${new Date(action.publishAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} (your time). Hidden from students until then.`] : []),
        ],
        confirm: action.publishAt ? "Schedule" : action.published ? "Publish" : "Move to drafts",
      };
    case "create_lesson": {
      const l = action.lesson;
      // The label describes the lesson the save stores; a new lesson has no uploaded video, as the save drops media.
      const content = l.format === "reading" ? "Text lesson" : !isPlaceholder(l.youtubeId) ? "YouTube video" : "No video or text yet";
      const assignment = l.requiresSubmission
        ? `Graded submission · ${l.assignmentMarks} points · due ${l.assignmentDueDate}`
        : l.assignment ? "Assignment text (AI practice available)" : "No assignment";
      return {
        icon: BookOpen,
        title: `Add lesson to ${action.courseTitle}`,
        lines: [
          l.title,
          `${content} · ${l.durationMin} min${l.section ? ` · ${l.section}` : ""}`,
          assignment,
          `${l.keyTakeaways.length} takeaway${l.keyTakeaways.length === 1 ? "" : "s"} · ${l.resources.length} resource link${l.resources.length === 1 ? "" : "s"}`,
          l.published === false ? "Saved as a draft (only you can see it)"
            : l.publishAt ? `Scheduled — goes live ${new Date(l.publishAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} (your time)`
            : "Published — visible to students",
        ],
        confirm: l.published === false ? "Save draft" : l.publishAt ? "Add & schedule" : "Add & publish",
      };
    }
    case "create_course": {
      const c = action.course;
      const written = c.lessons.filter((l) => l.format === "reading").length;
      return {
        icon: BookPlus,
        title: "Create course",
        lines: [
          c.title,
          `${c.level}${c.tags.length ? ` · ${c.tags.slice(0, 4).join(", ")}` : ""}`,
          c.lessons.length
            ? `${c.lessons.length} lesson${c.lessons.length === 1 ? "" : "s"}: ${written} written${c.lessons.length - written ? `, ${c.lessons.length - written} waiting for a video` : ""}`
            : "No lessons yet",
          ...c.lessons.slice(0, 6).map((l, i) => `${i + 1}. ${l.title}`),
          ...(c.lessons.length > 6 ? [`…and ${c.lessons.length - 6} more`] : []),
          "Saved as a private draft until you publish it",
        ],
        confirm: "Create course",
      };
    }
    case "program_builder": {
      const title = action.run === "fill" ? "Fill in the Program Builder"
        : action.run === "generate" ? "Build the program curriculum"
        : action.run === "proposal" ? "Create the employer proposal"
        : "Back to the curriculum";
      const confirm = action.run === "fill" ? "Fill in" : action.run === "generate" ? "Build curriculum" : action.run === "proposal" ? "Create proposal" : "Open curriculum";
      return { icon: Briefcase, title, lines: [...action.summary.slice(0, 4), "Opens the Program Builder"], confirm };
    }
    case "update_course":
      return { icon: Pencil, title: `Update ${action.courseTitle}`, lines: action.summary.slice(0, 8), confirm: "Save changes" };
    case "update_lesson":
      // No cap: propose_update_lesson builds the summary from a fixed set of fields, so it is bounded already,
      // and a line cut off could be a removal, neither shown nor read out (cardPrompt reads these lines).
      return { icon: Pencil, title: `Update lesson in ${action.courseTitle}`, lines: [action.lesson.title, ...action.summary], confirm: "Save changes" };
  }
}

/** The lines a card shows under its title, in order, so that they can be checked without rendering the card. */
export const cardLines = (action: AssistantAction): readonly string[] => describeAction(action).lines;

/** What a card asks, to read out or announce (screen readers, hands-free): its first line and what it removes. */
export function cardPrompt(action: AssistantAction): string {
  const { title, lines, confirm } = describeAction(action);
  const detail = lines[0] ? `: ${lines[0]}` : "";
  // Someone who only hears the card must still hear what confirming deletes, each removal its own sentence:
  // what it removes, and a text it cuts shorter. Only a lesson edit has removal lines; other cards' lines can
  // start with the model's own words.
  const removals = action.kind !== "update_lesson" ? ""
    : lines.slice(1).filter((line) => line.startsWith("Removes ") || line.startsWith("Shortens ")).map((line) => ` ${line}.`).join("");
  return `Confirmation needed. ${title}${detail}.${removals} Say yes to ${confirm.toLowerCase()}, or no to cancel.`;
}
