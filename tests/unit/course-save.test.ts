// A course save's error keeps the HTTP status it came with (plan task 3.2b1, decision 8), so the
// wizard's automatic save can tell a stale course, the course PUT's only 409, from any other failure
// (the upload mock's U6 j and its variant). The store is a React provider, which Jest in node doesn't
// render, so its request's throw is pinned by a parse of store.tsx, shown to fail on today's line and
// on a copy that drops the status. The message is the same as before, so nothing visible changes.
import { join } from "node:path";
import * as ts from "typescript";
import { CourseSaveError, failedSaveOutcome } from "@/lib/courses/course-save";
import { mutated, nodesOf, parsePage, written } from "./fixtures/page-ast";

const STORE = join(__dirname, "..", "..", "src", "lib", "store.tsx");
const MODULE = "@/lib/courses/course-save";
const MESSAGE = '"Couldn\'t save the course. Please try again."';
const THROW = `throw new CourseSaveError(data.error ?? ${MESSAGE}, response.status);`;

/** What breaks the store's rule: courseRequest throws one CourseSaveError with the response's status, imported from course-save. */
function storeProblems(source: ts.SourceFile): readonly string[] {
  const requests = nodesOf(source).filter(ts.isVariableDeclaration).filter((declaration) => declaration.name.getText(source) === "courseRequest");
  if (requests.length !== 1) return [`has ${requests.length} courseRequest declarations, not one`];
  const throws = nodesOf(requests[0]).filter(ts.isThrowStatement).map((statement) => written(statement, source));
  const imported = source.statements.filter(ts.isImportDeclaration).some(({ moduleSpecifier, importClause }) => {
    const names = importClause?.namedBindings;
    return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === MODULE && importClause?.isTypeOnly !== true
      && names !== undefined && ts.isNamedImports(names) && names.elements.some((element) => element.name.text === "CourseSaveError" && !element.isTypeOnly);
  });
  return [
    ...(throws.length === 1 && throws[0] === THROW ? [] : [`courseRequest throws ${throws.join(" and ") || "nothing"}, not ${THROW}`]),
    ...(imported ? [] : [`imports no CourseSaveError from ${MODULE}`]),
  ];
}

describe("a course save's error", () => {
  it("a save error keeps its message and HTTP status", () => {
    const error = new CourseSaveError("This course was changed since you opened it.", 409);
    expect(error).toBeInstanceOf(CourseSaveError);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("This course was changed since you opened it.");
    expect(error.status).toBe(409);
    expect(error.name).toBe("CourseSaveError");
    expect(new CourseSaveError("Couldn't save the course. Please try again.", 500).status).toBe(500);
  });

  it("only a 409 from the course save reads as stale", () => {
    expect(failedSaveOutcome(new CourseSaveError("Stale.", 409))).toBe("stale");
    for (const status of [0, 400, 401, 403, 404, 408, 410, 413, 422, 429, 500, 503]) {
      expect(failedSaveOutcome(new CourseSaveError("Refused.", status))).toBe("failed");
    }
    // A 409 that isn't the course save's error: a plain Error, or an object that only looks like one.
    expect(failedSaveOutcome(Object.assign(new Error("Stale."), { status: 409 }))).toBe("failed");
    expect(failedSaveOutcome({ name: "CourseSaveError", message: "Stale.", status: 409 })).toBe("failed");
    for (const thrown of [new TypeError("Failed to fetch"), "409", 409, null, undefined]) expect(failedSaveOutcome(thrown)).toBe("failed");
  });

  it("the store's course requests throw a CourseSaveError with the response's status", () => {
    expect(storeProblems(parsePage(STORE))).toEqual([]);
    // Today's line: a plain Error, which loses the status, and no import.
    const today = `throw new Error(data.error ?? ${MESSAGE});`;
    expect(storeProblems(mutated(STORE, [[THROW, today], [`import { CourseSaveError } from "${MODULE}";\n`, ""]]))).toEqual([
      `courseRequest throws ${today}, not ${THROW}`,
      `imports no CourseSaveError from ${MODULE}`,
    ]);
    // The status dropped.
    const statusless = `throw new CourseSaveError(data.error ?? ${MESSAGE});`;
    expect(storeProblems(mutated(STORE, [[THROW, statusless]]))).toEqual([`courseRequest throws ${statusless}, not ${THROW}`]);
  });
});
