// The recorder's review panel with lecture video on (plan task 3.3a, decision 12): it draws the frame take-frame.ts
// picks, in the approved recorder mock's words (R1 and its two variants, R2, R2's three cards and R3) and the named
// compositions C-R1, C-R3, C-R4, C-R5 and C-R7, and every button calls back into the recorder. 3.3c adds R4 with
// Retry (C-R12, C-R13), R2's Cancel upload with a refused cancel's line (C-R14) and the card for a take over a cap
// (C-R15). Jest renders it to static markup in node; TakePanel calls no hooks, so the tests call it to read its
// handlers from the tree it returns. TK (the trim mock of 11 Dec, recorder-trim.html, R1 to R3) adds the take's trim:
// R1 draws TakeReview, the take beside its trim, in a wider card, and the trim mock's R2 and R3 lines say what a trim
// keeps; the card now scrolls from its top when the window is shorter than it.
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { firstScreenNote, TakePanel, type TakePanelProps } from "@/components/tutor/take-panel";
import { TakeReview } from "@/components/tutor/take-review";
import { openSlot, resetTrim, type TakeTrimHandle } from "@/components/tutor/take-trim-state";
import type { LessonFind, TakeFrame } from "@/lib/uploads/take-frame";
import {
  lessonLine, learnersSeeLine, r4Line, trimLine, trimmedOnFinishLine, uploadedTo, uploadingTo, DOT, TAKE_CONFLICT_CARD, TAKE_ENDED_CARD, TAKE_FRAME,
  TAKE_REPLACED_CARD, TAKE_SIGNED_OUT_LINES, TAKE_CANCEL_SIGNED_OUT, TAKE_TRIM, TAKE_TRY_AGAIN,
} from "@/lib/uploads/take-words";
import type { LessonStatus, UploadEntry } from "@/lib/uploads/types";
import {
  openUploadsLines, progressLine, tooBigLines, tooLongLines, uploadedPercent, DISCARD_REFUSED, OPEN_UPLOADS_DRAFT_LINE, STOPPED_FRAME, UPLOADING_FRAME,
} from "@/lib/uploads/upload-words";
import type { Edit } from "@/lib/video/edit-cuts";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import { openTakeTrim } from "@/lib/video/take-trim-frame";
import { moveTrim } from "@/lib/video/trim-input";
import { trimsAcross, widerThanRoom } from "./video/fixtures/held-room";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const MIB = 1024 ** 2;
const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ENDED_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const TITLES = { title: "Supply chains basics", courseTitle: "Operations 101" };
const STATUS: LessonStatus = { lesson: TITLES, live: null, pending: null };
const FOUND: LessonFind = { kind: "found", status: STATUS };
const LINE = `12:41${DOT}284 MB`;
const TAKE = { url: "blob:http://localhost:3000/5d1c7a2e-0f4b-4c8e-9a61-2b3c4d5e6f70", fileName: "pricing-bread-recording.webm", line: LINE };
const HEAD = `${TAKE_FRAME.yourRecording}${DOT}${LINE}`;
// pressing joined R1's frame with TK's T12 (take-frame.ts), on purpose: no press is out in these frames.
const R1: TakeFrame = { kind: "choose", find: FOUND, busy: false, pressing: false };
const UPLOAD: UploadEntry = {
  assetId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", lessonId: "intro-course-1764936000000", fileName: TAKE.fileName, sizeBytes: 284 * MIB,
  source: "recording", state: "sending", uploadedBytes: 108 * MIB, startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null,
};
const LESSONS = [{ title: "Demand planning" }, { title: "Inventory basics" }, { title: "Course welcome" }];
const OPEN_UPLOADS = openUploadsLines(LESSONS) ?? [];
const NOTE_ID = "take-no-lesson";

// trim joined the props with TK's T12, on purpose: null, a take under a second, draws today's frames, which the tests
// before TK pin; the TK cases at the end hand one in.
function propsWith(over: Partial<TakePanelProps> = {}): TakePanelProps {
  return {
    frame: R1, take: TAKE, now: T + 120_000, refusal: null, onUse: jest.fn(), onUseInstead: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(),
    onBack: jest.fn(), onRecordAgain: jest.fn(), onClose: jest.fn(), onRetry: jest.fn(), onCancelUpload: jest.fn(), discarding: false, cancelRefusal: null,
    trim: null, ...over,
  };
}

const markupOf = (props: TakePanelProps): string => renderToStaticMarkup(createElement(TakePanel, props));
/** A held row's room in the markup (D9), which shows nothing (it is invisible) and says nothing (it is aria-hidden). */
const HIDDEN_ROOM = /<span aria-hidden="true" class="invisible [^"]*">[^<]*<\/span>/g;
/**
 * The markup's text, tags left out, so lines split across elements read as they show. Changed on purpose by the D9 fix
 * of 14 Dec: a held row's room is left out, as it neither shows nor reads.
 */
const textOf = (markup: string): string =>
  markup.replace(HIDDEN_ROOM, " ").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The element tree the panel returns, with its own handlers; the components inside it aren't expanded. */
const treeOf = (props: TakePanelProps): ReactElement => TakePanel(props) as ReactElement;

/** Every element in the tree, the root included, in order. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}

type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
/** The text an element holds directly or through its children. */
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
/** The one element whose text is exactly this: a button, a link or a line. */
function elementReading(tree: ReactElement, text: string, type?: unknown): ReactElement {
  const found = elementsOf(tree).filter((element) => textIn(element) === text && (type === undefined || element.type === type))
    .filter((element, _index, all) => !all.some((other) => other !== element && elementsOf(element).includes(other)));
  if (found.length !== 1) throw new Error(`${found.length} elements read ${text}`);
  return found[0];
}
/** Clicks the one element reading this text. One drawn off (disabled, or aria-disabled) can't be clicked, so the check fails. */
function clickOn(tree: ReactElement, text: string): void {
  const props = propsOf(elementReading(tree, text));
  const off = props.disabled === true || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  if (off) throw new Error(`${text} is drawn off`);
  (props.onClick as () => void)();
}
/** The handlers on the tree's elements, by prop name. */
const handlersIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).flatMap((element) => Object.keys(propsOf(element)).filter((key) => /^on[A-Z]/.test(key)));
const ofType = (tree: ReactElement, type: string): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
/** The tree's Download a copy anchors: their href, download name and look, a small link or a button. */
const downloadsIn = (tree: ReactElement) => ofType(tree, "a").map((anchor) => {
  const { href, download, className } = propsOf(anchor);
  return { href, download, text: textIn(anchor), look: String(className).includes("border") ? "button" : "link" };
});
const LINK = { href: TAKE.url, download: TAKE.fileName, text: TAKE_FRAME.downloadCopy, look: "link" };
const BUTTON = { ...LINK, look: "button" };
/** The tree's role=alert and role=status elements, as their text. */
const rolesIn = (tree: ReactElement, role: string): readonly string[] => elementsOf(tree).filter((element) => propsOf(element).role === role).map((element) => textIn(element));

describe("the recorder's review panel", () => {
  it("R1: Use this take for the lesson, the lesson's line and the rows under it", () => {
    const props = propsWith();
    const markup = markupOf(props);
    expect(textOf(markup)).toBe([
      HEAD, TAKE_FRAME.putInLesson, lessonLine(TITLES.title, TITLES.courseTitle), TAKE_FRAME.use, TAKE_FRAME.uploadsFromTab, TAKE_FRAME.back,
      TAKE_FRAME.recordAgain, TAKE_FRAME.downloadCopy, TAKE_FRAME.onlyHere,
    ].join(" "));
    // R1 shows the take itself, and Trim or cut first isn't drawn: it is ruled into E2 (S11).
    const tree = treeOf(props);
    expect(ofType(tree, "video").map((video) => propsOf(video).src)).toEqual([TAKE.url]);
    expect(markup).not.toContain("Trim or cut first");
    // Its three buttons, and nothing else that acts; Download a copy is the take's own small link.
    expect(handlersIn(tree)).toEqual(["onClick", "onClick", "onClick"]);
    clickOn(tree, TAKE_FRAME.use);
    clickOn(tree, TAKE_FRAME.back);
    clickOn(tree, TAKE_FRAME.recordAgain);
    expect([props.onUse, props.onBack, props.onRecordAgain].map((handler) => (handler as jest.Mock).mock.calls)).toEqual([[[]], [[]], [[]]]);
    expect(downloadsIn(tree)).toEqual([LINK]);
    expect(markup).not.toMatch(/ disabled=""|aria-disabled|animate-spin|role="alert"/);
  });

  it("R1 while the lesson is being found, and when it can't be found", () => {
    // C-R1: being found, Use this take is off, with no handler, and the first screen's line sits under the buttons.
    const finding = propsWith({ frame: { kind: "choose", find: { kind: "finding" }, busy: false, pressing: false } });
    const findingTree = treeOf(finding);
    const offFinding = elementReading(findingTree, TAKE_FRAME.use);
    expect([propsOf(offFinding)["aria-disabled"], propsOf(offFinding).onClick, propsOf(offFinding).disabled]).toEqual(["true", undefined, undefined]);
    expect(rolesIn(findingTree, "status")).toEqual([TAKE_FRAME.findingLesson]);
    expect(textOf(markupOf(finding))).toBe([
      HEAD, TAKE_FRAME.putInLesson, TAKE_FRAME.use, TAKE_FRAME.findingLesson, TAKE_FRAME.back, TAKE_FRAME.recordAgain, TAKE_FRAME.downloadCopy, TAKE_FRAME.onlyHere,
    ].join(" "));
    expect(markupOf(finding)).toMatch(/role="status"[^>]*><svg[^>]*animate-spin/);
    // Not found: the amber note, which the off button points at, and Download a copy as a button, the only way to keep the take.
    const missing = propsWith({ frame: { kind: "choose", find: { kind: "missing" }, busy: false, pressing: false } });
    const missingTree = treeOf(missing);
    const note = elementsOf(missingTree).filter((element) => propsOf(element).role === "status");
    expect(note.map((element) => [textIn(element), propsOf(element).id, String(propsOf(element).className).includes("amber")])).toEqual([[TAKE_FRAME.noLesson, NOTE_ID, true]]);
    const offMissing = elementReading(missingTree, TAKE_FRAME.use);
    expect([propsOf(offMissing)["aria-disabled"], propsOf(offMissing)["aria-describedby"], propsOf(offMissing).onClick]).toEqual(["true", NOTE_ID, undefined]);
    expect(downloadsIn(missingTree)).toEqual([BUTTON]);
    expect(textOf(markupOf(missing))).toBe([
      HEAD, TAKE_FRAME.putInLesson, TAKE_FRAME.noLesson, TAKE_FRAME.use, TAKE_FRAME.back, TAKE_FRAME.recordAgain, TAKE_FRAME.downloadCopy,
    ].join(" "));
    // Back to the lesson and Record again still act in both.
    expect([handlersIn(findingTree), handlersIn(missingTree)]).toEqual([["onClick", "onClick"], ["onClick", "onClick"]]);
    // The first screen's line under its heading is the same line, or the same note (recorder.html:373, :430), and nothing once found.
    expect(renderToStaticMarkup(createElement("div", null, firstScreenNote({ kind: "finding" }))))
      .toBe(renderToStaticMarkup(createElement("div", null, elementsOf(findingTree).find((element) => propsOf(element).role === "status"))));
    expect(renderToStaticMarkup(createElement("div", null, firstScreenNote({ kind: "missing" })))).toBe(renderToStaticMarkup(createElement("div", null, note[0])));
    expect(firstScreenNote(FOUND)).toBeNull();
  });

  it("R2: uploading to the lesson, with progressLine's line and the keep-open note", () => {
    const props = propsWith({ frame: { kind: "uploading", upload: UPLOAD, title: TITLES.title } });
    const tree = treeOf(props);
    const markup = markupOf(props);
    expect(textOf(markup)).toBe([HEAD, uploadingTo(TITLES.title), progressLine(UPLOAD, props.now), UPLOADING_FRAME.cancel, TAKE_FRAME.keepOpen, TAKE_FRAME.downloadCopy].join(" "));
    expect(progressLine(UPLOAD, props.now)).toBe(`38%${DOT}108 MB of 284 MB${DOT}about 3 minutes left`);
    const bars = elementsOf(tree).filter((element) => propsOf(element).role === "progressbar").map((bar) => propsOf(bar));
    expect(bars.map(({ "aria-label": label, "aria-valuenow": now }) => [label, now])).toEqual([[UPLOADING_FRAME.progressLabel, uploadedPercent(UPLOAD)]]);
    expect(rolesIn(tree, "status")).toEqual([TAKE_FRAME.keepOpen]);
    expect(ofType(tree, "video").map((video) => propsOf(video).src)).toEqual([TAKE.url]);
    expect(downloadsIn(tree)).toEqual([LINK]);
    // Cancel upload (3.3c, recorder.html:457) sits beside the progress line, and nothing else acts.
    expect(markup).toContain(UPLOADING_FRAME.cancel);
    expect(handlersIn(tree)).toEqual(["onClick"]);
  });

  it("R3: uploaded to the lesson, with Close this tab and Back to the lesson", () => {
    const props = propsWith({ frame: { kind: "uploaded", title: TITLES.title } });
    const tree = treeOf(props);
    expect(textOf(markupOf(props))).toBe([HEAD, uploadedTo(TITLES.title), TAKE_FRAME.preparing, TAKE_FRAME.closeTab, TAKE_FRAME.back, TAKE_FRAME.closeYourself].join(" "));
    const box = elementsOf(tree).filter((element) => propsOf(element).role === "status");
    expect(box.map((element) => [textIn(element), String(propsOf(element).className).includes("emerald")])).toEqual([[`${uploadedTo(TITLES.title)}${TAKE_FRAME.preparing}`, true]]);
    clickOn(tree, TAKE_FRAME.closeTab);
    clickOn(tree, TAKE_FRAME.back);
    expect([(props.onClose as jest.Mock).mock.calls, (props.onBack as jest.Mock).mock.calls]).toEqual([[[]], [[]]]);
    expect(handlersIn(tree)).toEqual(["onClick", "onClick"]);
    // The take is uploaded, so no video and no copy.
    expect([ofType(tree, "video"), downloadsIn(tree)]).toEqual([[], []]);
  });

  it("R2's cards: another video, a newer video, and U6 f", () => {
    // Another upload started meanwhile: Use this take replaces it, with no U6 m (the card asks); Keep the other one keeps the take.
    const conflict = propsWith({ frame: { kind: "conflict", otherAssetId: OTHER_ASSET } });
    const conflictTree = treeOf(conflict);
    expect(textOf(markupOf(conflict))).toBe([HEAD, TAKE_CONFLICT_CARD.title, TAKE_CONFLICT_CARD.question, TAKE_CONFLICT_CARD.use, TAKE_CONFLICT_CARD.keep, TAKE_FRAME.downloadCopy].join(" "));
    expect(rolesIn(conflictTree, "alert")).toEqual([`${TAKE_CONFLICT_CARD.title}${TAKE_CONFLICT_CARD.question}`]);
    clickOn(conflictTree, TAKE_CONFLICT_CARD.use);
    clickOn(conflictTree, TAKE_CONFLICT_CARD.keep);
    expect([(conflict.onUseInstead as jest.Mock).mock.calls, (conflict.onKeepOther as jest.Mock).mock.calls]).toEqual([[[OTHER_ASSET]], [[]]]);
    expect(downloadsIn(conflictTree)).toEqual([LINK]);
    // A newer video replaced the take's upload: its line and Download a copy, as a button, only.
    const replaced = propsWith({ frame: { kind: "replaced" } });
    const replacedTree = treeOf(replaced);
    expect(textOf(markupOf(replaced))).toBe([HEAD, TAKE_REPLACED_CARD.title, TAKE_FRAME.downloadCopy].join(" "));
    expect([rolesIn(replacedTree, "alert"), handlersIn(replacedTree), downloadsIn(replacedTree)]).toEqual([[TAKE_REPLACED_CARD.title], [], [BUTTON]]);
    // The limit of 3: U6 f's lines without the draft line (C-R5), Try again, which repeats the press, and Download a copy.
    const tooMany = propsWith({ frame: { kind: "too_many", lines: OPEN_UPLOADS } });
    const tooManyTree = treeOf(tooMany);
    expect(textOf(markupOf(tooMany))).toBe([HEAD, ...OPEN_UPLOADS, TAKE_TRY_AGAIN, TAKE_FRAME.downloadCopy].join(" "));
    expect(markupOf(tooMany)).not.toContain(OPEN_UPLOADS_DRAFT_LINE);
    clickOn(tooManyTree, TAKE_TRY_AGAIN);
    expect((tooMany.onUse as jest.Mock).mock.calls).toEqual([[]]);
    expect([handlersIn(tooManyTree), downloadsIn(tooManyTree)]).toEqual([["onClick"], [BUTTON]]);
    // Cards show the take's head, not the take.
    expect([conflictTree, replacedTree, tooManyTree].map((tree) => ofType(tree, "video"))).toEqual([[], [], []]);
  });

  it("the ended card's Try again names the ended upload", () => {
    const props = propsWith({ frame: { kind: "ended", assetId: ENDED_ASSET, busy: false } });
    const tree = treeOf(props);
    // C-R4: C6's first line and R4's sentence, with R2's Try again and Download a copy as a button.
    expect(textOf(markupOf(props))).toBe([HEAD, TAKE_ENDED_CARD.title, TAKE_ENDED_CARD.body, TAKE_TRY_AGAIN, TAKE_FRAME.downloadCopy].join(" "));
    expect(rolesIn(tree, "alert")).toEqual([`${TAKE_ENDED_CARD.title}${TAKE_ENDED_CARD.body}`]);
    clickOn(tree, TAKE_TRY_AGAIN);
    expect((props.onTryAgain as jest.Mock).mock.calls).toEqual([[ENDED_ASSET]]);
    expect(downloadsIn(tree)).toEqual([BUTTON]);
    // While its press is out, Try again is off and spins.
    const busy = markupOf(propsWith({ frame: { kind: "ended", assetId: ENDED_ASSET, busy: true } }));
    expect(busy).toMatch(/<button[^>]* disabled=""[^>]*><svg[^>]*animate-spin/);
    expect(markupOf(props)).not.toMatch(/ disabled=""|animate-spin/);
  });

  it("a refused start shows its line under R1's buttons; a pressed or waiting Use this take spins", () => {
    const line = "Lecture video is switched off.";
    const refused = propsWith({ refusal: line });
    expect(rolesIn(treeOf(refused), "alert")).toEqual([line]);
    expect(textOf(markupOf(refused))).toContain(`${TAKE_FRAME.use} ${line} ${TAKE_FRAME.uploadsFromTab}`);
    expect(rolesIn(treeOf(propsWith()), "alert")).toEqual([]);
    // A failed Try again leaves the ended card up, so its line shows there too, under the card's buttons.
    const endedRefused = propsWith({ frame: { kind: "ended", assetId: ENDED_ASSET, busy: false }, refusal: line });
    expect(rolesIn(treeOf(endedRefused), "alert")).toEqual([`${TAKE_ENDED_CARD.title}${TAKE_ENDED_CARD.body}`, line]);
    // C-R7: pressed, or waiting for a read since Stop, the button is off and spins, with no words of its own.
    const busy = propsWith({ frame: { kind: "choose", find: FOUND, busy: true, pressing: false } });
    const button = elementReading(treeOf(busy), TAKE_FRAME.use);
    expect([propsOf(button).disabled, propsOf(button)["aria-disabled"]]).toEqual([true, undefined]);
    expect(markupOf(busy)).toMatch(/<button[^>]* disabled=""[^>]*><svg[^>]*animate-spin[^>]*>.*?<\/svg>Use this take for the lesson<\/button>/);
    expect(textOf(markupOf(busy))).toBe(textOf(markupOf(propsWith())));
  });

  it("R4 with Retry, the take's signed-out words in R4's box, R2's Cancel upload and a refused cancel, and the cap card", () => {
    const line = "Lecture video is switched off.";
    /** The amber role=alert cards in the tree, as their text. */
    const amberAlerts = (tree: ReactElement): readonly string[] => elementsOf(tree)
      .filter((element) => propsOf(element).role === "alert" && String(propsOf(element).className).includes("amber")).map((element) => textIn(element));
    const r4Frame = (over: Partial<Extract<TakeFrame, { readonly kind: "stopped" }>> = {}): TakeFrame =>
      ({ kind: "stopped", assetId: ENDED_ASSET, why: "network", server: false, percent: 38, busy: false, ...over });
    // R4 (recorder.html:662-679): the connection's line, then R4's line with the share the server holds; Retry carries the
    // take's upload on, and Download a copy is a button. Drawn as the cards are: the head, and no video.
    const r4 = propsWith({ frame: r4Frame() });
    const r4Tree = treeOf(r4);
    expect(textOf(markupOf(r4))).toBe([HEAD, STOPPED_FRAME.connection, r4Line(38), STOPPED_FRAME.retry, TAKE_FRAME.downloadCopy].join(" "));
    expect(amberAlerts(r4Tree)).toEqual([`${STOPPED_FRAME.connection}${r4Line(38)}`]);
    clickOn(r4Tree, STOPPED_FRAME.retry);
    expect((r4.onRetry as jest.Mock).mock.calls).toEqual([[ENDED_ASSET]]);
    expect([handlersIn(r4Tree), downloadsIn(r4Tree), ofType(r4Tree, "video")]).toEqual([["onClick"], [BUTTON], []]);
    // C-R13: a stop the server caused reads C1's first line, with R4's second.
    expect(amberAlerts(treeOf(propsWith({ frame: r4Frame({ server: true }) })))).toEqual([`${STOPPED_FRAME.server}${r4Line(38)}`]);
    // C-R12 (Y26): a sign-out reads the take's own two lines in R4's box, then R4's Retry and Download a copy; never U6 e's,
    // which has the tutor choose the file again, when a take has no file until a copy is downloaded.
    const signedOut = propsWith({ frame: r4Frame({ why: "signed_out" }) });
    const signedOutTree = treeOf(signedOut);
    const signedOutText = textOf(markupOf(signedOut));
    expect(signedOutText).toBe([HEAD, ...TAKE_SIGNED_OUT_LINES, STOPPED_FRAME.retry, TAKE_FRAME.downloadCopy].join(" "));
    expect(amberAlerts(signedOutTree)).toEqual([TAKE_SIGNED_OUT_LINES.join("")]);
    expect(signedOutText).not.toContain("Sign in again, then choose the file again");
    clickOn(signedOutTree, STOPPED_FRAME.retry);
    expect([(signedOut.onRetry as jest.Mock).mock.calls, downloadsIn(signedOutTree)]).toEqual([[[ENDED_ASSET]], [BUTTON]]);
    // While Retry's fallback press is out (C-R16), Retry is off and spins; a refused start's line shows under R4's buttons,
    // as the frame stays R4. A refused cancel's line never shows here.
    expect(markupOf(propsWith({ frame: r4Frame({ busy: true }) }))).toMatch(/<button[^>]* disabled=""[^>]*><svg[^>]*animate-spin[^>]*>.*?<\/svg>Retry<\/button>/);
    expect(markupOf(r4)).not.toMatch(/ disabled=""|animate-spin/);
    const r4Refused = propsWith({ frame: r4Frame(), refusal: line, cancelRefusal: DISCARD_REFUSED.failed });
    expect(rolesIn(treeOf(r4Refused), "alert")).toEqual([`${STOPPED_FRAME.connection}${r4Line(38)}`, line]);
    expect(textOf(markupOf(r4Refused))).toContain(`${STOPPED_FRAME.retry} ${TAKE_FRAME.downloadCopy} ${line}`);
    // R2's Cancel upload names the take's upload, and is off while a Cancel's DELETE is out.
    const uploading: TakeFrame = { kind: "uploading", upload: UPLOAD, title: TITLES.title };
    const r2 = propsWith({ frame: uploading });
    clickOn(treeOf(r2), UPLOADING_FRAME.cancel);
    expect((r2.onCancelUpload as jest.Mock).mock.calls).toEqual([[UPLOAD.assetId]]);
    const cancelIn = (props: TakePanelProps) => propsOf(elementReading(treeOf(props), UPLOADING_FRAME.cancel)).disabled;
    expect([cancelIn(r2), cancelIn(propsWith({ frame: uploading, discarding: true }))]).toEqual([false, true]);
    // C-R14: a refused cancel's line for each answer, read out under the progress row; a refused start's line never shows in R2.
    for (const cancelLine of [DISCARD_REFUSED.live, TAKE_CANCEL_SIGNED_OUT, DISCARD_REFUSED.failed]) {
      const refusedCancel = propsWith({ frame: uploading, cancelRefusal: cancelLine, refusal: line });
      expect(rolesIn(treeOf(refusedCancel), "alert")).toEqual([cancelLine]);
      expect(textOf(markupOf(refusedCancel))).toContain(`${progressLine(UPLOAD, refusedCancel.now)} ${UPLOADING_FRAME.cancel} ${cancelLine} ${TAKE_FRAME.keepOpen}`);
    }
    // Nor does a refused cancel's line show in R1 or on the ended card, which show only a refused start's.
    expect(rolesIn(treeOf(propsWith({ cancelRefusal: DISCARD_REFUSED.failed })), "alert")).toEqual([]);
    expect(rolesIn(treeOf(propsWith({ frame: { kind: "ended", assetId: ENDED_ASSET, busy: false }, cancelRefusal: DISCARD_REFUSED.failed })), "alert"))
      .toEqual([`${TAKE_ENDED_CARD.title}${TAKE_ENDED_CARD.body}`]);
    // C-R15: a take over a cap, in U6 b's or U6 c's lines in the amber card, with Download a copy as a button and nothing else.
    const limits = { maxUploadBytes: 16 * 1024 ** 3, maxDurationSeconds: 1800 };
    for (const lines of [tooLongLines(2538, limits), tooBigLines(17 * 1024 ** 3, limits)]) {
      const cap = propsWith({ frame: { kind: "over_cap", lines } });
      const capTree = treeOf(cap);
      expect(textOf(markupOf(cap))).toBe([HEAD, ...lines, TAKE_FRAME.downloadCopy].join(" "));
      expect([amberAlerts(capTree), handlersIn(capTree), downloadsIn(capTree), ofType(capTree, "video")]).toEqual([[lines.join("")], [], [BUTTON], []]);
    }
  });
});

/** R1 as the panel drew it before TK's T12 (take-panel.tsx as at 1dd9aa0), captured then, split before each opening tag. */
const R1_BEFORE: readonly string[] = [
  '<div class="flex flex-1 items-center justify-center overflow-y-auto p-4">',
  '<div class="w-full max-w-3xl space-y-3 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl">',
  '<p class="text-sm font-semibold">Your recording',
  `<span class="font-normal text-zinc-500">${DOT}12:41${DOT}284 MB</span></p>`,
  `<video src="${TAKE.url}" controls="" preload="metadata" class="aspect-video w-full rounded-xl bg-black"></video>`,
  '<div class="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-zinc-800">',
  '<p class="font-semibold">Put it in your lesson</p>',
  `<p class="mt-1 text-sm text-zinc-600">Supply chains basics${DOT}Operations 101</p>`,
  '<div class="mt-3 flex flex-wrap gap-2">',
  '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 bg-primary text-white shadow-glow-sm hover:bg-secondary active:scale-[0.98] h-10 px-4 text-sm" type="button">',
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-upload h-4 w-4" aria-hidden="true">',
  '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>',
  '<polyline points="17 8 12 3 7 8"></polyline>',
  '<line x1="12" x2="12" y1="3" y2="15"></line></svg>Use this take for the lesson</button></div>',
  '<p class="mt-2 text-xs text-zinc-600">It uploads from this tab, so keep the tab open until it finishes.</p></div>',
  '<div class="flex flex-wrap items-center justify-between gap-2">',
  '<div class="flex flex-wrap items-center gap-2">',
  '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 border border-border text-zinc-800 hover:border-primary/60 hover:text-zinc-900 hover:bg-primary/10 h-8 px-3 text-xs" type="button">',
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-arrow-left h-3.5 w-3.5" aria-hidden="true">',
  '<path d="m12 19-7-7 7-7"></path>',
  '<path d="M19 12H5"></path></svg>Back to the lesson</button>',
  '<button class="focus-ring inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 disabled:pointer-events-none disabled:opacity-50 text-zinc-700 hover:text-zinc-900 hover:bg-zinc-100 h-8 px-3 text-xs" type="button">',
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-rotate-ccw h-3.5 w-3.5" aria-hidden="true">',
  '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>',
  '<path d="M3 3v5h5"></path></svg>Record again</button></div>',
  `<a href="${TAKE.url}" download="pricing-bread-recording.webm" class="focus-ring rounded text-xs font-medium text-primary hover:underline">Download a copy</a></div>`,
  '<p class="text-xs text-zinc-500">Your recording only exists in this tab until it&#x27;s uploaded.</p></div></div>',
];
/** The wrapper and the card before T12: the card centred in the wrapper, which cut a tall card's top off. */
const CENTRED = "flex flex-1 items-center justify-center overflow-y-auto p-4";
const CARD_BEFORE = "w-full max-w-3xl space-y-3 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl";
/**
 * Since T12 (the mock's R1 notes, D15): the wrapper scrolls, and the card's auto margins centre it while it fits and
 * let it scroll from its top once it doesn't. The card is 1024 px wide for R1 with a trim, the take beside its trim
 * (the mock's sheet wide), and 768 px for every other frame, as the approved recorder mock draws them.
 */
const WRAPPER = "flex flex-1 overflow-y-auto p-4";
const NARROW = "m-auto w-full max-w-3xl space-y-3 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl";
const WIDE = "m-auto w-full max-w-5xl space-y-3 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl";
/**
 * The D9 fix of 14 Dec: the trim mock's R2 line's row, held under Use this take from before the first trim, in the
 * mock's t-xs c-800 mt-8: one grid cell, in tabular digits, with the line's room, invisible and hidden from screen
 * readers, and the line over it once something is trimmed (take-review-views.tsx's heldLine). Changed on purpose by
 * TKFIX-5 (15 Dec): the row sets the tabular digits for both cells; they were on the room alone.
 */
const HELD = "grid tabular-nums mt-2 text-xs text-zinc-800";
const ROOM = "invisible col-start-1 row-start-1";
const OVER_ROOM = "col-start-1 row-start-1";
/** The held row in a put box's markup. */
const HELD_ROW = /<p (?:aria-hidden="true" )?class="grid tabular-nums mt-2 text-xs text-zinc-800">.*?<\/p>/;
/** The mock's take's R2 line's room: both times its length, the widest line a trim of it can show. */
const TRIM_ROOM = "Uploads the whole take. Learners see it from 12:41 to 12:41. You can trim it again later in the lesson.";
const piecesOf = (markup: string): readonly string[] => markup.split(/(?=<[a-zA-Z])/).filter((piece) => piece !== "");
const classOf = (element: ReactElement): string => String(propsOf(element).className ?? "");
const kidsOf = (element: ReactElement): readonly ReactElement[] =>
  [propsOf(element).children].flat(Infinity).filter((child): child is ReactElement => isValidElement(child));

/** The mock's take, 12:41, under the dev account's cap: whole, and trimmed to 0:04 and 12:31 (R2). */
function opened(): Edit {
  const edit = openTakeTrim(761, 1800);
  if (edit === null) throw new Error("no trim for the mock's take");
  return edit;
}
const trimmed = (): Edit => moveTrim(moveTrim(opened(), "start", 4), "end", 751);
/** useTakeTrim's handle as VideoRecorder hands it on: the panel reads only the trim it draws, and calls nothing. */
const handleOf = (edit: Edit): TakeTrimHandle => ({ edit, change: jest.fn(), reset: jest.fn(), wire: jest.fn() });
/** The one TakeReview in the panel's tree, which the tree holds as an element: its props are what the panel hands it. */
const reviewIn = (tree: ReactElement): Props => {
  const found = elementsOf(tree).filter((element) => element.type === TakeReview);
  if (found.length !== 1) throw new Error(`${found.length} TakeReviews`);
  return propsOf(found[0]);
};
/** An element's children, with a fragment's own children in its place, as the page gets them. */
const flatKids = (element: ReactElement): readonly ReactElement[] => kidsOf(element).flatMap((kid) => (kid.type === React.Fragment ? flatKids(kid) : [kid]));
/** R1's put box, as the panel draws it for a take with no trim: the card's third element, after the head and the video. */
const putIn = (tree: ReactElement): ReactElement => flatKids(kidsOf(tree)[0])[2];
const FINDING_FRAME: TakeFrame = { kind: "choose", find: { kind: "finding" }, busy: false, pressing: false };
const MISSING_FRAME: TakeFrame = { kind: "choose", find: { kind: "missing" }, busy: false, pressing: false };
const UPLOADING: TakeFrame = { kind: "uploading", upload: UPLOAD, title: TITLES.title };
const UPLOADED: TakeFrame = { kind: "uploaded", title: TITLES.title };

describe("the take's trim in the panel (board row TK)", () => {
  it("with no trim (a take under a second), R1 is today's to the byte, in the narrow card, which now scrolls from its top", () => {
    const before = R1_BEFORE.join("");
    expect(piecesOf(markupOf(propsWith()))).toEqual(piecesOf(before.replace(CENTRED, WRAPPER).replace(CARD_BEFORE, NARROW)));
    // Today's video and put box, and no TakeReview.
    const tree = treeOf(propsWith());
    expect([flatKids(kidsOf(tree)[0]).map((kid) => kid.type), elementsOf(tree).filter((element) => element.type === TakeReview)]).toEqual([["p", "video", "div", "div", "p"], []]);
  });

  // TK's fix (the spec review of 11 Dec): the press refuses a take over a cap with C-R15's card, and a trim can't rescue
  // it (D7), so the take gets no trim and R1 is today's, with no R2 line promising an upload; at each cap's edge, a take
  // the press lets through, R1 draws the trim. The trim is the one VideoRecorder hands the panel: useTakeTrim's handle
  // exactly when the take's slot opens one (take-trim-state.ts's openSlot).
  it("a take over the length or the size cap gets no trim, so R1 is today's to the byte, in the narrow card; at each cap's edge it gets one", () => {
    const limits = { maxUploadBytes: 3000, maxDurationSeconds: 1800 };
    const trimFor = (seconds: number, bytes: number): TakeTrimHandle | null => {
      const file = new File([new Uint8Array(bytes)], TAKE.fileName, { type: "video/webm" });
      const edit = openSlot({ url: TAKE.url, seconds, file }, limits)?.edit ?? null;
      return edit === null ? null : handleOf(edit);
    };
    const today = markupOf(propsWith());
    expect([markupOf(propsWith({ trim: trimFor(1801, 3000) })), markupOf(propsWith({ trim: trimFor(60, 3001) }))]).toEqual([today, today]);
    const edges = [trimFor(1800.5, 3000), trimFor(60, 3000)];
    expect(edges.map((trim) => reviewIn(treeOf(propsWith({ trim }))).trim === trim && trim !== null)).toEqual([true, true]);
  });

  it("with a trim, R1 draws TakeReview in the wide card: the take and its trim, with today's put box handed in; the rows under it stay", () => {
    const trim = handleOf(opened());
    const props = propsWith({ trim });
    const tree = treeOf(props);
    // The take is TakeReview's to draw, with its trim, beside today's put box; the panel's own tree has no video.
    const review = reviewIn(tree);
    expect([review.url, review.trim, review.waiting, ofType(tree, "video")]).toEqual([TAKE.url, trim, false, []]);
    // Changed on purpose by the D9 fix of 14 Dec: today's put box with the R2 line's row held under Use this take, its
    // room alone while nothing is trimmed (it was today's put box exactly).
    const put = review.put as ReactElement;
    expect(renderToStaticMarkup(put).replace(HELD_ROW, "")).toBe(renderToStaticMarkup(putIn(treeOf(propsWith()))));
    clickOn(put, TAKE_FRAME.use);
    expect((props.onUse as jest.Mock).mock.calls).toEqual([[]]);
    // The card: the head, TakeReview, then Back to the lesson, Record again and Download a copy, and the line under them.
    const card = kidsOf(tree)[0];
    expect([classOf(tree), classOf(card), flatKids(card).map((kid) => (kid.type === TakeReview ? "TakeReview" : kid.type))])
      .toEqual([WRAPPER, WIDE, ["p", "TakeReview", "div", "p"]]);
    expect(handlersIn(tree)).toEqual(["onClick", "onClick"]);
    expect(downloadsIn(tree)).toEqual([LINK]);
    // Rendered, every word in the mock's order: the ruler's, the trim's, the put box's, then the rows under it.
    expect(textOf(markupOf(props))).toBe([
      HEAD, "0:00 3:00 6:00 9:00 12:41", TAKE_TRIM.legend, EDITOR_WORDS.trimHelp,
      EDITOR_WORDS.startAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setStartHere,
      EDITOR_WORDS.endAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setEndHere, EDITOR_WORDS.playEdit, TAKE_TRIM.reset,
      TAKE_FRAME.putInLesson, lessonLine(TITLES.title, TITLES.courseTitle), TAKE_FRAME.use, TAKE_FRAME.uploadsFromTab, TAKE_FRAME.back, TAKE_FRAME.recordAgain,
      TAKE_FRAME.downloadCopy, TAKE_FRAME.onlyHere,
    ].join(" "));
  });

  it("the card is 1024 px only for R1 with a trim, 768 px for R1 without one and every other frame, and m-auto in a wrapper that scrolls", () => {
    const cardOf = (props: TakePanelProps): readonly string[] => {
      const tree = treeOf(props);
      return [classOf(tree), classOf(kidsOf(tree)[0])];
    };
    const trim = handleOf(trimmed());
    expect([cardOf(propsWith({ trim })), cardOf(propsWith({ frame: FINDING_FRAME, trim })), cardOf(propsWith({ frame: MISSING_FRAME, trim }))])
      .toEqual([[WRAPPER, WIDE], [WRAPPER, WIDE], [WRAPPER, WIDE]]);
    const others: readonly TakeFrame[] = [
      UPLOADING, UPLOADED, { kind: "conflict", otherAssetId: OTHER_ASSET }, { kind: "replaced" }, { kind: "too_many", lines: OPEN_UPLOADS },
      { kind: "over_cap", lines: ["This video is 43 minutes long."] }, { kind: "stopped", assetId: ENDED_ASSET, why: "network", server: false, percent: 38, busy: false },
      { kind: "ended", assetId: ENDED_ASSET, busy: false },
    ];
    expect([R1, ...others].map((frame) => cardOf(propsWith({ frame })))).toEqual([R1, ...others].map(() => [WRAPPER, NARROW]));
    expect(others.map((frame) => cardOf(propsWith({ frame, trim })))).toEqual(others.map(() => [WRAPPER, NARROW]));
  });

  it("the trim mock's R2 line: under Use this take once something is trimmed, after a refused start's line; not once the lesson can't be found", () => {
    const line = trimLine(4, 751);
    expect(line).toBe("Uploads the whole take. Learners see it from 0:04 to 12:31. You can trim it again later in the lesson.");
    const trim = handleOf(trimmed());
    const putOf = (props: TakePanelProps): ReactElement => reviewIn(treeOf(props)).put as ReactElement;
    const putText = (props: TakePanelProps): string => textOf(renderToStaticMarkup(putOf(props)));
    // Found: under Use this take, before the keep-open line, in the mock's t-xs c-800 mt-8. Changed on purpose by the
    // D9 fix of 14 Dec: the line is drawn over its room, in the row held there, which has the mock's classes (the line
    // was its own row, drawn only once trimmed).
    const found = putOf(propsWith({ trim }));
    expect(textOf(renderToStaticMarkup(found))).toBe([TAKE_FRAME.putInLesson, lessonLine(TITLES.title, TITLES.courseTitle), TAKE_FRAME.use, line, TAKE_FRAME.uploadsFromTab].join(" "));
    expect(classOf(elementReading(found, line))).toBe(OVER_ROOM);
    expect(renderToStaticMarkup(found)).toContain(`<p class="${HELD}"><span aria-hidden="true" class="${ROOM}">${TRIM_ROOM}</span><span class="${OVER_ROOM}">${line}</span></p>`);
    // After a refused start's red line, which stays right under the button it explains.
    expect(putText(propsWith({ trim, refusal: "Lecture video is switched off." }))).toContain(`${TAKE_FRAME.use} Lecture video is switched off. ${line} ${TAKE_FRAME.uploadsFromTab}`);
    // While the lesson is being found the trim works, so the line shows under the waiting button (the design's section 5, item 3 a).
    expect(putText(propsWith({ frame: FINDING_FRAME, trim }))).toBe([TAKE_FRAME.putInLesson, TAKE_FRAME.use, line, TAKE_FRAME.findingLesson].join(" "));
    // Once it can't be found, nothing can be put in it: no line, and no row held for one.
    expect(putText(propsWith({ frame: MISSING_FRAME, trim }))).not.toContain(line);
    expect(renderToStaticMarkup(putOf(propsWith({ frame: MISSING_FRAME, trim })))).not.toMatch(HELD_ROW);
    // Nothing trimmed: no line. Changed on purpose by the D9 fix of 14 Dec: the put box is today's but for the row held
    // for the line, its room alone, which neither shows nor reads (it was today's exactly).
    const whole = renderToStaticMarkup(putOf(propsWith({ trim: handleOf(opened()) })));
    const today = renderToStaticMarkup(putIn(treeOf(propsWith())));
    expect([whole.replace(HELD_ROW, ""), textOf(whole)]).toEqual([today, textOf(today)]);
  });

  it("the trim mock's R3 a and R3 b lines say what learners see once something is trimmed; with nothing trimmed, or no trim, today's frames", () => {
    const trim = handleOf(trimmed());
    // R3 a, uploading: under the progress row, in the put box, in the mock's t-xs c-800 mt-8.
    const uploading = propsWith({ frame: UPLOADING, trim });
    const onFinish = trimmedOnFinishLine(4, 751);
    expect(onFinish).toBe("When the upload finishes, the trimmed version is made: learners see it from 0:04 to 12:31.");
    expect(textOf(markupOf(uploading))).toBe([HEAD, uploadingTo(TITLES.title), progressLine(UPLOAD, uploading.now), UPLOADING_FRAME.cancel, onFinish, TAKE_FRAME.keepOpen, TAKE_FRAME.downloadCopy].join(" "));
    expect(classOf(elementReading(treeOf(uploading), onFinish))).toBe("mt-2 text-xs text-zinc-800");
    // A refused cancel's red line stays right under the progress row and its Cancel upload, with the line after it.
    const refused = propsWith({ frame: UPLOADING, trim, cancelRefusal: DISCARD_REFUSED.failed });
    expect(textOf(markupOf(refused))).toContain(`${UPLOADING_FRAME.cancel} ${DISCARD_REFUSED.failed} ${onFinish} ${TAKE_FRAME.keepOpen}`);
    // R3 b, uploaded: in the green box, after "It's being prepared", read out with it.
    const uploaded = propsWith({ frame: UPLOADED, trim });
    const seen = learnersSeeLine(4, 751);
    expect(seen).toBe("Learners see it from 0:04 to 12:31.");
    expect(textOf(markupOf(uploaded))).toBe([HEAD, uploadedTo(TITLES.title), TAKE_FRAME.preparing, seen, TAKE_FRAME.closeTab, TAKE_FRAME.back, TAKE_FRAME.closeYourself].join(" "));
    expect(rolesIn(treeOf(uploaded), "status")).toEqual([`${uploadedTo(TITLES.title)}${TAKE_FRAME.preparing}${seen}`]);
    // Nothing trimmed, or no trim: the frames as they were.
    for (const frame of [UPLOADING, UPLOADED]) {
      const today = markupOf(propsWith({ frame }));
      expect([markupOf(propsWith({ frame, trim: handleOf(opened()) })), today.includes("Learners see it")]).toEqual([today, false]);
    }
  });

  it("the trim waits while a press is out and while the lesson can't be found; it works while the lesson is being found or a read since Stop is awaited", () => {
    const trim = handleOf(trimmed());
    const waitingIn = (find: LessonFind, busy: boolean, pressing: boolean): unknown => reviewIn(treeOf(propsWith({ frame: { kind: "choose", find, busy, pressing }, trim }))).waiting;
    expect([
      waitingIn(FOUND, false, false), waitingIn(FOUND, true, false), waitingIn(FOUND, true, true),
      waitingIn({ kind: "finding" }, false, false), waitingIn({ kind: "finding" }, true, true), waitingIn({ kind: "missing" }, false, false),
    ]).toEqual([false, false, true, false, true, true]);
  });
});

// Check 2 of the browser checks of 14 Dec, in Chrome and Edge at 1366 x 768: the trim mock's R2 line appeared under
// Use this take only once something was trimmed, so the card, centred in the window while it fits (m-auto), grew 40 px
// below the button and lifted it 20 px. A time typed in Start at and committed by the blur of a click on the button's
// lower half then pressed nothing (D9). The card stays centred (the width test above pins m-auto); the line's row is
// held instead, from before the first trim, so the button's place never depends on whether the line shows.
describe("D9: the first trim never moves Use this take for the lesson", () => {
  const putOf = (props: TakePanelProps): ReactElement => reviewIn(treeOf(props)).put as ReactElement;
  /** The put box's rows, each its tag and its class. */
  const rowsOf = (put: ReactElement): readonly unknown[] => kidsOf(put).map((row) => [row.type, classOf(row)]);
  type Cell = readonly [unknown, string, unknown, string];
  /** The held row's cells: its room, then the line over it once there is one; each its tag, class, aria-hidden, text. */
  const cellsOf = (put: ReactElement): readonly Cell[] => {
    const held = kidsOf(put).find((row) => classOf(row) === HELD);
    return held === undefined ? [] : kidsOf(held).map((cell): Cell => [cell.type, classOf(cell), propsOf(cell)["aria-hidden"], textIn(cell)]);
  };
  const ROOM_CELL: Cell = ["span", ROOM, "true", TRIM_ROOM];

  it("the R2 line's row is held under Use this take before the first trim, so the first trim changes no row of the put box, only adds the line", () => {
    // The browser checks' first trim: 0:04 typed in Start at, then Tab.
    const whole = putOf(propsWith({ trim: handleOf(opened()) }));
    const first = putOf(propsWith({ trim: handleOf(moveTrim(opened(), "start", 4)) }));
    expect(rowsOf(first)).toEqual(rowsOf(whole));
    expect(rowsOf(whole)).toEqual([
      ["p", "font-semibold"], ["p", "mt-1 text-sm text-zinc-600"], ["div", "mt-3 flex flex-wrap gap-2"], ["p", HELD], ["p", "mt-2 text-xs text-zinc-600"],
    ]);
    expect([cellsOf(whole), cellsOf(first)]).toEqual([[ROOM_CELL], [ROOM_CELL, ["span", OVER_ROOM, undefined, trimLine(4, 761)]]]);
    // Every later trim, and Reset, keep the row as it is, its room unchanged: only the line's words come and go.
    const reset = putOf(propsWith({ trim: handleOf(resetTrim(trimmed())) }));
    expect([rowsOf(putOf(propsWith({ trim: handleOf(trimmed()) }))), rowsOf(reset), cellsOf(reset)]).toEqual([rowsOf(whole), rowsOf(whole), [ROOM_CELL]]);
    // While the lesson is being found the line can show (the design's section 5, item 3 a), so its row is held there.
    const finding = (edit: Edit): ReactElement => putOf(propsWith({ frame: FINDING_FRAME, trim: handleOf(edit) }));
    expect([rowsOf(finding(trimmed())), cellsOf(finding(opened()))]).toEqual([rowsOf(finding(opened())), [ROOM_CELL]]);
  });

  it("the held room neither shows nor reads: invisible and aria-hidden, so before the first trim the put box shows and reads as today's", () => {
    const whole = putOf(propsWith({ trim: handleOf(opened()) }));
    const rooms = elementsOf(whole).filter((element) => element.type === "span" && propsOf(element)["aria-hidden"] === "true");
    // One room: visibility hidden (invisible), so it shows nothing yet keeps its room; aria-hidden, so a screen reader
    // gets nothing from it, whatever a browser does with hidden text.
    expect(rooms.map((room) => [classOf(room).split(" ").includes("invisible"), textIn(room)])).toEqual([[true, TRIM_ROOM]]);
    // Holding only its room, the row itself is hidden from screen readers too, so the accessibility tree gets no empty
    // paragraph (review TKFIX-3 of 14 Dec); once the line shows, the row reads as the line.
    const heldRowOf = (box: ReactElement): ReactElement => {
      const row = elementsOf(box).find((element) => element.type === "p" && classOf(element) === HELD);
      if (row === undefined) throw new Error("no held row under Use this take");
      return row;
    };
    const first = putOf(propsWith({ trim: handleOf(trimmed()) }));
    expect([propsOf(heldRowOf(whole))["aria-hidden"], propsOf(heldRowOf(first))["aria-hidden"]]).toEqual(["true", undefined]);
    // All the put box shows and reads, the room left out, is today's, word for word.
    expect(textOf(renderToStaticMarkup(whole))).toBe(textOf(renderToStaticMarkup(putIn(treeOf(propsWith())))));
  });

  // TKFIX-5, measured in Chrome and Edge on 15 Dec: in Inter, tabular figures change more than the digits, so this
  // row's room, set in them alone, wrapped later than the plain line over it at 360 px with Larger text, and the first
  // trim grew the row by a line (in a window tall enough to centre the card, lifting Use this take under a click).
  // Set on the row, the same digits reach both cells.
  it("the R2 line's row sets its room and its line in the same digits: tabular on the row, on neither cell alone", () => {
    const numsOf = (element: ReactElement): readonly string[] => classOf(element).split(" ").filter((name) => name.endsWith("-nums"));
    const heldIn = (box: ReactElement): ReactElement | undefined => kidsOf(box).find((row) => classOf(row) === HELD);
    const rows = [opened(), trimmed()].map((edit) => heldIn(putOf(propsWith({ trim: handleOf(edit) }))));
    if (rows.some((row) => row === undefined)) throw new Error("no held row under Use this take");
    const held = rows as readonly ReactElement[];
    expect(held.map(numsOf)).toEqual([["tabular-nums"], ["tabular-nums"]]);
    expect(held.map((row) => kidsOf(row).length)).toEqual([1, 2]);
    expect(held.flatMap((row) => kidsOf(row)).flatMap(numsOf)).toEqual([]);
  });

  // The room never needs fewer lines than the line it holds: every trim's line has the room's words, and none of its
  // times has a digit or a colon the room's lacks (held-room.ts), while both cells take the row's tabular digits, all
  // one width. Wherever the line breaks, the room breaks no later, at every width and text size.
  it.each([1800, 14_400])("under a cap of %i s, the R2 line's room is the same for every trim of a take and holds each line it shows", (cap) => {
    const wrong: string[] = [];
    let lines = 0;
    for (const seconds of [1, 12, 599.6, 761, 3761, cap + 0.5].filter((length) => length <= cap + 0.5)) {
      const whole = openTakeTrim(seconds, cap);
      if (whole === null) throw new Error(`no trim for a take of ${seconds} s`);
      const [room, ...extra] = cellsOf(putOf(propsWith({ trim: handleOf(whole) })));
      if (room === undefined || extra.length > 0 || room[2] !== "true") {
        wrong.push(`${seconds} s: no room under Use this take`);
        continue;
      }
      for (const edit of trimsAcross(whole)) {
        const [kept, line, ...more] = cellsOf(putOf(propsWith({ trim: handleOf(edit) })));
        if (kept === undefined || kept[1] !== ROOM || kept[3] !== room[3] || more.length > 0) {
          wrong.push(`${seconds} s, ${edit.trimStart} to ${edit.trimEnd}: the room changed`);
        }
        if (line === undefined) continue;
        lines += 1;
        wrong.push(...widerThanRoom(line[3], room[3]));
      }
    }
    expect(wrong).toEqual([]);
    // The property can't pass on nothing: most of the moves trim.
    expect(lines).toBeGreaterThan(1000);
  });
});
