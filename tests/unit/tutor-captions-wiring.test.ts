// Edit on a language's row opens the caption editor, as the lesson wizard wires it (plan task 5.2c, part 3). The wizard
// keeps what Edit found, draws the editor from that alone, through its loader, as a child of the wizard's root after
// the foot, and empties it only on Close. Jest renders no page, so these tests read page.tsx with typescript, and each
// rule is shown to fail on mutated(): the built page with one change. The lines are checked, not run: the hand check
// runs them.
import { join } from "node:path";
import * as ts from "typescript";
import {
  ancestorsOf, attributesNamed, functionNamed, guardOf, importedNames, mutated, nodesOf, ownerOf, parsePage, statementsOf, tagged,
  usesOf, written, writtenValue,
} from "./fixtures/page-ast";
import { moduleReferences } from "./media/fixtures/module-references";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));

/** The editor's modules and the player's: the page reaches the editor through its loader alone. */
const NEVER_NAMED = [
  "@/components/tutor/caption-editor", "@/components/tutor/caption-editor-views", "@/lib/captions/caption-editor", "@/lib/captions/caption-preview",
];
const NEVER_NAMED_UNDER = ["@/lib/player", "@/components/lesson/uploaded-video"];
/** What the page imports for the editor, and every module it names that it must not. */
const importsOf = (source: Source) => ({
  loader: importedNames(source, "@/components/tutor/lazy-caption-editor"),
  effects: importedNames(source, "@/lib/captions/caption-editor-effects"),
  never: moduleReferences(source).filter((specifier) =>
    NEVER_NAMED.includes(specifier) || NEVER_NAMED_UNDER.some((folder) => specifier === folder || specifier.startsWith(`${folder}/`))),
});
const LOADER_IMPORT = 'import { LazyCaptionEditor } from "@/components/tutor/lazy-caption-editor";\n';
const TYPE_IMPORT = 'import type { CaptionEditTarget } from "@/lib/captions/caption-editor-effects";\n';

const STATE = "const [captionEdit, setCaptionEdit] = useState<CaptionEditTarget | null>(null);";

/** Every use of setCaptionEdit in the wizard: the element and attribute that hold it, and the attribute's value as written. */
const settersOf = (source: Source): readonly string[] => usesOf(wizardOf(source), "setCaptionEdit").map((use) => {
  const attribute = ancestorsOf(use).find(ts.isJsxAttribute);
  return `${ownerOf(use, source)}: ${attribute === undefined ? written(use.parent, source) : writtenValue(attribute, source)}`;
});
const SETTERS = [
  "<LessonCaptions onEdit>: (target) => setCaptionEdit((open) => open ?? target)",
  "<LazyCaptionEditor onClose>: () => setCaptionEdit(null)",
];

/** The editor's elements in the wizard: the condition each shows under, and its attributes as written, in order. */
const editorsOf = (source: Source) => tagged(wizardOf(source), source, "LazyCaptionEditor").map((element) => ({
  guard: guardOf(element, wizardOf(source), source),
  attributes: element.attributes.properties.map((attribute) => written(attribute, source)),
}));
const EDITOR = {
  guard: "captionEdit !== null",
  attributes: ["lessonId={wizardLessonId}", "lessonTitle={savedLesson?.title ?? title}", "target={captionEdit}", "onClose={() => setCaptionEdit(null)}"],
};
// lessonId={wizardLessonId} is on the captions area too, so a piece that changes it starts at the editor's own tag.
const TAG = "<LazyCaptionEditor\n          lessonId={wizardLessonId}";

const ROOT_CLASS = '"mt-3 space-y-4 rounded-2xl border border-border bg-zinc-50/70 p-4"';
/** The editor's block as the page writes it, straight after the foot. */
const BLOCK = [
  "      {captionEdit !== null && (",
  "        <LazyCaptionEditor",
  "          lessonId={wizardLessonId}",
  "          lessonTitle={savedLesson?.title ?? title}",
  "          target={captionEdit}",
  "          onClose={() => setCaptionEdit(null)}",
  "        />",
  "      )}",
  "",
].join("\n");
const FOOT_END = "        </div>\n      </div>\n";
const STEP_END = "          </motion.section>\n";
const FORM_ERROR = "      {formError && <p role=\"alert\" className=\"text-sm text-red-700\">{formError}</p>}\n";

const tagOf = (element: ts.JsxElement, source: Source): string => element.openingElement.tagName.getText(source);
/** Where the editor sits: the steps above it up to the wizard, the elements there that carry a key, the class of the nearest element around its guard, and whether it is the child straight after the foot. */
function placeOf(source: Source) {
  const wizard = wizardOf(source);
  const [editor] = tagged(wizard, source, "LazyCaptionEditor");
  const above = ancestorsOf(editor).slice(0, ancestorsOf(editor).indexOf(wizard)).filter(ts.isJsxElement);
  const holder = ancestorsOf(editor).find(ts.isJsxExpression);
  const root = above.find((element) => element.children.some((child) => child === holder));
  const back = nodesOf(wizard).filter(ts.isJsxAttribute)
    .find((attribute) => attribute.name.getText(source) === "onClick" && writtenValue(attribute, source) === "() => goTo(stepIndex - 1)");
  const children = root === undefined ? [] : root.children.filter((child) => !ts.isJsxText(child));
  const foot = children.findIndex((child) => back !== undefined && ancestorsOf(back).includes(child));
  return {
    tags: above.map((element) => tagOf(element, source)).filter((tag) => tag === "motion.section"),
    keyed: above.filter((element) => attributesNamed(element.openingElement, "key", source).length > 0).map((element) => tagOf(element, source)),
    root: root === undefined ? null : attributesNamed(root.openingElement, "className", source).map((attribute) => writtenValue(attribute, source)),
    afterFoot: foot >= 0 && holder !== undefined && children.indexOf(holder) === foot + 1,
  };
}
const PLACE = { tags: [], keyed: [], root: [ROOT_CLASS], afterFoot: true };

describe("Edit on a language's row opens the caption editor (plan task 5.2c)", () => {
  it("the page names the editor only through its loader", () => {
    const page = parsePage(PAGE);
    expect(importsOf(page)).toEqual({ loader: ["LazyCaptionEditor"], effects: [], never: [] });
    // The type import is no value: the captions area makes the target, and the page only stores it.
    expect(importsOf(mutated(PAGE, [[TYPE_IMPORT, 'import { editTargetOf, type CaptionEditTarget } from "@/lib/captions/caption-editor-effects";\n']])).effects)
      .toEqual(["editTargetOf"]);
    expect(importsOf(mutated(PAGE, [[LOADER_IMPORT, `${LOADER_IMPORT}import { CaptionEditor } from "@/components/tutor/caption-editor";\n`]])).never)
      .toEqual(["@/components/tutor/caption-editor"]);
    expect(importsOf(mutated(PAGE, [[LOADER_IMPORT, `${LOADER_IMPORT}import type { EditorPlayer } from "@/components/lesson/uploaded-video/uploaded-video";\n`]])).never)
      .toEqual(["@/components/lesson/uploaded-video/uploaded-video"]);
  });

  it("the wizard keeps what Edit opened, empty at first", () => {
    expect(wizardStatements(parsePage(PAGE), "const [captionEdit")).toEqual([STATE]);
    expect(wizardStatements(mutated(PAGE, [[STATE, STATE.replace("(null);", "(() => null);")]]), "const [captionEdit"))
      .toEqual([STATE.replace("(null);", "(() => null);")]);
  });

  it("Edit on a row stores the row, a second Edit while one is open changes nothing, and only Close empties it", () => {
    expect(settersOf(parsePage(PAGE))).toEqual(SETTERS);
    // Without onEdit the area's Edit would open nothing. The piece's indent changed on purpose with the owner's ask of 10
    // Dec: the area is now one const of the wizard's own, which both tabs' ready boxes show, not an element inside a prop.
    expect(settersOf(mutated(PAGE, [["\n      onEdit={(target) => setCaptionEdit((open) => open ?? target)}", ""]]))).toEqual(SETTERS.slice(1));
    // Storing every press would let another row's Edit, reached by keyboard behind the open editor, switch its
    // language while its rows and revision stayed the first one's: the save would go to the wrong captions.
    expect(settersOf(mutated(PAGE, [["onEdit={(target) => setCaptionEdit((open) => open ?? target)}", "onEdit={setCaptionEdit}"]])))
      .toEqual(["<LessonCaptions onEdit>: setCaptionEdit", ...SETTERS.slice(1)]);
    // A status read or a tab change that emptied it would close the editor and drop its unsaved changes.
    const onRead = `${STATE}\n  useEffect(() => { setCaptionEdit(null); }, [lessonEntry]);`;
    expect(settersOf(mutated(PAGE, [[STATE, onRead]]))).toEqual(["LessonWizard: setCaptionEdit(null)", ...SETTERS]);
  });

  it("the editor is drawn from what Edit stored and from nothing else", () => {
    expect(editorsOf(parsePage(PAGE))).toEqual([EDITOR]);
    const changed = (from: string, to: string) => editorsOf(mutated(PAGE, [[from, to]]));
    // A condition beside the stored target would unmount the editor when the tab or the frame moved.
    expect(changed("{captionEdit !== null && (\n        <LazyCaptionEditor", "{captionEdit !== null && uploadOn && (\n        <LazyCaptionEditor"))
      .toEqual([{ ...EDITOR, guard: "captionEdit !== null && uploadOn" }]);
    // A lesson the automatic save made has no lesson prop, so the editor would read and save under no id.
    expect(changed(TAG, "<LazyCaptionEditor\n          lessonId={lesson?.id ?? \"\"}"))
      .toEqual([{ ...EDITOR, attributes: ["lessonId={lesson?.id ?? \"\"}", ...EDITOR.attributes.slice(1)] }]);
    // The typed title before it is saved is not what the wizard's header shows.
    expect(changed("<LazyCaptionEditor\n          lessonId={wizardLessonId}\n          lessonTitle={savedLesson?.title ?? title}", "<LazyCaptionEditor\n          lessonId={wizardLessonId}\n          lessonTitle={title}"))
      .toEqual([{ ...EDITOR, attributes: [EDITOR.attributes[0], "lessonTitle={title}", ...EDITOR.attributes.slice(2)] }]);
    // A key would remount the editor, and lose its changes, whenever the key moved.
    expect(changed("<LazyCaptionEditor\n", "<LazyCaptionEditor\n          key={captionEdit.language}\n"))
      .toEqual([{ ...EDITOR, attributes: ["key={captionEdit.language}", ...EDITOR.attributes] }]);
  });

  it("the editor is a child of the wizard's root, after the foot and outside the step", () => {
    expect(placeOf(parsePage(PAGE))).toEqual(PLACE);
    // Inside the step it would slide with it, and a transformed ancestor holds a fixed child inside it.
    expect(placeOf(mutated(PAGE, [[BLOCK, ""], [STEP_END, `${BLOCK}${STEP_END}`]]))).toEqual({
      tags: ["motion.section"], keyed: ["motion.section"], root: ['"rounded-xl border border-border bg-white p-4"'], afterFoot: false,
    });
    // Above the foot it is still the root's child, but no longer straight after the foot.
    expect(placeOf(mutated(PAGE, [[BLOCK, ""], [FORM_ERROR, `${BLOCK}${FORM_ERROR}`]]))).toEqual({ ...PLACE, afterFoot: false });
    // It is not pinned last: E2f's editor may follow it (decision 27).
    expect(placeOf(mutated(PAGE, [[`${FOOT_END}${BLOCK}`, `${FOOT_END}${BLOCK}      <span />\n`]]))).toEqual(PLACE);
  });
});
