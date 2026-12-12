// The wizard's Record tab, RecordStudio (plan task 3.3a, decision 10). With lecture video on, the wizard hands it
// the lesson's id: the recorder's link names the lesson, opening it tells the wizard (which saves a never-saved
// lesson as a draft), and the YouTube steps go, since the take uploads from the recorder's own tab. With it off,
// the launcher is today's. Jest renders it to static markup in node, where effects never run; its handlers are
// read from the element tree it returns, through a component that calls it, so its hooks run. The brief it
// leaves the recorder is written in an effect, so that part is read from the source. 3.3b lets the wizard hand
// it a box for the lesson's recording, which it draws in the launcher's place.
import { join } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, functionNamed, mutated, nodesOf, parsePage, written } from "./fixtures/page-ast";
// Changed on purpose for 3.3-L10 (TK's T1): RecordStudio left video-recorder.tsx for record-studio.tsx, with no re-export.
import { RecordStudio, type RecorderLink } from "@/components/tutor/record-studio";

// The launcher uses neither, and loading them would put about 1,100 untested lines into the coverage report.
jest.mock("@/components/tutor/video-edit-studio", () => ({ VideoEditStudio: () => null }));
jest.mock("@/components/tutor/video-editor", () => ({ VideoEditor: () => null }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
// The recorder imports the uploads provider, whose module imports the app's store. No test here renders the
// provider, so the store's untested lines stay out of the report too.
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

// Changed on purpose for 3.3-L10 (TK's T1): the brief and the hooks read below are RecordStudio's, so they are read
// from the file it moved to. The name stays, as the tests use it.
const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "record-studio.tsx");
const TELEPROMPTER_FILE = join(__dirname, "..", "..", "src", "lib", "video", "teleprompter.ts");
const LESSON = "intro-course-1733400000000";
const INTRO = "Record your lesson in a full-screen recorder that opens in a new tab: just you on camera, or your screen with you in a corner bubble. "
  + "You can add a teleprompter script there too, or have AI draft one from this lesson's title and description.";
const STEPS = [
  "Record, then download the video from the recorder.",
  "Upload it to your YouTube channel (public or unlisted).",
  "Come back here and paste its YouTube link.",
];
const PASTE = "Paste the YouTube link";

type StudioProps = Parameters<typeof RecordStudio>[0];
const propsWith = (over: Partial<StudioProps> = {}): StudioProps => ({
  lessonTitle: "Pricing bread", courseSlug: "intro-course", jobId: null, onJobChange: jest.fn(), onReadyToLink: jest.fn(), onVideoPosted: jest.fn(), ...over,
});

const markupOf = (props: StudioProps): string => renderToStaticMarkup(createElement(RecordStudio, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** The element tree the launcher returns, with its own handlers; the components inside it aren't expanded. */
function treeOf(props: StudioProps): ReactElement {
  const tree: ReactElement[] = [];
  function Capture() {
    tree.push(RecordStudio(props) as ReactElement);
    return null;
  }
  renderToStaticMarkup(createElement(Capture));
  return tree[0];
}

/** Every element in the tree, the root included, in order. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}
type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
/** The recorder's link: its href, target, rel and click. */
const linksIn = (tree: ReactElement) => elementsOf(tree).filter((element) => element.type === "a").map((anchor) => {
  const { href, target, rel, onClick } = propsOf(anchor);
  return { href, target, rel, onClick, text: textIn(anchor) };
});
/** The href with the session id, random on every render, read as RID. */
const shownHref = (href: unknown): string => String(href).replace(/^(\/app\/tutor\/record\/\?rid=)[a-z0-9]+&/, "$1RID&");

describe("the Record tab's launcher", () => {
  it("with lecture video off, the Record tab's launcher is today's", () => {
    // A characterization test: green before 3.3a, and after it while the wizard hands no lesson id.
    const props = propsWith();
    expect(textOf(markupOf(props))).toBe([INTRO, "Open the recorder", ...STEPS, PASTE].join(" "));
    const tree = treeOf(props);
    expect(linksIn(tree).map((link) => ({ ...link, href: shownHref(link.href) }))).toEqual([
      { href: "/app/tutor/record/?rid=RID&title=Pricing%20bread", target: "_blank", rel: "opener", onClick: undefined, text: "Open the recorder" },
    ]);
    const paste = elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function" && textIn(element) === PASTE);
    expect(paste.map((button) => propsOf(button).onClick)).toEqual([props.onReadyToLink]);
  });

  it("with lecture video on, the link carries the lesson, opening it calls onOpen, and the YouTube steps are gone", () => {
    const onOpen = jest.fn();
    const props = propsWith({ lessonId: LESSON, savedYoutube: true, onOpen });
    const tree = treeOf(props);
    expect(linksIn(tree).map((link) => ({ ...link, href: shownHref(link.href) }))).toEqual([
      { href: `/app/tutor/record/?rid=RID&title=Pricing%20bread&lesson=${LESSON}`, target: "_blank", rel: "opener", onClick: onOpen, text: "Open the recorder" },
    ]);
    // The id is encoded, as the title is.
    expect(linksIn(treeOf(propsWith({ lessonId: "intro course/1?x", onOpen }))).map((link) => shownHref(link.href)))
      .toEqual(["/app/tutor/record/?rid=RID&title=Pricing%20bread&lesson=intro%20course%2F1%3Fx"]);
    // The take uploads from the recorder's tab, so there is nothing to download, upload to YouTube or paste here.
    const markup = markupOf(props);
    expect(textOf(markup)).toBe([INTRO, "Open the recorder"].join(" "));
    expect(markup).not.toContain("<ol");
    expect(elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function").map((element) => textIn(element))).toEqual(["Open the recorder"]);
  });

  it("the brief tells the recorder whether the lesson as saved has a YouTube video", () => {
    /** The brief RecordStudio leaves the recorder: its savedYoutube field, and whether its effect's deps name the flag. */
    const briefOf = (source: ts.SourceFile) => {
      const studio = functionNamed(source, source, "RecordStudio");
      const isBrief = (node: ts.Node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText(source) === "brief";
      return nodesOf(studio).filter(ts.isCallExpression)
        .filter((call) => call.expression.getText(source) === "useEffect" && call.arguments.length === 2 && nodesOf(call.arguments[0]).some(isBrief))
        .map((call) => {
          const literal = nodesOf(call.arguments[0]).filter(isBrief).map((brief) => brief.initializer).find((value) => value !== undefined && ts.isObjectLiteralExpression(value));
          const deps = call.arguments[1];
          return {
            field: literal !== undefined && ts.isObjectLiteralExpression(literal)
              ? literal.properties.filter((property) => property.name?.getText(source) === "savedYoutube").map((property) => written(property, source)) : [],
            deps: ts.isArrayLiteralExpression(deps) ? deps.elements.map((element) => element.getText(source)).filter((name) => name === "savedYoutube") : [],
          };
        });
    };
    const BRIEF = { field: ["savedYoutube: savedYoutube === true"], deps: ["savedYoutube"] };
    expect(briefOf(parsePage(RECORDER_FILE))).toEqual([BRIEF]);
    // Left out of the brief, the recorder would never ask U6 m before a take replaced a YouTube video; kept as the prop itself,
    // the brief would carry undefined for a lesson tab that passed none; left out of the deps, a flag set after the tab first
    // rendered, by the automatic save or a full save, would never reach it.
    expect(briefOf(mutated(RECORDER_FILE, [[", savedYoutube: savedYoutube === true }", " }"]]))).toEqual([{ ...BRIEF, field: [] }]);
    expect(briefOf(mutated(RECORDER_FILE, [["savedYoutube: savedYoutube === true", "savedYoutube"]]))).toEqual([{ ...BRIEF, field: ["savedYoutube"] }]);
    expect(briefOf(mutated(RECORDER_FILE, [[", aiNote, savedYoutube]);", ", aiNote]);"]]))).toEqual([{ ...BRIEF, deps: [] }]);
    // The brief's type declares it, optional, so a brief an older lesson tab left still reads.
    const declared = (source: ts.SourceFile): readonly string[] => source.statements.filter(ts.isTypeAliasDeclaration)
      .filter((alias) => alias.name.text === "LessonBrief")
      .flatMap((alias) => (ts.isTypeLiteralNode(alias.type) ? [...alias.type.members] : []))
      .filter(ts.isPropertySignature)
      .filter((member) => member.name.getText(source) === "savedYoutube")
      .map((member) => `${member.name.getText(source)}${member.questionToken === undefined ? "" : "?"}: ${member.type?.getText(source) ?? ""}`);
    expect(declared(parsePage(TELEPROMPTER_FILE))).toEqual(["savedYoutube?: boolean"]);
  });

  it("RecordStudio draws the Record tab's box in place of the launcher, and keeps its brief", () => {
    const BOX_TEXT = "The lesson's recording";
    const drawn = createElement("p", { id: "lesson-recording" }, BOX_TEXT);
    const boxOf = (shown: ReactNode) => jest.fn((_link: RecorderLink): ReactNode => shown);
    const onOpen = jest.fn();
    /** The markup with the session id, random on every render, read as RID. */
    const ridless = (markup: string): string => markup.replace(/\?rid=[a-z0-9]+&amp;/g, "?rid=RID&amp;");
    // A box that returns an element is all the launcher card's place shows, with a lesson id and without one: no intro,
    // no Open the recorder and no YouTube steps. So an unsaved AI-draft course's off state stands alone, though the
    // wizard hands that course no lesson id.
    const lessons: ReadonlyArray<readonly [Partial<StudioProps>, string]> = [
      [{ lessonId: LESSON, onOpen }, `/app/tutor/record/?rid=RID&title=Pricing%20bread&lesson=${LESSON}`],
      [{}, "/app/tutor/record/?rid=RID&title=Pricing%20bread"],
    ];
    for (const [over, href] of lessons) {
      const box = boxOf(drawn);
      const tree = treeOf(propsWith({ ...over, box }));
      // Called once, with the link the launcher would have written.
      expect(box.mock.calls.map(([link]) => [shownHref(link.href), link.onOpen])).toEqual([[href, over.onOpen]]);
      expect(elementsOf(tree).filter((element) => element.type === "a" || typeof propsOf(element).onClick === "function")).toEqual([]);
      const markup = markupOf(propsWith({ ...over, box: boxOf(drawn) }));
      expect(textOf(markup)).toBe(BOX_TEXT);
      expect(markup).toContain("<p id=\"lesson-recording\">");
      expect(markup).not.toMatch(/<ol|<a |<button/);
    }
    // The box gets the recorder's link once per render, as the launcher writes it: the launcher link's own href, and the
    // wizard's opener. One that returns null leaves the launcher exactly as the two cases above expect it.
    for (const over of [{ lessonId: LESSON, savedYoutube: true, onOpen }, {}]) {
      const box = boxOf(null);
      const tree = treeOf(propsWith({ ...over, box }));
      const links = linksIn(tree);
      expect(links.map((link) => [link.text, link.onClick])).toEqual([["Open the recorder", over.onOpen]]);
      expect(box.mock.calls).toStrictEqual([[{ href: links[0].href, onOpen: over.onOpen }]]);
      expect(ridless(markupOf(propsWith({ ...over, box: boxOf(null) })))).toBe(ridless(markupOf(propsWith(over))));
    }
    expect(textOf(markupOf(propsWith({ box: boxOf(null) })))).toBe([INTRO, "Open the recorder", ...STEPS, PASTE].join(" "));
    const withLesson = propsWith({ lessonId: LESSON, onOpen, box: boxOf(null) });
    expect(textOf(markupOf(withLesson))).toBe([INTRO, "Open the recorder"].join(" "));
    expect(linksIn(treeOf(withLesson)).map((link) => ({ ...link, href: shownHref(link.href) }))).toEqual([
      { href: `/app/tutor/record/?rid=RID&title=Pricing%20bread&lesson=${LESSON}`, target: "_blank", rel: "opener", onClick: onOpen, text: "Open the recorder" },
    ]);
    // While the tidy-up panel covers the launcher's place (a job the wizard kept), the box isn't worked out at all.
    const covered = boxOf(drawn);
    expect(textOf(markupOf(propsWith({ jobId: 7, box: covered })))).toBe("Back to recording");
    expect(covered).not.toHaveBeenCalled();
    // The box is a plain function called after the tidy-up branch's return, and every hook sits before that branch, so the
    // same hooks run whatever shows: the brief the recorder reads stays written while a box stands in the launcher's place.
    const placesOf = (source: ts.SourceFile) => {
      const studio = functionNamed(source, source, "RecordStudio");
      const statements: readonly ts.Statement[] = studio.body !== undefined && ts.isBlock(studio.body) ? studio.body.statements : [];
      const tidyAt = statements.findIndex((statement) => ts.isIfStatement(statement) && statement.expression.getText(source) === "tidy");
      const placeOf = (node: ts.Node): string => {
        const at = statements.findIndex((statement) => ancestorsOf(node).includes(statement));
        return at < tidyAt ? "before" : at === tidyAt ? "in" : "after";
      };
      const calls = nodesOf(studio).filter(ts.isCallExpression);
      return {
        tidy: tidyAt,
        hooks: calls.filter((call) => /^(React\.)?use[A-Z]/.test(call.expression.getText(source))).map((call) => `${call.expression.getText(source)} ${placeOf(call)}`),
        box: calls.filter((call) => call.expression.getText(source) === "box").map((call) => `${written(call, source)} ${placeOf(call)}`),
      };
    };
    const HOOKS = [...Array<string>(5).fill("useState before"), ...Array<string>(5).fill("useEffect before")];
    const BOX_CALL = "box({ href: recorderHref, onOpen })";
    const places = placesOf(parsePage(RECORDER_FILE));
    expect(places.tidy).toBeGreaterThan(0);
    expect([places.hooks, places.box]).toEqual([HOOKS, [`${BOX_CALL} after`]]);
    // A hook below the branch would run only while the launcher's place shows, and React would stop the wizard when the
    // tidy-up panel opened; the box called above it would be worked out while that panel covers its place.
    const CLEAR = "  useEffect(() => () => { try { window.localStorage.removeItem(lessonBriefKey(sessionId)); } catch { /* nothing to clear */ } }, [sessionId]);\n";
    const SHOWN = `  const shown = box === undefined ? null : ${BOX_CALL};\n`;
    expect(placesOf(mutated(RECORDER_FILE, [[CLEAR, ""], [SHOWN, `${SHOWN}${CLEAR}`]])).hooks).toEqual([...HOOKS.slice(0, 9), "useEffect after"]);
    expect(placesOf(mutated(RECORDER_FILE, [[SHOWN, ""], ["  if (tidy) {\n", `${SHOWN}  if (tidy) {\n`]])).box).toEqual([`${BOX_CALL} before`]);
  });
});
