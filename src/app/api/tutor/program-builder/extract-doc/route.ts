export const runtime = "nodejs";

import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth/auth";
import { createRateLimiter, rateLimitResponse } from "@/lib/server/rate-limit";
import { InvalidJsonBodyError, readJsonBody, RequestBodyTooLargeError } from "@/lib/server/request-body";

const MAX_REQUEST_BYTES = 4 * 1024 * 1024; // 4 MB (covers base64 of a 2 MB file)
const MAX_TEXT_CHARS = 8000;
const extractLimiter = createRateLimiter(20, 60_000, "ai:tutor:extract-doc");

// eslint-disable-next-line no-control-regex
const DATA_URL_PATTERN = /^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/]+=*)$/;

const ALLOWED_TYPES: Record<string, string> = {
  "text/plain": "txt",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
};

function trimToWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(" ", max);
  return cut > max * 0.9 ? text.slice(0, cut) : text.slice(0, max);
}

async function extractText(mimeType: string, buffer: Buffer): Promise<string> {
  if (mimeType === "text/plain") {
    return buffer.toString("utf-8");
  }

  if (mimeType === "application/pdf") {
    // pdfjs-dist legacy build — works in Node without a DOM.
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    const pdfDoc = await loadingTask.promise;
    const parts: string[] = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const page = await pdfDoc.getPage(i);
      const content = await page.getTextContent();
      parts.push(content.items.map((item) => ("str" in item ? (item.str ?? "") : "")).join(" "));
    }
    return parts.join("\n");
  }

  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  }

  if (
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mimeType === "application/vnd.ms-excel"
  ) {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const lines: string[] = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
      lines.push(`[${sheetName}]`);
      for (const row of rows) {
        const cells = (row as unknown[]).map((c) => String(c ?? "").trim()).filter(Boolean);
        if (cells.length) lines.push(cells.join("\t"));
      }
    }
    return lines.join("\n");
  }

  return "";
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (session.user.role !== "admin" && session.user.role !== "tutor") return Response.json({ error: "Forbidden" }, { status: 403 });

  const { limited, retryAfterMs } = await extractLimiter.check(String(session.user.id));
  if (limited) return rateLimitResponse(retryAfterMs, { json: true });

  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return Response.json({ error: "That file is too large. Maximum size is 2 MB." }, { status: 413 });
    if (error instanceof InvalidJsonBodyError) return Response.json({ error: "Invalid request." }, { status: 400 });
    throw error;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Invalid request." }, { status: 400 });
  const { filename, dataUrl } = body as Record<string, unknown>;
  if (typeof filename !== "string" || typeof dataUrl !== "string") return Response.json({ error: "filename and dataUrl are required." }, { status: 400 });

  const match = DATA_URL_PATTERN.exec(dataUrl);
  if (!match) return Response.json({ error: "Invalid file data." }, { status: 400 });
  const [, mimeType, base64] = match;
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_TYPES, mimeType)) {
    return Response.json({ error: "That file type isn't supported. Use PDF, Word, Excel, or plain text." }, { status: 415 });
  }

  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > 2 * 1024 * 1024) return Response.json({ error: "That file is too large. Maximum size is 2 MB." }, { status: 413 });

  try {
    const raw = await extractText(mimeType, buffer);
    const text = trimToWordBoundary(raw.replace(/\s+/g, " ").trim(), MAX_TEXT_CHARS);
    if (!text) return Response.json({ error: "No text could be read from that file." }, { status: 422 });
    return Response.json({ text });
  } catch (err) {
    console.error("[extract-doc] extraction failed", err instanceof Error ? err.message : "unknown");
    return Response.json({ error: "Could not read that file. Try a different format." }, { status: 422 });
  }
}
