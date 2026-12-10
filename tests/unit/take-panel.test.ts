// The recorder's review panel with lecture video on (plan task 3.3a, decision 12): it draws the frame take-frame.ts
// picks, in the approved recorder mock's words (R1 and its two variants, R2, R2's three cards and R3) and the named
// compositions C-R1, C-R3, C-R4, C-R5 and C-R7, and every button calls back into the recorder. 3.3c adds R4 with
// Retry (C-R12, C-R13), R2's Cancel upload with a refused cancel's line (C-R14) and the card for a take over a cap
// (C-R15). Jest renders it to static markup in node; TakePanel calls no hooks, so the tests call it to read its
// handlers from the tree it returns.
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { firstScreenNote, TakePanel, type TakePanelProps } from "@/components/tutor/take-panel";
import type { LessonFind, TakeFrame } from "@/lib/uploads/take-frame";
import {
  lessonLine, r4Line, uploadedTo, uploadingTo, DOT, TAKE_CONFLICT_CARD, TAKE_ENDED_CARD, TAKE_FRAME, TAKE_REPLACED_CARD, TAKE_SIGNED_OUT_LINES,
  TAKE_CANCEL_SIGNED_OUT, TAKE_TRY_AGAIN,
} from "@/lib/uploads/take-words";
import type { LessonStatus, UploadEntry } from "@/lib/uploads/types";
import {
  openUploadsLines, progressLine, tooBigLines, tooLongLines, uploadedPercent, DISCARD_REFUSED, OPEN_UPLOADS_DRAFT_LINE, STOPPED_FRAME, UPLOADING_FRAME,
} from "@/lib/uploads/upload-words";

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
const R1: TakeFrame = { kind: "choose", find: FOUND, busy: false };
const UPLOAD: UploadEntry = {
  assetId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", lessonId: "intro-course-1764936000000", fileName: TAKE.fileName, sizeBytes: 284 * MIB,
  source: "recording", state: "sending", uploadedBytes: 108 * MIB, startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null,
};
const LESSONS = [{ title: "Demand planning" }, { title: "Inventory basics" }, { title: "Course welcome" }];
const OPEN_UPLOADS = openUploadsLines(LESSONS) ?? [];
const NOTE_ID = "take-no-lesson";

function propsWith(over: Partial<TakePanelProps> = {}): TakePanelProps {
  return {
    frame: R1, take: TAKE, now: T + 120_000, refusal: null, onUse: jest.fn(), onUseInstead: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(),
    onBack: jest.fn(), onRecordAgain: jest.fn(), onClose: jest.fn(), onRetry: jest.fn(), onCancelUpload: jest.fn(), discarding: false, cancelRefusal: null,
    ...over,
  };
}

const markupOf = (props: TakePanelProps): string => renderToStaticMarkup(createElement(TakePanel, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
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
    const finding = propsWith({ frame: { kind: "choose", find: { kind: "finding" }, busy: false } });
    const findingTree = treeOf(finding);
    const offFinding = elementReading(findingTree, TAKE_FRAME.use);
    expect([propsOf(offFinding)["aria-disabled"], propsOf(offFinding).onClick, propsOf(offFinding).disabled]).toEqual(["true", undefined, undefined]);
    expect(rolesIn(findingTree, "status")).toEqual([TAKE_FRAME.findingLesson]);
    expect(textOf(markupOf(finding))).toBe([
      HEAD, TAKE_FRAME.putInLesson, TAKE_FRAME.use, TAKE_FRAME.findingLesson, TAKE_FRAME.back, TAKE_FRAME.recordAgain, TAKE_FRAME.downloadCopy, TAKE_FRAME.onlyHere,
    ].join(" "));
    expect(markupOf(finding)).toMatch(/role="status"[^>]*><svg[^>]*animate-spin/);
    // Not found: the amber note, which the off button points at, and Download a copy as a button, the only way to keep the take.
    const missing = propsWith({ frame: { kind: "choose", find: { kind: "missing" }, busy: false } });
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
    const busy = propsWith({ frame: { kind: "choose", find: FOUND, busy: true } });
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
