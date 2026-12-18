jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { getServerSession } from "next-auth/next";
import { GET as learnerFile } from "@/app/api/assignment/submission/file/route";
import { GET as tutorFile } from "@/app/api/tutor/assignment-submissions/file/route";
import { poolAnswers, resetPool, type FakeClient } from "./media/fixtures/repository";

/**
 * A submitted file downloads under its real name: Content-Disposition carries a plain ASCII copy of the
 * name in filename= and the exact name, UTF-8 and percent-encoded, in filename*. Both routes keep every
 * other answer they give.
 */
const session = getServerSession as jest.Mock;

const LEARNER = { user: { email: "Learner@Example.test" } };
const TUTOR = { user: { id: "7", role: "tutor", universityId: 1 } };
const BYTES = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);

type Stored = { file_name: string; mime_type: string; content: Buffer };
const stored = (fileName: string, mimeType = "application/pdf"): Stored => ({ file_name: fileName, mime_type: mimeType, content: BYTES });

/** The learner's profile read answers id 5; their submission read answers the file, or nothing. */
const learnerPool = (file: Stored | null): FakeClient =>
  poolAnswers([
    ["FROM users WHERE email", [{ id: 5 }]],
    ["FROM assignment_submissions", file ? [file] : []],
  ]);
const tutorPool = (file: Stored | null): FakeClient => poolAnswers([["FROM assignment_submissions s", file ? [file] : []]]);

const learnerGet = (query: string) => learnerFile(new Request(`http://x/api/assignment/submission/file/?${query}`));
const tutorGet = (query: string) => tutorFile(new Request(`http://x/api/tutor/assignment-submissions/file/?${query}`));

async function learnerDisposition(name: string): Promise<string | null> {
  session.mockResolvedValue(LEARNER);
  learnerPool(stored(name));
  return (await learnerGet("submissionId=3")).headers.get("Content-Disposition");
}

async function tutorDisposition(name: string, query = "submissionId=1"): Promise<string | null> {
  session.mockResolvedValue(TUTOR);
  tutorPool(stored(name));
  return (await tutorGet(query)).headers.get("Content-Disposition");
}

async function expectError(answer: Promise<Response>, status: number, error: string): Promise<void> {
  const response = await answer;
  expect(response.status).toBe(status);
  await expect(response.json()).resolves.toEqual({ error });
}

async function expectFile(answer: Promise<Response>, contentType: string): Promise<void> {
  const response = await answer;
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(contentType);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...BYTES]);
}

beforeEach(() => {
  session.mockReset();
  resetPool();
});

describe("submission file downloads", () => {
  it("a learner's download names the file with a plain copy and the exact name", async () => {
    expect(await learnerDisposition("My Essay.pdf")).toBe(`attachment; filename="My Essay.pdf"; filename*=UTF-8''My%20Essay.pdf`);
  });

  it("a tutor's inline view and download name the file the same way", async () => {
    expect(await tutorDisposition("My Essay.pdf", "submissionId=1&inline=1")).toBe(`inline; filename="My Essay.pdf"; filename*=UTF-8''My%20Essay.pdf`);
    expect(await tutorDisposition("My Essay.pdf")).toBe(`attachment; filename="My Essay.pdf"; filename*=UTF-8''My%20Essay.pdf`);
  });

  it("a name with accents keeps them in filename* and gets underscores in the plain copy", async () => {
    const eAcute = String.fromCodePoint(0xe9);
    const name = `R${eAcute}sum${eAcute} (1).pdf`;
    const named = `filename="R_sum_ (1).pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%281%29.pdf`;
    expect(await learnerDisposition(name)).toBe(`attachment; ${named}`);
    expect(await tutorDisposition(name)).toBe(`attachment; ${named}`);
  });

  it("quotes, backslashes and line breaks in a name stay out of the plain copy", async () => {
    const name = ["a", '"', "b", String.fromCharCode(92), "c", String.fromCharCode(13, 10), "d.pdf"].join("");
    const named = `filename="a_b_c__d.pdf"; filename*=UTF-8''a%22b%5Cc%0D%0Ad.pdf`;
    expect(await learnerDisposition(name)).toBe(`attachment; ${named}`);
    expect(await tutorDisposition(name, "submissionId=1&inline=1")).toBe(`inline; ${named}`);
  });

  it("keeps its other answers: sign-in, request, profile, submission, type and caching", async () => {
    // The learner's own download.
    session.mockResolvedValue(null);
    await expectError(learnerGet("submissionId=3"), 401, "Unauthorized");
    session.mockResolvedValue(LEARNER);
    await expectError(learnerGet("submissionId=0"), 400, "A valid submissionId or lessonId is required.");
    let pool = poolAnswers([]);
    await expectError(learnerGet("submissionId=3"), 404, "Profile not found.");
    expect(pool.calls.map((call) => call.params)).toEqual([["learner@example.test"]]);
    pool = learnerPool(null);
    await expectError(learnerGet("lessonId=lesson-1"), 404, "No submission yet.");
    expect(pool.calls.map((call) => call.params)).toEqual([["learner@example.test"], [5, "lesson-1"]]);
    pool = learnerPool(stored("notes.txt", "text/plain"));
    await expectFile(learnerGet("submissionId=3"), "text/plain");
    expect(pool.calls.map((call) => call.params)).toEqual([["learner@example.test"], [5, 3]]);
    learnerPool(stored("notes", ""));
    await expectFile(learnerGet("submissionId=3"), "application/octet-stream");

    // The tutor's download and inline view.
    session.mockResolvedValue(null);
    await expectError(tutorGet("submissionId=1"), 401, "Unauthorized");
    session.mockResolvedValue({ user: { id: "x", role: "tutor" } });
    await expectError(tutorGet("submissionId=1"), 401, "Unauthorized");
    session.mockResolvedValue({ user: { id: "9", role: "employee" } });
    await expectError(tutorGet("submissionId=1"), 403, "Forbidden");
    session.mockResolvedValue(TUTOR);
    await expectError(tutorGet("submissionId=abc"), 400, "A valid submissionId is required.");
    pool = tutorPool(null);
    await expectError(tutorGet("submissionId=1"), 404, "Submission not found.");
    expect(pool.calls.map((call) => call.params)).toEqual([[1, false, 7, null]]);
    tutorPool(stored("essay.pdf"));
    await expectFile(tutorGet("submissionId=1&inline=1"), "application/pdf");
    tutorPool(stored("essay", ""));
    await expectFile(tutorGet("submissionId=1"), "application/octet-stream");
  });
});
