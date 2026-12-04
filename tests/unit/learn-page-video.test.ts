// The lesson page's one VideoEmbed (plan task 4.2.15, D5). Lessons switch through the page's search
// params, and Next keeps a page's state across those (fact 4), so the element is keyed by the lesson:
// each lesson gets a fresh VideoEmbed, and an uploaded video a fresh player and session. The id and
// the media go in as the page holds them, since a key or a media object made on each render would
// read as a new lesson or a changed video every time (security review F2b: note 1 for the key, and
// its follow-up for 4.2.15 for media). The title and onEnded the page already passed are pinned too,
// since the uploaded video now rests on them: the title is its accessible name, and onEnded is how
// its end completes the lesson. The page is parsed with typescript, as player-boundary.test.ts
// parses the player, and the attributes are compared as written, so a copy such as
// media={{ ...lesson.media }} fails, as do a second VideoEmbed and one made any other way. Each rule
// is shown to fail on a fixture.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "learn", "page.tsx");
const NAME = "VideoEmbed";
// Attributes the element must carry, each once, with its value as written: the three this task adds,
// and the two it already had that the uploaded video now rests on.
type Wanted = readonly (readonly [attribute: string, written: string])[];
const ADDED: Wanted = [
  ["key", "lesson.id"],
  ["lessonId", "lesson.id"],
  ["media", "lesson.media"],
];
const KEPT: Wanted = [
  ["title", "lesson.title"],
  ["onEnded", "onVideoEnded"],
];

const parse = (name: string, text: string): ts.SourceFile =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Every node under root, root included, in source order. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

type JsxTagged = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const isJsxTagged = (node: ts.Node): node is JsxTagged => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);

/** Whether an identifier is an import's name or a JSX tag, the only places the page may name VideoEmbed. */
function isImportOrTag(node: ts.Identifier): boolean {
  const { parent } = node;
  return ts.isImportSpecifier(parent)
    || ((isJsxTagged(parent) || ts.isJsxClosingElement(parent)) && parent.tagName === node);
}

/** An attribute's value as written: what its braces hold, a string with its quotes, or nothing for a bare name. */
function writtenValue(attribute: ts.JsxAttribute, source: ts.SourceFile): string {
  const value = attribute.initializer;
  if (value === undefined) return "";
  return ts.isJsxExpression(value) ? value.expression?.getText(source) ?? "" : value.getText(source);
}

/** What breaks the page's rule for its VideoEmbed, with the wanted attributes; empty when it keeps it. */
function embedProblems(source: ts.SourceFile, wanted: Wanted = ADDED): readonly string[] {
  const nodes = nodesOf(source);
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  // A call such as createElement(VideoEmbed, ...), or the name copied, would make an element this can't read.
  const strays = nodes.filter(ts.isIdentifier).filter((node) => node.text === NAME && !isImportOrTag(node))
    .map((node) => `names ${NAME} outside a JSX tag on line ${lineOf(node)}`);
  const elements = nodes.filter(isJsxTagged).filter((element) => element.tagName.getText(source) === NAME);
  if (elements.length !== 1) return [...strays, `has ${elements.length} ${NAME} elements, not one`];
  const { properties } = elements[0].attributes;
  const writtenAs = (name: string): readonly string[] => properties.filter(ts.isJsxAttribute)
    .filter((attribute) => attribute.name.getText(source) === name)
    .map((attribute) => `{${writtenValue(attribute, source)}}`);
  return [
    ...strays,
    // A spread could carry another key or media past the attributes read below.
    ...properties.filter(ts.isJsxSpreadAttribute).map((spread) => `spreads ${spread.getText(source)} into it`),
    ...wanted.flatMap(([name, written]) => {
      const found = writtenAs(name);
      return found.length === 1 && found[0] === `{${written}}` ? []
        : [`writes ${name} as ${found.length === 0 ? "nothing" : found.join(" and ")}, not {${written}}`];
    }),
  ];
}

describe("the learn page's VideoEmbed", () => {
  it("the only VideoEmbed has key={lesson.id}, lessonId={lesson.id} and media={lesson.media}", () => {
    expect(embedProblems(parse(PAGE, readFileSync(PAGE, "utf8")))).toEqual([]);
  });

  it("the only VideoEmbed still passes title={lesson.title} and onEnded={onVideoEnded}", () => {
    expect(embedProblems(parse(PAGE, readFileSync(PAGE, "utf8")), KEPT)).toEqual([]);
  });
});

describe("the check itself", () => {
  const IMPORT = 'import { VideoEmbed } from "@/components/lesson/video-embed";';
  /** A page that renders the given JSX from its fifth line on, under the given import. */
  const page = (jsx: string, imports = IMPORT): ts.SourceFile =>
    parse(PAGE, [imports, "export function LearnView() {", "  return (", "    <div>", `      ${jsx}`, "    </div>", "  );", "}"].join("\n"));
  const RIGHT = "<VideoEmbed key={lesson.id} youtubeId={lesson.youtubeId} title={lesson.title} lessonId={lesson.id} media={lesson.media}"
    + " onEnded={onVideoEnded} />";

  it("accepts the element as the page writes it, whether it closes itself or not", () => {
    expect(embedProblems(page(RIGHT))).toEqual([]);
    expect(embedProblems(page(RIGHT), KEPT)).toEqual([]);
    expect(embedProblems(page("<VideoEmbed key={lesson.id} lessonId={lesson.id} media={lesson.media}></VideoEmbed>"))).toEqual([]);
  });

  it.each([
    ["without a key", "<VideoEmbed lessonId={lesson.id} media={lesson.media} />", ["writes key as nothing, not {lesson.id}"]],
    ["keyed by its media", "<VideoEmbed key={JSON.stringify(lesson.media)} lessonId={lesson.id} media={lesson.media} />",
      ["writes key as {JSON.stringify(lesson.media)}, not {lesson.id}"]],
    ["with a copy of the media", "<VideoEmbed key={lesson.id} lessonId={lesson.id} media={{ ...lesson.media }} />",
      ["writes media as {{ ...lesson.media }}, not {lesson.media}"]],
    ["with the id through an optional chain", "<VideoEmbed key={lesson.id} lessonId={lesson?.id} media={lesson.media} />",
      ["writes lessonId as {lesson?.id}, not {lesson.id}"]],
    ["with media given twice", "<VideoEmbed key={lesson.id} lessonId={lesson.id} media={lesson.media} media={{ ...lesson.media }} />",
      ["writes media as {lesson.media} and {{ ...lesson.media }}, not {lesson.media}"]],
    ["with a spread", "<VideoEmbed {...videoProps} key={lesson.id} lessonId={lesson.id} media={lesson.media} />",
      ["spreads {...videoProps} into it"]],
    ["beside a second one", `${RIGHT}\n${RIGHT}`, ["has 2 VideoEmbed elements, not one"]],
    ["made through createElement", "{createElement(VideoEmbed, { key: lesson.id, lessonId: lesson.id, media: lesson.media })}",
      ["names VideoEmbed outside a JSX tag on line 5", "has 0 VideoEmbed elements, not one"]],
  ])("refuses a VideoEmbed %s", (_label, jsx, problems) => {
    expect(embedProblems(page(jsx))).toEqual(problems);
  });

  // The three attributes this task adds are all there, so only the title and onEnded check sees these.
  it.each([
    ["without its onEnded", "<VideoEmbed key={lesson.id} title={lesson.title} lessonId={lesson.id} media={lesson.media} />",
      ["writes onEnded as nothing, not {onVideoEnded}"]],
    ["titled by its course",
      "<VideoEmbed key={lesson.id} title={course.title} lessonId={lesson.id} media={lesson.media} onEnded={onVideoEnded} />",
      ["writes title as {course.title}, not {lesson.title}"]],
  ])("refuses a VideoEmbed %s", (_label, jsx, problems) => {
    expect(embedProblems(page(jsx))).toEqual([]);
    expect(embedProblems(page(jsx), KEPT)).toEqual(problems);
  });

  it("refuses a VideoEmbed imported under another name, which it can't find", () => {
    const renamed = 'import { VideoEmbed as Embed } from "@/components/lesson/video-embed";';
    expect(embedProblems(page("<Embed key={lesson.id} lessonId={lesson.id} media={lesson.media} />", renamed)))
      .toEqual(["has 0 VideoEmbed elements, not one"]);
  });
});
