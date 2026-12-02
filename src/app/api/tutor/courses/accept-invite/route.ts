export const runtime = "nodejs";

import { acceptCollaboratorInvite, ensureCourseCatalog } from "@/lib/courses/course-catalog";
import { getBaseUrl } from "@/lib/server/base-url";

/**
 * GET /api/tutor/courses/accept-invite?token=<hex>
 *
 * The tutor clicks this link from their invite email. No session required —
 * the token itself is the credential. On success, redirects to the tutor
 * workspace so they can immediately start editing. On failure, redirects to
 * the dashboard with an error query param.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token") ?? "";

  if (!token || !/^[0-9a-f]{64}$/.test(token)) {
    return Response.redirect(`${getBaseUrl()}/app/dashboard/?collab_error=invalid`);
  }

  await ensureCourseCatalog();
  const result = await acceptCollaboratorInvite(token);

  if (!result.ok) {
    return Response.redirect(`${getBaseUrl()}/app/dashboard/?collab_error=not_found`);
  }

  return Response.redirect(`${getBaseUrl()}/app/tutor/?collab_accepted=1`);
}
