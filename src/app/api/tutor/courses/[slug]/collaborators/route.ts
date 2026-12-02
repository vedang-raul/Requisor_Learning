export const runtime = "nodejs";

import { requireAccess } from "@/lib/server/access";
import { db } from "@/lib/server/db";
import { addCollaborator, ensureCourseCatalog, listCollaborators, removeCollaborator } from "@/lib/courses/course-catalog";
import { sendCollaboratorInviteEmail } from "@/lib/server/email";
import { InvalidJsonBodyError, readJsonBody, RequestBodyTooLargeError } from "@/lib/server/request-body";

/**
 * Tutor (owner only): manage collaborators for a course.
 *
 * GET  — list current collaborators + candidate tutors from the same university.
 * POST { userId: number } — add a collaborator.
 * DELETE { userId: number } — remove a collaborator.
 */

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const who = await requireAccess("tutor");
  if (who instanceof Response) return who;
  const { slug } = await params;
  await ensureCourseCatalog();

  const collaborators = await listCollaborators(slug, who.userId);
  if (Array.isArray(collaborators)) {
    const collaboratorIds = new Set(collaborators.map((c) => c.id));
    const { rows: courses } = await db.query<{ university_id: number | null }>(
      "SELECT university_id FROM courses WHERE slug=$1",
      [slug]
    );
    const course = courses[0];
    if (!course) return Response.json({ error: "Course not found." }, { status: 404 });

    const { rows: candidates } = await db.query<{ id: number; name: string | null; email: string }>(
      `SELECT u.id, u.name, u.email
         FROM users u
        WHERE u.role = 'tutor'
          AND u.university_status = 'active'
          AND u.id <> $1
          AND ($2::int IS NULL OR u.university_id = $2)
        ORDER BY lower(coalesce(u.name, u.email))`,
      [who.userId, course.university_id]
    );

    return Response.json({
      collaborators,
      candidates: candidates.filter((c) => !collaboratorIds.has(c.id)),
    });
  }

  return Response.json({ error: collaborators.error }, { status: collaborators.status });
}

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const who = await requireAccess("tutor");
  if (who instanceof Response) return who;
  const { slug } = await params;

  let body: { userId: number };
  try {
    body = await readJsonBody(req, 512) as { userId: number };
  } catch (e) {
    if (e instanceof InvalidJsonBodyError || e instanceof RequestBodyTooLargeError) {
      return Response.json({ error: "Invalid request body." }, { status: 400 });
    }
    throw e;
  }

  if (typeof body.userId !== "number") {
    return Response.json({ error: "userId must be a number." }, { status: 400 });
  }

  await ensureCourseCatalog();
  const result = await addCollaborator(slug, body.userId, who.userId);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });

  const { rows: inviters } = await db.query<{ name: string | null }>("SELECT name FROM users WHERE id=$1", [who.userId]);
  const inviterName = inviters[0]?.name ?? null;
  sendCollaboratorInviteEmail(result.targetEmail, result.targetName, result.courseTitle, inviterName, result.inviteToken)
    .catch((err: unknown) => console.error("collaborator invite email failed", err instanceof Error ? err.message : err));

  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const who = await requireAccess("tutor");
  if (who instanceof Response) return who;
  const { slug } = await params;

  let body: { userId: number };
  try {
    body = await readJsonBody(req, 512) as { userId: number };
  } catch (e) {
    if (e instanceof InvalidJsonBodyError || e instanceof RequestBodyTooLargeError) {
      return Response.json({ error: "Invalid request body." }, { status: 400 });
    }
    throw e;
  }

  if (typeof body.userId !== "number") {
    return Response.json({ error: "userId must be a number." }, { status: 400 });
  }

  await ensureCourseCatalog();
  const result = await removeCollaborator(slug, body.userId, who.userId);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true });
}
