export const runtime = "nodejs";

import { getServerSession } from "next-auth/next";
import { ndaBlocks } from "@/lib/courses/assignment-nda";
import { seeReach } from "@/lib/server/course-scope";
import { authOptions } from "@/lib/auth/auth";
import { db, type DbUser } from "@/lib/server/db";
import {
  buildLearnerPersonaLine,
  findLessonForAi,
  insufficientContentResponse,
  lessonHasEnoughContent,
} from "@/lib/ai/personalized-learning";
import { cleanTailoring } from "@/lib/ai/assignment-format";
import { variationSeed } from "@/lib/ai/assignment-ai";
import type { AiSource } from "@/lib/ai/sources";
import { assignmentPrompt, generateAssignment } from "@/lib/ai/assignment-generate";
import { createRateLimiter, rateLimitResponse } from "@/lib/server/rate-limit";
import { SemaphoreFullError } from "@/lib/ai/ai-semaphore";
import {
  InvalidJsonBodyError,
  readJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/server/request-body";

const MAX_ASSIGNMENT_REQUEST_BYTES = 1024;

function sourcesFromStoredAssignment(content: string, lessonTitle: string): AiSource[] {
  const sources: AiSource[] = [{ type: "lesson" as const, courseName: "", lessonTitle }];
  try {
    const parsed = JSON.parse(content) as { tailoredTo?: { background?: string; goal?: string; reinforces?: string[] } };
    const t = parsed.tailoredTo;
    if (t?.background) sources.push({ type: "context", label: "Your qualification" });
    if (t?.goal) sources.push({ type: "context", label: "Your learning goal" });
    if (t?.reinforces?.length) sources.push({ type: "context", label: "Quiz results" });
  } catch { /* stored assignment is old plain text format — just show the lesson */ }
  return sources;
}

// ── Per-user rate limiter ─────────────────────────────────────────────────────
// Assignment generation: 10 per user per minute.
const assignmentLimiter = createRateLimiter(10, 60_000, "ai:assignment");

type LearnerRow = Pick<DbUser, "id" | "date_of_birth" | "qualification" | "learning_goal"> & { position: string | null };

function errorCode(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "upstream_timeout";
  if (error instanceof Error) return error.name;
  return "unknown_error";
}

async function readLessonId(req: Request): Promise<{ lessonId: string } | Response> {
  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req, MAX_ASSIGNMENT_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ error: "Request body is too large." }, { status: 413 });
    }
    if (error instanceof InvalidJsonBodyError) {
      return Response.json({ error: "Invalid request body." }, { status: 400 });
    }
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const body = rawBody as Record<string, unknown>;
  if (
    Object.keys(body).length !== 1 ||
    typeof body.lessonId !== "string" ||
    !body.lessonId.trim()
  ) {
    return Response.json({ error: "A lessonId is required." }, { status: 400 });
  }

  return { lessonId: body.lessonId.trim() };
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const lessonId = new URL(req.url).searchParams.get("lessonId")?.trim();
  const lesson = lessonId ? await findLessonForAi(lessonId, seeReach(session.user)) : null;
  if (!lesson) return Response.json({ error: "Lesson not found." }, { status: 404 });

  const { rows: userRows } = await db.query<Pick<DbUser, "id">>(
    "SELECT id FROM users WHERE email = $1",
    [session.user.email.toLowerCase()]
  );
  const user = userRows[0];
  if (!user) return Response.json({ error: "Profile not found." }, { status: 404 });
  if (await ndaBlocks(user.id, lesson.id)) return Response.json({ error: "Sign the confidentiality agreement for this assignment first.", nda: true }, { status: 403 });

  const { rows: cachedRows } = await db.query<{ content: string; regen_count: number }>(
    "SELECT content, regen_count FROM generated_assignments WHERE user_id = $1 AND lesson_id = $2",
    [user.id, lesson.id]
  );
  if (!cachedRows[0]) return Response.json({ error: "No saved assignment." }, { status: 404 });

  const regenLimit = lesson.assignmentAi ? (lesson.assignmentAi.regenLimit ?? 1) : 3;
  return Response.json({ assignment: cachedRows[0].content, cached: true, sources: sourcesFromStoredAssignment(cachedRows[0].content, lesson.title), regenCount: cachedRows[0].regen_count, regenLimit });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = await readLessonId(req);
  if (parsed instanceof Response) return parsed;

  const lesson = await findLessonForAi(parsed.lessonId, seeReach(session.user));
  if (!lesson) return Response.json({ error: "Lesson not found." }, { status: 404 });
  // Don't spend tokens on a placeholder lesson. (Saved assignments stay
  // readable via GET, which never regenerates.)
  if (!lessonHasEnoughContent(lesson)) return insufficientContentResponse("assignment");

  // Load profile from DB — never trust caller-supplied profile values.
  const { rows: userRows } = await db.query<LearnerRow>(
    "SELECT id, date_of_birth, qualification, learning_goal, position FROM users WHERE email = $1",
    [session.user.email.toLowerCase()]
  );
  const user = userRows[0];
  if (!user) return Response.json({ error: "Profile not found." }, { status: 404 });
  if (await ndaBlocks(user.id, lesson.id)) return Response.json({ error: "Sign the confidentiality agreement for this assignment first.", nda: true }, { status: 403 });

  // A repeat visit is a database read, not an AI generation: return it before
  // checking the provider key or consuming a generation rate-limit slot.
  // Curated assignments use the tutor's choice (default 1). Practice assignments
  // (no assignmentAi) are ungraded — allow the full 3 regenerations.
  const regenLimit = lesson.assignmentAi ? (lesson.assignmentAi.regenLimit ?? 1) : 3;
  const { rows: cachedRows } = await db.query<{ content: string; regen_count: number }>(
    "SELECT content, regen_count FROM generated_assignments WHERE user_id = $1 AND lesson_id = $2",
    [user.id, lesson.id]
  );
  if (cachedRows[0]) {
    // If the student has used all their regenerations, return the cached copy.
    if (cachedRows[0].regen_count >= regenLimit) {
      if (regenLimit === 0) {
        // regenLimit 0 means no regeneration at all — just return the cached copy.
        return Response.json({ assignment: cachedRows[0].content, cached: true, sources: sourcesFromStoredAssignment(cachedRows[0].content, lesson.title), regenCount: cachedRows[0].regen_count, regenLimit });
      }
      return Response.json({ error: "You've used all your regenerations for this assignment.", code: "regen_limit_reached", regenCount: cachedRows[0].regen_count, regenLimit }, { status: 409 });
    }
    // Within limit: delete the cached row so a new one is generated below.
    await db.query(
      "DELETE FROM generated_assignments WHERE user_id = $1 AND lesson_id = $2",
      [user.id, lesson.id]
    );
  }
  const prevRegenCount = cachedRows[0]?.regen_count ?? 0;

  const { limited, retryAfterMs } = await assignmentLimiter.check(String(user.id));
  if (limited) return rateLimitResponse(retryAfterMs, { json: true });

  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) {
    return Response.json({ error: "Assignment generation is not configured." }, { status: 503 });
  }

  // When the tutor curates this assignment with AI, they choose which learner data it may use.
  const ai = lesson.assignmentAi ?? null;
  const may = (key: "background" | "goal" | "quiz") => !ai || ai.use.includes(key);
  const { rows: weakRows } = may("quiz")
    ? await db.query<{ concept: string }>(
        `SELECT concept FROM learner_mastery
         WHERE user_id = $1 AND mastery_score < 0.6
         ORDER BY mastery_score ASC, updated_at DESC
         LIMIT 3`,
        [user.id]
      )
    : { rows: [] as { concept: string }[] };
  const personaLine = buildLearnerPersonaLine({
    qualification: may("background") ? user.qualification : null,
    // The job title is only used for tutor-curated assignments; practice assignments are unchanged.
    position: ai && may("background") ? user.position : null,
    learningGoal: may("goal") ? user.learning_goal : null,
    dateOfBirth: may("background") ? user.date_of_birth : null,
    weakConcepts: weakRows.map((row) => row.concept),
  });
  // Shown to the learner (and tutor) as "tailored to" chips — taken from the
  // saved profile, never from the model, so they can't be hallucinated.
  const tailoredTo = cleanTailoring({
    background: may("background") ? user.qualification : null,
    goal: may("goal") ? user.learning_goal : null,
    reinforces: weakRows.map((row) => row.concept),
  });

  const prompt = assignmentPrompt({ lesson, personaLine, ai, seed: variationSeed(user.id, lesson.id) });

  try {
    const structured = await generateAssignment(apiKey, prompt, { userId: user.id, lessonId: lesson.id });
    const text = JSON.stringify(tailoredTo ? { ...structured, tailoredTo } : structured);

    const newRegenCount = prevRegenCount === 0 ? 0 : prevRegenCount + 1;
    await db.query(
      `INSERT INTO generated_assignments (user_id, lesson_id, content, regen_count, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (user_id, lesson_id) DO UPDATE SET content = EXCLUDED.content, regen_count = EXCLUDED.regen_count`,
      [user.id, lesson.id, text, newRegenCount]
    );

    // If simultaneous tabs raced, the first persisted assignment wins so every
    // later visit stays stable for the learner.
    const { rows: persistedRows } = await db.query<{ content: string; regen_count: number }>(
      "SELECT content, regen_count FROM generated_assignments WHERE user_id = $1 AND lesson_id = $2",
      [user.id, lesson.id]
    );
    const finalContent = persistedRows[0]?.content ?? text;
    const finalRegenCount = persistedRows[0]?.regen_count ?? newRegenCount;
    return Response.json({ assignment: finalContent, cached: false, sources: sourcesFromStoredAssignment(finalContent, lesson.title), regenCount: finalRegenCount, regenLimit });
  } catch (err) {
    if (err instanceof SemaphoreFullError) {
      return Response.json(
        { error: "The assignment service is busy due to high demand. Please try again in a moment." },
        { status: 503 }
      );
    }
    console.error("[assignment] generation failed", { userId: user.id, lessonId: lesson.id, reason: errorCode(err) });
    return Response.json({ error: "Couldn't generate assignment right now." }, { status: 500 });
  }
}
