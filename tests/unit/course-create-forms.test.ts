// The New category / course forms on the tutor's and the admin's pages (board row COURSE-L1) make a
// new course's web address (slug) and first tag with the shared helpers in new-course.ts, so a title
// over 50 characters still makes a course the course check accepts, and the admin's form caps its
// title and tagline as the tutor's does. The store names each further create attempt ("demo-2")
// with new-course.ts as well. Jest renders no page and the store is a React provider, so the lines
// are pinned by parsing each file with typescript (fixtures/page-ast), values compared as written,
// runs of white space made one space. Each check is also shown to fail on the file with one change.
import { join } from "node:path";
import * as ts from "typescript";
import { attributesNamed, functionNamed, importedNames, mutated, nodesOf, parsePage, tagged, written, writtenValue } from "./fixtures/page-ast";

const APP = join(__dirname, "..", "..", "src", "app", "app");
const TUTOR_PAGE = join(APP, "tutor", "page.tsx");
const ADMIN_PAGE = join(APP, "admin", "page.tsx");
const STORE = join(__dirname, "..", "..", "src", "lib", "store.tsx");
const HELPERS = "@/lib/courses/new-course";
const HELPERS_IMPORT = `import { courseSlugFromTitle, courseTagFromTitle } from "${HELPERS}";\n`;
const STORE_IMPORT = `import { courseSlugAttempt } from "${HELPERS}";\n`;

/** What a page's CourseForm sends as a new course's slug and tags, the maxLength of its first two Inputs (title and tagline), and what the page imports from new-course, all as written. */
function createForm(source: ts.SourceFile) {
  const form = functionNamed(source, source, "CourseForm");
  const sent = (name: string): readonly string[] => nodesOf(form)
    .filter(ts.isPropertyAssignment)
    .filter((property) => property.name.getText(source) === name)
    .map((property) => written(property.initializer, source));
  return {
    slug: sent("slug"),
    tags: sent("tags"),
    caps: tagged(form, source, "Input").slice(0, 2)
      .map((input) => attributesNamed(input, "maxLength", source).map((attribute) => writtenValue(attribute, source)).join(" and ")),
    helpers: importedNames(source, HELPERS),
  };
}

/** What the store's upsertCourse names each create attempt, and what the store imports from new-course, as written. */
function createAttempts(source: ts.SourceFile) {
  const upsert = functionNamed(source, source, "upsertCourse");
  return {
    slug: nodesOf(upsert)
      .filter(ts.isVariableDeclaration)
      .filter((declaration) => declaration.name.getText(source) === "slug")
      .map((declaration) => (declaration.initializer === undefined ? "" : written(declaration.initializer, source))),
    helpers: importedNames(source, HELPERS),
  };
}

const TUTOR_FORM = {
  slug: ["courseSlugFromTitle(cleanTitle) || `course-${Date.now()}`"],
  tags: ["[courseTagFromTitle(cleanTitle)]"],
  caps: ["160", "400"],
  helpers: ["courseSlugFromTitle", "courseTagFromTitle"],
};

const ADMIN_FORM = {
  slug: ["courseSlugFromTitle(title) || `course-${Date.now()}`"],
  tags: ["[courseTagFromTitle(title)]"],
  caps: ["160", "400"],
  helpers: ["courseSlugFromTitle", "courseTagFromTitle"],
};

describe("the New category / course forms", () => {
  it("the tutor's create form makes its slug and tag with the shared helpers", () => {
    expect(createForm(parsePage(TUTOR_PAGE))).toEqual(TUTOR_FORM);
  });

  it("the admin's create form makes its slug and tag with the shared helpers and caps its title and tagline like the tutor's", () => {
    expect(createForm(parsePage(ADMIN_PAGE))).toEqual(ADMIN_FORM);
  });

  it("each check fails on a form that copies the title into its tag again", () => {
    // The tag copied from the whole title, as before.
    expect(createForm(mutated(TUTOR_PAGE, [["tags: [courseTagFromTitle(cleanTitle)]", "tags: [cleanTitle]"]])).tags).toEqual(["[cleanTitle]"]);
    expect(createForm(mutated(ADMIN_PAGE, [["tags: [courseTagFromTitle(title)]", "tags: [title.trim()]"]])).tags).toEqual(["[title.trim()]"]);
    // The slug written out again, without the import.
    const inline = 'cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")';
    const tutorInline = createForm(mutated(TUTOR_PAGE, [["courseSlugFromTitle(cleanTitle) ||", `${inline} ||`], [HELPERS_IMPORT, ""]]));
    expect([tutorInline.slug, tutorInline.helpers]).toEqual([[`${inline} || \`course-\${Date.now()}\``], []]);
    // The admin's caps taken off.
    expect(createForm(mutated(ADMIN_PAGE, [[" maxLength={160}", ""], [" maxLength={400}", ""]])).caps).toEqual(["", ""]);
  });
});

describe("the store's create attempts", () => {
  it("the store names each create attempt with the shared helper", () => {
    expect(createAttempts(parsePage(STORE))).toEqual({ slug: ["courseSlugAttempt(base, attempt)"], helpers: ["courseSlugAttempt"] });
    // The attempt's name written out again, as before, without the import.
    const inline = "attempt === 1 ? base : `${base.slice(0, 74)}-${attempt}`";
    expect(createAttempts(mutated(STORE, [["courseSlugAttempt(base, attempt);", `${inline};`], [STORE_IMPORT, ""]]))).toEqual({ slug: [inline], helpers: [] });
  });
});
