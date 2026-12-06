// The wizard's Record tab, RecordStudio (plan task 3.3a, decision 10). With lecture video on, the wizard hands it
// the lesson's id: the recorder's link names the lesson, opening it tells the wizard (which saves a never-saved
// lesson as a draft), and the YouTube steps go, since the take uploads from the recorder's own tab. With it off,
// the launcher is today's. Jest renders it to static markup in node, where effects never run; its handlers are
// read from the element tree it returns, through a component that calls it, so its hooks run. The brief it
// leaves the recorder is written in an effect, so that part is read from the source.
import { join } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { functionNamed, mutated, nodesOf, parsePage, written } from "./fixtures/page-ast";
import { RecordStudio } from "@/components/tutor/video-recorder";

// The launcher uses neither, and loading them would put about 1,100 untested lines into the coverage report.
jest.mock("@/components/tutor/video-edit-studio", () => ({ VideoEditStudio: () => null }));
jest.mock("@/components/tutor/video-editor", () => ({ VideoEditor: () => null }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
// The recorder imports the uploads provider, whose module imports the app's store. No test here renders the
// provider, so the store's untested lines stay out of the report too.
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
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
});
