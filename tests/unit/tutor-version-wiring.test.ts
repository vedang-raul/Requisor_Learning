// Try again on E4's Failed card, as the lesson wizard wires it (plan task E2e): the failed new version of the lesson's
// uploaded video is made again through the provider, one call at a time with U6 g's Try again, and the wizard keeps
// only the day's limit the call met, which the Upload video tab draws as E4's Daily limit card in the Failed card's
// place. The rules themselves live in src/lib/uploads/version-words.ts and upload-tab-frame.ts, which their own tests
// cover. Jest renders no page, so these tests read page.tsx with typescript, and each rule is shown to fail on
// mutated(): the built page with one change. The lines are checked, not run.
import { join } from "node:path";
import * as ts from "typescript";
import {
  attributesNamed, functionNamed, importedNames, mutated, ownerOf, parsePage, statementsOf, tagged, usesOf, written, writtenValue,
} from "./fixtures/page-ast";

const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");

type Source = ts.SourceFile;
const wizardOf = (source: Source) => functionNamed(source, source, "LessonWizard");
/** The statements of the function with this name, declared once inside the named outer function. */
const bodyOf = (source: Source, outer: string, name: string): readonly string[] =>
  statementsOf(functionNamed(functionNamed(source, source, outer), source, name), source);
/** The wizard's own statements that start with this text. */
const wizardStatements = (source: Source, start: string): readonly string[] =>
  statementsOf(wizardOf(source), source).filter((statement) => statement.startsWith(start));
/** Every use of a name in the wizard, as "owner: what uses it". */
const usesIn = (source: Source, name: string): readonly string[] =>
  usesOf(wizardOf(source), name).map((use) => `${ownerOf(use, source)}: ${written(use.parent, source)}`);

const STATE = "const [versionLimit, setVersionLimit] = useState<VersionLimit | null>(null);";
/** E4's Try again: its first six lines are U6 g's Try again's, so the two calls share one flag and go one at a time. */
const TRY_VERSION_AGAIN = [
  "if (uploads === null || tryingAgain) return;",
  "setTryingAgain(true);",
  "setFormError(null);",
  "const outcome = await uploads.retryRender(assetId, wizardLessonId);",
  "if (!openRef.current) return;",
  "setTryingAgain(false);",
  "setVersionLimit(versionLimitOf(outcome, assetId, Date.now()));",
];
/** The limit's state, Try again's statements, where the limit is set, and the values the page takes from version-words.ts. */
const retryOf = (source: Source) => ({
  state: wizardStatements(source, "const [versionLimit"),
  statements: bodyOf(source, "LessonWizard", "tryVersionAgain"),
  sets: usesIn(source, "setVersionLimit"),
  imports: importedNames(source, "@/lib/uploads/version-words"),
});
const RETRY = {
  state: [STATE],
  statements: TRY_VERSION_AGAIN,
  sets: ["tryVersionAgain: setVersionLimit(versionLimitOf(outcome, assetId, Date.now()))"],
  imports: ["versionLimitOf"],
};

const HANDLER = "onTryVersionAgain={(assetId) => void tryVersionAgain(assetId)}";
/** What the Upload video tab is handed for E4, as name=value, and every use of the limit in the wizard. */
const handedOf = (source: Source) => ({
  props: tagged(wizardOf(source), source, "UploadVideoTab").flatMap((tab) => ["onTryVersionAgain", "versionLimit"]
    .flatMap((name) => attributesNamed(tab, name, source).map((attribute) => `${name}=${writtenValue(attribute, source)}`))),
  uses: usesIn(source, "versionLimit"),
});
// The uses changed on purpose for the owner's ask of 10 Dec (a trim for recorded video): the Record tab's box draws E4 for
// a ready recording, so it is handed the same limit, first in the page (its Try again is tutor-record-tab-wiring.test.ts's).
const HANDED = {
  props: ["onTryVersionAgain=(assetId) => void tryVersionAgain(assetId)", "versionLimit=versionLimit"],
  uses: ["<RecordStudio box>: versionLimit", "<UploadVideoTab versionLimit>: {versionLimit}"],
};

describe("Try again on a failed new version in the lesson wizard", () => {
  it("Try again on a failed version reaches the provider, one call at a time with U6 g's, and keeps only the day's limit", () => {
    expect(retryOf(parsePage(PAGE))).toEqual(RETRY);
    // Without the shared flag, two presses would ask for two versions, or one beside U6 g's call.
    const GUARD = "async function tryVersionAgain(assetId: string) {\n    if (uploads === null || tryingAgain) return;";
    expect(retryOf(mutated(PAGE, [[GUARD, GUARD.replace(" || tryingAgain", "")]])).statements[0]).toBe("if (uploads === null) return;");
    // In U6 g's words, a version's answer would speak as a failed first video's, and the day's limit would lose its card.
    const KEEP = "    setVersionLimit(versionLimitOf(outcome, assetId, Date.now()));\n";
    expect(retryOf(mutated(PAGE, [[KEEP, "    setFormError(tryAgainLine(outcome, Date.now()));\n"]]))).toMatchObject({
      statements: [...TRY_VERSION_AGAIN.slice(0, -1), "setFormError(tryAgainLine(outcome, Date.now()));"],
      sets: [],
    });
    // Never kept, the limit would leave the Failed card as if nothing had happened.
    expect(retryOf(mutated(PAGE, [[KEEP, ""]]))).toMatchObject({ statements: TRY_VERSION_AGAIN.slice(0, -1), sets: [] });
    // Under the lesson prop's id, a new lesson's version would be followed under "". Cut with the three lines after it,
    // since U6 g's Try again has the same call.
    const CALL = "    const outcome = await uploads.retryRender(assetId, wizardLessonId);\n    if (!openRef.current) return;\n    setTryingAgain(false);\n    setVersionLimit(";
    expect(retryOf(mutated(PAGE, [[CALL, CALL.replace("wizardLessonId", "lesson?.id ?? \"\"")]])).statements[3])
      .toBe("const outcome = await uploads.retryRender(assetId, lesson?.id ?? \"\");");
    // Begun as a limit, the Daily limit card would stand before any Try again.
    const BEGUN = "useState<VersionLimit | null>(null)";
    expect(retryOf(mutated(PAGE, [[BEGUN, "useState<VersionLimit | null>({ assetId: \"\", until: Infinity })"]])).state)
      .toEqual(["const [versionLimit, setVersionLimit] = useState<VersionLimit | null>({ assetId: \"\", until: Infinity });"]);
  });

  it("the tab is handed that Try again and the limit it met", () => {
    expect(handedOf(parsePage(PAGE))).toEqual(HANDED);
    // U6 g's handler would ask for the video's first render again, not the version; one that does nothing would leave a
    // Try again that never asks; and a limit never handed would never draw its card.
    expect(handedOf(mutated(PAGE, [[HANDLER, "onTryVersionAgain={(assetId) => void tryAgain(assetId)}"]])).props[0])
      .toBe("onTryVersionAgain=(assetId) => void tryAgain(assetId)");
    expect(handedOf(mutated(PAGE, [[HANDLER, "onTryVersionAgain={() => undefined}"]])).props[0]).toBe("onTryVersionAgain=() => undefined");
    expect(handedOf(mutated(PAGE, [["versionLimit={versionLimit}", "versionLimit={null}"]]))).toEqual({ props: [HANDED.props[0], "versionLimit=null"], uses: [HANDED.uses[0]] });
  });
});
