export interface Resource {
  label: string;
  url: string;
  type: "pdf" | "link" | "file";
}

export interface Lesson {
  id: string;
  title: string;
  description: string;
  /** YouTube video ID, or "REPLACE_ME" placeholder until admin pastes a URL. */
  youtubeId: string;
  durationMin: number;
  resources: Resource[];
  keyTakeaways: string[];
  assignment?: string;
  /** Total points available for a tutor-authored submitted assignment. */
  assignmentMarks?: number;
  /** Calendar due date in YYYY-MM-DD format. */
  assignmentDueDate?: string;
  /** When true, the assignment isn't just an AI practice prompt — the lesson
   *  page shows an upload widget and learners must submit a file for it. */
  requiresSubmission?: boolean;
  /** Set when the tutor has the AI write each learner their own assignment, inside these guardrails. */
  assignmentAi?: import("@/lib/ai/assignment-ai").AssignmentAi;
  /** A sponsor's branding throughout the assignment, and optionally an NDA learners sign first. */
  assignmentBrand?: import("@/lib/courses/assignment-brand").AssignmentBrand;
  /** The module this lesson is in (a title from the course's modules), if any. */
  section?: string;
  /** "reading" lessons are article/tool links with no video by design — not a video pending upload.
   *  "code-tutorial" is a w3schools-style page: markdown `body` plus a live
   *  in-browser Python editor seeded with `starterCode`. Defaults to "video". */
  format?: "video" | "reading" | "code-tutorial";
  body?:string;
  bodyFileUrl?:string;
  /** A thumbnail the tutor uploaded (/api/resources/…). Without one, an uploaded video's poster is used, or else a YouTube video's own thumbnail. */
  thumbnailUrl?: string;
  /** "code-tutorial" lessons only: starter code the "Try it Yourself" editor loads. */
  starterCode?: string;
  /** "code-tutorial" lessons only: which in-browser runtime powers the "Try it
   *  Yourself" editor. Defaults to "python" (the format's original language). */
  language?: "python" | "javascript";
  /** false = a draft lesson only the course's tutor can see. Absent/true =
   *  visible to learners (whenever the course itself is published). */
  published?: boolean;
  /** Scheduled launch: a published lesson stays hidden from learners until
   *  this moment (ISO 8601). Only present while that moment is in the future. */
  publishAt?: string;
  /** Read only: present when the lesson's uploaded lecture video is live and ready. Its youtubeId is
   *  then the placeholder. A course save drops this field, so sending it back changes nothing. */
  media?: { readonly status: "ready"; readonly hasCaptions: boolean };
  /** Sent on a course save only: true asks the save to detach this lesson's uploaded video and any pending upload. */
  removeVideo?: boolean;
}

/**
 * Free-form: a tutor/admin can add a new category from the course editor,
 * not just pick one of the four the platform launched with. Those four
 * ("product" | "data" | "ai" | "security") keep their specific icon/label/
 * color — see src/components/course/category-icon.tsx — anything else gets a generic
 * fallback rather than being rejected.
 */
export type CategoryKey = string;
import type { Syllabus } from "@/lib/courses/syllabus";

/** A course module: lessons name it in their `section`. See src/lib/courses/modules.ts. */
export interface CourseModule {
  title: string;
  description?: string;
}

export interface Course {
  slug: string;
  title: string;
  tagline: string;
  category: CategoryKey;
  level: "Beginner" | "Intermediate" | "Advanced";
  tags: string[];
  /** Tailwind gradient classes for the cover. */
  cover: string;
  addedAt: string; // ISO date
  /** Monotonic catalog revision, supplied by the server for optimistic edits. */
  revision?: number;
  lessons: Lesson[];
  /** The course's modules in order, with their descriptions. Lessons join one through `section`. */
  modules?: CourseModule[];
  /** Base capstone assessment brief, personalised by AI on the course overview page. */
  baseAssessment?: string;
  /** Server-derived from owner_user_id — never write this, it's ignored on save. Null when unowned. */
  tutorName?: string | null;
  /** The university the course belongs to; null for a platform course every learner can see. */
  universityId?: number | null;
  /** Drafts are hidden from the general catalog. Undefined (e.g. static seed
   *  data never sent through the DB) is treated as published — only an
   *  explicit `false` hides a course. */
  published?: boolean;
  /** The course syllabus (see src/lib/courses/syllabus.ts). Read-only here: it is saved
   *  through /api/tutor/courses/syllabus and ignored by the course save. */
  syllabus?: Syllabus | null;
}

export interface LessonProgress {
  completed: boolean;
  watchPct: number;
  completedAt?: string;
}

export interface ViewEvent {
  courseSlug: string;
  lessonId: string;
  at: string;
}

export interface Notification {
  id: string;
  title: string;
  body: string;
  at: string;
  read: boolean;
  kind: "course" | "assignment" | "badge" | "announcement";
  /** Where clicking the notification should navigate — only set on
   *  server-sourced notifications (see AppState.serverNotifications). */
  link?: string | null;
}

export interface EarnedBadge {
  id: string;
  courseSlug: string;
  courseTitle: string;
  earnedAt: string;
}

export interface Review {
  id: string;
  courseSlug: string;
  userEmail: string;
  userName: string;
  rating: number; // 1-5
  comment: string;
  at: string; // ISO date
}

export interface UserState {
  id: number;
  name: string;
  email: string;
  role: "employee" | "tutor" | "admin";
}

export interface AppState {
  user: UserState | null;
  courses: Course[];
  progress: Record<string, LessonProgress>;
  history: ViewEvent[];
  bookmarks: string[]; // course slugs
  savedLessons: string[]; // lesson ids
  notes: Record<string, string>; // lessonId -> note text
  xp: number;
  notifications: Notification[];
  /** Real, DB-backed notifications (e.g. "a learner submitted an
   *  assignment") — fetched fresh every session, deliberately excluded
   *  from the localStorage snapshot that `notifications` round-trips
   *  through so it never goes stale or duplicates across hydrations. */
  serverNotifications: Notification[];
  sidebarCollapsed: boolean;
  /** The person opened or collapsed the sidebar themselves: their choice wins over a university's default. */
  sidebarTouched?: boolean;
  /** Course slugs whose capstone assessment the learner has marked complete. */
  assessmentCompletions: string[];
}
