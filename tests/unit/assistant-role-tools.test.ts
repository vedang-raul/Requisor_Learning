jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/courses/course-catalog", () => ({
  getCourses: jest.fn(),
  validateCourse: jest.fn(),
  findLessonLocation: jest.fn(),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { db } from "@/lib/server/db";
import { getCourses } from "@/lib/courses/course-catalog";
import { manageReach, manageSql, reachParams } from "@/lib/server/course-scope";
import { runAssistantTool, toolsForRole, type ToolContext } from "@/lib/assistant/assistant-tools";

const mockQuery = db.query as jest.Mock;
const mockCourses = getCourses as jest.Mock;
const run = async (name: string, args: unknown, ctx: ToolContext) => JSON.parse((await runAssistantTool(name, JSON.stringify(args), ctx)).content);
const action = async (name: string, args: unknown, ctx: ToolContext) => (await runAssistantTool(name, JSON.stringify(args), ctx)).action;

const student: ToolContext = { userId: 4, role: "employee", universityId: 1 };
const tutor: ToolContext = { userId: 7, role: "tutor", universityId: 1 };
const uniAdmin: ToolContext = { userId: 9, role: "admin", universityId: 1, superAdmin: false };
const superAdmin: ToolContext = { userId: 130, role: "admin", universityId: null, superAdmin: true };

beforeEach(() => { jest.clearAllMocks(); mockQuery.mockResolvedValue({ rows: [] }); });

describe("each role gets the tools for its job", () => {
  const names = (role: "employee" | "tutor" | "admin") => toolsForRole(role).map((t) => t.function.name);
  it("learners can check their progress; tutors their insights, comments and video edits; admins their people", () => {
    expect(names("employee")).toContain("get_my_progress");
    expect(names("tutor")).toEqual(expect.arrayContaining(["get_course_insights", "list_lesson_comments", "list_video_edits"]));
    expect(names("tutor")).not.toContain("list_people");
    expect(names("admin")).toEqual(expect.arrayContaining(["get_university_overview", "list_people", "propose_review_person", "propose_assign_tutor", "get_course_insights"]));
    expect(names("employee")).not.toContain("list_people");
  });
});

describe("video edits say which course they're for", () => {
  it("returns the course title and a YouTube link", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1, title: "Intro", status: "ready", course_slug: "sql", course_title: "SQL Basics", youtube_video_id: "dQw4w9WgXcQ" }] });
    const out = await run("list_video_edits", {}, tutor);
    expect(out.jobs[0]).toMatchObject({ course_title: "SQL Basics", youtube_url: "https://youtu.be/dQw4w9WgXcQ" });
    expect(mockQuery.mock.calls[0][1]).toEqual([7, null]);
  });
});

describe("course insights protect small groups", () => {
  it("withholds learner numbers under 5 learners", async () => {
    mockCourses.mockResolvedValue([{ slug: "sql", title: "SQL Basics", lessons: [{ id: "sql-1", title: "One", published: true }] }]);
    mockQuery
      .mockResolvedValueOnce({ rows: [{ enrolled: "3", started: "3", active_week: "2", finished: "1" }] })
      .mockResolvedValueOnce({ rows: [{ lesson_id: "sql-1", completed: "1", viewed: "3" }] })
      .mockResolvedValueOnce({ rows: [{ waiting: "2", graded: "1", average: "80" }] });
    const out = await run("get_course_insights", { course_slug: "sql" }, tutor);
    expect(out.learners.withheld).toMatch(/Fewer than 5/);
    expect(out.lessons).toBeUndefined();
    expect(out.assignments).toEqual({ waiting_to_be_graded: 2, graded: 1, average_mark_percent: null });
  });

  it("only reaches courses the tutor manages", async () => {
    mockCourses.mockResolvedValue([]);
    expect((await run("get_course_insights", { course_slug: "someone-elses" }, tutor)).error).toMatch(/not found/);
  });
});

describe("admins only see their own university", () => {
  it("scopes the people list to a university admin's university", async () => {
    await run("list_people", { filter: "pending" }, uniAdmin);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain("u.university_id = $1");
    expect(params[0]).toBe(1);
  });

  it("refuses to review someone at another university", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 50, name: "X", email: "x@other.edu", role: "employee", university_id: 2, university_status: "pending", requested_role: null, university: "Other U" }] });
    expect((await run("propose_review_person", { user_id: 50, decision: "approve" }, uniAdmin)).error).toMatch(/isn't at your university/);
  });

  it("proposes approving someone who is waiting", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 51, name: "Ana", email: "ana@uni.edu", role: "employee", university_id: 1, university_status: "pending", requested_role: null, university: "MSOE" }] });
    expect(await action("propose_review_person", { user_id: 51, decision: "approve" }, uniAdmin)).toMatchObject({ kind: "review_person", userId: 51, decision: "approve" });
  });
});

// The submission tools reach what the grading pages reach (plan task F2c3-N4): the courses a person
// owns, plus the ones manageReach gives them, which are every course of a university admin's
// university and every course for a super admin. They used to take the admin role alone as "reach
// everything", so a university admin read every university's learners' names, marks and briefs.
const TOOLS_SOURCE = join(__dirname, "..", "..", "src", "lib", "assistant", "assistant-tools.ts");
const EQUALITY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
]);
type RoleCheck = { readonly tool: string; readonly line: number };
type RowFilter = { readonly courseJoin?: string; readonly where?: string };

// The rows each submission query keeps, as the grading routes keep them: the course is the
// submission's own, and the person owns it or manageReach reaches it. A list also filters by type
// and status, each its own AND term.
const COURSE_JOIN = "c.slug = s.course_slug";
const LIST_FILTER: RowFilter = {
  courseJoin: COURSE_JOIN,
  where: [
    `(c.owner_user_id = $1 OR ${manageSql("c", 2, 3)})`,
    "($4::text IS NULL OR s.source = $4)",
    "($5 = 'all' OR ($5 = 'needs_checking' AND g.submission_id IS NULL) OR ($5 = 'checked' AND g.submission_id IS NOT NULL))",
  ].join(" AND "),
};
const ONE_FILTER: RowFilter = { courseJoin: COURSE_JOIN, where: `s.id = $1 AND (c.owner_user_id = $2 OR ${manageSql("c", 3, 4)})` };

/** The query text and parameters of the first database call since the mocks were cleared. */
function sent(): { readonly sql: string; readonly params: readonly unknown[] } {
  const [sql, params] = mockQuery.mock.calls[0];
  return { sql: String(sql), params };
}

/** The $N placeholders a query names, each once, in order. */
const placeholders = (sql: string): readonly number[] =>
  [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);

/**
 * What decides which rows a submission query returns, whitespace squeezed: the condition that joins
 * the course to the submission, and the main WHERE. That is the last WHERE, because get_submission
 * and propose_grade count rubric criteria in a subquery with a WHERE of its own. Each is compared
 * whole: with an AND turned into an OR, a NOT in front of the scope, or the course no longer joined
 * to the submission, the scope's fragment and every parameter stay the same while the scope stops
 * limiting the rows.
 */
function rowFilter(sql: string): RowFilter {
  const flat = sql.replace(/\s+/g, " ");
  return {
    courseJoin: / JOIN courses c ON (.+?) (?:LEFT JOIN|JOIN|WHERE) /.exec(flat)?.[1],
    where: flat.split(" WHERE ").at(-1)?.split(" ORDER BY ")[0].trim(),
  };
}

/** An expression without the parentheses, type assertions and non-null marks around it. */
function unwrap(expression: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)
    || ts.isTypeAssertionExpression(expression) || ts.isNonNullExpression(expression)
    ? unwrap(expression.expression)
    : expression;
}

/** Whether an expression reads a role: ctx.role, ctx["role"] or a bare role. */
function isRole(expression: ts.Expression): boolean {
  const side = unwrap(expression);
  return (ts.isPropertyAccessExpression(side) && side.name.text === "role")
    || (ts.isElementAccessExpression(side) && ts.isStringLiteralLike(side.argumentExpression) && side.argumentExpression.text === "role")
    || (ts.isIdentifier(side) && side.text === "role");
}

/** Whether an expression is the string "admin". */
function isAdmin(expression: ts.Expression): boolean {
  const side = unwrap(expression);
  return ts.isStringLiteralLike(side) && side.text === "admin";
}

/** Whether a node checks a role against "admin": a comparison either way round, negated or not, or a switch case. */
function checksRoleAgainstAdmin(node: ts.Node): boolean {
  if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
    return (isRole(node.left) && isAdmin(node.right)) || (isAdmin(node.left) && isRole(node.right));
  }
  return ts.isCaseClause(node) && isAdmin(node.expression) && isRole(node.parent.parent.expression);
}

/** The name an entry of TOOLS gives itself; undefined for any other node. */
function toolName(node: ts.Node): string | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const name = node.properties.find((property): property is ts.PropertyAssignment =>
    ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "name");
  return name && ts.isStringLiteral(name.initializer) ? name.initializer.text : undefined;
}

/** Every check of a role against "admin" under a node, with the tool it sits in and its line. */
function roleChecks(node: ts.Node, source: ts.SourceFile, tool: string): readonly RoleCheck[] {
  const here = toolName(node) ?? tool;
  const own: readonly RoleCheck[] = checksRoleAgainstAdmin(node)
    ? [{ tool: here, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 }]
    : [];
  return [...own, ...node.getChildren(source).flatMap((child) => roleChecks(child, source, here))];
}

describe("the assistant's submission tools reach only the courses a person manages or owns", () => {
  it("a university admin's submission list reaches only their university's courses and their own", async () => {
    await run("list_submissions", {}, uniAdmin);
    const { sql, params } = sent();
    expect(params).toEqual([9, false, 1, null, "all"]);
    expect(rowFilter(sql)).toEqual(LIST_FILTER);
    expect(sql).not.toContain("$1::boolean OR c.owner_user_id");
  });

  it("a super admin's submission list still reaches every course", async () => {
    await run("list_submissions", {}, superAdmin);
    const { sql, params } = sent();
    expect(params).toEqual([130, true, null, null, "all"]);
    expect(rowFilter(sql)).toEqual(LIST_FILTER);
  });

  it("a tutor's submission list reaches only the courses they own", async () => {
    await run("list_submissions", {}, tutor);
    const { sql, params } = sent();
    expect(params).toEqual([7, false, null, null, "all"]);
    expect(rowFilter(sql)).toEqual(LIST_FILTER);
  });

  // The scope takes $1 to $3, so the filters moved up one place each.
  it("filters a submission list by type and status with the two parameters after the scope", async () => {
    await run("list_submissions", { type: "ai", status: "checked" }, uniAdmin);
    const { sql, params } = sent();
    expect(params).toEqual([9, false, 1, "ai", "checked"]);
    expect(rowFilter(sql)).toEqual(LIST_FILTER);
  });

  it("a university admin can't open a submission outside the courses they manage", async () => {
    expect(await run("get_submission", { submission_id: 77 }, uniAdmin)).toEqual({ error: "Submission not found." });
    const { sql, params } = sent();
    expect(params).toEqual([77, 9, false, 1]);
    expect(rowFilter(sql)).toEqual(ONE_FILTER);
  });

  // The card would show the learner's name and the lesson before anyone confirms it.
  it("a university admin gets no grade card for a submission outside the courses they manage", async () => {
    const result = await runAssistantTool("propose_grade", JSON.stringify({ submission_id: 77, points: 80 }), uniAdmin);
    expect(result.action).toBeUndefined();
    expect(JSON.parse(result.content)).toEqual({ error: "Submission not found." });
    const { sql, params } = sent();
    expect(params).toEqual([77, 9, false, 1]);
    expect(rowFilter(sql)).toEqual(ONE_FILTER);
  });

  it("every submission tool scopes like the grading pages, for every role", async () => {
    // Each tool, arguments that take it to its query, the parameters it should send around the scope
    // (the person's id, then reachParams(manageReach(...)), the values the grading routes scope by),
    // and the rows its query should keep, the same for every role.
    const tools = [
      { name: "list_submissions", args: { type: "tutor", status: "needs_checking" }, params: (scope: readonly unknown[]) => [...scope, "tutor", "needs_checking"], filter: LIST_FILTER },
      { name: "get_submission", args: { submission_id: 5 }, params: (scope: readonly unknown[]) => [5, ...scope], filter: ONE_FILTER },
      { name: "propose_grade", args: { submission_id: 5, points: 80 }, params: (scope: readonly unknown[]) => [5, ...scope], filter: ONE_FILTER },
    ];
    const cases = Object.entries({ tutor, uniAdmin, superAdmin })
      .flatMap(([who, ctx]) => tools.map((tool) => ({ label: `${tool.name} as ${who}`, ctx, tool })));
    for (const { ctx, tool } of cases) await runAssistantTool(tool.name, JSON.stringify(tool.args), ctx);
    // One query per run, so the calls line up with the cases.
    expect(mockQuery).toHaveBeenCalledTimes(cases.length);
    const results = cases.map(({ label, ctx, tool }, i) => {
      const [sql, params] = mockQuery.mock.calls[i];
      return {
        label,
        seen: { params, placeholders: placeholders(String(sql)), filter: rowFilter(String(sql)) },
        wanted: {
          params: tool.params([ctx.userId, ...reachParams(manageReach(ctx))]),
          // The highest $N is the number of parameters and every $1 to $N appears: none left out, none extra.
          placeholders: Array.from({ length: params.length }, (_, n) => n + 1),
          filter: tool.filter,
        },
      };
    });
    expect(Object.fromEntries(results.map(({ label, seen }) => [label, seen])))
      .toEqual(Object.fromEntries(results.map(({ label, wanted }) => [label, wanted])));
  });

  // It reads the syntax tree, so text in a comment or a string never counts. It lists every check of
  // a role against "admin" in the file, not only those inside a query's arguments, so a reach kept in
  // a variable or chosen by a condition (the shape find_lessons uses to pick the learners' query) is
  // found too. The one check that is not a reach is allowed by name: propose_open_page keeps the
  // admin panel's pages for admins. Finding exactly that one also shows the scan reached the tools;
  // a new check fails here until a review names it.
  it("no assistant tool uses the admin role alone as its reach", () => {
    const source = ts.createSourceFile(TOOLS_SOURCE, readFileSync(TOOLS_SOURCE, "utf8"), ts.ScriptTarget.Latest, true);
    expect(roleChecks(source, source, "outside the tools")).toEqual([{ tool: "propose_open_page", line: expect.any(Number) }]);
  });

  it("describes an admin's submission list as the courses they manage", () => {
    const description = toolsForRole("admin").find((tool) => tool.function.name === "list_submissions")?.function.description;
    expect(description).toContain("(admins: the courses they manage)");
    expect(description).not.toContain("admins: all");
  });
});

describe("assigning tutors is for the super admin", () => {
  it("refuses a university admin", async () => {
    expect((await run("propose_assign_tutor", { course_slug: "sql", tutor: "Ada" }, uniAdmin)).error).toMatch(/super admin/);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("proposes the assignment for the super admin", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ title: "SQL Basics", university_id: 1, owner_user_id: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 5, name: "Ada Lovelace", email: "ada@uni.edu" }] });
    expect(await action("propose_assign_tutor", { course_slug: "sql", tutor: "Ada" }, superAdmin)).toMatchObject({ kind: "assign_tutor", tutorId: 5, courseTitle: "SQL Basics" });
  });

  it("asks which tutor when the name is ambiguous", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ title: "SQL Basics", university_id: null, owner_user_id: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 5, name: "Ada A", email: "a@x.io" }, { id: 6, name: "Ada B", email: "b@x.io" }] });
    expect((await run("propose_assign_tutor", { course_slug: "sql", tutor: "Ada" }, superAdmin)).error).toMatch(/Several tutors/);
  });
});

describe("opening pages respects roles", () => {
  it("keeps admin pages for admins, and super-admin tabs for the super admin", async () => {
    expect((await run("propose_open_page", { page: "admin_people" }, tutor)).error).toMatch(/only for admins/);
    expect((await run("propose_open_page", { page: "admin_activity" }, uniAdmin)).error).toMatch(/super admins/);
    expect(await action("propose_open_page", { page: "admin_activity" }, superAdmin)).toMatchObject({ href: "/app/admin/?tab=activity" });
    expect(await action("propose_open_page", { page: "profile" }, student)).toMatchObject({ href: "/app/settings/" });
  });
});

describe("finding the course the user names", () => {
  const course = (slug: string, title: string, lessons = 1) => ({ slug, title, published: false, tutorName: "T", lessons: Array.from({ length: lessons }, (_, i) => ({ id: `${slug}-${i}`, title: `L${i}`, published: true, youtubeId: "" })) });
  const many = [...Array.from({ length: 30 }, (_, i) => course(`c${i}`, `Course ${i}`)), course("voice-generated-course", "voice generated course", 3), course("product-management", "Product Management", 29)];

  it("finds it by name among many courses, with its lessons", async () => {
    mockCourses.mockResolvedValue(many);
    const out = await run("list_my_courses", { search: "voice generated" }, superAdmin);
    expect(out.matches).toHaveLength(1);
    expect(out.matches[0]).toMatchObject({ title: "voice generated course", lesson_count: 3 });
  });

  it("says when nothing matches instead of picking another course", async () => {
    mockCourses.mockResolvedValue(many);
    const out = await run("list_my_courses", { search: "underwater basket weaving" }, superAdmin);
    expect(out.matches).toEqual([]);
    expect(out.note).toMatch(/never answer about a different course/);
  });

  it("lists every course compactly when there are many, not just the first 25", async () => {
    mockCourses.mockResolvedValue(many);
    const out = await run("list_my_courses", {}, superAdmin);
    expect(out.total_courses).toBe(32);
    expect(out.courses.map((c: { title: string }) => c.title)).toContain("voice generated course");
  });
});
