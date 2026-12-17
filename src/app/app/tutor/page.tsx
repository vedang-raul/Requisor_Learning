"use client";

import { FormEvent, ReactNode, SelectHTMLAttributes, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, BarChart3, BookPlus, Check, CheckCircle2, Download, Eye, EyeOff, FileText, GraduationCap, Image as ImageIcon, Inbox, LayoutGrid, Paperclip, Tag, Upload,
  GripVertical, ListChecks, Loader2, Pencil, Plus, RotateCcw, Send, Star, Terminal, Trash2, TrendingUp, Users, X,BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, Layers, Sparkles, Video, Youtube
} from "lucide-react";
import { RecordStudio } from "@/components/tutor/video-recorder";
import { AiVideoStudio } from "@/components/tutor/ai-video-studio";
import { QuizBuilder, emptyQuiz } from "@/components/tutor/quiz-builder";
import { checkQuiz, type Quiz } from "@/lib/quiz/quiz";
import type { LessonAiField, LessonAiValues } from "@/lib/ai/lesson-ai";
import { AiSources } from "@/components/ai/AiSources";
import type { AiSource } from "@/lib/ai/sources";
import { trackEvent } from "@/lib/analytics";
import { AssignmentBrief } from "@/components/lesson/lesson-assignment";
import { parseAssignment } from "@/lib/ai/assignment-format";
import { ASSIGNMENT_DATA, GUARDRAILS_MAX_CHARS, GUARDRAILS_MIN_CHARS, type AssignmentDataKey } from "@/lib/ai/assignment-ai";
import { SyllabusPanel } from "@/components/course/syllabus-editor";
import { isLessonScheduled } from "@/lib/utils";
import { DATA_CHANGED_EVENT } from "@/components/assistant/assistant-action-card";
import { lessonBrief } from "@/lib/courses/lesson-brief";
import { ShareCourseButton } from "@/components/course/share-course-button";
import { addModule, assignLesson, groupByModule, moduleList, moveLesson, moveModule, placeLesson, removeModule, updateModule, type LessonDrop } from "@/lib/courses/modules";
import { isModuleHidden, readHiddenModules, toggleModule, writeHiddenModules } from "@/lib/courses/hidden-modules";
import { partitionHidden, readHiddenCourses, writeHiddenCourses } from "@/lib/courses/hidden-courses";
import { useStore } from "@/lib/store";
import { Course, Lesson, Resource } from "@/lib/types";
import { cn, extractYouTubeId, isPlaceholder, lessonThumbnail, PLACEHOLDER_VIDEO, youTubeThumb } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { parseCanvasCartridge, type CanvasImportSummary } from "@/lib/courses/canvas-import";
import { courseFolderToZip, MAX_COURSE_IMPORT_BYTES } from "@/lib/courses/course-folder-import";
import { Input, Textarea } from "@/components/ui/input";
import { PageTransition } from "@/components/ui/motion";
import { COURSE_ICONS, getCategoryCover, getCategoryMeta, DEFAULT_COURSE_ICON } from "@/components/course/category-icon";
import { CourseIconPicker } from "@/components/course/course-icon-picker";
import { MAX_RESOURCE_FILE_BYTES, RESOURCE_FILE_ACCEPT } from "@/lib/courses/resource-files";
import { mergeSavedTutorCourse, reconcileTutorCourses, type TutorCourseSummary } from "@/lib/courses/tutor-course-sync";
import { SubmissionSourceBadge } from "@/components/lesson/submission-source-badge";
import type { SubmissionSource } from "@/lib/courses/submission-source";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { AssignmentBrandEditor, brandProblem, cleanBrand } from "@/components/tutor/assignment-brand-editor";
import type { AssignmentBrand } from "@/lib/courses/assignment-brand";

type TabKey = "analytics" | "courses" | "learners" | "ratings";
type TutorCourse = TutorCourseSummary;
const AI_COURSE_DRAFT_KEY = "requisor-ai-course-draft";
const AI_COURSE_DRAFT_EVENT = "requisor:open-ai-course-draft";

const springTab = { type: "spring" as const, stiffness: 500, damping: 35 };

type ImportState =
  | { status: "idle" }
  | { status: "importing" }
  | { status: "error"; message: string }
  | { status: "summary"; summary: CanvasImportSummary };

function ImportCourseButton({ onImported }: { onImported: (course: Course) => void | Promise<void> }) {
  const [state, setState] = useState<ImportState>({ status: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  async function applyImport(payload: unknown) {
    const response = await fetch("/api/tutor/courses/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({})) as { course?: Course; error?: string };
    if (!response.ok || !result.course) throw new Error(result.error || "Couldn't import the course.");
    await onImported(result.course);
  }

  async function handleFile(file: File) {
    setState({ status: "importing" });
    const isCanvas = /\.(imscc|zip)$/i.test(file.name);
    try {
      if (file.size > MAX_COURSE_IMPORT_BYTES) throw new Error("Course import files must be 200 MB or smaller.");
      if (isCanvas) {
        const { payload, summary } = await parseCanvasCartridge(await file.arrayBuffer());
        await applyImport(payload);
        setState({ status: "summary", summary });
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(await file.text());
        } catch {
          throw new Error("That doesn't look like a valid export file.");
        }
        await applyImport(parsed);
        setState({ status: "idle" });
      }
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : "Couldn't import the course." });
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function handleFolder(files: FileList) {
    setState({ status: "importing" });
    try {
      const archive = await courseFolderToZip(files);
      const { payload, summary } = await parseCanvasCartridge(archive);
      await applyImport(payload);
      setState({ status: "summary", summary });
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : "Couldn't import the course folder." });
    } finally {
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json,.imscc,.zip"
        className="sr-only"
        aria-label="Import course JSON file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        className="sr-only"
        aria-label="Import extracted course folder"
        {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(event) => { if (event.target.files?.length) void handleFolder(event.target.files); }}
      />
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="min-h-11" disabled={state.status === "importing"} onClick={() => inputRef.current?.click()}>
          {state.status === "importing" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          Import file
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={state.status === "importing"} onClick={() => folderInputRef.current?.click()}>
          Import folder
        </Button>
      </div>
      {state.status === "error" && (
        <p role="alert" className="absolute right-0 top-full z-10 mt-1 w-64 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">
          {state.message}
        </p>
      )}
       {state.status === "summary" && <CanvasImportSummaryPanel summary={state.summary} onClose={() => setState({ status: "idle" })} />}
    </div>
  );
}

function CanvasImportSummaryPanel({ summary, onClose }: { summary: CanvasImportSummary; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <Card className="max-h-[80vh] w-full max-w-lg space-y-3 overflow-y-auto text-left" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between">
          <CardTitle>Imported "{summary.courseTitle}"</CardTitle>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>
        <p className="text-sm text-zinc-700">{summary.lessonCount} lesson{summary.lessonCount === 1 ? "" : "s"} imported as a draft — review before publishing.</p>

        {(summary.quizzes ?? []).length > 0 && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-sm font-medium text-emerald-900">{summary.quizzes.length} quiz{summary.quizzes.length === 1 ? "" : "zes"} imported</p>
            <p className="mt-1 text-xs text-emerald-800">Each is its own lesson with the quiz in its Assignment step: questions, answers, points and settings, as in Canvas.</p>
            <ul className="mt-2 space-y-1 text-xs text-emerald-800">
              {summary.quizzes.map((q, i) => (
                <li key={i}>• {q.title} — {q.questions} question{q.questions === 1 ? "" : "s"}, {q.points} points{q.skipped.length ? ` (${q.skipped.join("; ")})` : ""}</li>
              ))}
            </ul>
          </div>
        )}

        {summary.rubricsFound.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">{summary.rubricsFound.length} rubric{summary.rubricsFound.length === 1 ? "" : "s"} found in this export</p>
            <p className="mt-1 text-xs text-amber-800">Canvas doesn&apos;t export which assignment a rubric belongs to, so these weren&apos;t attached automatically — set them up per-lesson from the Grading rubric editor if you want them.</p>
            <ul className="mt-2 space-y-1 text-xs text-amber-800">
              {summary.rubricsFound.map((r, i) => <li key={i}>• {r.title} — {r.criteriaCount} criteria, {r.totalPoints} points</li>)}
            </ul>
          </div>
        )}

        {summary.skippedItems.length > 0 && (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
            <p className="text-sm font-medium text-zinc-800">{summary.skippedItems.length} item{summary.skippedItems.length === 1 ? "" : "s"} skipped</p>
            <p className="mt-1 text-xs text-zinc-500">Discussions, files and instructor-only content aren&apos;t imported.</p>
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-zinc-600">
              {summary.skippedItems.map((item, i) => <li key={i} className="truncate">• {item.title} — {item.reason}</li>)}
            </ul>
          </div>
        )}

        <Button size="sm" onClick={onClose}>Done</Button>
      </Card>
    </div>
  );
}

function distributionCount(distribution: TutorCourse["ratingDistribution"], rating: number) {
  return Array.isArray(distribution) ? distribution[rating] ?? distribution[rating - 1] ?? 0 : distribution[String(rating)] ?? 0;
}


export default function TutorPage() {
  const { state, hydrated, upsertCourse, upsertLesson, deleteLesson, deleteCourse } = useStore();
  const router = useRouter();
  const [tab, setTab] = useState<TabKey>("analytics");
  const [items, setItems] = useState<TutorCourse[]>([]);
  // Courses the tutor has hidden from My Courses to declutter it (this browser, per account; learners are unaffected).
  const [hiddenSlugs, setHiddenSlugs] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [courseSearch, setCourseSearch] = useState("");
  type CourseFilter = "all" | "published" | "draft";
  const [courseFilter, setCourseFilter] = useState<CourseFilter>("all");
  const ownerEmail = state.user?.email ?? "";
  useEffect(() => { setHiddenSlugs(ownerEmail ? readHiddenCourses(ownerEmail) : []); setShowHidden(false); }, [ownerEmail]);
  const toggleHidden = (slug: string) => setHiddenSlugs((current) => {
    const next = current.includes(slug) ? current.filter((s) => s !== slug) : [...current, slug];
    writeHiddenCourses(ownerEmail, next);
    return next;
  });
  const courseGroups = partitionHidden(items, hiddenSlugs);
  const courseSearchLower = courseSearch.toLowerCase();
  const filteredCourseGroups = {
    visible: courseGroups.visible.filter((item) => {
      if (courseSearchLower && !item.course.title.toLowerCase().includes(courseSearchLower)) return false;
      if (courseFilter === "published" && item.course.published === false) return false;
      if (courseFilter === "draft" && item.course.published !== false) return false;
      return true;
    }),
    hidden: courseGroups.hidden.filter((item) => {
      if (courseSearchLower && !item.course.title.toLowerCase().includes(courseSearchLower)) return false;
      if (courseFilter === "published" && item.course.published === false) return false;
      if (courseFilter === "draft" && item.course.published !== false) return false;
      return true;
    }),
  };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Course | null>(null);
  // Picking a course from the list brings its editor into view (and focus, for keyboard and screen-reader users).
  const editorRef = useRef<HTMLDivElement>(null);
  const scrollToEditorRef = useRef(false);
  useEffect(() => {
    if (!selected || !scrollToEditorRef.current) return;
    scrollToEditorRef.current = false;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("a11y-reduce-motion");
    // Coming from another tab, the editor appears only once that tab's exit animation ends.
    let tries = 0;
    const scroll = () => {
      const editor = editorRef.current;
      if (!editor) { if (++tries < 120) requestAnimationFrame(scroll); return; }
      editor.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
      editor.focus({ preventScroll: true });
    };
    requestAnimationFrame(scroll);
  }, [selected]);
  const [creating, setCreating] = useState(false);
  const [aiDraft, setAiDraft] = useState(false);
  const [aiDraftVersion, setAiDraftVersion] = useState(0);
  const [aiDraftSources, setAiDraftSources] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [analyticsSlug, setAnalyticsSlug] = useState<string | null>(null);

  const load = useCallback(async (selectedSlug?: string | null) => {
    setLoading(true); setError(null);
    try {
      const response = await fetch("/api/tutor/courses");
      const data = await response.json().catch(() => ({})) as { courses?: TutorCourse[]; error?: string };
      if (!response.ok || !Array.isArray(data.courses)) throw new Error(data.error ?? "Couldn't load your courses.");
      const reconciled = reconcileTutorCourses(data.courses, selectedSlug);
      setItems(reconciled.items);
      if (selectedSlug !== undefined) setSelected(reconciled.selected);
      setAnalyticsSlug((prev) => prev && data.courses!.some((i) => i.course.slug === prev) ? prev : data.courses![0]?.course.slug ?? null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load your courses.");
      return false;
    } finally { setLoading(false); }
  }, []);

  // When the AI assistant changes a course (after the tutor confirms), reload
  // so this screen — and the open course's revision — stays current.
  const selectedSlugRef = useRef<string | null>(null);
  useEffect(() => { selectedSlugRef.current = selected?.slug ?? null; }, [selected]);
  useEffect(() => {
    const reload = () => void load(selectedSlugRef.current ?? undefined);
    window.addEventListener(DATA_CHANGED_EVENT, reload);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, reload);
  }, [load]);

  useEffect(() => {
    if (hydrated && state.user && state.user.role !== "tutor" && state.user.role !== "admin") router.replace("/app/dashboard/");
  }, [hydrated, router, state.user]);
  useEffect(() => {
    if (!hydrated || !state.user || (state.user.role !== "tutor" && state.user.role !== "admin")) return;
    // ?course=<slug> opens that course in My Courses (the Program Builder's "Open in My Courses" links here).
    const openSlug = new URLSearchParams(window.location.search).get("course");
    if (openSlug) {
      setTab("courses");
      scrollToEditorRef.current = true;
      window.history.replaceState(null, "", "/app/tutor/");
    }
    void load(openSlug ?? undefined);
  }, [hydrated, state.user, load]);
  useEffect(() => {
    if (!hydrated || state.user?.role !== "tutor") return;
    const openDraft = (value: unknown) => {
      try {
      const payload = value as Course & { _sources?: string[] };
      if (!payload || typeof payload !== "object" || !payload.slug || !Array.isArray(payload.lessons)) throw new Error("invalid");
      const { _sources, ...course } = payload;
      setTab("courses");
      setCreating(false);
      // Straight to the draft's editor, not the top of the course list.
      scrollToEditorRef.current = true;
      setAiDraft(true);
      setAiDraftVersion((version) => version + 1);
      setAiDraftSources(Array.isArray(_sources) ? _sources : []);
      setSelected({ ...course, published: false });
      sessionStorage.removeItem(AI_COURSE_DRAFT_KEY);
    } catch {
      setError("The AI course draft could not be opened. Please generate it again.");
    }
    };
    const onDraft = (event: Event) => openDraft((event as CustomEvent<unknown>).detail);
    window.addEventListener(AI_COURSE_DRAFT_EVENT, onDraft);
    try {
      const stored = sessionStorage.getItem(AI_COURSE_DRAFT_KEY);
      if (stored) openDraft(JSON.parse(stored));
    } catch {
      sessionStorage.removeItem(AI_COURSE_DRAFT_KEY);
      setError("The AI course draft could not be opened. Please generate it again.");
    }
    return () => window.removeEventListener(AI_COURSE_DRAFT_EVENT, onDraft);
  }, [hydrated, state.user?.role]);

  if (!hydrated || !state.user || (state.user.role !== "tutor" && state.user.role !== "admin")) return null;
  const saveCourse = async (course: Course) => {
    setSaving(true); setError(null);
    try {
      // A course from the "Create course" form is always new, even if its name matches one that exists.
      const saved = await upsertCourse(course, { createNew: creating && course.revision == null });
      trackEvent("course_saved", { action: creating ? "create" : "update", published: saved.published !== false, lesson_count: saved.lessons.length });
      const refreshed = await load(saved.slug);
      setCreating(false);
      setAiDraft(false);
      if (!refreshed) {
        setItems((current) => mergeSavedTutorCourse(current, saved));
        setSelected(saved);
      }
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn't save the course."); }
    finally { setSaving(false); }
  };
  const updateLessons = async (lesson: Lesson, remove = false): Promise<boolean> => {
    if (!selected) return false;
    setSaving(true); setError(null);
    try {
      const updated = remove
        ? await deleteLesson(selected.slug, lesson.id, selected)
        : await upsertLesson(selected.slug, lesson, selected);
      const refreshed = await load(updated.slug);
      if (!refreshed) {
        setItems((current) => mergeSavedTutorCourse(current, updated));
        setSelected(updated);
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save the lesson.");
      return false;
    }
    finally { setSaving(false); }
  };

  const analyticsCourse = items.find((i) => i.course.slug === analyticsSlug)?.course ?? null;

  return (
    <PageTransition className="space-y-6">
      <motion.div initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className="flex items-center gap-2.5">
        <motion.div
          className="rounded-xl bg-primary/10 p-2"
          animate={{ rotate: [0, -6, 6, 0] }}
          transition={{ duration: 2, repeat: Infinity, repeatDelay: 3 }}
        >
          <GraduationCap className="h-5 w-5 text-primary" />
        </motion.div>
        <div>
          <h1 className="text-2xl font-bold md:text-3xl">Tutor <span className="text-gradient">Panel</span></h1>
          <p className="mt-1 text-sm text-zinc-600">Manage your courses, and see aggregate analytics, learners and ratings.</p>
        </div>
      </motion.div>

      <div
        className="flex gap-1 overflow-x-auto border-b border-zinc-200 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ msOverflowStyle: "none" }}
        role="tablist"
      >
        {([
          ["analytics", "Analytics", BarChart3],
          ["courses", "My Courses", LayoutGrid],
          ["learners", "Learners", Users],
          ["ratings", "Ratings", Star],
        ] as [TabKey, string, typeof BarChart3][]).map(([key, label, Icon]) => {
          const active = tab === key;
          return (
            <motion.button
              key={key}
              role="tab"
              aria-selected={active}
              onClick={() => setTab(key)}
              whileHover={{ y: active ? 0 : -1 }}
              whileTap={{ scale: 0.97 }}
              className={cn("focus-ring relative flex shrink-0 items-center gap-1.5 px-4 py-2.5 text-sm font-medium transition-colors", active ? "text-primary" : "text-zinc-500 hover:text-zinc-700")}
            >
              <motion.span animate={{ scale: active ? 1.1 : 1 }} transition={springTab} className="inline-flex">
                <Icon className="h-3.5 w-3.5" />
              </motion.span>
              {label}
              {active && <motion.span layoutId="tutor-underline" transition={springTab} className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-gradient-to-r from-primary to-accent" />}
            </motion.button>
          );
        })}
      </div>

      {error && <div role="alert" className="flex flex-col items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:flex-row sm:items-center">{error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></div>}

      {/* Keyed so each tab mounts fresh and fades in. (An AnimatePresence "wait" exit here could
          stall, e.g. when the browser tab goes to the background mid-switch, and leave it blank.) */}
      <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
          {tab === "analytics" && (
            loading ? <Card className="flex items-center gap-2 py-10 text-sm text-zinc-600"><Loader2 className="h-5 w-5 animate-spin" /> Loading your courses…</Card> :
            items.length === 0 ? <EmptyCoursesState /> :
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
                  <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                  {analyticsCourse ? <>View analytics for the course <span className="text-zinc-700">{analyticsCourse.title}</span></> : "View analytics for"}
                </label>
                <CoursePickerDropdown
                  items={items}
                  value={analyticsSlug}
                  onChange={setAnalyticsSlug}
                />
              </div>
              {analyticsCourse && <CourseInsights course={analyticsCourse} />}
            </div>
          )}
          {tab === "courses" && (
            <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-48">
                    <BookOpen className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                    <input
                      type="search"
                      placeholder="Search courses…"
                      value={courseSearch}
                      onChange={(e) => setCourseSearch(e.target.value)}
                      className="focus-ring h-10 w-full rounded-xl border border-border bg-white pl-9 pr-3 text-sm text-zinc-800 placeholder:text-zinc-400 shadow-sm"
                    />
                  </div>
                  <div className="flex rounded-xl border border-border bg-white shadow-sm overflow-hidden text-sm">
                    {(["all", "published", "draft"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setCourseFilter(f)}
                        className={cn("h-10 px-3.5 capitalize transition-colors focus-ring", courseFilter === f ? "bg-primary text-white font-medium" : "text-zinc-600 hover:bg-zinc-50")}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex gap-2">
                    <ImportCourseButton onImported={async (course) => { setCreating(false); setSelected(course); await load(); }} />
                    <Button className="min-h-11" onClick={() => { setSelected(null); setAiDraft(false); setCreating(true); }}><Plus className="h-4 w-4" /> Create course</Button>
                  </div>
                </div>
              {creating && <CourseForm saving={saving} onCancel={() => setCreating(false)} onSave={saveCourse} />}
              {loading ? <Card className="flex items-center gap-2 py-10 text-sm text-zinc-600"><Loader2 className="h-5 w-5 animate-spin" /> Loading your courses…</Card> :
                items.length === 0 ? <EmptyCoursesState /> : (
                <div className="space-y-3">
                  {filteredCourseGroups.visible.length === 0 && filteredCourseGroups.hidden.length === 0 && (courseSearch || courseFilter !== "all") && (
                    <p className="rounded-xl border border-dashed border-zinc-200 px-4 py-6 text-center text-sm text-zinc-500">No courses match your search.</p>
                  )}
                  {filteredCourseGroups.hidden.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-600">
                      <span className="flex items-center gap-2"><EyeOff className="h-4 w-4 text-zinc-400" aria-hidden="true" />{filteredCourseGroups.hidden.length} course{filteredCourseGroups.hidden.length === 1 ? "" : "s"} hidden from this list. Learners still see published courses as usual.</span>
                      <button type="button" onClick={() => setShowHidden((v) => !v)} aria-expanded={showHidden} className="focus-ring rounded-md font-semibold text-primary hover:underline">
                        {showHidden ? "Hide them again" : `Show hidden (${filteredCourseGroups.hidden.length})`}
                      </button>
                    </div>
                  )}
                  {filteredCourseGroups.visible.length === 0 && !showHidden && !courseSearch && courseFilter === "all" && <p className="rounded-xl border border-dashed border-zinc-200 px-4 py-6 text-center text-sm text-zinc-500">All your courses are hidden. Use Show hidden to bring one back.</p>}
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {[...filteredCourseGroups.visible, ...(showHidden ? filteredCourseGroups.hidden : [])].map((item) => {
                      const isHidden = hiddenSlugs.includes(item.course.slug);
                      return (
                        <div key={item.course.slug} className="group relative">
                          <button onClick={() => { setCreating(false); setAiDraft(false); setSelected(item.course); scrollToEditorRef.current = true; }} aria-label={`Edit ${item.course.title}`} className={cn("focus-ring h-full min-h-32 w-full rounded-2xl text-left", isHidden && "opacity-60 hover:opacity-100")}>
                            <Card className="relative h-full pr-12 transition hover:border-primary/40">
                              <span className="absolute right-12 top-3 flex items-center gap-1 rounded-full border border-transparent px-2 py-1 text-[11px] font-medium text-zinc-400 opacity-0 transition group-hover:border-primary/30 group-hover:bg-primary/10 group-hover:text-primary group-hover:opacity-100"><Pencil className="h-3 w-3" aria-hidden="true" />Edit</span>
                              {isHidden && <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600"><EyeOff className="h-3 w-3" aria-hidden="true" />Hidden</span>}
                              <TutorCourseHeading course={item.course} /><p className="mt-3 text-xs text-zinc-600">{item.course.lessons.length} lesson{item.course.lessons.length === 1 ? "" : "s"} · <span className="inline-flex items-center gap-1"><Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden="true" />{item.averageRating.toFixed(1)} ({item.ratingCount})</span></p><div className="mt-3 flex gap-1" aria-hidden="true">{[5,4,3,2,1].map((rating) => <span key={rating} title={`${rating} stars: ${distributionCount(item.ratingDistribution, rating)}`} className="h-1 flex-1 rounded bg-primary/20" style={{ opacity: item.ratingCount ? Math.max(.2, distributionCount(item.ratingDistribution, rating) / item.ratingCount) : .2 }} />)}</div><span className="sr-only">{[5,4,3,2,1].map((rating) => `${rating} stars: ${distributionCount(item.ratingDistribution, rating)}`).join(", ")}</span>
                            </Card>
                          </button>
                          {/* A sibling of the card button (buttons can't nest). Shown on hover or focus; always on touch screens. */}
                          <button
                            type="button"
                            onClick={() => toggleHidden(item.course.slug)}
                            aria-label={isHidden ? `Show ${item.course.title} in My Courses` : `Hide ${item.course.title} from My Courses`}
                            title={isHidden ? "Show in My Courses" : "Hide from My Courses"}
                            className={cn("focus-ring absolute right-3 top-3 rounded-full border border-zinc-200 bg-white p-1.5 text-zinc-500 shadow-sm transition hover:border-primary/40 hover:text-primary", !isHidden && "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100")}
                          >
                            {isHidden ? <Eye className="h-4 w-4" aria-hidden="true" /> : <EyeOff className="h-4 w-4" aria-hidden="true" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {selected && <div ref={editorRef} tabIndex={-1} aria-label={`Editing ${selected.title}`} className="scroll-mt-24 space-y-4 outline-none">
                {aiDraft && (
                  <div role="status" className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">
                    <strong>AI-generated draft:</strong> Review every field and lesson below. It is unpublished and has not been saved yet.
                    {aiDraftSources.length > 0 && (
                      <span className="ml-2 text-xs font-normal text-violet-600">Generated from: {aiDraftSources.join(" · ")}</span>
                    )}
                  </div>
                )}
                {!aiDraft && (
                  <CourseVisibilityBanner
                    course={selected}
                    saving={saving}
                    onChange={(published) => void saveCourse({ ...selected, published })}
                  />
                )}
                {!aiDraft && (
                  <SyllabusPanel
                    key={`syllabus-${selected.slug}`}
                    course={selected}
                    onSaved={(syllabus) => {
                      // Keep the open course and the course list in step, without a reload.
                      setSelected((current) => (current && current.slug === selected.slug ? { ...current, syllabus } : current));
                      setItems((list) => list.map((item) => (item.course.slug === selected.slug ? { ...item, course: { ...item.course, syllabus } } : item)));
                    }}
                  />
                )}
                <CourseEditor
                  key={`${selected.slug}-${aiDraft ? `ai-${aiDraftVersion}` : `saved-${selected.revision ?? 0}`}`}
                  course={selected}
                  saving={saving}
                  onCancel={() => { setSelected(null); setAiDraft(false); }}
                  onSave={saveCourse}
                  allowUploads={!aiDraft}
                  onAddLesson={aiDraft ? async (lesson) => { setSelected((current) => current ? { ...current, lessons: [...current.lessons.filter((item) => item.id !== lesson.id), lesson] } : current); return true; } : updateLessons}
                  onDeleteLesson={aiDraft ? async (lesson) => { setSelected((current) => current ? { ...current, lessons: current.lessons.filter((item) => item.id !== lesson.id) } : current); return true; } : (lesson) => updateLessons(lesson, true)}
                  // Module changes save the course straight away; an unsaved AI draft just updates on screen.
                  onChangeCourse={aiDraft ? async (next) => { setSelected(next); } : saveCourse}
                  onDeleteCourse={aiDraft ? undefined : async () => { if (!(await askConfirm(`Delete "${selected.title}"? Its lessons, quizzes and learners' progress go with it. This can't be undone.`, { title: "Delete this course?", confirmLabel: "Delete course", danger: true }))) return; setSaving(true); try { await deleteCourse(selected.slug); setSelected(null); await load(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn't delete the course."); } finally { setSaving(false); } }}
                />
              </div>}
            </div>
          )}
          {tab === "learners" && <LearnersPanel />}
          {tab === "ratings" && (
            loading ? <Card className="flex items-center gap-2 py-10 text-sm text-zinc-600"><Loader2 className="h-5 w-5 animate-spin" /> Loading ratings…</Card> :
            <RatingsPanel items={items} />
          )}
      </motion.div>
    </PageTransition>
  );
}

function EmptyCoursesState() {
  return <Card className="py-12 text-center"><BookPlus className="mx-auto h-8 w-8 text-primary" /><CardTitle className="mt-3">No courses yet</CardTitle><p className="mt-1 text-sm text-zinc-600">Create your first course in the "My Courses" tab to start building a learning path.</p></Card>;
}

type InsightsData = {
  course: { slug: string; title: string; lessonCount: number };
  period: { days: number; since: string };
  privacy: { suppressed: boolean; minimumLearners: number };
  summary: {
    enrolled: number | null;
    started: number | null;
    completed: number | null;
    averageProgress: number | null;
    recentActive: number | null;
  };
  lessons: Array<{
    lessonId: string;
    title: string;
    position: number;
    started: number | null;
    completed: number | null;
    completionRate: number | null;
  }>;
};

function CoursePickerDropdown({ items, value, onChange }: { items: TutorCourse[]; value: string | null; onChange: (slug: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = items.find((i) => i.course.slug === value);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  function CourseIcon({ course, size = "sm" }: { course: TutorCourse["course"]; size?: "sm" | "md" }) {
    const meta = getCategoryMeta(course.category ?? "");
    const Icon = meta.icon;
    const dim = size === "md" ? "h-8 w-8" : "h-6 w-6";
    const iconDim = size === "md" ? "h-4 w-4" : "h-3 w-3";
    return (
      <span className={cn("flex shrink-0 items-center justify-center rounded-lg bg-gradient-to-br text-white", dim, course.cover)}>
        <Icon className={iconDim} aria-hidden="true" />
      </span>
    );
  }

  return (
    <div ref={ref} className="relative w-full sm:max-w-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Select a course"
        className="focus-ring flex h-10 w-full items-center gap-2.5 rounded-xl border border-border bg-white px-3 text-left text-sm text-zinc-800 shadow-sm transition hover:border-zinc-300"
      >
        {selected ? (
          <>
            <CourseIcon course={selected.course} />
            <span className="flex-1 truncate font-medium">{selected.course.title}</span>
          </>
        ) : (
          <span className="flex-1 text-zinc-400">Select a course…</span>
        )}
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-zinc-400 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.ul
            role="listbox"
            aria-label="Courses"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className="absolute left-0 top-full z-30 mt-1.5 max-h-72 w-full overflow-y-auto rounded-2xl border border-zinc-200 bg-white py-1.5 shadow-lg [scrollbar-width:thin]"
          >
            {items.map(({ course }) => {
              const isSelected = course.slug === value;
              return (
                <li
                  key={course.slug}
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => { onChange(course.slug); setOpen(false); }}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm transition-colors",
                    isSelected ? "bg-primary/8 text-primary" : "text-zinc-700 hover:bg-zinc-50"
                  )}
                >
                  <CourseIcon course={course} />
                  <span className="flex-1 truncate">{course.title}</span>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
                </li>
              );
            })}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

function ProgressRing({ pct, size = 56, stroke = 5 }: { pct: number; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const dash = circ * Math.min(pct, 100) / 100;
  return (
    <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-zinc-100" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={`${dash} ${circ}`} className="stroke-violet-500 transition-all duration-700" />
    </svg>
  );
}

function StatCard({ label, value, detail, icon: Icon, accentClass, children }: { label: string; value: string; detail: string; icon: typeof Users; accentClass: string; children?: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
      className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
      <div className={`absolute inset-x-0 top-0 h-0.5 ${accentClass}`} />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-semibold uppercase tracking-widest text-zinc-400">{label}</p>
          <p className="mt-1 text-3xl font-bold leading-none text-zinc-900">{value}</p>
        </div>
        {children ?? <span className="rounded-xl bg-zinc-50 p-2 border border-zinc-100"><Icon className="h-4 w-4 text-zinc-500" aria-hidden="true" /></span>}
      </div>
      <p className="mt-3 text-[11px] leading-4 text-zinc-500">{detail}</p>
    </motion.div>
  );
}

function FunnelStep({ label, count, total, color }: { label: string; count: number; total: number; color: string }) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-zinc-700">{label}</span>
        <span className="tabular-nums text-sm font-bold text-zinc-900">{count} <span className="font-normal text-zinc-400">({pct}%)</span></span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-zinc-100">
        <motion.div initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.6, ease: "easeOut" }}
          className={`h-full rounded-full ${color}`} />
      </div>
    </div>
  );
}

function InsightMetric({ label, value, detail, icon: Icon, tone }: { label: string; value: string; detail: string; icon: typeof Users; tone: string }) {
  return <div className="rounded-2xl border border-zinc-200 bg-white p-4">
    <div className="flex items-start justify-between gap-3">
      <div><p className="text-2xl font-bold text-zinc-900">{value}</p><p className="mt-1 text-xs font-medium text-zinc-600">{label}</p></div>
      <span className={`rounded-xl bg-gradient-to-br p-2 ${tone}`}><Icon className="h-4 w-4" aria-hidden="true" /></span>
    </div>
    <p className="mt-3 text-[11px] leading-4 text-zinc-500">{detail}</p>
  </div>;
}

function CourseInsights({ course }: { course: Course }) {
  const [days, setDays] = useState(30);
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadInsights = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/tutor/insights?courseSlug=${encodeURIComponent(course.slug)}&days=${days}`, { signal });
      const data = await response.json().catch(() => ({})) as InsightsData & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Couldn't load learner insights.");
      setInsights(data);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Couldn't load learner insights.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [course.slug, days]);

  useEffect(() => {
    const controller = new AbortController();
    void loadInsights(controller.signal);
    return () => controller.abort();
  }, [loadInsights]);

  const summary = insights?.summary;
  const suppressed = insights?.privacy.suppressed ?? false;
  const hasActivity = (summary?.enrolled ?? 0) > 0;
  const enrolled = summary?.enrolled ?? 0;
  const avgPct = summary?.averageProgress ?? 0;

  return (
    <section aria-labelledby="learner-insights-heading" className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-xl bg-primary/10 p-1.5"><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" /></span>
            <h2 id="learner-insights-heading" className="text-lg font-bold text-zinc-900">Learner Insights</h2>
          </div>
          <p className="mt-1 text-sm text-zinc-500">Aggregate progress for <span className="font-medium text-zinc-700">{course.title}</span>. No learner identities are shown.</p>
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Time range
          <select value={days} onChange={(event) => setDays(Number(event.target.value))} className="focus-ring h-9 w-full rounded-xl border border-border bg-white px-3 text-sm font-normal normal-case tracking-normal text-zinc-700 sm:w-44">
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last 12 months</option>
          </select>
        </label>
      </div>

      {/* Loading */}
      {loading && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[1, 2, 3, 4].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-zinc-100" />)}
          </div>
          <div className="h-40 animate-pulse rounded-2xl bg-zinc-100" />
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-100" />
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p role="alert" className="text-sm text-red-700">{error}</p>
          <Button size="sm" variant="outline" onClick={() => void loadInsights()}>Try again</Button>
        </div>
      )}

      {/* Privacy suppressed */}
      {!loading && !error && suppressed && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
          <div className="flex gap-3">
            <span className="rounded-xl bg-amber-100 p-2 shrink-0"><Users className="h-5 w-5 text-amber-700" aria-hidden="true" /></span>
            <div>
              <p className="font-semibold text-amber-900">Insights are temporarily hidden</p>
              <p className="mt-1 text-sm leading-6 text-amber-700">Metrics stay hidden whenever any course, time-range, or lesson cohort represents fewer than {insights?.privacy.minimumLearners} learners. This protects small groups from being identifiable.</p>
            </div>
          </div>
        </div>
      )}

      {/* No activity */}
      {!loading && !error && !suppressed && !hasActivity && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 py-14 text-center">
          <span className="rounded-2xl bg-primary/10 p-3"><Activity className="h-7 w-7 text-primary" aria-hidden="true" /></span>
          <div>
            <p className="font-semibold text-zinc-800">No learner activity yet</p>
            <p className="mt-1 max-w-sm text-sm text-zinc-500">Metrics will appear after learners open a lesson. Try a longer time range if activity happened earlier.</p>
          </div>
        </div>
      )}

      {/* Data */}
      {!loading && !error && !suppressed && hasActivity && (
        <>
          {/* Stat cards */}
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <StatCard label="Enrolled" value={String(enrolled)} detail="All learners with recorded course activity." icon={Users} accentClass="bg-gradient-to-r from-indigo-500 to-indigo-400" />
            <StatCard label="Active recently" value={String(summary?.recentActive ?? 0)} detail={`Opened or completed a lesson in this period.`} icon={Activity} accentClass="bg-gradient-to-r from-amber-400 to-amber-500" />
            <StatCard label="Completions" value={String(summary?.completed ?? 0)} detail={`All-time completions across all ${course.lessons.length} lessons.`} icon={CheckCircle2} accentClass="bg-gradient-to-r from-emerald-500 to-emerald-400" />
            {/* Progress ring card */}
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.1 }}
              className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
              <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-violet-500 to-violet-400" />
              <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-400">Avg Progress</p>
              <div className="mt-1 flex items-center gap-3">
                <div className="relative shrink-0">
                  <ProgressRing pct={avgPct} />
                  <span className="absolute inset-0 flex items-center justify-center text-sm font-bold text-violet-700">{avgPct}%</span>
                </div>
                <p className="text-[11px] leading-4 text-zinc-500">Current average across enrolled learners.</p>
              </div>
            </motion.div>
          </div>

          {/* Enrollment funnel */}
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.15 }}
            className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
              <p className="font-semibold text-zinc-800">Enrollment funnel</p>
              <span className="ml-auto text-xs text-zinc-400">{days === 365 ? "Last 12 months" : `Last ${days} days`}</span>
            </div>
            <div className="space-y-3">
              <FunnelStep label="Enrolled" count={enrolled} total={enrolled} color="bg-gradient-to-r from-indigo-500 to-indigo-400" />
              <FunnelStep label="Started at least one lesson" count={summary?.started ?? 0} total={enrolled} color="bg-gradient-to-r from-cyan-500 to-cyan-400" />
              <FunnelStep label="Completed the course" count={summary?.completed ?? 0} total={enrolled} color="bg-gradient-to-r from-emerald-500 to-emerald-400" />
            </div>
          </motion.div>

          {/* Lesson breakdown */}
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.2 }}
            className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
            <div className="flex items-center gap-2 border-b border-zinc-100 px-5 py-4">
              <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
              <p className="font-semibold text-zinc-800">Lesson breakdown</p>
              <p className="ml-1 text-xs text-zinc-400">— where learners continue or drop off</p>
            </div>
            <div className="divide-y divide-zinc-100">
              {insights?.lessons.length === 0 && (
                <p className="px-5 py-6 text-sm text-zinc-500">This course has no lessons to measure yet.</p>
              )}
              {insights?.lessons.map((lesson, index) => {
                const startedPct = enrolled > 0 ? Math.round(((lesson.started ?? 0) / enrolled) * 100) : 0;
                const completedPct = enrolled > 0 ? Math.round(((lesson.completed ?? 0) / enrolled) * 100) : 0;
                return (
                  <div key={lesson.lessonId} className="px-5 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-bold text-primary">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800">{lesson.title}</span>
                      <span className="shrink-0 tabular-nums text-xs text-zinc-400">
                        {lesson.started === 0 ? "No starts" : `${lesson.completionRate ?? 0}% completed`}
                      </span>
                    </div>
                    <div className="mt-2 space-y-1 pl-8">
                      <div className="flex items-center gap-2">
                        <span className="w-16 text-[10px] text-zinc-400">Started</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-100">
                          <motion.div initial={{ width: 0 }} animate={{ width: `${startedPct}%` }} transition={{ duration: 0.5, ease: "easeOut" }}
                            className="h-full rounded-full bg-cyan-400" />
                        </div>
                        <span className="w-7 text-right text-[10px] tabular-nums text-zinc-500">{startedPct}%</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-16 text-[10px] text-zinc-400">Completed</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-100"
                          role="progressbar" aria-label={`${lesson.title} completion rate`} aria-valuenow={completedPct} aria-valuemin={0} aria-valuemax={100}>
                          <motion.div initial={{ width: 0 }} animate={{ width: `${completedPct}%` }} transition={{ duration: 0.5, ease: "easeOut", delay: 0.08 }}
                            className="h-full rounded-full bg-gradient-to-r from-primary to-accent" />
                        </div>
                        <span className="w-7 text-right text-[10px] tabular-nums text-zinc-500">{completedPct}%</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </motion.div>
        </>
      )}
    </section>
  );
}

/* ---------------- Learners (cross-course, aggregate-only rollup) ---------------- */

type LearnersData = {
  period: { days: number; since: string };
  privacy: { minimumLearners: number };
  overall: { suppressed: boolean; totalLearners: number | null; activeInPeriod: number | null; totalCompletions: number | null };
  courses: Array<{ slug: string; title: string; lessonCount: number; suppressed: boolean; enrolled: number | null; active: number | null; completed: number | null }>;
};

function LearnersPanel() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<LearnersData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(null);
    try {
      const response = await fetch(`/api/tutor/learners?days=${days}`, { signal });
      const json = await response.json().catch(() => ({})) as LearnersData & { error?: string };
      if (!response.ok) throw new Error(json.error ?? "Couldn't load learner data.");
      setData(json);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Couldn't load learner data.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2"><Users className="h-5 w-5 text-primary" aria-hidden="true" /><h2 className="text-lg font-bold text-zinc-900">Learners</h2></div>
          <p className="mt-1 text-sm text-zinc-600">Aggregate audience across all your courses. No learner names or emails are ever shown here.</p>
        </div>
        <label className="text-sm font-medium text-zinc-700">Time range
          <select value={days} onChange={(event) => setDays(Number(event.target.value))} className="focus-ring mt-1 block h-10 w-full rounded-xl border border-border bg-white px-3 text-sm sm:w-44">
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last 12 months</option>
          </select>
        </label>
      </div>

      {loading ? <Card className="grid gap-3 sm:grid-cols-3">{[1, 2, 3].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-zinc-100" />)}</Card> :
        error ? <Card className="flex flex-col items-start gap-3 border-red-200 bg-red-50 sm:flex-row sm:items-center sm:justify-between"><p role="alert" className="text-sm text-red-700">{error}</p><Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></Card> :
        data?.overall.suppressed ? <Card className="border-amber-200 bg-amber-50"><div className="flex gap-3"><Users className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" /><div><CardTitle>Learner totals are temporarily hidden</CardTitle><p className="mt-1 text-sm leading-6 text-amber-800">Your combined audience is currently below {data.privacy.minimumLearners} learners, so this stays hidden to protect their privacy.</p></div></div></Card> :
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <InsightMetric label="Total learners" value={String(data?.overall.totalLearners ?? 0)} detail="Distinct employees with activity across all your courses." icon={Users} tone="from-indigo-500/20 to-indigo-500/5 text-indigo-700" />
            <InsightMetric label="Active in period" value={String(data?.overall.activeInPeriod ?? 0)} detail={`Opened or completed a lesson in the last ${days === 365 ? "12 months" : `${days} days`}.`} icon={Activity} tone="from-amber-500/20 to-amber-500/5 text-amber-700" />
            <InsightMetric label="Total completions" value={String(data?.overall.totalCompletions ?? 0)} detail="Course completions summed across all your courses." icon={CheckCircle2} tone="from-emerald-500/20 to-emerald-500/5 text-emerald-700" />
          </div>
          <Card>
            <CardTitle className="mb-3">By course</CardTitle>
            <div className="space-y-2">
              {(data?.courses ?? []).map((c) => (
                <div key={c.slug} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-100 p-3">
                  <span className="min-w-0 truncate text-sm font-medium text-zinc-800">{c.title}</span>
                  {c.suppressed ? (
                    <span className="text-xs text-amber-700">Hidden — fewer than {data?.privacy.minimumLearners} learners</span>
                  ) : (
                    <span className="flex items-center gap-3 text-xs text-zinc-600">
                      <span>{c.enrolled} enrolled</span><span>·</span><span>{c.active} active</span><span>·</span><span>{c.completed} completed</span>
                    </span>
                  )}
                </div>
              ))}
              {(data?.courses ?? []).length === 0 && <p className="text-sm text-zinc-500">No courses to show yet.</p>}
            </div>
          </Card>
        </>}
    </div>
  );
}

/* ---------------- Ratings (aggregate distributions only — no review text) ---------------- */

function RatingBar({ label, count, total }: { label: string; count: number; total: number }) {
  const pct = total ? Math.round((count / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-10 shrink-0 text-zinc-500">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-100"><div className="h-full rounded-full bg-gradient-to-r from-amber-400 to-amber-500" style={{ width: `${pct}%` }} /></div>
      <span className="w-8 shrink-0 text-right text-zinc-500">{count}</span>
    </div>
  );
}

function RatingsPanel({ items }: { items: TutorCourse[] }) {
  if (items.length === 0) return <EmptyCoursesState />;
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2"><Star className="h-5 w-5 text-primary" aria-hidden="true" /><h2 className="text-lg font-bold text-zinc-900">Ratings</h2></div>
        <p className="mt-1 text-sm text-zinc-600">Star distribution and average per course. Individual review comments aren&apos;t shown to tutors, only aggregate ratings.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {items.map(({ course, averageRating, ratingCount, ratingDistribution }) => (
          <Card key={course.slug}>
            <div className="mb-3 flex items-center justify-between gap-3">
              <CardTitle>{course.title}</CardTitle>
              <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-zinc-800">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                {averageRating.toFixed(1)}
                <span className="font-normal text-zinc-500">({ratingCount})</span>
              </span>
            </div>
            {ratingCount === 0 ? (
              <p className="py-2 text-sm text-zinc-500">No ratings yet.</p>
            ) : (
              <div className="space-y-1.5">
                {[5, 4, 3, 2, 1].map((rating) => (
                  <RatingBar key={rating} label={`${rating} ★`} count={distributionCount(ratingDistribution, rating)} total={ratingCount} />
                ))}
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}

function CourseForm({ saving, onCancel, onSave }: { saving: boolean; onCancel: () => void; onSave: (course: Course) => Promise<void> }) {
  const { state } = useStore();
  const [title, setTitle] = useState("");
  const [tagline, setTagline] = useState("");
  const [category, setCategory] = useState(DEFAULT_COURSE_ICON);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    const cleanCategory = category.trim();
    if (!cleanTitle || !cleanCategory) return;
    void onSave({
      slug: cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || `course-${Date.now()}`,
      title: cleanTitle,
      tagline: tagline.trim() || "New learning path.",
      category: cleanCategory,
      level: "Beginner",
      tags: [cleanTitle],
      cover: getCategoryCover(cleanCategory),
      addedAt: new Date().toISOString().slice(0, 10),
      lessons: [],
      // Starts private — build it out on the "Publish" toggle in the editor
      // once it's ready for learners.
      published: false,
    });
  }

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <CardTitle>New category / course</CardTitle>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} aria-label="Close course creation">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium text-zinc-800">
          Course title
          <Input className="mt-1" placeholder="Course title (e.g. System Design)" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={160} />
        </label>
        <label className="block text-sm font-medium text-zinc-800">
          One-line tagline
          <Input className="mt-1" placeholder="One-line tagline" value={tagline} onChange={(event) => setTagline(event.target.value)} maxLength={400} />
        </label>
        <label className="block text-sm font-medium text-zinc-800">
          Course icon
          <span className="mb-1.5 mt-0.5 block text-xs font-normal text-zinc-500">Shown beside the course wherever it appears. The colour comes with the icon.</span>
        </label>
        <CourseIconPicker value={category} onChange={setCategory} />
        <p className="text-xs text-zinc-500">Starts as a private draft — publish it from the editor once it's ready for learners.</p>
        <Button type="submit" disabled={saving || !title.trim()} className="min-h-11">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          Create course
        </Button>
      </form>
    </Card>
  );
}

/** Makes a course's visibility unmissable. New courses start as private
 *  drafts, and the only other publish control is a checkbox deep in the
 *  course form, so tutors could believe a course was live when it wasn't. */
/** A Date as a datetime-local input value, in the browser's time zone. */
function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
const formatLaunch = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function CourseVisibilityBanner({ course, saving, onChange }: { course: Course; saving: boolean; onChange: (published: boolean) => void }) {
  if (course.published === false) {
    return (
      <div role="status" className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-3">
          <EyeOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-semibold text-amber-900">Draft — students can&apos;t see this course yet</p>
            <p className="mt-0.5 text-sm text-amber-800">
              Only you can see it here. Publish it to make it and its {course.lessons.length} lesson{course.lessons.length === 1 ? "" : "s"} visible to all students.
            </p>
          </div>
        </div>
        <Button className="shrink-0" onClick={() => onChange(true)} disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
          Publish to all students
        </Button>
      </div>
    );
  }
  return (
    <div role="status" className="flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-center gap-2 text-sm text-emerald-900">
        <Eye className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
        <span><strong>Live</strong> — visible to all students. Changes you save appear for them right away.</span>
      </p>
      <Button size="sm" variant="ghost" className="shrink-0 text-emerald-800" onClick={() => onChange(false)} disabled={saving}>
        <EyeOff className="h-3.5 w-3.5" />
        Unpublish
      </Button>
    </div>
  );
}

type SubmissionRow = { id: number; studentName: string; studentEmail: string; fileName: string; fileSize: number; submittedAt: string; marks: number | null; gradedAt: string | null; source: SubmissionSource };

function TutorSubmissionsButton({ lesson }: { lesson: Lesson }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={`View submissions for ${lesson.title}`} title="View submissions">
        <Inbox className="h-4 w-4" />
      </Button>
      {open && <TutorSubmissionsPanel lesson={lesson} onClose={() => setOpen(false)} />}
    </>
  );
}

/* Roster of who has submitted a given lesson's assignment, with a link into
   the markup/grading view for each. See /api/tutor/assignment-submissions
   for why identity is shown here (grading is inherently 1:1) unlike the
   rest of this tutor-facing panel. */
function TutorSubmissionsPanel({ lesson, onClose }: { lesson: Lesson; onClose: () => void }) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; submissions: SubmissionRow[] } | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/tutor/assignment-submissions?lessonId=${encodeURIComponent(lesson.id)}`)
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as { submissions?: SubmissionRow[]; error?: string };
        if (!response.ok) throw new Error(data.error ?? "Couldn't load submissions.");
        if (!cancelled) setState({ status: "ready", submissions: data.submissions ?? [] });
      })
      .catch((error) => {
        if (!cancelled) setState({ status: "error", message: error instanceof Error ? error.message : "Couldn't load submissions." });
      });
    return () => { cancelled = true; };
  }, [lesson.id]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <Card className="max-h-[80vh] w-full max-w-lg space-y-3 overflow-y-auto" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between">
          <CardTitle>Submissions — {lesson.title}</CardTitle>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>
        {state.status === "loading" && (
          <p className="flex items-center gap-2 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>
        )}
        {state.status === "error" && <p role="alert" className="text-sm text-red-700">{state.message}</p>}
        {state.status === "ready" && state.submissions.length === 0 && (
          <p className="text-sm text-zinc-500">No submissions yet.</p>
        )}
        {state.status === "ready" && state.submissions.length > 0 && (
          <ul className="space-y-2">
            {state.submissions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 rounded-xl border p-3 text-sm">
                <div className="min-w-0">
                  <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-medium text-zinc-900">
                    <span className="truncate">{s.studentName}</span>
                    <SubmissionSourceBadge source={s.source} />
                    {s.marks !== null && (
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700">{s.marks}%</span>
                    )}
                  </p>
                  <p className="truncate text-xs text-zinc-500">
                    {s.fileName} · submitted {new Date(s.submittedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Link href={`/app/tutor/assignment/?submissionId=${s.id}`}>
                    <Button size="sm" variant={s.marks === null ? "primary" : "outline"} aria-label={`Open ${s.studentName}'s submission for grading`}>
                      {s.marks === null ? "Grade" : "Review"}
                    </Button>
                  </Link>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => window.open(`/api/tutor/assignment-submissions/file?submissionId=${s.id}`, "_blank")}
                    aria-label={`Download ${s.studentName}'s submission`}
                  >
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const DURATION_PRESETS = [5, 10, 15, 20, 30, 45, 60];

const COURSE_WIZARD_STEPS = [
  { key: "details",    label: "Details"    },
  { key: "icon",       label: "Icon"       },
  { key: "assessment", label: "Assessment" },
  { key: "save",       label: "Save"       },
] as const;
type CourseWizardStep = (typeof COURSE_WIZARD_STEPS)[number]["key"];

function CourseWizardTracker({ current, completed, onJump }: { current: number; completed: boolean[]; onJump: (i: number) => void }) {
  return (
    <nav aria-label="Course setup steps" className="overflow-x-auto pb-1">
      <ol className="flex min-w-max items-center">
        {COURSE_WIZARD_STEPS.map((s, i) => {
          const active = i === current;
          const done   = completed[i] && !active;
          return (
            <li key={s.key} className="flex items-center">
              <button type="button" onClick={() => onJump(i)} aria-current={active ? "step" : undefined}
                className="focus-ring group flex items-center gap-2 rounded-full py-1 pr-2 text-left">
                <span className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold transition-colors",
                  active ? "border-primary bg-primary text-white shadow-sm shadow-primary/30"
                         : done  ? "border-primary bg-primary/10 text-primary"
                                 : "border-zinc-200 bg-white text-zinc-400 group-hover:border-zinc-300",
                )}>
                  {done ? <Check className="h-4 w-4" aria-hidden="true" /> : i + 1}
                </span>
                <span className={cn("text-sm font-medium", active ? "text-zinc-900" : done ? "text-primary" : "text-zinc-500")}>
                  {s.label}
                </span>
              </button>
              {i < COURSE_WIZARD_STEPS.length - 1 && (
                <span aria-hidden="true" className={cn("mx-2 h-0.5 w-8 rounded-full sm:w-12", completed[i] ? "bg-primary/60" : "bg-zinc-200")} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function CourseEditor({ course, saving, onCancel, onSave, onAddLesson, onDeleteLesson, onDeleteCourse, onChangeCourse, allowUploads = true }: {
  course?: Course | null; saving: boolean; onCancel: () => void; onSave: (course: Course) => Promise<void>;
  onAddLesson?: (lesson: Lesson) => Promise<boolean>; onDeleteLesson?: (lesson: Lesson) => Promise<boolean>;
  onDeleteCourse?: () => Promise<void>; onChangeCourse?: (course: Course) => Promise<void>; allowUploads?: boolean;
}) {
  const { state } = useStore();
  const [title,        setTitle]        = useState(course?.title          ?? "");
  const [tagline,      setTagline]      = useState(course?.tagline         ?? "");
  const [category,     setCategory]     = useState(course?.category        ?? DEFAULT_COURSE_ICON);
  const [level,        setLevel]        = useState<Course["level"]>(course?.level ?? "Beginner");
  const [tags,         setTags]         = useState(course?.tags.join(", ") ?? "");
  const [assessment,   setAssessment]   = useState(course?.baseAssessment  ?? "");
  const [thumbnailUrl, setThumbnailUrl] = useState(course?.thumbnailUrl);
  const [thumbBusy,    setThumbBusy]    = useState(false);
  const [thumbError,   setThumbError]   = useState<string | null>(null);
  const thumbInputRef = useRef<HTMLInputElement>(null);

  async function uploadThumbnail(file: File | undefined) {
    if (!file) return;
    setThumbError(null);
    if (!/\.(png|jpe?g)$/i.test(file.name) || !/^image\/(png|jpeg)$/.test(file.type)) { setThumbError("Choose a PNG or JPG image."); return; }
    if (file.size > 5 * 1024 * 1024) { setThumbError("That image is larger than 5 MB."); return; }
    setThumbBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Could not read the image.")); reader.readAsDataURL(file); });
      const response = await fetch("/api/tutor/resources-files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, dataUrl }) });
      const data = await response.json().catch(() => ({})) as { url?: string; error?: string };
      if (!response.ok || !data.url) throw new Error(data.error ?? "Couldn't upload the image.");
      setThumbnailUrl(data.url);
    } catch (cause) {
      setThumbError(cause instanceof Error ? cause.message : "Couldn't upload the image.");
    } finally {
      setThumbBusy(false);
      if (thumbInputRef.current) thumbInputRef.current.value = "";
    }
  }

  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [formError, setFormError] = useState<string | null>(null);

  const detailsOk    = Boolean(title.trim() && tagline.trim());
  const iconOk       = Boolean(category.trim());
  const assessmentOk = true; // optional field
  const completed    = [detailsOk, iconOk, assessmentOk, false];

  function goTo(i: number) {
    if (i === stepIndex) return;
    if (stepIndex === 0 && i > 0 && !detailsOk) { setFormError("Add a title and tagline first."); return; }
    setFormError(null);
    setDirection(i > stepIndex ? 1 : -1);
    setStepIndex(i);
  }

  function buildCourse(): Course {
    const cleanCategory = category.trim();
    if (!title.trim() || !cleanCategory) throw new Error("Add a title and icon first.");
    const tagList = tags.split(",").map((t) => t.trim()).filter(Boolean);
    if (course) return { ...course, title: title.trim(), tagline: tagline.trim(), category: cleanCategory, level, tags: tagList, baseAssessment: assessment.trim() || undefined, cover: getCategoryCover(cleanCategory), thumbnailUrl: thumbnailUrl || undefined };
    return { slug: title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || `course-${Date.now()}`, title: title.trim(), tagline: tagline.trim() || "New learning path.", category: cleanCategory, level, tags: tagList, cover: getCategoryCover(cleanCategory), addedAt: new Date().toISOString().slice(0, 10), lessons: [], baseAssessment: assessment.trim() || undefined, published: false, thumbnailUrl: thumbnailUrl || undefined };
  }

  function handleSave(e: FormEvent) {
    e.preventDefault();
    try { void onSave(buildCourse()); } catch (err) { setFormError(err instanceof Error ? err.message : "Something went wrong."); }
  }

  const step = COURSE_WIZARD_STEPS[stepIndex].key as CourseWizardStep;

  return (
    <Card className="overflow-hidden p-0">
      {/* ── Header ── */}
      <div className="flex items-center justify-between gap-3 border-b border-border bg-zinc-50 px-5 py-4">
        <div>
          <CardTitle className="text-base">{course ? `Edit ${course.title}` : "New course"}</CardTitle>
          <p className="mt-0.5 text-[12px] text-zinc-500">{course ? "Update course details" : "Fill in the details to create your course"}</p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {course && <ShareCourseButton course={course} className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-white px-3 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50" />}
          {course && <Button type="button" size="sm" variant="outline" onClick={() => window.open(`/api/courses/export?slug=${encodeURIComponent(course.slug)}`, "_blank")}><Download className="h-3.5 w-3.5" />Export ZIP</Button>}
          <Button size="sm" variant="ghost" onClick={onCancel}>Close</Button>
        </div>
      </div>

      {/* ── Tracker ── */}
      <div className="border-b border-border px-5 py-3">
        <CourseWizardTracker current={stepIndex} completed={completed} onJump={goTo} />
      </div>

      {/* ── Step panels ── */}
      <form onSubmit={handleSave}>
        <div className="overflow-hidden px-5 py-5">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={step}
              initial={{ opacity: 0, x: direction * 48 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: direction * -48 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
            >
              {step === "details" && (
                <div className="space-y-4">
                  <div>
                    <label htmlFor="ce-title" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />Course title
                    </label>
                    <Input id="ce-title" value={title} onChange={(e) => { setTitle(e.target.value); setFormError(null); }} required maxLength={160} placeholder="e.g. System Design Fundamentals" />
                  </div>
                  <div>
                    <label htmlFor="ce-tagline" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Tagline
                    </label>
                    <Input id="ce-tagline" value={tagline} onChange={(e) => { setTagline(e.target.value); setFormError(null); }} maxLength={400} placeholder="One-line description of this course" />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ce-level" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />Level
                      </label>
                      <Select id="ce-level" value={level} onChange={(e) => setLevel(e.target.value as Course["level"])}>
                        <option>Beginner</option><option>Intermediate</option><option>Advanced</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="ce-tags" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                        <Tag className="h-3.5 w-3.5" aria-hidden="true" />Tags <span className="normal-case font-normal tracking-normal text-zinc-400">(comma separated)</span>
                      </label>
                      <Input id="ce-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. AI, Design, Beginner" />
                    </div>
                  </div>
                </div>
              )}

              {step === "icon" && (
                <div className="space-y-6">
                  {/* Icon grid — always visible, no dropdown */}
                  <div>
                    <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />Course icon
                    </p>
                    <div role="radiogroup" aria-label="Course icon" className="grid grid-cols-7 gap-2 sm:grid-cols-9">
                      {COURSE_ICONS.map(({ key, name, icon: Icon, cover }) => {
                        const selected = key === category;
                        return (
                          <button key={key} type="button" role="radio" aria-checked={selected} aria-label={name} title={name}
                            onClick={() => setCategory(key)}
                            className={cn(
                              "focus-ring relative flex aspect-square items-center justify-center rounded-xl bg-gradient-to-br text-white transition-all",
                              cover,
                              selected ? "scale-110 ring-2 ring-primary ring-offset-2 shadow-md" : "opacity-70 hover:opacity-100 hover:scale-105",
                            )}>
                            <Icon className="h-5 w-5" aria-hidden="true" />
                            {selected && (
                              <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-white ring-2 ring-white">
                                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {/* Selected preview */}
                    {(() => {
                      const sel = COURSE_ICONS.find((i) => i.key === category) ?? COURSE_ICONS[0];
                      const SelIcon = sel.icon;
                      return (
                        <div className="mt-3 flex items-center gap-2 text-[13px] text-zinc-500">
                          <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br text-white", sel.cover)}>
                            <SelIcon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <span><span className="font-medium text-zinc-800">{sel.name}</span> selected</span>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Thumbnail upload */}
                  <div>
                    <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />Course thumbnail <span className="normal-case font-normal tracking-normal text-zinc-400">(optional)</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-4">
                      {/* Preview box */}
                      <div className={cn("flex aspect-video w-44 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border", thumbnailUrl ? "" : "bg-gradient-to-br " + (COURSE_ICONS.find((i) => i.key === category)?.cover ?? "from-zinc-400 to-zinc-600"))}>
                        {thumbnailUrl
                          // eslint-disable-next-line @next/next/no-img-element
                          ? <img src={thumbnailUrl} alt="Course thumbnail" className="h-full w-full object-cover" />
                          : <ImageIcon className="h-7 w-7 text-white/70" aria-hidden="true" />}
                      </div>
                      <div className="space-y-2">
                        <p className="text-[12px] text-zinc-500">
                          {thumbnailUrl ? "Your image is shown as the course cover." : "No image yet — the icon gradient is used. Upload a 16:9 image to customise it."}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" variant="outline" onClick={() => thumbInputRef.current?.click()} disabled={thumbBusy || !course}>
                            {thumbBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                            {thumbnailUrl ? "Replace image" : "Upload image"}
                          </Button>
                          {thumbnailUrl && (
                            <Button type="button" size="sm" variant="ghost" onClick={() => setThumbnailUrl(undefined)}>
                              <X className="h-3.5 w-3.5" />Remove
                            </Button>
                          )}
                        </div>
                        {!course && <p className="text-[11px] text-zinc-400">Save the course first to upload a thumbnail.</p>}
                        <p className="text-[11px] text-zinc-400">PNG or JPG, up to 5 MB. 16:9 looks best (e.g. 1280 × 720).</p>
                        {thumbError && <p role="alert" className="text-[12px] text-red-600">{thumbError}</p>}
                      </div>
                    </div>
                    <input ref={thumbInputRef} type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" className="hidden" onChange={(e) => void uploadThumbnail(e.target.files?.[0])} />
                  </div>
                </div>
              )}

              {step === "assessment" && (
                <div>
                  <label htmlFor="ce-assessment" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />Base assessment
                  </label>
                  <p className="mb-3 text-[13px] text-zinc-500">The capstone task learners complete at the end of this course. Optional — you can add it later.</p>
                  <Textarea id="ce-assessment" value={assessment} onChange={(e) => setAssessment(e.target.value)} maxLength={5000} rows={5}
                    placeholder="Describe the final task or project learners complete…" />
                </div>
              )}

              {step === "save" && (
                <div className="space-y-4">
                  <p className="text-sm font-medium text-zinc-700">Review &amp; save</p>
                  {/* Summary card */}
                  <div className="rounded-xl border border-border bg-zinc-50 p-4 space-y-2 text-[13px]">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 shrink-0 rounded-lg bg-primary/10 p-1.5 text-primary"><BookOpen className="h-4 w-4" aria-hidden="true" /></span>
                      <div className="min-w-0">
                        <p className="font-semibold text-zinc-900 truncate">{title || <span className="text-zinc-400 italic">No title yet</span>}</p>
                        <p className="text-zinc-500 truncate">{tagline || <span className="italic">No tagline</span>}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-zinc-500 pl-10">
                      <span className="flex items-center gap-1"><GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />{level}</span>
                      {tags.trim() && <span className="flex items-center gap-1"><Tag className="h-3.5 w-3.5" aria-hidden="true" />{tags}</span>}
                      {assessment.trim() && <span className="flex items-center gap-1"><ListChecks className="h-3.5 w-3.5" aria-hidden="true" />Assessment set</span>}
                    </div>
                  </div>
                  {!detailsOk && <p className="text-[13px] text-amber-700 flex items-center gap-1.5"><span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />Go back to step 1 to add a title and tagline.</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" disabled={saving || !detailsOk}>
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />}Save course
                    </Button>
                    {course && onDeleteCourse && (
                      <Button type="button" variant="danger" disabled={saving} onClick={() => void onDeleteCourse()} aria-label={`Delete ${course.title}`}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        {formError && (
          <p role="alert" className="mx-5 mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{formError}</p>
        )}

        {/* ── Step nav footer ── */}
        {step !== "save" && (
          <div className="flex items-center justify-between border-t border-border bg-zinc-50 px-5 py-3">
            <Button type="button" size="sm" variant="outline" disabled={stepIndex === 0} onClick={() => goTo(stepIndex - 1)}>
              <ChevronLeft className="h-3.5 w-3.5" />Back
            </Button>
            <Button type="button" size="sm" onClick={() => goTo(stepIndex + 1)}>
              Next<ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </form>

      {course && <CollaboratorsSection course={course} />}
      {course && onAddLesson && (
        <LessonsSection course={course} saving={saving} onAddLesson={onAddLesson}
          onDeleteLesson={onDeleteLesson} onChangeCourse={onChangeCourse} allowUploads={allowUploads} />
      )}
    </Card>
  );
}

/* ---------------- Course collaborators (owner-only) ---------------- */
type CollaboratorUser = { id: number; name: string | null; email: string; status: "pending" | "accepted" };

function CollaboratorsSection({ course }: { course: Course }) {
  const session = useSession();
  const userId = session.data?.user?.id ? Number(session.data.user.id) : null;
  const isOwner = userId !== null && course.ownerUserId === userId;
  const [collaborators, setCollaborators] = useState<CollaboratorUser[]>([]);
  const [candidates, setCandidates] = useState<{ id: number; name: string | null; email: string }[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invited, setInvited] = useState<string | null>(null);

  useEffect(() => {
    if (!isOwner) return;
    fetch(`/api/tutor/courses/${encodeURIComponent(course.slug)}/collaborators`)
      .then((r) => r.json())
      .then((data: { collaborators?: CollaboratorUser[]; candidates?: typeof candidates }) => {
        setCollaborators(data.collaborators ?? []);
        setCandidates(data.candidates ?? []);
      })
      .catch(() => setError("Could not load collaborators."));
  }, [course.slug, isOwner]);

  if (!isOwner) return null;

  const handleAdd = async () => {
    if (!selectedId) return;
    setBusy(true); setError(null); setInvited(null);
    const res = await fetch(`/api/tutor/courses/${encodeURIComponent(course.slug)}/collaborators`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(selectedId) }),
    });
    const data = await res.json() as { ok?: boolean; error?: string };
    if (!res.ok) { setError(data.error ?? "Failed to send invite."); setBusy(false); return; }
    const added = candidates.find((c) => c.id === Number(selectedId));
    if (added) {
      setCollaborators((prev) => [...prev, { ...added, status: "pending" }]);
      setCandidates((prev) => prev.filter((c) => c.id !== Number(selectedId)));
      setInvited(added.name ?? added.email);
    }
    setSelectedId("");
    setBusy(false);
  };

  const handleRemove = async (targetId: number) => {
    setBusy(true); setError(null); setInvited(null);
    const res = await fetch(`/api/tutor/courses/${encodeURIComponent(course.slug)}/collaborators`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: targetId }),
    });
    const data = await res.json() as { ok?: boolean; error?: string };
    if (!res.ok) { setError(data.error ?? "Failed to remove collaborator."); setBusy(false); return; }
    const removed = collaborators.find((c) => c.id === targetId);
    if (removed) {
      setCollaborators((prev) => prev.filter((c) => c.id !== targetId));
      setCandidates((prev) => [...prev, { id: removed.id, name: removed.name, email: removed.email }].sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email)));
    }
    setBusy(false);
  };

  function initials(c: CollaboratorUser) {
    const name = c.name ?? c.email;
    return name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
  }

  return (
    <div className="border-t border-border">
      {/* Section header */}
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Users className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-semibold text-zinc-900">Collaborators</p>
            <p className="text-[11px] text-zinc-500">{collaborators.length === 0 ? "No co-tutors yet" : `${collaborators.length} co-tutor${collaborators.length === 1 ? "" : "s"}`}</p>
          </div>
        </div>
        {collaborators.length > 0 && (
          <div className="flex -space-x-2">
            {collaborators.slice(0, 4).map((c) => (
              <span key={c.id} title={c.name ?? c.email}
                className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-primary/20 text-[10px] font-bold text-primary">
                {initials(c)}
              </span>
            ))}
            {collaborators.length > 4 && (
              <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-zinc-200 text-[10px] font-bold text-zinc-600">+{collaborators.length - 4}</span>
            )}
          </div>
        )}
      </div>

      {/* Feedback banners */}
      {error   && <p role="alert"  className="mx-5 mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
      {invited && <p role="status" className="mx-5 mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-700">Invite sent to <strong>{invited}</strong>. They will appear here once they accept.</p>}

      {/* Collaborator list */}
      {collaborators.length > 0 && (
        <ul className="mx-5 mb-4 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-border">
          {collaborators.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">
                {initials(c)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-zinc-900">{c.name ?? c.email}</p>
                {c.name && <p className="truncate text-[12px] text-zinc-400">{c.email}</p>}
              </div>
              {c.status === "pending" && (
                <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Pending</span>
              )}
              <button type="button" disabled={busy} onClick={() => void handleRemove(c.id)}
                className="focus-ring shrink-0 rounded-lg p-1.5 text-zinc-400 transition hover:bg-red-50 hover:text-red-600"
                aria-label={`Remove ${c.name ?? c.email}`}>
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Invite row */}
      {candidates.length > 0 && (
        <div className="flex gap-2 px-5 pb-5">
          <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} disabled={busy}
            className="focus-ring flex-1 rounded-xl border border-border bg-white px-3 py-2 text-[13px] text-zinc-700">
            <option value="">Invite a collaborator…</option>
            {candidates.map((c) => <option key={c.id} value={String(c.id)}>{c.name ?? c.email}{c.name ? ` (${c.email})` : ""}</option>)}
          </select>
          <Button type="button" size="sm" disabled={busy || !selectedId} onClick={() => void handleAdd()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}Invite
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------------- Lessons list + create/edit flow ---------------- */
function LessonsSection({ course, saving, onAddLesson, onDeleteLesson, onChangeCourse, allowUploads }: { course: Course; saving: boolean; onAddLesson: (lesson: Lesson) => Promise<boolean>; onDeleteLesson?: (lesson: Lesson) => Promise<boolean>; onChangeCourse?: (course: Course) => Promise<void>; allowUploads: boolean }) {
  const [editing, setEditing] = useState<Lesson | null>(null);
  const [adding, setAdding] = useState(false);
  // Modules (Coursera-style): a title and description each; lessons are put in one from the list or the lesson form.
  const groups = groupByModule({ modules: moduleList(course), lessons: course.lessons });
  // Modules the tutor has hidden from this list to declutter it (this browser; learners still see them).
  const { state: storeState } = useStore();
  const tutorEmail = storeState.user?.email ?? "";
  const [hiddenModules, setHiddenModules] = useState<string[]>([]);
  const [showHiddenModules, setShowHiddenModules] = useState(false);
  useEffect(() => { setHiddenModules(tutorEmail ? readHiddenModules(tutorEmail, course.slug) : []); setShowHiddenModules(false); }, [tutorEmail, course.slug]);
  const hideModule = (title: string) => setHiddenModules((current) => {
    const next = toggleModule(current, title);
    writeHiddenModules(tutorEmail, course.slug, next);
    return next;
  });
  const hiddenCount = groups.filter((g) => isModuleHidden(hiddenModules, g.title)).length;
  const moduleTitles = moduleList(course).map((m) => m.title);
  const hasModules = moduleTitles.length > 0;
  const [newModuleFor, setNewModuleFor] = useState<string | null>(null);
  const [moduleDraft, setModuleDraft] = useState<{ original: string | null; title: string; description: string } | null>(null);
  const [moduleError, setModuleError] = useState<string | null>(null);
  const change = async (next: Course) => { if (next !== course && onChangeCourse) await onChangeCourse(next); };
  // Drag and drop: the lesson being dragged, and where it would land.
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; where: "before" | "after" } | { module: string | null } | null>(null);
  const canDrag = Boolean(onChangeCourse) && !saving;
  const endDrag = () => { setDragId(null); setDropAt(null); };
  function dropLesson(drop: LessonDrop) {
    const id = dragId;
    endDrag();
    if (id) void change(placeLesson(course, id, drop));
  }
  function saveModuleDraft() {
    if (!moduleDraft) return;
    const title = moduleDraft.title.trim();
    if (!title) { setModuleError("Give the module a name."); return; }
    const clash = moduleTitles.some((t) => t.toLowerCase() === title.toLowerCase() && t.toLowerCase() !== moduleDraft.original?.toLowerCase());
    if (clash) { setModuleError(`There's already a module called "${title}".`); return; }
    const next = moduleDraft.original === null
      ? addModule(course, title, moduleDraft.description)
      : updateModule(course, moduleDraft.original, { title, description: moduleDraft.description });
    setModuleDraft(null); setModuleError(null);
    void change(next);
  }
  async function deleteModule(title: string, count: number) {
    if (!(await askConfirm(count ? `Remove the module "${title}"? Its ${count} lesson${count === 1 ? "" : "s"} stay in the course, outside any module.` : `Remove the module "${title}"?`, { confirmLabel: "Remove module", danger: true }))) return;
    void change(removeModule(course, title));
  }
  const [lessonFormVersion, setLessonFormVersion] = useState(0);
  const [createdLesson, setCreatedLesson] = useState<{ id: string; title: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const formOpen = adding || editing !== null;
  const totalMinutes = course.lessons.reduce((sum, l) => sum + (l.durationMin || 0), 0);
  const videoCount = course.lessons.filter((l) => l.format !== "reading" && l.format !== "code-tutorial").length;
  const codeCount = course.lessons.filter((l) => l.format === "code-tutorial").length;
  const readingCount = course.lessons.length - videoCount - codeCount;

  function openNew(moduleTitle: string | null = null) { setNewModuleFor(moduleTitle); setCreatedLesson(null); setEditing(null); setAdding(true); queueMicrotask(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })); }
  function openEdit(lesson: Lesson) { setCreatedLesson(null); setAdding(false); setEditing(lesson); setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 120); }
  function closeForm() { setAdding(false); setEditing(null); }
  // The lesson form: shown directly under the lesson being edited, or after the last lesson when adding a new one.
  const lessonForm = formOpen ? (
    <LessonWizard
      key={`${editing?.id ?? "new"}-${lessonFormVersion}`}
      courseSlug={course.slug}
      courseTitle={course.title}
      coursePublished={course.published !== false}
      lesson={editing}
      modules={moduleTitles}
      defaultModule={editing ? undefined : newModuleFor ?? undefined}
      saving={saving}
      allowUploads={allowUploads}
      onCancel={closeForm}
      onSave={async (lesson, afterSave) => {
        const isNew = editing === null;
        setCreatedLesson(null);
        const saved = await onAddLesson(lesson);
        if (!saved) return;
        if (afterSave && !(await afterSave())) return;
        if (isNew) {
          setCreatedLesson({ id: lesson.id, title: lesson.title });
          setLessonFormVersion((version) => version + 1);
        }
        closeForm();
      }}
    />
  ) : null;

  return (
    <section className="border-t pt-4 px-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold text-zinc-900"><Layers className="h-4 w-4 text-primary" aria-hidden="true" />Modules &amp; lessons</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            {course.lessons.length === 0 && !hasModules ? "Nothing here yet. Add a module to organise the course, then its lessons." : `${hasModules ? `${moduleTitles.length} module${moduleTitles.length === 1 ? "" : "s"} · ` : ""}${course.lessons.length} lesson${course.lessons.length === 1 ? "" : "s"} · ${videoCount} video · ${readingCount} reading${codeCount ? ` · ${codeCount} code tutorial` : ""} · ~${totalMinutes} min total`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 pr-1">
          {onChangeCourse && <Button size="sm" variant="outline" onClick={() => { setModuleDraft({ original: null, title: "", description: "" }); setModuleError(null); }} disabled={saving || moduleDraft !== null}><Plus className="h-4 w-4" />Add module</Button>}
          <motion.div whileTap={{ scale: 0.97 }}>
            <Button size="sm" onClick={() => openNew()} disabled={saving || adding} className="shadow-sm"><Plus className="h-4 w-4" />Add lesson</Button>
          </motion.div>
        </div>
      </div>
      {moduleDraft?.original === null && (
        <ModuleForm draft={moduleDraft} error={moduleError} saving={saving} onChange={setModuleDraft} onSave={saveModuleDraft} onCancel={() => { setModuleDraft(null); setModuleError(null); }} />
      )}

      <AnimatePresence>
        {createdLesson && (
          <motion.div role="status" aria-live="polite" initial={{ opacity: 0, y: -8, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }} className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
            <motion.span initial={{ scale: 0, rotate: -45 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 500, damping: 24 }} className="inline-flex rounded-full bg-emerald-600 p-1 text-white"><Check className="h-3.5 w-3.5" aria-hidden="true" /></motion.span>
            “{createdLesson.title}” was added to the course.
            <button type="button" onClick={() => openNew(newModuleFor)} className="ml-auto text-xs font-semibold text-emerald-700 underline-offset-2 hover:underline">Add another</button>
          </motion.div>
        )}
      </AnimatePresence>

      {course.lessons.length === 0 && !hasModules && !formOpen ? (
        <motion.button type="button" onClick={() => openNew()} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="focus-ring mt-3 flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-8 text-center transition-colors hover:border-primary/40 hover:bg-primary/5">
          <motion.span animate={{ y: [0, -3, 0] }} transition={{ repeat: Infinity, duration: 2.2, ease: "easeInOut" }} className="rounded-xl bg-primary/10 p-2.5"><Sparkles className="h-5 w-5 text-primary" aria-hidden="true" /></motion.span>
          <span className="text-sm font-medium text-zinc-800">Create your first lesson</span>
          <span className="text-xs text-zinc-500">A video with a YouTube link, a reading with written content or an attached PDF, or a live code tutorial.</span>
        </motion.button>
      ) : (
        <div className="mt-3 space-y-3">
          {hiddenCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-600">
              <span className="flex items-center gap-2"><EyeOff className="h-4 w-4 text-zinc-400" aria-hidden="true" />{hiddenCount} module{hiddenCount === 1 ? "" : "s"} hidden from this list. Learners still see {hiddenCount === 1 ? "it" : "them"}.</span>
              <button type="button" onClick={() => setShowHiddenModules((v) => !v)} aria-expanded={showHiddenModules} className="focus-ring rounded-md font-semibold text-primary hover:underline">
                {showHiddenModules ? "Hide them again" : `Show hidden (${hiddenCount})`}
              </button>
            </div>
          )}
          {(() => {
            let number = 0; // lessons are numbered through the course, in module order
            return groups.map((group, gi) => {
              const moduleHidden = isModuleHidden(hiddenModules, group.title);
              // Hidden: skipped, but its lessons still count, so the numbers stay the same.
              if (moduleHidden && !showHiddenModules) { number += group.lessons.length; return null; }
              const moduleNumber = group.title ? gi + 1 : null;
              const minutes = group.lessons.reduce((sum, l) => sum + (l.durationMin || 0), 0);
              const editingThis = moduleDraft !== null && moduleDraft.original !== null && group.title !== null && moduleDraft.original === group.title;
              const rows = (
                <motion.ol layout className="space-y-2">
                  <AnimatePresence initial={false}>
                    {group.lessons.flatMap((lesson, position) => {
                      number += 1;
                      const isCode = lesson.format === "code-tutorial";
                      const isVideo = lesson.format !== "reading" && !isCode;
                      const missingVideo = isVideo && isPlaceholder(lesson.youtubeId);
                      const isEditing = editing?.id === lesson.id;
                      const row = (
                        <motion.li
                          key={lesson.id}
                          layout
                          initial={lesson.id === createdLesson?.id ? { opacity: 0, y: 12, backgroundColor: "rgb(209 250 229)" } : { opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0, backgroundColor: "rgb(255 255 255)" }}
                          exit={{ opacity: 0, x: -12, height: 0, marginTop: 0, overflow: "hidden" }}
                          transition={{ duration: 0.2 }}
                          onDragOver={canDrag && dragId && dragId !== lesson.id ? (e) => {
                            e.preventDefault(); e.stopPropagation();
                            e.dataTransfer.dropEffect = "move";
                            const box = e.currentTarget.getBoundingClientRect();
                            const where = e.clientY < box.top + box.height / 2 ? "before" : "after";
                            if (!(dropAt && "id" in dropAt && dropAt.id === lesson.id && dropAt.where === where)) setDropAt({ id: lesson.id, where });
                          } : undefined}
                          onDrop={canDrag && dragId && dragId !== lesson.id ? (e) => {
                            e.preventDefault(); e.stopPropagation();
                            const box = e.currentTarget.getBoundingClientRect();
                            dropLesson(e.clientY < box.top + box.height / 2 ? { beforeId: lesson.id } : { afterId: lesson.id });
                          } : undefined}
                          className={cn("group relative flex items-center gap-3 rounded-xl border p-3 text-sm transition-colors", isEditing ? "border-primary/50 ring-2 ring-primary/15" : "hover:border-zinc-300",
                            // The row being dragged; its opacity is the row animation's, so an outline instead.
                            dragId === lesson.id && "outline-dashed outline-2 outline-offset-2 outline-zinc-300",
                            dropAt && "id" in dropAt && dropAt.id === lesson.id && (dropAt.where === "before" ? "shadow-[0_-3px_0_0_rgb(var(--brand-primary,35_174_151))]" : "shadow-[0_3px_0_0_rgb(var(--brand-primary,35_174_151))]"))}
                        >
                          {onChangeCourse && (
                            <span
                              draggable={canDrag}
                              onDragStart={(e) => {
                                setDragId(lesson.id);
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", lesson.id);
                                const li = e.currentTarget.closest("li");
                                if (li) e.dataTransfer.setDragImage(li, 24, 24);
                              }}
                              onDragEnd={endDrag}
                              title="Drag to move this lesson anywhere in the course"
                              aria-hidden="true"
                              className={cn("-ml-1 flex h-7 w-4 shrink-0 items-center justify-center text-zinc-300", canDrag ? "cursor-grab hover:text-zinc-500 active:cursor-grabbing" : "cursor-not-allowed")}
                            >
                              <GripVertical className="h-4 w-4" />
                            </span>
                          )}
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-bold text-primary">{number}</span>
                          {lessonThumbnail(lesson) ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={lessonThumbnail(lesson)!} alt="" title={isCode ? "Code tutorial" : isVideo ? "Video lesson" : "Reading lesson"} className="h-8 w-14 shrink-0 rounded-md object-cover ring-1 ring-zinc-200" loading="lazy" />
                          ) : (
                            <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", isCode ? "bg-emerald-50 text-emerald-600" : isVideo ? "bg-rose-50 text-rose-600" : "bg-sky-50 text-sky-600")} title={isCode ? "Code tutorial" : isVideo ? "Video lesson" : "Reading lesson"}>
                              {isCode ? <Terminal className="h-4 w-4" aria-hidden="true" /> : isVideo ? <Video className="h-4 w-4" aria-hidden="true" /> : <BookOpen className="h-4 w-4" aria-hidden="true" />}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-zinc-900">{lesson.title}</p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500">
                              <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden="true" />{lesson.durationMin} min</span>
                              {lesson.requiresSubmission && <span className="rounded-full bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700">Submission</span>}
                              {missingVideo && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">No video yet</span>}
                              {lesson.published === false && <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-700">Draft</span>}
                              {isLessonScheduled(lesson) && <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800"><Clock className="h-3 w-3" aria-hidden="true" />Scheduled · {formatLaunch(lesson.publishAt!)}</span>}
                            </p>
                          </div>
                          <span className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                            {onChangeCourse && (hasModules || moduleTitles.length > 0) && (
                              <select
                                aria-label={`Module for ${lesson.title}`}
                                value={group.title ?? ""}
                                disabled={saving}
                                onChange={(e) => void change(assignLesson(course, lesson.id, e.target.value || null))}
                                className="focus-ring mr-1 hidden h-8 max-w-[9rem] rounded-lg border border-border bg-white px-1.5 text-xs text-zinc-700 sm:block"
                              >
                                <option value="">No module</option>
                                {moduleTitles.map((t) => <option key={t} value={t}>{t}</option>)}
                              </select>
                            )}
                            {onChangeCourse && (
                              <>
                                <Button size="sm" variant="ghost" disabled={saving || position === 0} onClick={() => void change(moveLesson(course, lesson.id, -1))} aria-label={`Move ${lesson.title} up`}><ChevronUp className="h-4 w-4" /></Button>
                                <Button size="sm" variant="ghost" disabled={saving || position === group.lessons.length - 1} onClick={() => void change(moveLesson(course, lesson.id, 1))} aria-label={`Move ${lesson.title} down`}><ChevronDown className="h-4 w-4" /></Button>
                              </>
                            )}
                            {lesson.requiresSubmission && <TutorSubmissionsButton lesson={lesson} />}
                            <Button size="sm" variant="ghost" disabled={saving} onClick={() => openEdit(lesson)} aria-label={`Edit ${lesson.title}`}><Pencil className="h-4 w-4" /></Button>
                            <Button size="sm" variant="ghost" disabled={saving} onClick={() => void onDeleteLesson?.(lesson)} aria-label={`Delete ${lesson.title}`}><Trash2 className="h-4 w-4 text-red-600" /></Button>
                          </span>
                        </motion.li>
                      );
                      if (!isEditing) return [row];
                      // The editor opens right under the lesson it belongs to.
                      return [
                        row,
                        <motion.li
                          key={`${lesson.id}-editor`}
                          layout
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.25 }}
                          className="overflow-hidden"
                        >
                          <div ref={formRef} className="scroll-mt-4">{lessonForm}</div>
                        </motion.li>,
                      ];
                    })}
                  </AnimatePresence>
                </motion.ol>
              );
              // A course with no modules yet: just the lessons, as before.
              if (!hasModules) return <div key="lessons">{rows}</div>;
              return (
                <div key={group.title ?? "loose"}
                  // Dropped on the module itself (not on a lesson in it): to the end of this module.
                  onDragOver={canDrag && dragId ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (!(dropAt && "module" in dropAt && dropAt.module === group.title)) setDropAt({ module: group.title }); } : undefined}
                  onDrop={canDrag && dragId ? (e) => { e.preventDefault(); dropLesson({ module: group.title }); } : undefined}
                  className={cn("rounded-2xl border p-4", group.title ? "border-zinc-200 bg-zinc-50/60" : "border-dashed border-zinc-300 bg-white",
                    dropAt && "module" in dropAt && dropAt.module === group.title && "ring-2 ring-primary/40", moduleHidden && "opacity-60 hover:opacity-100")}>
                  {editingThis ? (
                    <ModuleForm draft={moduleDraft!} error={moduleError} saving={saving} onChange={setModuleDraft} onSave={saveModuleDraft} onCancel={() => { setModuleDraft(null); setModuleError(null); }} />
                  ) : (
                    <div className="mb-2 flex flex-wrap items-start justify-between gap-2 px-1">
                      <div className="min-w-0">
                        {moduleNumber && <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-primary">Module {moduleNumber}{moduleHidden && <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200 px-1.5 py-0.5 text-[10px] normal-case tracking-normal text-zinc-600"><EyeOff className="h-3 w-3" aria-hidden="true" />Hidden</span>}</p>}
                        <p className="font-semibold text-zinc-900">{group.title ?? "Not in a module"}</p>
                        <p className="text-xs text-zinc-500">{group.lessons.length} lesson{group.lessons.length === 1 ? "" : "s"}{minutes ? ` · ${minutes} min` : ""}</p>
                        {group.title && (group.description
                          ? <p className="mt-1 max-w-2xl text-sm leading-relaxed text-zinc-600">{group.description}</p>
                          : onChangeCourse && <button type="button" onClick={() => { setModuleDraft({ original: group.title!, title: group.title!, description: "" }); setModuleError(null); }} className="mt-1 text-xs font-semibold text-primary hover:underline">+ Add a description</button>)}
                        {!group.title && <p className="mt-0.5 text-xs text-zinc-500">Use the Module picker on a lesson to put it in a module.</p>}
                      </div>
                      {group.title && (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button size="sm" variant="ghost" onClick={() => hideModule(group.title!)} aria-label={moduleHidden ? `Show module ${group.title} in this list` : `Hide module ${group.title} from this list`} title={moduleHidden ? "Show in this list" : "Hide from this list (learners still see it)"}>
                            {moduleHidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                          </Button>
                          {onChangeCourse && <>
                          <Button size="sm" variant="ghost" disabled={saving || gi === 0} onClick={() => void change(moveModule(course, group.title!, -1))} aria-label={`Move module ${group.title} up`}><ChevronUp className="h-4 w-4" /></Button>
                          <Button size="sm" variant="ghost" disabled={saving || gi >= moduleTitles.length - 1} onClick={() => void change(moveModule(course, group.title!, 1))} aria-label={`Move module ${group.title} down`}><ChevronDown className="h-4 w-4" /></Button>
                          <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setModuleDraft({ original: group.title!, title: group.title!, description: group.description }); setModuleError(null); }} aria-label={`Edit module ${group.title}`}><Pencil className="h-4 w-4" /></Button>
                          <Button size="sm" variant="ghost" disabled={saving} onClick={() => deleteModule(group.title!, group.lessons.length)} aria-label={`Remove module ${group.title}`}><Trash2 className="h-4 w-4 text-red-600" /></Button>
                          </>}
                        </div>
                      )}
                    </div>
                  )}
                  {group.lessons.length ? rows : <p className="px-1 py-2 text-sm text-zinc-500">No lessons in this module yet.</p>}
                  {group.title && (
                    <button type="button" onClick={() => openNew(group.title)} disabled={saving || adding} className="focus-ring mt-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50">
                      <Plus className="h-4 w-4" />Add lesson to this module
                    </button>
                  )}
                </div>
              );
            });
          })()}
        </div>
      )}

      <AnimatePresence>
        {(adding || (editing !== null && !course.lessons.some((l) => l.id === editing.id))) && (
          <motion.div
            ref={formRef}
            initial={{ opacity: 0, height: 0, y: -8 }}
            animate={{ opacity: 1, height: "auto", y: 0 }}
            exit={{ opacity: 0, height: 0, y: -8 }}
            transition={{ duration: 0.25 }}
            className="overflow-hidden"
          >
            {lessonForm}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/** A module's name and description, for adding or editing one. */
function ModuleForm({ draft, error, saving, onChange, onSave, onCancel }: {
  draft: { original: string | null; title: string; description: string }; error: string | null; saving: boolean;
  onChange: (next: { original: string | null; title: string; description: string }) => void; onSave: () => void; onCancel: () => void;
}) {
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(); }} className="mt-3 space-y-2 rounded-2xl border border-primary/30 bg-primary/[0.03] p-3">
      <p className="text-sm font-semibold text-zinc-900">{draft.original === null ? "New module" : "Edit module"}</p>
      <Field label="Module name">
        <Input value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} maxLength={200} placeholder="e.g. Foundations of agentic AI" autoFocus />
      </Field>
      <Field label="Description (optional)">
        <Textarea value={draft.description} onChange={(e) => onChange({ ...draft, description: e.target.value })} maxLength={2000} rows={3} placeholder="What learners will do and be able to do in this module." />
      </Field>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{draft.original === null ? "Add module" : "Save module"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** A labelled form field. The label text sits on its own line with a gap, clear of the input and its focus ring. */
/** A course's name on its card: its category's icon in the course colour, the title, and what kind of course it is. */
function TutorCourseHeading({ course }: { course: Course }) {
  const meta = getCategoryMeta(course.category);
  const Icon = meta.icon;
  return (
    <div className="flex items-center gap-3 pr-14">
      <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-sm", course.cover)} aria-hidden="true">
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <CardTitle className="truncate" title={course.title}>{course.title}</CardTitle>
        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500">
          <span className="truncate">{course.level}</span>
          {course.published === false && <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">Draft</span>}
        </p>
      </div>
    </div>
  );
}

function Field({ label, children, action }: { label: string; children: ReactNode; /** Shown right after the label text, e.g. an AI button. */ action?: ReactNode }) {
  return (
    <label className="block text-sm font-medium text-zinc-800">
      <span className="mb-1.5 flex min-h-6 items-center gap-2"><span>{label}</span>{action}</span>
      {children}
    </label>
  );
}

/** The small "write this with AI" button beside a field's label. */
function AiFieldButton({ busy, disabled, filled, onClick }: { busy: boolean; disabled: boolean; filled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      // Inside a <label>: stop the click from also focusing the field.
      onClick={(event) => { event.preventDefault(); onClick(); }}
      disabled={disabled}
      title={filled ? "Rewrite with AI" : "Write with AI"}
      aria-label={filled ? "Rewrite with AI" : "Write with AI"}
      className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/5 px-1.5 py-0.5 text-[11px] font-semibold text-primary transition hover:bg-primary/10 disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3 w-3" aria-hidden="true" />}
      {filled ? "Rewrite" : "AI"}
    </button>
  );
}
function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) { return <select {...props} className="focus-ring mt-1 h-10 w-full rounded-xl border border-border bg-white px-3 text-sm">{children}</select>; }
/* ---------- lesson wizard ----------
   A lesson is built in five steps shown side by side with a tracker:
   details → video/content → assignment → takeaways & resources → publish.
   Every step is optional to visit (the tracker jumps anywhere) and a draft
   can be saved from any step; publishing checks the lesson is complete. */
const WIZARD_STEPS = [
  { key: "details", label: "Details" },
  { key: "video", label: "Video or text" },
  { key: "assignment", label: "Assignment" },
  { key: "takeaways", label: "Takeaways & resources" },
  { key: "publish", label: "Publish" },
] as const;
type WizardStep = (typeof WIZARD_STEPS)[number]["key"];

const CODE_LESSON_PLACEHOLDER: Record<"python" | "javascript", string> = {
  python: "# Python Variables\n\nA variable is created the moment you assign it a value.\n\n```python\nx = 5\nprint(x)\n```",
  javascript: "# JavaScript Variables\n\nDeclare a variable with let or const.\n\n```javascript\nlet x = 5;\nconsole.log(x);\n```",
};
const STARTER_CODE_PLACEHOLDER: Record<"python" | "javascript", string> = {
  python: 'print("Hello, World!")',
  javascript: 'console.log("Hello, World!");',
};

function WizardTracker({ current, completed, onJump }: { current: number; completed: boolean[]; onJump: (index: number) => void }) {
  return (
    <nav aria-label="Lesson steps" className="overflow-x-auto pb-1">
      <ol className="flex min-w-max items-center">
        {WIZARD_STEPS.map((step, index) => {
          const active = index === current;
          const done = completed[index] && !active;
          return (
            <li key={step.key} className="flex items-center">
              <button
                type="button"
                onClick={() => onJump(index)}
                aria-current={active ? "step" : undefined}
                className="focus-ring group flex items-center gap-2 rounded-full py-1 pr-2 text-left"
              >
                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold transition-colors",
                    active && "border-primary bg-primary text-white shadow-sm shadow-primary/30",
                    done && "border-primary bg-primary/10 text-primary",
                    !active && !done && "border-zinc-200 bg-white text-zinc-400 group-hover:border-zinc-300"
                  )}
                >
                  {done ? <Check className="h-4 w-4" aria-hidden="true" /> : index + 1}
                </span>
                <span className={cn("text-sm font-medium", active ? "text-zinc-900" : done ? "text-primary" : "text-zinc-500")}>
                  {step.label}
                </span>
              </button>
              {index < WIZARD_STEPS.length - 1 && (
                <span aria-hidden="true" className={cn("mx-2 h-0.5 w-8 rounded-full sm:w-12", completed[index] ? "bg-primary/60" : "bg-zinc-200")} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function LessonWizard({ courseSlug, courseTitle, coursePublished, lesson, modules = [], defaultModule, saving, onCancel, onSave, allowUploads }: {
  courseSlug: string; courseTitle: string; coursePublished: boolean; lesson: Lesson | null;
  /** The course's module names, to pick this lesson's from. */
  modules?: string[];
  /** For a new lesson started from a module's "Add lesson to this module". */
  defaultModule?: string;
  saving: boolean;
  onCancel: () => void;
  /** afterSave runs once the lesson exists (transcript, rubric); false keeps the form open to show what failed. */
  onSave: (lesson: Lesson, afterSave?: () => Promise<boolean>) => Promise<void>;
  allowUploads: boolean;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [visited, setVisited] = useState<boolean[]>(() => WIZARD_STEPS.map((_, i) => i === 0 || Boolean(lesson)));
  // Step 1 — details
  const [title, setTitle] = useState(lesson?.title ?? "");
  const [description, setDescription] = useState(lesson?.description ?? "");
  const [duration, setDuration] = useState(String(lesson?.durationMin ?? 20));
  const [section, setSection] = useState(lesson?.section ?? defaultModule ?? "");
  // Typing a new module's name instead of picking one.
  const [newModule, setNewModule] = useState(false);
  // Step 2 — video, reading or code-tutorial content
  // Step 2 decides the lesson format: a YouTube video (pasted, or made by
  // recorded in the Record tab), a text lesson, or a live Python "Try it
  // Yourself" tutorial. Neither is mandatory until publishing.
  // AI video (HeyGen, charged per render) is for super admins for now; tutors see it as coming soon.
  const aiVideoAllowed = useSession().data?.user?.superAdmin === true;
  const [videoMode, setVideoMode] = useState<"youtube" | "edit" | "ai" | "text" | "code">(
    lesson?.format === "reading" ? "text" : lesson?.format === "code-tutorial" ? "code" : "youtube"
  );
  const [editJobId, setEditJobId] = useState<number | null>(null);
  const format: "video" | "reading" | "code-tutorial" = videoMode === "text" ? "reading" : videoMode === "code" ? "code-tutorial" : "video";
  const [youtubeId, setYoutubeId] = useState(lesson?.youtubeId === "REPLACE_ME" ? "" : lesson?.youtubeId ?? "");
  const [body, setBody] = useState(lesson?.body ?? "");
  const [bodyFileUrl, setBodyFileUrl] = useState(lesson?.bodyFileUrl);
  // Optional: the tutor's own picture for the lesson. Without one, a YouTube video's thumbnail is used.
  const [thumbnailUrl, setThumbnailUrl] = useState(lesson?.thumbnailUrl);
  const [starterCode, setStarterCode] = useState(lesson?.starterCode ?? "");
  const [codeLanguage, setCodeLanguage] = useState<"python" | "javascript">(lesson?.language ?? "python");
  // The video's transcript: what the learner's assistant answers from. Saved separately, after the lesson itself.
  const [transcript, setTranscript] = useState("");
  const [savedTranscript, setSavedTranscript] = useState("");
  const [transcriptSource, setTranscriptSource] = useState<"manual" | "youtube">("manual");
  const [transcriptBusy, setTranscriptBusy] = useState(false);
  const [transcriptNote, setTranscriptNote] = useState<{ ok: boolean; text: string } | null>(null);
  const lessonId = lesson?.id;
  useEffect(() => {
    if (!lessonId) return;
    let cancelled = false;
    fetch(`/api/tutor/lessons/transcript/?lessonId=${encodeURIComponent(lessonId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { transcript?: string; source?: string } | null) => {
        if (cancelled || !data?.transcript) return;
        setTranscript(data.transcript);
        setSavedTranscript(data.transcript);
        if (data.source === "youtube") setTranscriptSource("youtube");
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [lessonId]);
  // Step 3 — assignment
  const [assignment, setAssignment] = useState(lesson?.assignment ?? "");
  const [requiresSubmission, setRequiresSubmission] = useState(lesson?.requiresSubmission ?? false);
  const [assignmentMarks, setAssignmentMarks] = useState(lesson?.assignmentMarks ? String(lesson.assignmentMarks) : "");
  const [assignmentDueDate, setAssignmentDueDate] = useState(lesson?.assignmentDueDate ?? "");
  // How submissions are graded: a rubric (criteria with points; their total is the lesson's points) or one score.
  // The rubric is stored separately from the lesson, so it is saved right after the lesson itself.
  const [gradeWith, setGradeWith] = useState<"rubric" | "score">("score");
  const [criteria, setCriteria] = useState<RubricCriterionDraft[]>([]);
  const [savedCriteria, setSavedCriteria] = useState<string>("[]");
  const [rubricState, setRubricState] = useState<"idle" | "loading" | "ready" | "error">(lesson ? "loading" : "ready");
  // A graded quiz as the lesson's assessment. Stored by lesson id (answers stay on the server), so saved after the lesson.
  const [quizOn, setQuizOn] = useState(false);
  const [quiz, setQuiz] = useState<Quiz>(emptyQuiz);
  const [quizState, setQuizState] = useState<"loading" | "ready" | "error">(lesson ? "loading" : "ready");
  const [savedQuiz, setSavedQuiz] = useState<string | null>(null);
  useEffect(() => {
    if (!lesson?.id || !allowUploads) { setQuizState("ready"); return; }
    let cancelled = false;
    fetch(`/api/tutor/lesson-quiz/?lessonId=${encodeURIComponent(lesson.id)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as { quiz?: Quiz | null };
        if (!response.ok) throw new Error();
        if (cancelled) return;
        if (data.quiz) { setQuiz(data.quiz); setQuizOn(true); setSavedQuiz(JSON.stringify(data.quiz)); }
        setQuizState("ready");
      })
      .catch(() => { if (!cancelled) setQuizState("error"); });
    return () => { cancelled = true; };
  }, [lesson?.id, allowUploads]);
  const rubricTotal = criteria.reduce((sum, c) => sum + (Number(c.maxPoints) || 0), 0);
  const criteriaSignature = (list: RubricCriterionDraft[]) => JSON.stringify(list.map((c) => [c.id ?? null, c.title.trim(), c.description.trim(), Number(c.maxPoints)]));
  useEffect(() => {
    if (!lesson?.id || !allowUploads) { setRubricState("ready"); return; }
    let cancelled = false;
    // Never a cached copy: an old rubric shown here would be saved back over the current one.
    fetch(`/api/tutor/assignment-submissions/rubric/?lessonId=${encodeURIComponent(lesson.id)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as { criteria?: { id: number; title: string; description: string | null; maxPoints: number }[] };
        if (!response.ok) throw new Error();
        if (cancelled) return;
        const loaded = (data.criteria ?? []).map((c) => ({ id: c.id, title: c.title, description: c.description ?? "", maxPoints: String(c.maxPoints) }));
        setCriteria(loaded);
        setSavedCriteria(criteriaSignature(loaded));
        if (loaded.length) setGradeWith("rubric");
        setRubricState("ready");
      })
      .catch(() => { if (!cancelled) setRubricState("error"); });
    return () => { cancelled = true; };
    // criteriaSignature is a pure helper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson?.id, allowUploads]);
  async function pickGradeWith(next: "rubric" | "score") {
    if (next === gradeWith) return;
    if (next === "score" && criteria.some((c) => c.id) && !(await askConfirm("Grade with one score instead? This lesson's rubric is removed when you save. Grades already given keep their totals.", { confirmLabel: "Use one score" }))) return;
    if (next === "rubric" && criteria.length === 0) setCriteria([{ title: "", description: "", maxPoints: "10" }]);
    setGradeWith(next);
    setFormError(null);
  }
  const updateCriterion = (index: number, patch: Partial<RubricCriterionDraft>) => setCriteria((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  const rubricProblem = (): string | null => {
    if (!requiresSubmission || gradeWith !== "rubric") return null;
    if (criteria.length === 0) return "Add at least one rubric criterion, or grade with one score (step 3).";
    if (criteria.some((c) => !c.title.trim())) return "Give every rubric criterion a name (step 3).";
    if (criteria.some((c) => !Number.isInteger(Number(c.maxPoints)) || Number(c.maxPoints) < 1 || Number(c.maxPoints) > 1000)) return "Each rubric criterion needs whole points from 1 to 1000 (step 3).";
    if (rubricTotal > 10000) return "A rubric can add up to 10,000 points at most (step 3).";
    return null;
  };
  // AI-curated assignment: the tutor's guardrails, and which learner data the AI may use.
  const [aiAssignment, setAiAssignment] = useState(Boolean(lesson?.assignmentAi));
  // Branded assignment: a sponsor's name, logo, banner, colour and links, and an optional NDA.
  const [brandOn, setBrandOn] = useState(Boolean(lesson?.assignmentBrand));
  const [brand, setBrand] = useState<AssignmentBrand>(lesson?.assignmentBrand ?? { name: "", links: [] });
  const brandIssue = brandOn ? brandProblem(brand) : null;
  const [guardrails, setGuardrails] = useState(lesson?.assignmentAi?.guardrails ?? "");
  const [aiData, setAiData] = useState<AssignmentDataKey[]>(lesson?.assignmentAi?.use ?? ASSIGNMENT_DATA.map((d) => d.key));
  const [regenLimit, setRegenLimit] = useState<0 | 1 | 2 | 3>(lesson?.assignmentAi?.regenLimit ?? 1);
  const [aiPreview, setAiPreview] = useState<{ status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "ready"; assignment: string; learner: string; sample: number }>({ status: "idle" });
  const guardrailsOk = !aiAssignment || guardrails.trim().length >= GUARDRAILS_MIN_CHARS;
  // Step 4 — takeaways & resources
  const [takeaways, setTakeaways] = useState(lesson?.keyTakeaways.join("\n") ?? "");
  const [resources, setResources] = useState<Resource[]>(lesson?.resources ?? []);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // AI help: writes fields of this lesson from what is filled in so far, plus an optional note.
  // The note starts as a rough brief from step 1 (title, section, description, whether typed or
  // written by AI) and follows those fields on every step until the tutor writes their own.
  const [aiHint, setAiHint] = useState(() => lessonBrief(lesson?.title ?? "", lesson?.section ?? "", lesson?.description ?? ""));
  const [aiHintOwn, setAiHintOwn] = useState(false);
  useEffect(() => {
    if (!aiHintOwn) setAiHint(lessonBrief(title, section, description));
  }, [aiHintOwn, title, section, description]);
  const [aiBusy, setAiBusy] = useState<LessonAiField[] | null>(null);
  // Whether the write in progress was started by the step's own button (as opposed to a field's).
  const [aiBusyStep, setAiBusyStep] = useState(false);
  const [aiNote, setAiNote] = useState<{ ok: boolean; text: string } | null>(null);
  // What the fields held before the last AI write, so it can be undone.
  const [aiUndo, setAiUndo] = useState<(() => void) | null>(null);
  // Which sources the last AI write drew from (e.g. ["video transcript", "tutor note"]).
  const [aiSources, setAiSources] = useState<AiSource[]>([]);

  const step: WizardStep = WIZARD_STEPS[stepIndex].key;
  const detectedVideoId = format === "video" && youtubeId.trim() ? extractYouTubeId(youtubeId) : null;
  const wasPublished = lesson !== null && lesson.published !== false;
  // Step 5 — go live now, or at a chosen time (kept in the tutor's local time).
  const [scheduleOn, setScheduleOn] = useState(() => lesson !== null && isLessonScheduled(lesson));
  const [scheduleAt, setScheduleAt] = useState(() => (lesson && isLessonScheduled(lesson) ? toLocalInput(new Date(lesson.publishAt!)) : ""));
  const takeawayList = takeaways.split("\n").map((item) => item.trim()).filter(Boolean);

  // What each step needs; used for the tracker ticks and the publish checklist.
  const detailsOk = Boolean(title.trim() && description.trim());
  const contentOk = format === "video" ? Boolean(detectedVideoId) : format === "code-tutorial" ? Boolean(body.trim() || starterCode.trim()) : Boolean(body.trim() || bodyFileUrl);
  const pointsSet = gradeWith === "rubric" ? rubricTotal > 0 : Boolean(assignmentMarks);
  const quizCheck = quizOn ? checkQuiz(quiz) : null;
  const assignmentOk = quizOn ? Boolean(quizCheck?.ok) : guardrailsOk && !brandIssue && (!requiresSubmission || Boolean((assignment.trim() || aiAssignment) && pointsSet && assignmentDueDate));
  const completed = [
    detailsOk,
    visited[1] && contentOk,
    visited[2] && assignmentOk,
    visited[3],
    false,
  ];

  function goTo(index: number) {
    if (index === stepIndex) return;
    if (stepIndex === 0 && index > 0 && !detailsOk) { setFormError("Add a title and description first."); return; }
    setFormError(null);
    // The AI note and its Undo belong to the step they were shown on.
    setAiNote(null); setAiUndo(null);
    setDirection(index > stepIndex ? 1 : -1);
    setStepIndex(index);
    setVisited((v) => v.map((seen, i) => seen || i === index));
  }

  function buildLesson(published: boolean): Lesson {
    const finalResources = resources.map((resource) => {
      const label = resource.label.trim();
      if (!label) throw new Error("Each resource needs a label (step 4).");
      if (resource.type === "file") return { ...resource, label };
      const url = resource.url.trim();
      if (!url || (url !== "#" && !/^https:\/\//i.test(url))) throw new Error("Each link resource needs an https:// URL (step 4).");
      return { ...resource, label, url };
    });
    if (!detailsOk) throw new Error("Add a title and description (step 1).");
    if (format === "video" && youtubeId.trim() && !detectedVideoId) throw new Error("Paste a valid YouTube URL or video ID (step 2).");
    if (requiresSubmission && !assignmentDueDate) throw new Error("Set a due date for the submission (step 3).");
    const rubricIssue = rubricProblem();
    if (rubricIssue) throw new Error(rubricIssue);
    if (requiresSubmission && gradeWith === "score" && !assignmentMarks) throw new Error("Set the total points for the submission (step 3).");
    if (!guardrailsOk) throw new Error("Write the guardrails for the AI-curated assignment, or switch it off (step 3).");
    if (brandIssue) throw new Error(brandIssue);
    if (published && !contentOk) {
      throw new Error("Add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing — or save it as a draft.");
    }
    let publishAt: string | undefined;
    if (published && scheduleOn) {
      const when = scheduleAt ? new Date(scheduleAt) : null;
      if (!when || Number.isNaN(when.getTime())) throw new Error("Pick the date and time this lesson should go live.");
      if (when.getTime() <= Date.now()) throw new Error("The go-live time has to be in the future — or choose Right away.");
      publishAt = when.toISOString();
    }
    return {
      id: lesson?.id ?? `${courseSlug}-${Date.now()}`,
      title: title.trim(), description: description.trim(), format,
      youtubeId: format === "reading" || format === "code-tutorial" ? "" : detectedVideoId ?? PLACEHOLDER_VIDEO,
      durationMin: Math.min(1440, Math.max(1, Math.round(Number(duration) || 20))),
      section: section.trim() || undefined, assignment: assignment.trim() || undefined, requiresSubmission,
      assignmentMarks: !requiresSubmission ? undefined : gradeWith === "rubric" ? rubricTotal : assignmentMarks ? Number(assignmentMarks) : undefined,
      assignmentDueDate: requiresSubmission && assignmentDueDate ? assignmentDueDate : undefined,
      assignmentAi: aiAssignment ? { guardrails: guardrails.trim(), use: ASSIGNMENT_DATA.map((d) => d.key).filter((key) => aiData.includes(key)), regenLimit } : undefined,
      assignmentBrand: brandOn && !quizOn ? cleanBrand(brand) : undefined,
      keyTakeaways: takeawayList,
      resources: finalResources,
      body: body.trim() ? body.trim() : undefined,
      bodyFileUrl: format === "reading" && !body.trim() ? bodyFileUrl : undefined,
      thumbnailUrl: thumbnailUrl || undefined,
      starterCode: format === "code-tutorial" && starterCode.trim() ? starterCode.trim() : undefined,
      language: format === "code-tutorial" ? codeLanguage : undefined,
      published,
      publishAt,
    };
  }

  async function fetchTranscript() {
    setTranscriptBusy(true);
    setTranscriptNote(null);
    try {
      const res = await fetch("/api/tutor/lessons/transcript/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: detectedVideoId }) });
      const data = (await res.json().catch(() => ({}))) as { transcript?: string; error?: string };
      if (!res.ok || !data.transcript) { setTranscriptNote({ ok: false, text: data.error ?? "Couldn't get the captions from YouTube. Paste the transcript instead." }); return; }
      setTranscript(data.transcript);
      setTranscriptSource("youtube");
      setTranscriptNote({ ok: true, text: "Captions fetched. They are saved when you save the lesson." });
    } catch {
      setTranscriptNote({ ok: false, text: "Couldn't reach the server. Try again, or paste the transcript." });
    } finally {
      setTranscriptBusy(false);
    }
  }

  async function previewAiAssignment(sample: number) {
    setAiPreview({ status: "loading" });
    try {
      const res = await fetch("/api/tutor/assignment-preview/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(), description: description.trim(), keyTakeaways: takeawayList, assignment: assignment.trim(), sample,
          assignmentAi: { guardrails: guardrails.trim(), use: ASSIGNMENT_DATA.map((d) => d.key).filter((key) => aiData.includes(key)) },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { assignment?: string; sampleLearner?: string; error?: string };
      if (!res.ok || !data.assignment) { setAiPreview({ status: "error", message: data.error ?? "Couldn't write a sample right now." }); return; }
      setAiPreview({ status: "ready", assignment: data.assignment, learner: data.sampleLearner ?? "a sample learner", sample });
    } catch {
      setAiPreview({ status: "error", message: "Couldn't reach the server. Try again." });
    }
  }

  // ── AI help ───────────────────────────────────────────────────────────────
  const AI_FIELD_LABELS: Record<LessonAiField, string> = {
    title: "title", description: "description", durationMin: "duration", section: "module",
    body: "lesson text", assignment: "assignment", guardrails: "guardrails", rubric: "rubric", points: "points", dueDate: "due date", quiz: "quiz", takeaways: "key takeaways",
  };
  const aiCurrent = () => ({
    title, description, durationMin: Number(duration) || 0, section, body, assignment, guardrails, takeaways: takeawayList,
  });
  function applyAiValues(values: LessonAiValues) {
    if (values.title !== undefined) setTitle(values.title);
    if (values.description !== undefined) setDescription(values.description);
    if (values.durationMin !== undefined) setDuration(values.durationMin ? String(values.durationMin) : "");
    if (values.section !== undefined) setSection(values.section);
    if (values.body !== undefined) { setBody(values.body); if (values.body) setBodyFileUrl(undefined); }
    if (values.assignment !== undefined) setAssignment(values.assignment);
    if (values.guardrails !== undefined) setGuardrails(values.guardrails);
    if (values.points !== undefined) setAssignmentMarks(String(values.points));
    if (values.dueDate !== undefined) setAssignmentDueDate(values.dueDate);
    // Saved criteria keep their ids, so grades already given stay attached to them.
    if (values.rubric !== undefined) setCriteria(values.rubric.map((c, i) => ({ id: criteria[i]?.id, title: c.title, description: c.description, maxPoints: String(c.maxPoints) })));
    // A due date the tutor already set stays.
    if (values.quiz !== undefined) setQuiz({ ...values.quiz, settings: { ...values.quiz.settings, dueDate: quiz.settings.dueDate ?? values.quiz.settings.dueDate } });
    if (values.takeaways !== undefined) setTakeaways(values.takeaways.join("\n"));
  }
  const aiFilled = (field: LessonAiField): boolean => {
    switch (field) {
      case "takeaways": return takeawayList.length > 0;
      case "durationMin": return Boolean(duration.trim());
      case "rubric": return criteria.some((c) => c.title.trim());
      case "points": return Boolean(assignmentMarks);
      case "dueDate": return Boolean(assignmentDueDate);
      case "quiz": return quiz.questions.length > 0;
      default: return Boolean(aiCurrent()[field].trim());
    }
  };
  /** Which of these fields are still empty. */
  const aiEmpty = (fields: LessonAiField[]) => fields.filter((field) => !aiFilled(field));
  async function writeWithAi(fields: LessonAiField[], fromStep = false) {
    if (!fields.length || aiBusy) return;
    if (!title.trim() && !aiHint.trim() && !description.trim() && !body.trim()) {
      setAiNote({ ok: false, text: "Tell the AI what this lesson is about first: type a title, or a few words in the box above." });
      return;
    }
    setAiBusy(fields);
    setAiBusyStep(fromStep);
    setAiNote(null);
    const analyticsData = { field: fields.length === 1 ? fields[0] : "multiple", field_count: fields.length };
    trackEvent("lesson_ai_requested", analyticsData);
    try {
      const res = await fetch("/api/tutor/lesson-ai/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fields,
          context: {
            courseTitle, hint: aiHint, title, description, section, durationMin: Number(duration) || null, format,
            body, assignment, guardrails, takeaways: takeawayList, requiresSubmission, personalised: aiAssignment,
            transcript: format === "video" ? transcript.slice(0, 8000) : "",
            rubric: criteria.filter((c) => c.title.trim()).map((c) => `${c.title.trim()} (${c.maxPoints} points)`).join("; "),
            quiz: quiz.questions.map((q) => q.text).join(" | ").slice(0, 3000),
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { values?: LessonAiValues; sources?: AiSource[]; error?: string };
      if (!res.ok || !data.values) {
        trackEvent("lesson_ai_failed", analyticsData);
        setAiNote({ ok: false, text: data.error ?? "Couldn't write that right now. Try again." }); return;
      }
      const written = fields.filter((field) => data.values![field] !== undefined);
      const before = aiCurrent();
      const earlier = { criteria, quiz, assignmentMarks, assignmentDueDate };
      setAiUndo(() => () => {
        applyAiValues(Object.fromEntries(written.filter((field) => field in before).map((field) => [field, before[field as keyof typeof before]])) as LessonAiValues);
        if (written.includes("rubric")) setCriteria(earlier.criteria);
        if (written.includes("quiz")) setQuiz(earlier.quiz);
        if (written.includes("points")) setAssignmentMarks(earlier.assignmentMarks);
        if (written.includes("dueDate")) setAssignmentDueDate(earlier.assignmentDueDate);
      });
      applyAiValues(data.values);
      setAiSources(Array.isArray(data.sources) ? data.sources : []);
      trackEvent("lesson_ai_completed", { ...analyticsData, written_count: written.length });
      setFormError(null);
      setAiNote({ ok: true, text: `AI wrote the ${written.map((field) => AI_FIELD_LABELS[field]).join(", ")}. Read it through and edit anything that isn't right.` });
    } catch {
      trackEvent("lesson_ai_failed", analyticsData);
      setAiNote({ ok: false, text: "Couldn't reach the server. Try again." });
    } finally {
      setAiBusy(null);
      setAiBusyStep(false);
    }
  }
  const aiButton = (field: LessonAiField, filled: boolean) => (
    <AiFieldButton busy={!aiBusyStep && aiBusy?.length === 1 && aiBusy[0] === field} disabled={aiBusy !== null} filled={filled} onClick={() => void writeWithAi([field])} />
  );
  // The fields AI can write on each step. A text lesson's body is only offered in "Text lesson" mode.
  const AI_STEP_FIELDS: Record<WizardStep, LessonAiField[]> = {
    details: ["title", "description", "durationMin", "section"],
    video: videoMode === "text" || videoMode === "code" ? ["body"] : [],
    // Whatever is on screen for the way this lesson is assessed. A due date already set is the tutor's to keep.
    assignment: quizOn ? (allowUploads && quizState === "ready" ? ["quiz"] : []) : [
      ...(aiAssignment ? ["guardrails" as const] : []),
      "assignment",
      ...(requiresSubmission && !assignmentDueDate ? ["dueDate" as const] : []),
      ...(!requiresSubmission ? [] : gradeWith === "score" ? ["points" as const] : allowUploads && rubricState === "ready" ? ["rubric" as const] : []),
    ],
    takeaways: ["takeaways"],
    publish: [],
  };
  const aiStepFields = AI_STEP_FIELDS[step];
  const aiStepEmpty = aiEmpty(aiStepFields);

  function save(published: boolean) {
    try {
      if (quizOn && !allowUploads) throw new Error("Save the course first, then add the quiz.");
      if (quizOn && quizCheck && !quizCheck.ok) throw new Error(`Quiz: ${quizCheck.error}`);
      if (quizOn && quizState !== "ready") throw new Error("The quiz is still loading. Try again in a moment.");
      const built = buildLesson(published);
      setFormError(null);
      const quizJson = quizOn && quizCheck?.ok ? JSON.stringify(quizCheck.quiz) : null;
      const quizChanged = quizState === "ready" && quizJson !== savedQuiz;
      // The transcript is stored by lesson id, so it goes up once the lesson exists.
      const nextTranscript = built.format === "video" ? transcript.trim() : "";
      const transcriptChanged = nextTranscript !== savedTranscript.trim();
      // The rubric too: saved when grading by rubric, or cleared when switching a saved rubric to one score.
      const wantCriteria = requiresSubmission && gradeWith === "rubric" ? criteria : [];
      const rubricChanged = allowUploads && rubricState === "ready" && requiresSubmission && criteriaSignature(wantCriteria) !== savedCriteria;
      const afterSave = async (): Promise<boolean> => {
        if (transcriptChanged) {
          await fetch("/api/tutor/lessons/transcript/", {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lessonId: built.id, transcript: nextTranscript, source: transcriptSource }),
          }).catch(() => undefined);
        }
        if (quizChanged) {
          try {
            const response = quizJson
              ? await fetch("/api/tutor/lesson-quiz/", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lessonId: built.id, quiz: JSON.parse(quizJson) }) })
              : await fetch(`/api/tutor/lesson-quiz/?lessonId=${encodeURIComponent(built.id)}`, { method: "DELETE" });
            const data = (await response.json().catch(() => ({}))) as { quiz?: Quiz; error?: string };
            if (!response.ok) throw new Error(data.error ?? "Couldn't save the quiz.");
            setSavedQuiz(data.quiz ? JSON.stringify(data.quiz) : null);
          } catch (error) {
            setFormError(`The lesson is saved, but the quiz isn't: ${error instanceof Error ? error.message : "please try again"}. Save again to retry.`);
            return false;
          }
        }
        if (!rubricChanged) return true;
        try {
          const response = await fetch("/api/tutor/assignment-submissions/rubric/", {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              lessonId: built.id,
              criteria: wantCriteria.map((c) => ({ id: c.id, title: c.title.trim(), description: c.description.trim() || undefined, maxPoints: Number(c.maxPoints) })),
            }),
          });
          const data = (await response.json().catch(() => ({}))) as { criteria?: { id: number; title: string; description: string | null; maxPoints: number }[]; error?: string };
          if (!response.ok) throw new Error(data.error ?? "Couldn't save the rubric.");
          const saved = (data.criteria ?? []).map((c) => ({ id: c.id, title: c.title, description: c.description ?? "", maxPoints: String(c.maxPoints) }));
          setCriteria(saved);
          setSavedCriteria(criteriaSignature(saved));
          return true;
        } catch (error) {
          setFormError(`The lesson is saved, but the rubric isn't: ${error instanceof Error ? error.message : "please try again"}. Save again to retry.`);
          return false;
        }
      };
      void onSave(built, afterSave).catch(() => {});
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Check the lesson details.");
    }
  }

  const busy = saving || uploading;
  const checklist: { label: string; ok: boolean; optional?: boolean; step: number }[] = [
    { label: "Title and description", ok: detailsOk, step: 0 },
    { label: contentOk ? (format === "video" ? "YouTube video" : "Text lesson") : "Video or text content", ok: contentOk, step: 1 },
    quizOn
      ? { label: `Quiz (${quiz.questions.length} question${quiz.questions.length === 1 ? "" : "s"})`, ok: assignmentOk, step: 2 }
      : { label: requiresSubmission ? "Graded assignment (points + due date)" : "Assignment", ok: requiresSubmission ? assignmentOk : Boolean(assignment.trim()), optional: !requiresSubmission, step: 2 },
    { label: `Key takeaways (${takeawayList.length})`, ok: takeawayList.length > 0, optional: true, step: 3 },
    { label: `Resources (${resources.length})`, ok: resources.length > 0, optional: true, step: 3 },
  ];

  return (
    <div className="mt-3 space-y-4 rounded-2xl border border-border bg-zinc-50/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-zinc-900">
          {lesson ? `Edit “${lesson.title}”` : "New lesson"}
          {lesson && <span className={cn("ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold", wasPublished ? "bg-emerald-50 text-emerald-700" : "bg-amber-100 text-amber-700")}>{wasPublished ? "Published" : "Draft"}</span>}
        </p>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}><X className="h-4 w-4" />Close</Button>
      </div>

      <WizardTracker current={stepIndex} completed={completed} onJump={goTo} />

      <div className="relative overflow-hidden">
          {/* Keyed so each step mounts fresh and slides in from the side it is
              coming from. (An AnimatePresence "wait" exit here could stall and
              leave the previous step on screen.) */}
          <motion.section
            key={step}
            initial={{ opacity: 0, x: direction * 48 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            aria-labelledby={`wizard-step-${step}`}
            className="rounded-xl border border-border bg-white p-4"
          >
            <h3 id={`wizard-step-${step}`} className="mb-3 text-base font-semibold text-zinc-900">
              Step {stepIndex + 1} of {WIZARD_STEPS.length}: {WIZARD_STEPS[stepIndex].label}
            </h3>

            {aiStepFields.length > 0 && (
              <div className="mb-3 rounded-xl border border-primary/20 bg-primary/[0.04] p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    value={aiHint}
                    // Clearing the box hands it back to the automatic brief.
                    onChange={(e) => { setAiHint(e.target.value); setAiHintOwn(e.target.value.trim() !== ""); setAiNote(null); }}
                    maxLength={600}
                    aria-label="Note for the AI: what this lesson is about"
                    placeholder={title.trim() ? "Optional note for the AI, e.g. focus on real examples from retail" : "What is this lesson about? e.g. how AI agents differ from automation"}
                    className="h-9 flex-1 bg-white"
                  />
                  <Button type="button" size="sm" disabled={aiBusy !== null} onClick={() => void writeWithAi(aiStepEmpty.length ? aiStepEmpty : aiStepFields, true)} className="shrink-0">
                    {aiBusyStep ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {aiBusyStep ? "Writing…" : aiStepEmpty.length === 0 ? "Rewrite this step with AI" : aiStepEmpty.length < aiStepFields.length ? "Fill the empty fields with AI" : "Fill this step with AI"}
                  </Button>
                </div>
                <p className="mt-1.5 text-xs text-zinc-500">
                  {aiHintOwn
                    ? <>The AI writes from this note and whatever else you&apos;ve filled in. <button type="button" onClick={() => { setAiHintOwn(false); setAiNote(null); }} className="font-semibold text-primary hover:underline">Use the lesson details instead</button>.</>
                    : aiHint ? "This note is drafted from the lesson's title and description and carries over to every step. Edit it to steer the AI." : "The AI writes from your title, this note and whatever else you've filled in."}
                  {" "}Use the small AI button beside a field to write just that one. Nothing is saved until you save the lesson.
                </p>
                {aiNote && (
                  <p role="status" className={cn("mt-1.5 text-xs", aiNote.ok ? "text-emerald-800" : "text-red-700")}>
                    {aiNote.text}
                    {aiNote.ok && aiUndo && (
                      <button type="button" onClick={() => { aiUndo(); setAiUndo(null); setAiNote(null); setAiSources([]); }} className="ml-2 font-semibold text-primary hover:underline">Undo</button>
                    )}
                  </p>
                )}
                {aiNote?.ok && aiSources.length > 0 && (
                  <AiSources sources={aiSources} className="mt-1" defaultOpen />
                )}
              </div>
            )}
            {step === "video" && (videoMode === "youtube" || videoMode === "edit") && (
              <p className="mb-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
                Want AI to do it? <strong>AI video</strong> makes a presenter video from a script, and <strong>Text lesson</strong> drafts a written lesson.
              </p>
            )}

            {step === "details" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2"><Field label="Lesson title" action={aiButton("title", Boolean(title.trim()))}><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus /></Field></div>
                <div className="sm:col-span-2"><Field label="Description" action={aiButton("description", Boolean(description.trim()))}><Textarea value={description} onChange={(e) => setDescription(e.target.value)} required maxLength={2000} placeholder="What will learners get out of this lesson?" /></Field></div>
                <Field label="Duration (minutes)" action={aiButton("durationMin", Boolean(duration.trim()))}><Input type="number" min="1" max="1440" step="1" value={duration} onChange={(e) => setDuration(e.target.value)} required /></Field>
                <Field label="Module" action={aiButton("section", Boolean(section.trim()))}>
                  {newModule || (section.trim() && !modules.some((m) => m.toLowerCase() === section.trim().toLowerCase())) ? (
                    <span className="flex gap-2">
                      <Input value={section} onChange={(e) => setSection(e.target.value)} maxLength={200} placeholder="New module name" autoFocus={newModule} />
                      {modules.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={(e) => { e.preventDefault(); setNewModule(false); setSection(""); }}>Pick one</Button>}
                    </span>
                  ) : (
                    <Select value={section} onChange={(e) => { if (e.target.value === "__new") { setNewModule(true); setSection(""); } else setSection(e.target.value); }}>
                      <option value="">No module</option>
                      {modules.map((m) => <option key={m} value={m}>{m}</option>)}
                      <option value="__new">+ New module…</option>
                    </Select>
                  )}
                </Field>
                <div className="sm:col-span-2">
                  <LessonThumbnailField value={thumbnailUrl} onChange={setThumbnailUrl} videoId={format === "video" ? detectedVideoId : null} allowUploads={allowUploads} uploading={uploading} setUploading={setUploading} />
                </div>
              </div>
            )}

            {step === "video" && (
              <div className="space-y-3">
                <p className="text-sm text-zinc-600">Paste a YouTube link, record your video here, generate one with AI, write a text lesson, or write a live Python tutorial. You only need one.</p>
                <div className="flex w-fit flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 text-xs font-medium" role="tablist" aria-label="Lesson content type">
                  <button type="button" role="tab" aria-selected={videoMode === "youtube"} onClick={() => setVideoMode("youtube")} className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5", videoMode === "youtube" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}><Youtube className="h-3.5 w-3.5" />YouTube link</button>
                  <button type="button" role="tab" aria-selected={videoMode === "edit"} onClick={() => setVideoMode("edit")} className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5", videoMode === "edit" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}><Video className="h-3.5 w-3.5" />Record</button>
                  {aiVideoAllowed ? (
                    <button type="button" role="tab" aria-selected={videoMode === "ai"} onClick={() => setVideoMode("ai")} className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5", videoMode === "ai" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}><Sparkles className="h-3.5 w-3.5" />AI video</button>
                  ) : (
                    <button type="button" role="tab" aria-selected={false} aria-disabled="true" disabled title="AI video lessons are coming soon" className="flex cursor-not-allowed items-center gap-1.5 rounded-lg px-3 py-1.5 text-zinc-400">
                      <Sparkles className="h-3.5 w-3.5" />AI video<span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">Coming soon</span>
                    </button>
                  )}
                  <button type="button" role="tab" aria-selected={videoMode === "text"} onClick={() => setVideoMode("text")} className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5", videoMode === "text" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}><BookOpen className="h-3.5 w-3.5" />Text lesson</button>
                  <button type="button" role="tab" aria-selected={videoMode === "code"} onClick={() => setVideoMode("code")} className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5", videoMode === "code" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}><Terminal className="h-3.5 w-3.5" />Code tutorial</button>
                </div>
                {videoMode === "youtube" && (
                  <Field label="YouTube URL or video ID (optional)">
                    <Input value={youtubeId} onChange={(e) => { setYoutubeId(e.target.value); setFormError(null); }} placeholder="Paste a YouTube URL or video ID" maxLength={2048} aria-invalid={Boolean(youtubeId.trim() && !detectedVideoId)} />
                    {youtubeId.trim() && !detectedVideoId && <span className="mt-1 block text-xs text-red-700">Enter a valid YouTube URL or 11-character video ID.</span>}
                    {detectedVideoId && <span className="mt-2 flex items-center gap-2 text-xs text-emerald-800"><img src={youTubeThumb(detectedVideoId)} alt="" className="h-9 w-16 rounded object-cover" />Video detected and ready to embed.</span>}
                    {!youtubeId.trim() && <span className="mt-1 block text-xs font-normal text-zinc-500">No video yet? <strong>Record</strong> one right here. No video at all? Use <strong>Text lesson</strong>, or save a draft and add it later.</span>}
                  </Field>
                )}
                {videoMode === "youtube" && (
                  <Field label="Video transcript (optional, recommended)">
                    <span className="mb-2 block text-xs font-normal text-zinc-500">
                      The learner&apos;s AI assistant answers from this. Without it, the assistant only knows the description and key takeaways, not what is said in the video.
                      Paste the text from YouTube&apos;s <strong>Show transcript</strong>, or a .vtt / .srt file; timestamps are kept.
                    </span>
                    <Textarea value={transcript} onChange={(e) => { setTranscript(e.target.value); setTranscriptSource("manual"); setTranscriptNote(null); }} maxLength={480000} rows={7} placeholder={"0:00\nWelcome back. Today we look at…\n0:32\nAutomation follows rules that…"} className="font-mono text-xs" />
                    <span className="mt-2 flex flex-wrap items-center gap-3">
                      <Button type="button" size="sm" variant="outline" disabled={!detectedVideoId || transcriptBusy} onClick={() => void fetchTranscript()}>
                        {transcriptBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Youtube className="h-3.5 w-3.5" />}Fetch from YouTube
                      </Button>
                      <span className="text-xs font-normal text-zinc-500">Works for videos on your own connected channel.{transcript.trim() ? ` ${transcript.trim().length.toLocaleString()} characters.` : ""}</span>
                    </span>
                    {transcriptNote && <span role="status" className={cn("mt-1 block text-xs", transcriptNote.ok ? "text-emerald-800" : "text-red-700")}>{transcriptNote.text}</span>}
                  </Field>
                )}
                {videoMode === "ai" && aiVideoAllowed && (
                  <AiVideoStudio
                    lessonTitle={title}
                    lessonDescription={description}
                    lessonTakeaways={takeawayList}
                    courseTitle={courseTitle}
                    // The script is exactly what is said in the video, so it becomes the lesson's transcript.
                    onScriptReady={(script) => { setTranscript(script); setTranscriptSource("manual"); }}
                    onVideoPosted={(videoId, script) => { setYoutubeId(videoId); setTranscript(script); setTranscriptSource("manual"); setVideoMode("youtube"); }}
                    onUseLinkTab={() => setVideoMode("youtube")}
                  />
                )}
                {videoMode === "edit" && (
                  <RecordStudio
                    lessonTitle={title}
                    lessonDescription={description}
                    lessonSection={section}
                    lessonMinutes={Number(duration) || null}
                    courseTitle={courseTitle}
                    aiNote={aiHint}
                    courseSlug={courseSlug}
                    jobId={editJobId}
                    onJobChange={setEditJobId}
                    onReadyToLink={() => setVideoMode("youtube")}
                    onVideoPosted={(videoId) => { setYoutubeId(videoId); setVideoMode("youtube"); }}
                  />
                )}
                {format === "video" && (
                  <Field label="Reading below the video (optional)">
                    <span className="mb-1.5 block text-xs font-normal text-zinc-500">
                      Notes, links or the full write-up learners read under the video. Use # and ## for headings, - or 1. for lists,
                      **bold**, and [link text](https://…) for links.
                    </span>
                    <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} rows={8} className="text-sm"
                      placeholder={"## In this video\n\n- The three ideas we cover\n- Where to try them\n\nRead more: [the guide](https://example.com)"} />
                    {body.trim() && <span className="mt-1 block text-xs font-normal text-zinc-500">{body.trim().length.toLocaleString()} / 20,000 characters</span>}
                  </Field>
                )}
                {videoMode === "text" && (
                  <LessonContentField action={aiButton("body", Boolean(body.trim()))} body={body} bodyFileUrl={bodyFileUrl} uploading={uploading} setUploading={setUploading} allowUploads={allowUploads} onChange={({ body: nextBody, bodyFileUrl: nextUrl }) => { setBody(nextBody); setBodyFileUrl(nextUrl); }} />
                )}
                {videoMode === "code" && (
                  <div className="space-y-3">
                    <Field label="Editor language">
                      <Select value={codeLanguage} onChange={(e) => setCodeLanguage(e.target.value as "python" | "javascript")}>
                        <option value="python">Python</option>
                        <option value="javascript">JavaScript</option>
                      </Select>
                    </Field>
                    <Field label="Lesson text" action={aiButton("body", Boolean(body.trim()))}>
                      <span className="mb-1.5 block text-xs font-normal text-zinc-500">
                        The explanation above the live editor. Use # and ## for headings, blank lines between paragraphs, - for bullets, and {"```"}{codeLanguage} fenced blocks{"```"} for example code.
                      </span>
                      <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} rows={10} className="font-mono text-xs" placeholder={CODE_LESSON_PLACEHOLDER[codeLanguage]} />
                    </Field>
                    <Field label="Starter code (optional)">
                      <span className="mb-1.5 block text-xs font-normal text-zinc-500">
                        What the live &quot;Try it Yourself&quot; editor is pre-filled with when a learner opens this lesson.
                      </span>
                      <Textarea value={starterCode} onChange={(e) => setStarterCode(e.target.value)} maxLength={20000} rows={6} className="font-mono text-xs" placeholder={STARTER_CODE_PLACEHOLDER[codeLanguage]} />
                    </Field>
                  </div>
                )}
              </div>
            )}

            {step === "assignment" && (() => {
              // The ways a lesson can be assessed, over the same fields as before. Branded is one brief or a
              // brief per learner (kind), with a sponsor's branding around it.
              type Mode = "none" | "one" | "each" | "quiz" | "brand";
              const mode: Mode = quizOn ? "quiz" : brandOn ? "brand" : aiAssignment ? "each" : requiresSubmission ? "one" : "none";
              const kind: "none" | "one" | "each" = mode === "brand" ? (aiAssignment ? "each" : "one") : mode === "quiz" ? "none" : mode;
              const pickMode = (next: Mode) => {
                if (next === mode) return;
                setBrandOn(next === "brand");
                setQuizOn(next === "quiz");
                if (next === "brand") {
                  // Keeps a brief already written; from None or Quiz it starts as one graded brief for all.
                  if (mode === "none" || mode === "quiz") { setAiAssignment(false); setRequiresSubmission(true); }
                } else {
                  setAiAssignment(next === "each");
                  setRequiresSubmission(next === "quiz" || next === "none" ? false : next === "one" || mode !== "each" ? true : requiresSubmission);
                }
                setAiPreview({ status: "idle" });
                setFormError(null);
              };
              const modes: { key: Mode; title: string; text: string }[] = [
                { key: "none", title: "None", text: "Practice only. Nothing to hand in." },
                { key: "one", title: "One brief for all", text: "Everyone gets the same brief you write." },
                { key: "each", title: "A brief per learner", text: "AI writes each learner their own, inside your rules." },
                { key: "quiz", title: "Quiz", text: "Graded questions, marked automatically." },
                { key: "brand", title: "Branded", text: "Sponsored by a company: their logo, colour and links throughout, with an optional NDA." },
              ];
              const section = "space-y-3 rounded-2xl border border-border bg-white p-4";
              return (
                <div className="space-y-4">
                  <p className="flex items-start gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs text-zinc-600">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                    Every learner can also ask the AI for an ungraded practice task, written from their role, goals and level.
                  </p>

                  <div className={section}>
                    <p className="text-base font-semibold text-zinc-900">Graded assignment</p>
                    <div role="radiogroup" aria-label="Graded assignment" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
                      {modes.map((m) => (
                        <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} onClick={() => pickMode(m.key)}
                          className={cn("focus-ring flex items-start gap-2.5 rounded-xl border p-3 text-left transition",
                            mode === m.key ? "border-primary bg-primary/[0.05] ring-1 ring-primary/30" : "border-border hover:border-zinc-300")}>
                          <span aria-hidden="true" className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2", mode === m.key ? "border-primary" : "border-zinc-300")}>
                            {mode === m.key && <span className="h-2 w-2 rounded-full bg-primary" />}
                          </span>
                          <span><span className="block text-sm font-semibold text-zinc-900">{m.title}</span><span className="mt-0.5 block text-xs text-zinc-500">{m.text}</span></span>
                        </button>
                      ))}
                    </div>

                    {mode === "brand" && (
                      <div role="radiogroup" aria-label="Who gets which brief" className="flex flex-wrap gap-2">
                        {([["one", "One brief for all", "Everyone gets the same brief you write."], ["each", "A brief per learner", "AI writes each learner their own, inside your rules."]] as const).map(([key, title, text]) => (
                          <button key={key} type="button" role="radio" aria-checked={kind === key}
                            onClick={() => { setAiAssignment(key === "each"); if (key === "one") setRequiresSubmission(true); setAiPreview({ status: "idle" }); setFormError(null); }}
                            className={cn("focus-ring flex-1 rounded-xl border px-3 py-2 text-left transition sm:min-w-[14rem]", kind === key ? "border-primary bg-primary/[0.05] ring-1 ring-primary/30" : "border-border hover:border-zinc-300")}>
                            <span className="block text-sm font-semibold text-zinc-900">{title}</span>
                            <span className="block text-xs text-zinc-500">{text}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {(kind === "none" || kind === "one") && mode !== "quiz" && (
                      <Field label={kind === "one" ? "The brief" : "Assignment (optional)"} action={aiButton("assignment", Boolean(assignment.trim()))}>
                        <Textarea value={assignment} onChange={(e) => setAssignment(e.target.value)} maxLength={5000}
                          placeholder={kind === "one" ? "What should every learner do and hand in?" : "What should learners do after this lesson? (optional)"} />
                        {kind === "one" && <span className="mt-1 block text-xs font-normal text-zinc-500">Learners see this as their brief and upload a PDF or Word file.</span>}
                      </Field>
                    )}

                    {kind === "each" && (
                      <div className="space-y-3">
                        <p className="text-sm font-semibold text-zinc-900">Rules every learner&apos;s brief must follow</p>
                        <Field label="Guardrails" action={aiButton("guardrails", Boolean(guardrails.trim()))}>
                          <span className="mb-1.5 block text-xs font-normal text-zinc-500">
                            What skill it tests, what must be included or avoided, the difficulty, the length, and what they hand in.
                          </span>
                          <Textarea
                            value={guardrails}
                            onChange={(e) => { setGuardrails(e.target.value); setFormError(null); }}
                            maxLength={GUARDRAILS_MAX_CHARS}
                            rows={5}
                            aria-invalid={!guardrailsOk}
                            placeholder={"e.g. Test whether they can tell an agent-shaped problem from a rule-based one.\nMust use a process from their own kind of workplace.\nNo coding. One page at most. They hand in a short written recommendation.\nKeep it doable in 45 minutes."}
                          />
                          <span className={cn("mt-1 block text-xs font-normal", guardrailsOk ? "text-zinc-500" : "text-red-700")}>
                            {guardrailsOk ? `${guardrails.trim().length} / ${GUARDRAILS_MAX_CHARS}` : "Write at least a sentence of guardrails."}
                          </span>
                        </Field>
                        <Field label="Starting brief (optional)" action={aiButton("assignment", Boolean(assignment.trim()))}>
                          <Textarea value={assignment} onChange={(e) => setAssignment(e.target.value)} maxLength={5000} rows={3} placeholder="Optional: a starting brief for the AI to personalise" />
                        </Field>
                        <fieldset>
                          <legend className="text-sm font-medium text-zinc-800">Tailor each brief using</legend>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {ASSIGNMENT_DATA.map((item) => {
                              const on = aiData.includes(item.key);
                              return (
                                <button key={item.key} type="button" role="checkbox" aria-checked={on} title={item.hint}
                                  onClick={() => setAiData((current) => (on ? current.filter((key) => key !== item.key) : [...current, item.key]))}
                                  className={cn("focus-ring inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition",
                                    on ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-white text-zinc-600 hover:border-zinc-300")}>
                                  {on && <Check className="h-3.5 w-3.5" aria-hidden="true" />}{item.label}
                                </button>
                              );
                            })}
                          </div>
                          <p className="mt-1.5 text-xs text-zinc-500">
                            {aiData.length === 0
                              ? "With nothing chosen, briefs still differ between learners, but aren't based on who they are."
                              : "Tap to include or leave out. Each learner's brief is saved the first time they open it and doesn't change after. You'll see their exact version when you grade."}
                          </p>
                        </fieldset>
                        <div className="rounded-xl border border-zinc-200 px-3 py-2.5">
                          <span className="block text-sm font-medium text-zinc-800">Regenerations allowed</span>
                          <span className="mb-2 block text-xs text-zinc-500">How many times a student can regenerate their assignment. 0 means fixed — no regeneration.</span>
                          <div className="flex gap-1.5" role="radiogroup" aria-label="Regenerations allowed">
                            {([0, 1, 2, 3] as const).map((n) => (
                              <button
                                key={n}
                                type="button"
                                role="radio"
                                aria-checked={regenLimit === n}
                                onClick={() => setRegenLimit(n)}
                                className={cn(
                                  "focus-ring h-8 w-10 rounded-lg border text-sm font-semibold transition",
                                  regenLimit === n ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-white text-zinc-600 hover:border-zinc-300"
                                )}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 px-3 py-2.5">
                          <span>
                            <span className="block text-sm font-medium text-zinc-800">Learners hand in a file for grading</span>
                            <span className="block text-xs text-zinc-500">{requiresSubmission ? "Set the due date and how it's graded below." : "Off: each learner gets their own task to practise with, ungraded."}</span>
                          </span>
                          <button type="button" role="switch" aria-checked={requiresSubmission} aria-label="Learners hand in a file for grading" onClick={() => setRequiresSubmission((v) => !v)}
                            className={cn("focus-ring relative h-7 w-12 shrink-0 rounded-full transition", requiresSubmission ? "bg-primary" : "bg-zinc-300")}>
                            <span className={cn("absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all", requiresSubmission ? "left-[22px]" : "left-0.5")} />
                          </button>
                        </div>
                        <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/[0.03] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900"><Eye className="h-4 w-4 text-primary" aria-hidden="true" />Preview what a learner gets</p>
                            <Button type="button" size="sm" variant="outline" disabled={!guardrailsOk || aiPreview.status === "loading"} onClick={() => void previewAiAssignment(aiPreview.status === "ready" ? 1 - aiPreview.sample : 0)}>
                              {aiPreview.status === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                              {aiPreview.status === "ready" ? "Write another sample" : "Write a sample"}
                            </Button>
                          </div>
                          <p className="text-xs text-zinc-500">Samples use made-up learners. Nothing is saved.</p>
                          {aiPreview.status === "error" && <p role="alert" className="text-xs text-red-700">{aiPreview.message}</p>}
                          {aiPreview.status === "ready" && (() => {
                            const sample = parseAssignment(aiPreview.assignment);
                            return (
                              <div className="space-y-2">
                                <p className="text-xs font-medium text-zinc-600">Sample for {aiPreview.learner}</p>
                                {sample ? <AssignmentBrief assignment={sample} /> : <p className="rounded-lg bg-white p-3 text-sm text-zinc-700">{aiPreview.assignment}</p>}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    )}
                    {mode === "brand" && (
                      <AssignmentBrandEditor value={brand} onChange={(next) => { setBrand(next); setFormError(null); }}
                        allowUploads={allowUploads} uploading={uploading} setUploading={setUploading} savedLessonId={lesson?.assignmentBrand?.nda ? lesson.id : undefined} />
                    )}
                    {mode === "brand" && brandIssue && <p className="text-xs text-amber-700">{brandIssue.replace(" (step 3)", "")}</p>}
                  </div>

                  {mode === "quiz" && (
                    !allowUploads ? <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">Save the course first, then add the quiz.</p>
                      : quizState === "loading" ? <p className="flex items-center gap-2 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />Loading the quiz…</p>
                        : quizState === "error" ? <p role="alert" className="text-sm text-red-700">Couldn&apos;t load this lesson&apos;s quiz, so it won&apos;t be changed when you save. Reopen the lesson to try again.</p>
                          : <QuizBuilder value={quiz} onChange={(next) => { setQuiz(next); setFormError(null); }} aiAction={aiButton("quiz", quiz.questions.length > 0)} />
                  )}

                  {requiresSubmission && (
                    <div className={section}>
                      <p className="text-base font-semibold text-zinc-900">Hand-in and grading</p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Due date" action={aiButton("dueDate", Boolean(assignmentDueDate))}><Input type="date" value={assignmentDueDate} onChange={(e) => setAssignmentDueDate(e.target.value)} required /></Field>
                      </div>
                      <p className="text-xs text-zinc-500">Learners upload one PDF or Word (.docx) file, up to 10 MB, by the end of the due date.</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
                        <p className="text-sm font-semibold text-zinc-800">Grade with</p>
                        <div role="radiogroup" aria-label="Grade with" className="flex rounded-xl bg-zinc-100 p-1">
                          {([["rubric", "Rubric"], ["score", "One score"]] as const).map(([key, label]) => (
                            <button key={key} type="button" role="radio" aria-checked={gradeWith === key} disabled={key === "rubric" && !allowUploads} onClick={() => pickGradeWith(key)}
                              className={cn("focus-ring rounded-lg px-3.5 py-1.5 text-sm font-medium transition disabled:opacity-40", gradeWith === key ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600 hover:text-zinc-900")}>
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {!allowUploads && <p className="text-xs text-zinc-500">Save the course first to grade with a rubric.</p>}
                      {rubricState === "loading" && <p className="flex items-center gap-2 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />Loading the rubric…</p>}
                      {rubricState === "error" && <p role="alert" className="text-sm text-red-700">Couldn&apos;t load this lesson&apos;s rubric, so it won&apos;t be changed when you save. Reopen the lesson to try again.</p>}
                      {gradeWith === "score" && (
                        <Field label="Total points" action={aiButton("points", Boolean(assignmentMarks))}><Input type="number" min="1" max="10000" step="1" value={assignmentMarks} onChange={(e) => setAssignmentMarks(e.target.value)} placeholder="e.g. 100" required className="sm:max-w-[12rem]" /></Field>
                      )}
                      {gradeWith === "rubric" && rubricState === "ready" && (
                        <div className="overflow-hidden rounded-xl border border-zinc-200">
                          <div className="grid grid-cols-[minmax(0,1fr)_6rem_2.25rem] gap-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-500">
                            <span>Criterion</span><span>Points</span><span className="sr-only">Remove</span>
                          </div>
                          <ul className="divide-y divide-zinc-100">
                            {criteria.map((c, i) => (
                              <li key={c.id ?? `new-${i}`} className="space-y-1.5 px-3 py-2.5">
                                <div className="grid grid-cols-[minmax(0,1fr)_6rem_2.25rem] items-center gap-2">
                                  <Input value={c.title} onChange={(e) => updateCriterion(i, { title: e.target.value })} maxLength={200} placeholder="e.g. Action plan is specific and doable" aria-label={`Criterion ${i + 1}`} />
                                  <Input type="number" min={1} max={1000} step={1} value={c.maxPoints} onChange={(e) => updateCriterion(i, { maxPoints: e.target.value })} aria-label={`Points for criterion ${i + 1}`} className="tabular-nums" />
                                  <button type="button" onClick={() => setCriteria((prev) => prev.filter((_, j) => j !== i))} aria-label={`Remove ${c.title || `criterion ${i + 1}`}`} className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 hover:bg-red-50 hover:text-red-600">
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </div>
                                <input value={c.description} onChange={(e) => updateCriterion(i, { description: e.target.value })} maxLength={1000} placeholder="What earns full points? (optional)" aria-label={`What earns full points for criterion ${i + 1}`}
                                  className="focus-ring w-full rounded-lg bg-transparent px-1 py-0.5 text-xs text-zinc-600 placeholder:text-zinc-400 hover:bg-zinc-50" />
                              </li>
                            ))}
                          </ul>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <button type="button" disabled={criteria.length >= 20} onClick={() => setCriteria((prev) => [...prev, { title: "", description: "", maxPoints: "10" }])}
                                className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-dashed border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:border-primary/50 hover:text-primary disabled:opacity-40">
                                <Plus className="h-3.5 w-3.5" />Add criterion
                              </button>
                              {aiButton("rubric", criteria.some((c) => c.title.trim()))}
                            </div>
                            <span className={cn("flex items-center gap-1.5 text-sm font-semibold", rubricTotal > 0 ? "text-primary" : "text-zinc-500")}>
                              {rubricTotal > 0 && <Check className="h-4 w-4" />}Total {rubricTotal} points
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {step === "takeaways" && (
              <div className="space-y-4">
                <Field label="Key takeaways (one per line)" action={aiButton("takeaways", takeawayList.length > 0)}>
                  <Textarea value={takeaways} onChange={(e) => setTakeaways(e.target.value)} placeholder={"e.g. Agents pursue goals; automation follows rules\nWhen an agent is overkill"} />
                  <span className="mt-1 block text-xs font-normal text-zinc-500">Takeaways also help the AI build better practice assignments and quizzes.</span>
                </Field>
                <ResourcesField resources={resources} onChange={setResources} uploading={uploading} setUploading={setUploading} error={resourceError} setError={setResourceError} allowUploads={allowUploads} />
              </div>
            )}

            {step === "publish" && (
              <div className="space-y-4">
                <ul className="space-y-2">
                  {checklist.map((item) => (
                    <li key={item.label} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                      <span className="flex items-center gap-2">
                        {item.ok
                          ? <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                          : <span aria-hidden="true" className={cn("h-4 w-4 rounded-full border-2", item.optional ? "border-zinc-300" : "border-amber-400")} />}
                        <span className={item.ok ? "text-zinc-800" : "text-zinc-500"}>{item.label}</span>
                        {!item.ok && <span className={cn("text-xs", item.optional ? "text-zinc-400" : "text-amber-700")}>{item.optional ? "optional" : "missing"}</span>}
                      </span>
                      {!item.ok && <button type="button" onClick={() => goTo(item.step)} className="text-xs font-medium text-primary hover:underline">Add</button>}
                    </li>
                  ))}
                </ul>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-border p-3 text-sm">
                    <p className="font-semibold text-zinc-900">Save as draft</p>
                    <p className="mt-1 text-zinc-600">Only you can see it. Keep working on it any time.</p>
                  </div>
                  <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm">
                    <p className="font-semibold text-zinc-900">Publish</p>
                    <p className="mt-1 text-zinc-600">
                      {coursePublished ? "Learners see this lesson straight away, or from the time you schedule." : "The course itself is still a draft — learners will see this lesson once the course is published."}
                    </p>
                  </div>
                </div>
                <fieldset className="rounded-xl border border-border p-3 text-sm">
                  <legend className="px-1 font-semibold text-zinc-900">When should it go live?</legend>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <label className="flex items-center gap-2"><input type="radio" name="lesson-launch" checked={!scheduleOn} onChange={() => setScheduleOn(false)} className="accent-primary" />Right away</label>
                    <label className="flex items-center gap-2"><input type="radio" name="lesson-launch" checked={scheduleOn} onChange={() => setScheduleOn(true)} className="accent-primary" />Schedule for later</label>
                    {scheduleOn && (
                      <input
                        type="datetime-local" aria-label="Go-live date and time" value={scheduleAt} min={toLocalInput(new Date())}
                        onChange={(e) => setScheduleAt(e.target.value)}
                        className="focus-ring h-9 rounded-lg border border-border bg-white px-2 text-sm"
                      />
                    )}
                  </div>
                  {scheduleOn && <p className="mt-2 text-xs text-zinc-500">Your local time. Students can&apos;t see or open the lesson until then; it appears on its own, with nothing more for you to do.</p>}
                </fieldset>
              </div>
            )}
          </motion.section>
      </div>

      {formError && <p role="alert" className="text-sm text-red-700">{formError}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" onClick={() => goTo(stepIndex - 1)} disabled={stepIndex === 0 || busy}>
          <ChevronLeft className="h-4 w-4" />Back
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => save(false)} disabled={busy || !detailsOk}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}{wasPublished ? "Move to drafts" : "Save as draft"}
          </Button>
          {step === "publish" ? (
            <Button type="button" onClick={() => save(true)} disabled={busy || !detailsOk}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : scheduleOn ? <Clock className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              {scheduleOn ? "Schedule lesson" : wasPublished ? "Save changes" : "Publish lesson"}
            </Button>
          ) : (
            <Button type="button" onClick={() => goTo(stepIndex + 1)} disabled={busy}>
              Next<ChevronRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

    </div>
  );
}

function LessonContentField({ body, bodyFileUrl, uploading, setUploading, onChange, allowUploads, action }: {
  body: string; bodyFileUrl?: string; uploading: boolean; setUploading: (value: boolean) => void;
  onChange: (value: { body: string; bodyFileUrl?: string }) => void; allowUploads: boolean;
  /** Shown right after the "Lesson content" label, e.g. an AI button. */
  action?: ReactNode;
}) {
  const [mode, setMode] = useState<"write" | "document">(bodyFileUrl ? "document" : "write");
  // Text arriving from outside (the AI drafting the lesson) shows in the writing box.
  useEffect(() => { if (body) setMode("write"); }, [body]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function upload(file?: File) {
    if (!file) return;
    const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
    if (![".pdf", ".txt"].includes(extension)) { setError("Only PDF or TXT files can be viewed inline."); return; }
    if (file.size > MAX_RESOURCE_FILE_BYTES) { setError("File is larger than 10 MB."); return; }
    setUploading(true); setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read file."));
        reader.readAsDataURL(file);
      });
      const response = await fetch("/api/tutor/resources-files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, dataUrl }) });
      const data = await response.json().catch(() => ({})) as { url?: string; error?: string };
      if (!response.ok || !data.url) throw new Error(data.error ?? "Couldn't upload the file.");
      onChange({ body: "", bodyFileUrl: data.url });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't upload the file.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  // The header lines up with every other field's: label, then the AI button, on a 24px row with 6px below.
  return <div className="[&>p[role=alert]]:mt-2">
    <div className="mb-1.5 flex min-h-6 items-center gap-2 text-sm font-medium text-zinc-800"><span>Lesson content</span>{action}</div>
    <div className="mb-2 flex w-fit gap-1 rounded-xl bg-zinc-100 p-1 text-xs font-medium">
      <button type="button" onClick={() => { setMode("write"); onChange({ body, bodyFileUrl: undefined }); }} className={cn("rounded-lg px-3 py-1.5", mode === "write" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}>Write content</button>
      <button type="button" disabled={!allowUploads} title={!allowUploads ? "Save the course draft before attaching files" : undefined} onClick={() => { setMode("document"); onChange({ body: "", bodyFileUrl }); }} className={cn("rounded-lg px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50", mode === "document" ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600")}>Attach document</button>
    </div>
    {mode === "write" ? <Textarea value={body} onChange={(e) => onChange({ body: e.target.value, bodyFileUrl: undefined })} placeholder="Write the lesson content here…" className="min-h-[160px]" maxLength={20000} /> :
      <div className="flex items-center gap-2">{bodyFileUrl ? <><FileText className="h-4 w-4 text-primary" /><a href={bodyFileUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-primary hover:underline">View attached document</a><Button type="button" size="icon" variant="ghost" onClick={() => onChange({ body: "", bodyFileUrl: undefined })} aria-label="Remove document"><X className="h-4 w-4" /></Button></> : <Button type="button" size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={uploading}>{uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Attach PDF or TXT</Button>}<input ref={inputRef} type="file" accept=".pdf,.txt" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} /></div>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </div>;
}

/** Largest thumbnail image accepted: a picture, not a document. */
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

/** Optional lesson thumbnail: by default a YouTube video's own; the tutor can upload a picture instead. */
function LessonThumbnailField({ value, onChange, videoId, allowUploads, uploading, setUploading }: {
  value: string | undefined; onChange: (next: string | undefined) => void; videoId: string | null;
  allowUploads: boolean; uploading: boolean; setUploading: (busy: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = value ?? (videoId ? youTubeThumb(videoId) : null);
  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!/\.(png|jpe?g)$/i.test(file.name) || !/^image\/(png|jpeg)$/.test(file.type)) { setError("Choose a PNG or JPG image."); return; }
    if (file.size > MAX_THUMBNAIL_BYTES) { setError("That image is larger than 5 MB."); return; }
    setBusy(true); setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Could not read the image.")); reader.readAsDataURL(file); });
      const response = await fetch("/api/tutor/resources-files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, dataUrl }) });
      const data = await response.json().catch(() => ({})) as { url?: string; error?: string };
      if (!response.ok || !data.url) throw new Error(data.error ?? "Couldn't upload the image.");
      onChange(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't upload the image.");
    } finally {
      setBusy(false); setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }
  return (
    <div>
      <span className="text-sm font-medium text-zinc-800">Thumbnail <span className="font-normal text-zinc-500">(optional)</span></span>
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        <div className="flex aspect-video w-40 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-zinc-100">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shown ? <img src={shown} alt="Lesson thumbnail" className="h-full w-full object-cover" /> : <ImageIcon className="h-6 w-6 text-zinc-400" aria-hidden="true" />}
        </div>
        <div className="min-w-0 space-y-1.5">
          <p className="text-xs text-zinc-500">
            {value ? "Your own picture is shown for this lesson." : videoId ? "Using the YouTube video's thumbnail. Upload a picture to use your own instead." : "No picture yet: the lesson shows the course colour. Add a YouTube video or upload a picture."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={!allowUploads || uploading} title={!allowUploads ? "Save the course draft before uploading images" : undefined}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}{value ? "Replace" : "Upload image"}
            </Button>
            {value && (
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange(undefined)}>
                <X className="h-3.5 w-3.5" />{videoId ? "Use the YouTube thumbnail" : "Remove"}
              </Button>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">{allowUploads ? "PNG or JPG, up to 5 MB. 16:9 looks best (e.g. 1280 × 720)." : "Save this course draft before uploading images."}</p>
        </div>
      </div>
      <input ref={inputRef} type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
      {error && <p role="alert" className="mt-1.5 text-xs text-red-700">{error}</p>}
    </div>
  );
}

function ResourcesField({ resources, onChange, uploading, setUploading, error, setError, allowUploads }: {
  resources: Resource[]; onChange: (resources: Resource[]) => void; uploading: boolean; setUploading: (value: boolean) => void; error: string | null; setError: (value: string | null) => void;
  allowUploads: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const atLimit = resources.length >= 20;
  function update(index: number, patch: Partial<Resource>) { onChange(resources.map((resource, i) => i === index ? { ...resource, ...patch } : resource)); }
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError(null); setUploading(true);
    try {
      let next = resources;
      for (const file of Array.from(files).slice(0, 20 - resources.length)) {
        const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
        if (!RESOURCE_FILE_ACCEPT.split(",").includes(extension)) throw new Error(`"${file.name}" isn't a supported file type.`);
        if (file.size > MAX_RESOURCE_FILE_BYTES) throw new Error(`"${file.name}" is larger than 10 MB.`);
        const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Could not read file.")); reader.readAsDataURL(file); });
        const response = await fetch("/api/tutor/resources-files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, dataUrl }) });
        const data = await response.json().catch(() => ({})) as { url?: string; error?: string };
        if (!response.ok || !data.url) throw new Error(data.error ?? `Couldn't upload "${file.name}".`);
        next = [...next, { label: file.name, url: data.url, type: "file" }];
        onChange(next);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn't upload the file."); }
    finally { setUploading(false); if (inputRef.current) inputRef.current.value = ""; }
  }
  return <div className="space-y-2"><span className="text-sm font-medium text-zinc-800">Resources</span>
    {resources.map((resource, index) => <div key={index} className="flex items-center gap-2 rounded-xl border border-border bg-white p-2">{resource.type === "file" ? <><Paperclip className="h-4 w-4 shrink-0 text-primary" /><Input value={resource.label} onChange={(e) => update(index, { label: e.target.value })} maxLength={200} className="h-8 flex-1" /></> : <><Input value={resource.label} onChange={(e) => update(index, { label: e.target.value })} placeholder="Label" maxLength={200} className="h-8 sm:w-32" /><Input value={resource.url} onChange={(e) => update(index, { url: e.target.value })} placeholder="https://…" maxLength={2048} className="h-8 flex-1" /><select value={resource.type} onChange={(e) => update(index, { type: e.target.value as "link" | "pdf" })} className="focus-ring h-8 rounded-lg border border-border bg-white px-2 text-xs"><option value="link">Link</option><option value="pdf">PDF</option></select></>}<Button type="button" size="icon" variant="ghost" onClick={() => onChange(resources.filter((_, i) => i !== index))} aria-label={`Remove ${resource.label || "resource"}`}><X className="h-4 w-4" /></Button></div>)}
    <div className="flex flex-wrap items-center gap-2"><Button type="button" size="sm" variant="outline" onClick={() => !atLimit && onChange([...resources, { label: "", url: "", type: "link" }])} disabled={atLimit}><Plus className="h-3.5 w-3.5" />Add link</Button><Button type="button" size="sm" variant="outline" title={!allowUploads ? "Save the course draft before attaching files" : undefined} onClick={() => inputRef.current?.click()} disabled={atLimit || uploading || !allowUploads}>{uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Attach file</Button><input ref={inputRef} type="file" multiple accept={RESOURCE_FILE_ACCEPT} className="hidden" onChange={(e) => void upload(e.target.files)} /><span className="text-xs text-zinc-500">{allowUploads ? `PDF, TXT, Word, PowerPoint, Excel, or images · up to 10 MB · ${resources.length}/20` : "Save this course draft before attaching files."}</span></div>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </div>;
}

/* A lesson's grading rubric — set up in step 3 of the lesson wizard, applied to
   every submission for that lesson (see grading in src/app/app/tutor/assignment/page.tsx).
   Stored on its own, outside the course's optimistic-revision save, so the
   wizard saves it right after the lesson. */
type RubricCriterionDraft = { id?: number; title: string; description: string; maxPoints: string };
