// The three lesson lists' pictures and labels (plan task 4.4; the 4.0 mock's lists.html L1 and L2).
// Jest renders no page, so the lines that draw them are pinned by parsing each page with
// typescript, as learn-page-video.test.ts pins the learn page, and attributes are compared as
// written, runs of white space made one space. Each list draws its lesson picture through one
// LessonPicture with today's tile behind it, and the tutor's and admin's lists ask needsVideo, so
// a ready uploaded video, which course reads give the placeholder id, no longer reads as "No video
// yet" or "Needs video". Pictures stay hidden on phones (L1's note), so the course and admin
// wrappers are pinned as well. Each rule is also shown to fail on a fixture of today's lines, or
// on the built page with one change.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

const APP = join(__dirname, "..", "..", "src", "app", "app");
const COURSE_PAGE = join(APP, "course", "page.tsx");
const TUTOR_PAGE = join(APP, "tutor", "page.tsx");
const ADMIN_PAGE = join(APP, "admin", "page.tsx");
const PICTURE = "LessonPicture";
const PICTURE_MODULE = "@/components/course/lesson-picture";
const HELPERS = "@/lib/courses/lesson-list-video";

const parse = (path: string, text: string): ts.SourceFile => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const parsePage = (path: string): ts.SourceFile => parse(path, readFileSync(path, "utf8"));

/** The built page with each change made in turn. Each piece must occur once, so a later edit to the page can't quietly void a mutant. */
function mutated(path: string, changes: readonly (readonly [from: string, to: string])[]): ts.SourceFile {
  const text = changes.reduce((current, [from, to]) => {
    const count = current.split(from).length - 1;
    if (count !== 1) throw new Error(`${from} occurs ${count} times in ${path}, not once`);
    return current.replace(from, () => to);
  }, readFileSync(path, "utf8"));
  return parse(path, text);
}
/** The built page with two pieces, each found once, exchanged. */
const swapped = (path: string, one: string, other: string): ts.SourceFile => mutated(path, [[one, "@@swap@@"], [other, one], ["@@swap@@", other]]);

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
/** A node as written, with runs of white space made one space. */
const written = (node: ts.Node, source: ts.SourceFile): string => node.getText(source).replace(/\s+/g, " ");
/** The elements under root with this tag, opening or self-closing. */
const tagged = (root: ts.Node, source: ts.SourceFile, tag: string): readonly JsxTagged[] =>
  nodesOf(root).filter(isJsxTagged).filter((element) => element.tagName.getText(source) === tag);
const attributesNamed = (element: JsxTagged, name: string, source: ts.SourceFile): readonly ts.JsxAttribute[] =>
  element.attributes.properties.filter(ts.isJsxAttribute).filter((attribute) => attribute.name.getText(source) === name);

/** An attribute's value as written: what its braces hold, a string with its quotes, or nothing for a bare name. */
function writtenValue(attribute: ts.JsxAttribute, source: ts.SourceFile): string {
  const value = attribute.initializer;
  if (value === undefined) return "";
  return ts.isJsxExpression(value) ? (value.expression === undefined ? "" : written(value.expression, source)) : written(value, source);
}

function attributeProblems(element: JsxTagged, name: string, want: string, source: ts.SourceFile): readonly string[] {
  const found = attributesNamed(element, name, source).map((attribute) => writtenValue(attribute, source));
  return found.length === 1 && found[0] === want ? [] : [`writes ${name} as ${found.join(" and ") || "nothing"}, not ${want}`];
}

/** Whether the page imports name, under its own name, from module. */
function importsName(source: ts.SourceFile, name: string, module: string): boolean {
  return source.statements.filter(ts.isImportDeclaration).some(({ moduleSpecifier, importClause }) => {
    const names = importClause?.namedBindings;
    return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === module && names !== undefined && ts.isNamedImports(names)
      && names.elements.some((element) => element.propertyName === undefined && element.name.text === name);
  });
}

const importProblems = (source: ts.SourceFile, module: string, names: readonly string[]): readonly string[] =>
  names.filter((name) => !importsName(source, name, module)).map((name) => `imports no ${name} from ${module}`);

/** Whether an identifier is an import's name or a JSX tag, the only places a page may name LessonPicture. */
function isImportOrTag(node: ts.Identifier): boolean {
  const { parent } = node;
  return ts.isImportSpecifier(parent) || ((isJsxTagged(parent) || ts.isJsxClosingElement(parent)) && parent.tagName === node);
}

/** The element the given one sits in, or undefined at the top. */
function holderOf(element: JsxTagged): ts.JsxElement | undefined {
  // An opening tag's parent is its own element, so the search starts one level further up.
  let node: ts.Node = (ts.isJsxOpeningElement(element) ? element.parent : element).parent;
  while (!ts.isSourceFile(node) && !ts.isJsxElement(node)) node = node.parent;
  return ts.isJsxElement(node) ? node : undefined;
}

/** Whether a child draws nothing: white space between tags, or a {comment}. */
const drawsNothing = (child: ts.JsxChild): boolean =>
  (ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces) || (ts.isJsxExpression(child) && child.expression === undefined);

function wrapperProblems(element: JsxTagged, wrapper: string, source: ts.SourceFile): readonly string[] {
  const holder = holderOf(element);
  if (holder === undefined) return [`sits in nothing, not <div className=${wrapper}>`];
  const { openingElement } = holder;
  const tag = openingElement.tagName.getText(source);
  const classes = attributesNamed(openingElement, "className", source).map((attribute) => writtenValue(attribute, source));
  // It holds the picture alone: old picture code left beside it would draw a second picture in the same box.
  const itself: ts.Node = ts.isJsxOpeningElement(element) ? element.parent : element;
  const beside = holder.children.filter((child) => child !== itself && !drawsNothing(child));
  return [
    ...(tag === "div" && classes.length === 1 && classes[0] === wrapper ? []
      : [`sits in <${tag} className=${classes.join(" and ") || "nothing"}>, not <div className=${wrapper}>`]),
    ...beside.map((child) => `holds ${written(child, source)} beside ${PICTURE} in its wrapper`),
  ];
}

/** The fallback's expression, when the element writes it once, in braces. */
function fallbackOf(element: JsxTagged, source: ts.SourceFile): ts.Expression | undefined {
  const found = attributesNamed(element, "fallback", source);
  const value = found.length === 1 ? found[0].initializer : undefined;
  return value !== undefined && ts.isJsxExpression(value) ? value.expression : undefined;
}

const unwrapped = (expression: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(expression) ? unwrapped(expression.expression) : expression);

/** A choice of icons as written, a line per branch: "condition -> icon", then "else -> icon". */
function choicesOf(expression: ts.Expression, source: ts.SourceFile): readonly string[] {
  const bare = unwrapped(expression);
  return ts.isConditionalExpression(bare)
    ? [`${written(bare.condition, source)} -> ${written(unwrapped(bare.whenTrue), source)}`, ...choicesOf(bare.whenFalse, source)]
    : [`else -> ${written(bare, source)}`];
}

/** A tile as written, line by line: its opening tag, then each icon it may hold. White space and parentheses don't count. */
function tileOf(expression: ts.Expression, source: ts.SourceFile): readonly string[] {
  const bare = unwrapped(expression);
  if (!ts.isJsxElement(bare)) return [written(bare, source)];
  const held = bare.children.filter((child) => !drawsNothing(child))
    .flatMap((child) => (ts.isJsxExpression(child) && child.expression !== undefined ? choicesOf(child.expression, source) : [written(child, source)]));
  return [written(bare.openingElement, source), ...held];
}

/** R2: the fallback is today's tile, compared line by line, so a changed box, icon, class or condition shows. */
function fallbackProblems(element: JsxTagged, tile: readonly string[], source: ts.SourceFile): readonly string[] {
  const fallback = fallbackOf(element, source);
  if (fallback === undefined) return ["writes no fallback"];
  const drawn = tileOf(fallback, source);
  return Array.from({ length: Math.max(drawn.length, tile.length) }, (_, line) => [drawn[line] ?? "nothing", tile[line] ?? "nothing"])
    .filter(([found, want]) => found !== want)
    .map(([found, want]) => `draws ${found} in its fallback, not ${want}`);
}

/** How a page writes its one LessonPicture: values as written, and its fallback as tileOf reads it. */
type PictureWant = {
  readonly lesson: string;
  readonly className: string;
  readonly title?: string;
  readonly wrapper?: string;
  readonly tile: readonly string[];
};

/** R1 and R2: what breaks the page's rule for its LessonPicture, and the element when there is one. */
function pictureProblems(source: ts.SourceFile, want: PictureWant): { readonly problems: readonly string[]; readonly element?: JsxTagged } {
  // A call such as createElement(LessonPicture, ...) would make an element this can't read.
  const strays = nodesOf(source).filter(ts.isIdentifier).filter((node) => node.text === PICTURE && !isImportOrTag(node))
    .map((node) => `names ${PICTURE} outside a JSX tag on line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
  const head = [...importProblems(source, PICTURE_MODULE, [PICTURE]), ...strays];
  const elements = tagged(source, source, PICTURE);
  if (elements.length !== 1) return { problems: [...head, `has ${elements.length} ${PICTURE} elements, not one`] };
  const [element] = elements;
  return {
    element,
    problems: [
      ...head,
      // A spread could carry another lesson or look past the attributes read below.
      ...element.attributes.properties.filter(ts.isJsxSpreadAttribute).map((spread) => `spreads ${written(spread, source)} into it`),
      ...attributeProblems(element, "lesson", want.lesson, source),
      ...attributeProblems(element, "className", want.className, source),
      ...(want.title === undefined ? [] : attributeProblems(element, "title", want.title, source)),
      ...(want.wrapper === undefined ? [] : wrapperProblems(element, want.wrapper, source)),
      ...fallbackProblems(element, want.tile, source),
    ],
  };
}

/** R3: names a page must no longer hold anywhere, its imports included. */
const namesLeft = (source: ts.SourceFile, names: readonly string[]): readonly string[] =>
  names.filter((name) => nodesOf(source).some((node) => ts.isIdentifier(node) && node.text === name)).map((name) => `still names ${name}`);
/** R3: calls a page must no longer make, compared as written. */
const callsLeft = (source: ts.SourceFile, calls: readonly string[]): readonly string[] =>
  calls.filter((call) => nodesOf(source).some((node) => ts.isCallExpression(node) && written(node, source) === call)).map((call) => `calls ${call}`);

const COURSE_WANT: PictureWant = {
  lesson: "lesson",
  className: '"h-full w-full object-cover"',
  wrapper: '"relative hidden h-14 w-24 shrink-0 overflow-hidden rounded-lg sm:block"',
  // Today's gradient tile in the course's colour, with its icon per format (Change 5).
  tile: [
    '<div className={cn("flex h-full w-full items-center justify-center bg-gradient-to-br", course.cover)}>',
    'lesson.format === "reading" -> <FileText className="h-6 w-6 text-white/80" />',
    'lesson.format === "code-tutorial" -> <Terminal className="h-6 w-6 text-white/80" />',
    'else -> <PlayCircle className="h-6 w-6 text-white/80" />',
  ],
};

const coursePageProblems = (source: ts.SourceFile): readonly string[] =>
  [...pictureProblems(source, COURSE_WANT).problems, ...namesLeft(source, ["isPlaceholder", "youTubeThumb"])];

// The tile comes from today's lines, read when a test runs (Change 6 keeps today's span unchanged).
const TUTOR_WANT: Omit<PictureWant, "tile"> = {
  lesson: "lesson",
  className: '"h-8 w-14 shrink-0 rounded-md object-cover ring-1 ring-zinc-200"',
  title: 'isCode ? "Code tutorial" : isVideo ? "Video lesson" : "Reading lesson"',
};

/** Today's tutor tile: the span its row drew for a lesson with no picture, in today's lines below. */
function todaysTutorTile(): readonly string[] {
  const today = parse(TUTOR_PAGE, TUTOR_TODAY);
  const spans = nodesOf(today).filter(ts.isJsxElement)
    .filter((element) => element.openingElement.tagName.getText(today) === "span" && tagged(element, today, "BookOpen").length > 0);
  return spans.length === 1 ? tileOf(spans[0], today) : [`${spans.length} tiles in today's lines`];
}

/** What an element shows under: the left side of the && whose right side it is, as written, or nothing. */
function guardOf(element: ts.JsxElement, source: ts.SourceFile): string {
  const { parent } = element;
  return ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === element
    ? `${written(parent.left, source)} &&` : "nothing";
}

/** The elements whose text, trimmed, is exactly these words. */
const elementsSaying = (source: ts.SourceFile, words: string): readonly ts.JsxElement[] => nodesOf(source).filter(ts.isJsxElement)
  .filter((element) => element.children.map((child) => child.getText(source)).join("").trim() === words);

/** R4: the row's "No video yet" pill shows only under missingVideo. The wizard's hint says more, so it isn't counted. */
function noVideoPillProblems(source: ts.SourceFile): readonly string[] {
  const pills = elementsSaying(source, NO_VIDEO);
  if (pills.length !== 1) return [`has ${pills.length} ${NO_VIDEO} pills, not one`];
  const guard = guardOf(pills[0], source);
  return guard === "missingVideo &&" ? [] : [`shows ${NO_VIDEO} under ${guard}, not missingVideo &&`];
}

/** R4: the row's missingVideo, which shows "No video yet", is needsVideo's answer. */
function missingVideoProblems(source: ts.SourceFile): readonly string[] {
  const initializers = nodesOf(source).filter(ts.isVariableDeclaration).filter((declaration) => declaration.name.getText(source) === "missingVideo")
    .map((declaration) => (declaration.initializer === undefined ? "nothing" : written(declaration.initializer, source)));
  const ruled = initializers.length === 1 && initializers[0] === "needsVideo(lesson)";
  return [
    ...(ruled ? [] : [`writes missingVideo as ${initializers.join(" and ") || "nothing"}, not needsVideo(lesson)`]),
    ...importProblems(source, HELPERS, ["needsVideo"]),
  ];
}

const tutorPageProblems = (source: ts.SourceFile): readonly string[] => [
  ...pictureProblems(source, { ...TUTOR_WANT, tile: todaysTutorTile() }).problems,
  ...namesLeft(source, ["lessonThumbnail"]),
  ...callsLeft(source, ["isPlaceholder(lesson.youtubeId)"]),
  ...missingVideoProblems(source),
  ...noVideoPillProblems(source),
];

const ADMIN_WANT: PictureWant = {
  lesson: "l",
  className: '"h-full w-full object-cover"',
  wrapper: '"relative hidden h-10 w-16 shrink-0 overflow-hidden rounded-md sm:block"',
  // Today's grey tile and icons, with the Video icon for an uploaded video whose poster fails (Change 7).
  tile: [
    '<div className="flex h-full w-full items-center justify-center bg-zinc-200">',
    'l.format === "code-tutorial" -> <Terminal className="h-4 w-4 text-zinc-600" />',
    'l.format === "reading" -> <FileText className="h-4 w-4 text-zinc-600" />',
    'playsUploadedVideo(l) -> <Video className="h-4 w-4 text-zinc-600" />',
    'else -> <Youtube className="h-4 w-4 text-zinc-600" />',
  ],
};
const NO_VIDEO = "No video yet";
const UPLOADED_TILE = "playsUploadedVideo(l) ? <Video /> : <Youtube />";

/** R5: the "Needs video" Tag shows only under needsVideo(l). */
function needsVideoTagProblems(source: ts.SourceFile): readonly string[] {
  const tags = elementsSaying(source, "Needs video").filter((element) => element.openingElement.tagName.getText(source) === "Tag");
  if (tags.length !== 1) return [`has ${tags.length} Needs video tags, not one`];
  const guard = guardOf(tags[0], source);
  return guard === "needsVideo(l) &&" ? [] : [`tags Needs video under ${guard}, not needsVideo(l) &&`];
}

/** R5: the words are gone from the page, as text or as a string; comments aren't nodes, so they don't count. */
const saysNoVideo = (source: ts.SourceFile): boolean => nodesOf(source).some((node) => (ts.isJsxText(node) || ts.isStringLiteral(node)
  || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
  && node.text.includes(NO_VIDEO));

const rendersExpression = (source: ts.SourceFile, expression: string): boolean => nodesOf(source)
  .some((node) => ts.isJsxExpression(node) && node.expression !== undefined && written(node.expression, source) === expression);

/** An element's tag, its parentheses dropped, or the expression as written when it is no element. */
function tagOf(expression: ts.Expression, source: ts.SourceFile): string {
  const bare = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (ts.isJsxSelfClosingElement(bare)) return bare.tagName.getText(source);
  return ts.isJsxElement(bare) ? bare.openingElement.tagName.getText(source) : written(bare, source);
}

/** R6: an uploaded video whose poster fails gets the plain Video icon, not YouTube's logo (L2 b's note). */
function uploadedTileProblems(element: JsxTagged | undefined, source: ts.SourceFile): readonly string[] {
  const fallback = element === undefined ? undefined : fallbackOf(element, source);
  const choices = (fallback === undefined ? [] : nodesOf(fallback)).filter(ts.isConditionalExpression)
    .filter((choice) => written(choice.condition, source) === "playsUploadedVideo(l)")
    .map((choice) => `playsUploadedVideo(l) ? <${tagOf(choice.whenTrue, source)} /> : <${tagOf(choice.whenFalse, source)} />`);
  return choices.length === 1 && choices[0] === UPLOADED_TILE ? []
    : [`has ${choices.join(" and ") || "no playsUploadedVideo(l) choice"} in a LessonPicture fallback, not ${UPLOADED_TILE}`];
}

function adminPageProblems(source: ts.SourceFile): readonly string[] {
  const { problems, element } = pictureProblems(source, ADMIN_WANT);
  return [
    ...problems,
    ...callsLeft(source, ["youTubeThumb(l.youtubeId)", "isPlaceholder(l.youtubeId)"]),
    ...importProblems(source, HELPERS, ["adminLessonLine", "needsVideo", "playsUploadedVideo"]),
    ...needsVideoTagProblems(source),
    ...(rendersExpression(source, "adminLessonLine(l)") ? [] : ["renders no {adminLessonLine(l)}"]),
    ...(saysNoVideo(source) ? [`still says ${NO_VIDEO}`] : []),
    ...uploadedTileProblems(element, source),
  ];
}

// Today's lines at 7483954, from the import and the lesson row, wrapped so that they parse.
const COURSE_TODAY = [
  'import { cn, formatMinutes, isPlaceholder, youTubeThumb } from "@/lib/utils";',
  "export const row = (",
  '  <div className="relative hidden h-14 w-24 shrink-0 overflow-hidden rounded-lg sm:block">',
  "    {lesson.thumbnailUrl ? (",
  "      // eslint-disable-next-line @next/next/no-img-element",
  '      <img src={lesson.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" />',
  '    ) : lesson.format === "reading" ? (',
  '      <div className={cn("flex h-full w-full items-center justify-center bg-gradient-to-br", course.cover)}>',
  '        <FileText className="h-6 w-6 text-white/80" />',
  "      </div>",
  '    ) : lesson.format === "code-tutorial" ? (',
  '      <div className={cn("flex h-full w-full items-center justify-center bg-gradient-to-br", course.cover)}>',
  '        <Terminal className="h-6 w-6 text-white/80" />',
  "      </div>",
  "    ) : isPlaceholder(lesson.youtubeId) ? (",
  '      <div className={cn("flex h-full w-full items-center justify-center bg-gradient-to-br", course.cover)}>',
  '        <PlayCircle className="h-6 w-6 text-white/80" />',
  "      </div>",
  "    ) : (",
  "      // eslint-disable-next-line @next/next/no-img-element",
  '      <img src={youTubeThumb(lesson.youtubeId)} alt="" className="h-full w-full object-cover" loading="lazy" />',
  "    )}",
  "  </div>",
  ");",
].join("\n");

const TUTOR_TODAY = [
  'import { cn, extractYouTubeId, isPlaceholder, lessonThumbnail, PLACEHOLDER_VIDEO, youTubeThumb } from "@/lib/utils";',
  "export function Row() {",
  '  const isCode = lesson.format === "code-tutorial";',
  '  const isVideo = lesson.format !== "reading" && !isCode;',
  "  const missingVideo = isVideo && isPlaceholder(lesson.youtubeId);",
  "  return (",
  "    <li>",
  "      {lessonThumbnail(lesson) ? (",
  "        // eslint-disable-next-line @next/next/no-img-element",
  '        <img src={lessonThumbnail(lesson)!} alt="" title={isCode ? "Code tutorial" : isVideo ? "Video lesson" : "Reading lesson"} className="h-8 w-14 shrink-0 rounded-md object-cover ring-1 ring-zinc-200" loading="lazy" />',
  "      ) : (",
  '        <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", isCode ? "bg-emerald-50 text-emerald-600" : isVideo ? "bg-rose-50 text-rose-600" : "bg-sky-50 text-sky-600")} title={isCode ? "Code tutorial" : isVideo ? "Video lesson" : "Reading lesson"}>',
  '          {isCode ? <Terminal className="h-4 w-4" aria-hidden="true" /> : isVideo ? <Video className="h-4 w-4" aria-hidden="true" /> : <BookOpen className="h-4 w-4" aria-hidden="true" />}',
  "        </span>",
  "      )}",
  '      {missingVideo && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">No video yet</span>}',
  "    </li>",
  "  );",
  "}",
].join("\n");

// The middle dot between the length and the line is left out, which keeps this file ASCII.
const ADMIN_TODAY = [
  'import { cn, extractYouTubeId, formatMinutes, youTubeThumb, isPlaceholder } from "@/lib/utils";',
  "export const row = (",
  "  <div>",
  '    <div className="relative hidden h-10 w-16 shrink-0 overflow-hidden rounded-md sm:block">',
  "      {l.thumbnailUrl ? (",
  "        // eslint-disable-next-line @next/next/no-img-element",
  '        <img src={l.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" />',
  '      ) : l.format === "reading" || l.format === "code-tutorial" ? (',
  '        <div className="flex h-full w-full items-center justify-center bg-zinc-200">',
  '          {l.format === "code-tutorial" ? <Terminal className="h-4 w-4 text-zinc-600" /> : <FileText className="h-4 w-4 text-zinc-600" />}',
  "        </div>",
  "      ) : isPlaceholder(l.youtubeId) ? (",
  '        <div className="flex h-full w-full items-center justify-center bg-zinc-200"><Youtube className="h-4 w-4 text-zinc-600" /></div>',
  "      ) : (",
  "        // eslint-disable-next-line @next/next/no-img-element",
  '        <img src={youTubeThumb(l.youtubeId)} alt="" className="h-full w-full object-cover" loading="lazy" />',
  "      )}",
  "    </div>",
  '    <div className="min-w-0 flex-1">',
  '      <p className="text-[11px] text-zinc-500">',
  '        {formatMinutes(l.durationMin)} {l.format === "code-tutorial" ? "Code tutorial" : l.format === "reading" ? "Reading lesson" : isPlaceholder(l.youtubeId) ? "No video yet" : `youtu.be/${l.youtubeId}`}',
  "      </p>",
  "    </div>",
  '    {l.format === "code-tutorial" ? <Tag tone="accent">Code</Tag> : l.format === "reading" ? <Tag tone="accent">Reading</Tag> : isPlaceholder(l.youtubeId) && <Tag tone="warning">Needs video</Tag>}',
  "  </div>",
  ");",
].join("\n");

const NO_PICTURE = [`imports no ${PICTURE} from ${PICTURE_MODULE}`, `has 0 ${PICTURE} elements, not one`];

describe("the lesson lists' pictures and labels", () => {
  it("the course page draws each lesson's picture through LessonPicture, with today's tiles behind it", () => {
    expect(coursePageProblems(parsePage(COURSE_PAGE))).toEqual([]);
    expect(coursePageProblems(parse(COURSE_PAGE, COURSE_TODAY))).toEqual([...NO_PICTURE, "still names isPlaceholder", "still names youTubeThumb"]);
    // The built page with one change: the tile's icons exchanged, or old picture code left beside LessonPicture.
    const [fileText, terminal] = ['<FileText className="h-6 w-6 text-white/80" />', '<Terminal className="h-6 w-6 text-white/80" />'];
    expect(coursePageProblems(swapped(COURSE_PAGE, fileText, terminal))).toEqual([
      `draws lesson.format === "reading" -> ${terminal} in its fallback, not lesson.format === "reading" -> ${fileText}`,
      `draws lesson.format === "code-tutorial" -> ${fileText} in its fallback, not lesson.format === "code-tutorial" -> ${terminal}`,
    ]);
    const stray = '{lesson.thumbnailUrl && <img src={lesson.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" />}';
    expect(coursePageProblems(mutated(COURSE_PAGE, [[`<${PICTURE}`, `${stray}\n<${PICTURE}`]]))).toEqual([`holds ${stray} beside ${PICTURE} in its wrapper`]);
  });

  it("the tutor's list draws its picture through LessonPicture and says No video yet only when needsVideo says so", () => {
    expect(tutorPageProblems(parsePage(TUTOR_PAGE))).toEqual([]);
    expect(tutorPageProblems(parse(TUTOR_PAGE, TUTOR_TODAY))).toEqual([
      ...NO_PICTURE,
      "still names lessonThumbnail",
      "calls isPlaceholder(lesson.youtubeId)",
      "writes missingVideo as isVideo && isPlaceholder(lesson.youtubeId), not needsVideo(lesson)",
      `imports no needsVideo from ${HELPERS}`,
    ]);
    // The built page with one change: the tile's icons exchanged, or the pill on the placeholder rule again.
    const [terminal, video] = ['<Terminal className="h-4 w-4" aria-hidden="true" />', '<Video className="h-4 w-4" aria-hidden="true" />'];
    expect(tutorPageProblems(swapped(TUTOR_PAGE, terminal, video))).toEqual([
      `draws isCode -> ${video} in its fallback, not isCode -> ${terminal}`,
      `draws isVideo -> ${terminal} in its fallback, not isVideo -> ${video}`,
    ]);
    expect(tutorPageProblems(mutated(TUTOR_PAGE, [["{missingVideo && <span", "{isVideo && lesson.youtubeId === PLACEHOLDER_VIDEO && <span"]]))).toEqual([
      `shows ${NO_VIDEO} under isVideo && lesson.youtubeId === PLACEHOLDER_VIDEO &&, not missingVideo &&`,
    ]);
  });

  it("the admin's list draws its picture through LessonPicture, names the video with adminLessonLine and tags Needs video only when needsVideo says so", () => {
    expect(adminPageProblems(parsePage(ADMIN_PAGE))).toEqual([]);
    expect(adminPageProblems(parse(ADMIN_PAGE, ADMIN_TODAY))).toEqual([
      ...NO_PICTURE,
      "calls youTubeThumb(l.youtubeId)",
      "calls isPlaceholder(l.youtubeId)",
      `imports no adminLessonLine from ${HELPERS}`,
      `imports no needsVideo from ${HELPERS}`,
      `imports no playsUploadedVideo from ${HELPERS}`,
      "tags Needs video under isPlaceholder(l.youtubeId) &&, not needsVideo(l) &&",
      "renders no {adminLessonLine(l)}",
      `still says ${NO_VIDEO}`,
      `has no playsUploadedVideo(l) choice in a LessonPicture fallback, not ${UPLOADED_TILE}`,
    ]);
    // The built page with the tile's icons exchanged.
    const [terminal, fileText] = ['<Terminal className="h-4 w-4 text-zinc-600" />', '<FileText className="h-4 w-4 text-zinc-600" />'];
    expect(adminPageProblems(swapped(ADMIN_PAGE, terminal, fileText))).toEqual([
      `draws l.format === "code-tutorial" -> ${fileText} in its fallback, not l.format === "code-tutorial" -> ${terminal}`,
      `draws l.format === "reading" -> ${terminal} in its fallback, not l.format === "reading" -> ${fileText}`,
    ]);
  });
});
