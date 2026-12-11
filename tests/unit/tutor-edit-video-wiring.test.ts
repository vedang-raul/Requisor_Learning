// The lesson video editor's wiring in the lesson wizard (plan task E2f-2, step 7). U5's Edit video
// opens the editor on the live video's asset id, which the wizard keeps, and a second Edit video
// while it is open changes nothing (the captions' Edit has the same guard); the editor gets the
// uploads provider's makeVersion, the wizard's lesson id and title, and the lecture video's length
// cap, and its Close, which a version that starts calls too, empties what the wizard keeps. It is
// the wizard root's last child, after the caption editor and outside the sliding step, whose
// key={step} would unmount it and drop the cuts. Jest renders no page, so these tests read page.tsx
// with typescript, and each rule is shown to fail on mutated(): the built page with one change.
// lessonId={wizardLessonId} sits on the captions area and the caption editor too, so every piece a
// mutant cuts from the editor carries one of the editor's own neighbouring lines. Since the owner's ask
// of 10 Dec (a trim for recorded video), the Record tab's box opens the same editor on a ready
// recording, with the same guard.
import { join } from "node:path";
import * as ts from "typescript";
import {
  ancestorsOf, attributesNamed, functionNamed, guardOf, importedNames, mutated, ownerOf, parsePage, statementsOf, tagged, usesOf, written, writtenValue,
} from "./fixtures/page-ast";
import { moduleReferences } from "./media/fixtures/module-references";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));

const STATE = "const [editingAsset, setEditingAsset] = useState<string | null>(null);";
/** The wizard's state run ends with E2e's day limit, then this part's state (the together check's overlap 18). */
function stateAfterLimit(source: Source): string | null {
  const statements = statementsOf(wizardOf(source), source);
  const limit = statements.findIndex((statement) => statement.startsWith("const [versionLimit, setVersionLimit] = "));
  return limit < 0 ? null : statements[limit + 1] ?? null;
}

/**
 * Every use of setEditingAsset in the wizard: the element and attribute that hold it, then the attribute's value as written,
 * or, when the attribute hands an object over, the property that holds the use. The Record tab's box hands its handlers
 * over in one object since the owner's ask of 10 Dec, and the whole box as its value would hide which handler opens the editor.
 */
const settersOf = (source: Source): readonly string[] => usesOf(wizardOf(source), "setEditingAsset").map((use) => {
  const attribute = ancestorsOf(use).find(ts.isJsxAttribute);
  const holder = ancestorsOf(use).find((node) => node === attribute || ts.isPropertyAssignment(node));
  const value = attribute === undefined ? written(use.parent, source)
    : holder !== undefined && ts.isPropertyAssignment(holder) ? written(holder, source) : writtenValue(attribute, source);
  return `${ownerOf(use, source)}: ${value}`;
});
// Changed on purpose for the owner's ask of 10 Dec (a trim for recorded video): the Upload tab's Edit video was the only
// opener; the Record tab's box now opens the editor on a ready recording too, first in the page.
const SETTERS = [
  "<RecordStudio box>: onEditVideo: (assetId) => setEditingAsset((open) => open ?? assetId)",
  "<UploadVideoTab onEditVideo>: (assetId) => setEditingAsset((open) => open ?? assetId)",
  "<LessonVideoEditor onClose>: () => setEditingAsset(null)",
];
const ON_EDIT_VIDEO = "onEditVideo={(assetId) => setEditingAsset((open) => open ?? assetId)}";
/** The Record tab box's opener as written, with the comma after it. */
const RECORD_EDIT_VIDEO = "onEditVideo: (assetId) => setEditingAsset((open) => open ?? assetId), ";

/** The editor's elements in the wizard: the condition each shows under, and its attributes as written, in order. */
const editorsOf = (source: Source) => tagged(wizardOf(source), source, "LessonVideoEditor").map((element) => ({
  guard: guardOf(element, wizardOf(source), source),
  attributes: element.attributes.properties.map((attribute) => written(attribute, source)),
}));
const ATTRIBUTES = [
  "assetId={editingAsset}", "lessonId={wizardLessonId}", "title={savedLesson?.title ?? title}", "maxDurationSeconds={lectureVideo.maxDurationSeconds}",
  "makeVersion={uploads.makeVersion}", "onClose={() => setEditingAsset(null)}",
];
const EDITOR = { guard: "editingAsset !== null && uploads !== null && lectureVideo !== null", attributes: ATTRIBUTES };
/** The editor's attributes with the one at index replaced. */
const withAttribute = (index: number, attribute: string) => ({ ...EDITOR, attributes: ATTRIBUTES.map((each, at) => (at === index ? attribute : each)) });

/** The editor's block as the page writes it, the wizard root's last child. */
const BLOCK = [
  "      {editingAsset !== null && uploads !== null && lectureVideo !== null && (",
  "        <LessonVideoEditor",
  ...ATTRIBUTES.map((attribute) => `          ${attribute}`),
  "        />",
  "      )}",
  "",
].join("\n");
/** Two of the editor's neighbouring lines, as written: a piece that occurs once, though lessonId's line occurs three times. */
const lines = (first: number): string => `${ATTRIBUTES[first]}\n          ${ATTRIBUTES[first + 1]}`;
const CAPTION_EDITOR = "      {captionEdit !== null && (\n";
const STEP_END = "          </motion.section>\n";
const ROOT_CLASS = '"mt-3 space-y-4 rounded-2xl border border-border bg-zinc-50/70 p-4"';

const tagOf = (element: ts.JsxElement, source: Source): string => element.openingElement.tagName.getText(source);
/** Where the editor sits: the steps above it up to the wizard, the elements there that carry a key, the class of the element around its guard, whether it is that element's last child, and its own key. */
function placeOf(source: Source) {
  const wizard = wizardOf(source);
  const [editor] = tagged(wizard, source, "LessonVideoEditor");
  const above = ancestorsOf(editor).slice(0, ancestorsOf(editor).indexOf(wizard)).filter(ts.isJsxElement);
  const holder = ancestorsOf(editor).find(ts.isJsxExpression);
  const root = above.find((element) => element.children.some((child) => child === holder));
  const children = root === undefined ? [] : root.children.filter((child) => !ts.isJsxText(child));
  return {
    tags: above.map((element) => tagOf(element, source)).filter((tag) => tag === "motion.section"),
    keyed: above.filter((element) => attributesNamed(element.openingElement, "key", source).length > 0).map((element) => tagOf(element, source)),
    root: root === undefined ? null : attributesNamed(root.openingElement, "className", source).map((attribute) => writtenValue(attribute, source)),
    last: holder !== undefined && children[children.length - 1] === holder,
    key: attributesNamed(editor, "key", source).map((attribute) => writtenValue(attribute, source)),
  };
}
const PLACE = { tags: [], keyed: [], root: [ROOT_CLASS], last: true, key: [] };

/** The modules the page must never name: the player's and the editing preview's folders. */
const NEVER_UNDER = ["@/lib/player", "@/components/lesson/uploaded-video"];
const EDITOR_MODULE = "@/components/tutor/lesson-video-editor";
const importsOf = (source: Source) => ({
  editor: importedNames(source, EDITOR_MODULE),
  named: moduleReferences(source).filter((specifier) => specifier === EDITOR_MODULE).length,
  never: moduleReferences(source).filter((specifier) => NEVER_UNDER.some((folder) => specifier === folder || specifier.startsWith(`${folder}/`))),
});
const EDITOR_IMPORT = `import { LessonVideoEditor } from "${EDITOR_MODULE}";\n`;

describe("Edit video opens the lesson video editor (plan task E2f-2)", () => {
  it("W1 the wizard opens the editor on the live video's asset id and closes it when a version starts", () => {
    const page = parsePage(PAGE);
    expect([wizardStatements(page, "const [editingAsset"), stateAfterLimit(page)]).toEqual([[STATE], STATE]);
    expect(settersOf(page)).toEqual(SETTERS);
    expect(editorsOf(page)).toEqual([EDITOR]);
    // Open at first, it would cover the wizard on every opening.
    expect(wizardStatements(mutated(PAGE, [[STATE, STATE.replace("(null);", "(\"\");")]]), "const [editingAsset")).toEqual([STATE.replace("(null);", "(\"\");")]);
    // Without onEditVideo the tab draws no Edit video at all; on the lesson's id the editor would ask for a video that isn't one.
    expect(settersOf(mutated(PAGE, [[`\n                    ${ON_EDIT_VIDEO}`, ""]]))).toEqual([SETTERS[0], SETTERS[2]]);
    expect(settersOf(mutated(PAGE, [[ON_EDIT_VIDEO, "onEditVideo={() => setEditingAsset(wizardLessonId)}"]])))
      .toEqual([SETTERS[0], "<UploadVideoTab onEditVideo>: () => setEditingAsset(wizardLessonId)", SETTERS[2]]);
    // A second Edit video while the editor is open changes nothing, as the captions' Edit does: a new id under an
    // open editor would keep the old video's cuts and send them for the new video.
    expect(settersOf(mutated(PAGE, [[ON_EDIT_VIDEO, "onEditVideo={(assetId) => setEditingAsset(assetId)}"]])))
      .toEqual([SETTERS[0], "<UploadVideoTab onEditVideo>: (assetId) => setEditingAsset(assetId)", SETTERS[2]]);
    // The Record tab's box opens the same editor with the same guard: without its opener a ready recording draws no Edit
    // video (the owner's ask of 10 Dec), and without the guard a second press would switch the open editor's video.
    expect(settersOf(mutated(PAGE, [[RECORD_EDIT_VIDEO, ""]]))).toEqual(SETTERS.slice(1));
    expect(settersOf(mutated(PAGE, [[RECORD_EDIT_VIDEO, "onEditVideo: (assetId) => setEditingAsset(assetId), "]])))
      .toEqual(["<RecordStudio box>: onEditVideo: (assetId) => setEditingAsset(assetId)", ...SETTERS.slice(1)]);
    expect(editorsOf(mutated(PAGE, [[lines(0), `assetId={wizardLessonId}\n          ${ATTRIBUTES[1]}`]]))).toEqual([withAttribute(0, "assetId={wizardLessonId}")]);
    // A Close that kept the id would leave the editor up after a version started.
    expect(settersOf(mutated(PAGE, [[lines(4), `${ATTRIBUTES[4]}\n          onClose={() => undefined}`]]))).toEqual(SETTERS.slice(0, 2));
    // Without the provider there is no makeVersion to hand it, and without lecture video no cap.
    expect(editorsOf(mutated(PAGE, [[`${BLOCK.split("\n")[0]}\n        <LessonVideoEditor`, "      {editingAsset !== null && lectureVideo !== null && (\n        <LessonVideoEditor"]])))
      .toEqual([{ ...EDITOR, guard: "editingAsset !== null && lectureVideo !== null" }]);
    // Put after another state, the run of the wizard's states would be out of the order the parts were staged in.
    expect(stateAfterLimit(mutated(PAGE, [[`\n  ${STATE}`, ""], ["  const [recordCard, setRecordCard]", `  ${STATE}\n  const [recordCard, setRecordCard]`]])))
      .toBe("const [uploadCard, setUploadCard] = useState<UploadCard | null>(null);");
  });

  it("W2 the editor gets the provider's makeVersion, the wizard's lesson id and title, and the length cap", () => {
    expect(editorsOf(parsePage(PAGE))).toEqual([EDITOR]);
    const changed = (from: string, to: string) => editorsOf(mutated(PAGE, [[from, to]]));
    expect(changed(lines(3), `${ATTRIBUTES[3]}\n          makeVersion={uploads.retryRender}`)).toEqual([withAttribute(4, "makeVersion={uploads.retryRender}")]);
    expect(changed(lines(2), ATTRIBUTES[2])).toEqual([{ ...EDITOR, attributes: ATTRIBUTES.filter((_, at) => at !== 3) }]);
    expect(changed(lines(2), `${ATTRIBUTES[2]}\n          maxDurationSeconds={1800}`)).toEqual([withAttribute(3, "maxDurationSeconds={1800}")]);
    // A lesson the automatic save made has no lesson prop, so the version would name no lesson.
    expect(changed(lines(0), `${ATTRIBUTES[0]}\n          lessonId={lesson?.id ?? ""}`)).toEqual([withAttribute(1, "lessonId={lesson?.id ?? \"\"}")]);
    // The saved title, as the caption editor shows it: the editing review (E.R) picked it for overlap 17, so the
    // title as typed is now the change to catch.
    expect(changed(lines(1), `${ATTRIBUTES[1]}\n          title={title}`)).toEqual([withAttribute(2, "title={title}")]);
  });

  it("W3 the editor is the wizard's own last child, outside the sliding step, with no key", () => {
    expect(placeOf(parsePage(PAGE))).toEqual(PLACE);
    // Inside the step it would slide with it, and the step's key would unmount it, cuts and all, at a step change.
    expect(placeOf(mutated(PAGE, [[BLOCK, ""], [STEP_END, `${BLOCK}${STEP_END}`]]))).toEqual({
      tags: ["motion.section"], keyed: ["motion.section"], root: ['"rounded-xl border border-border bg-white p-4"'], last: true, key: [],
    });
    // A key would remount it, and drop the cuts, whenever the key moved.
    expect(placeOf(mutated(PAGE, [["        <LessonVideoEditor\n", "        <LessonVideoEditor\n          key={editingAsset}\n"]]))).toEqual({ ...PLACE, key: ["editingAsset"] });
    // Before the caption editor it is still the root's child, but no longer the last one.
    expect(placeOf(mutated(PAGE, [[BLOCK, ""], [CAPTION_EDITOR, `${BLOCK}${CAPTION_EDITOR}`]]))).toEqual({ ...PLACE, last: false });
  });

  it("W4 the page names the editor only, never the player or an editing session", () => {
    expect(importsOf(parsePage(PAGE))).toEqual({ editor: ["LessonVideoEditor"], named: 1, never: [] });
    const added = (line: string) => importsOf(mutated(PAGE, [[EDITOR_IMPORT, `${EDITOR_IMPORT}${line}\n`]])).never;
    expect(added('import { EditorVideo } from "@/components/lesson/uploaded-video/editor-video";')).toEqual(["@/components/lesson/uploaded-video/editor-video"]);
    expect(added('import { requestEditorSession } from "@/lib/player/editor-session";')).toEqual(["@/lib/player/editor-session"]);
    // Loaded on demand it would be a second name for the module, and no longer the static import the wizard's tab has.
    const lazy = mutated(PAGE, [[EDITOR_IMPORT, `const LessonVideoEditor = dynamic(() => import("${EDITOR_MODULE}").then((loaded) => loaded.LessonVideoEditor));\n`]]);
    expect(importsOf(lazy)).toEqual({ editor: [], named: 1, never: [] });
  });
});
