// The lesson's recording on the wizard's Record tab (plan task 3.3b): recordTabVideo draws the frame
// record-tab-frame.ts picks, in the launcher's place, in the approved recorder mock's words (R2's and R3's lesson
// boxes, recorder.html:481-492 and :626-647) and the named compositions C-R9, C-R10, C-R11 and C-R17, with the Upload
// video tab's own look. It is a plain function that calls no hooks, so the tests call it and read every handler from
// the tree it returns; the markup is read through a fragment. The Upload video tab is rendered beside it only to show
// that R3's box is drawn as its U4 is, the ready recording's box as its U5's is, and the off button as its U6 i's is.
// Since the owner's ask of 10 Dec (a trim for recorded video), the ready recording's box is the Upload tab's own, as
// frames E3 (editor.html:505-548) and C1 b (the captions mock, :538-555) draw it: Edit video, E3 and E4's version block,
// Record again waiting while a version is made, Remove with the card that stands in for the box, and the Captions area.
import { join } from "node:path";
import { Camera, Scissors, Trash2 } from "lucide-react";
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { functionsNamed, importedNames, nodesOf, parsePage } from "./fixtures/page-ast";
import { recordTabVideo, type RecordTabVideoProps } from "@/components/tutor/record-tab-video";
import { UploadVideoTab, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import { Button } from "@/components/ui/button";
import type { KeptContent } from "@/lib/courses/lesson-video";
import type { RecordTabFrame } from "@/lib/uploads/record-tab-frame";
import { recordingHead, RECORD_STALE_BODY, RECORDING_FRAME } from "@/lib/uploads/record-tab-words";
import { DOT } from "@/lib/uploads/take-words";
import type { UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import {
  COURSE_CHANGED_CARD, DRAFT_FAILED_CARD, KEPT_FRAME, PROCESSING_FRAME, READY_FRAME, REPLACEMENT_FRAME, UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";
import {
  doneLine, makingLengthLine, makingLine, versionLimitLines, EDIT_WAITS_LINE, VERSION_BUTTONS, VERSION_FAILED, VERSION_MAKING,
} from "@/lib/uploads/version-words";
import { REMOVAL_WORDS } from "@/lib/uploads/video-removal";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const VIEW = join(__dirname, "..", "..", "src", "components", "tutor", "record-tab-video.tsx");
// Changed on purpose for 3.3-L10 (TK's T1): RecorderLink left video-recorder.tsx with RecordStudio, for record-studio.tsx,
// so the one import of it names that module.
const RECORDER = "@/components/tutor/record-studio";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
// Built from a local time, so the head reads Nov 19 in any time zone, as the mock writes it.
const CREATED = new Date(2026, 10, 19, 12, 0).toISOString();
const HEAD = `Recording${DOT}Nov 19`;
const SIZE = "284 MB";
const HREF = "/app/tutor/record/?rid=k3x9w1mb2r&title=Pricing%20bread&lesson=intro-course-1733400000000";
/** The mock's note-primary in Tailwind, as the Upload tab draws the line on what learners keep. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";
/** The wizard's render, 205 seconds after the take started. */
const NOW = Date.parse(CREATED) + 205_000;
/** The lesson's live recording: another asset than the take R3's box shows. */
const LIVE = "2d3e4f50-6172-4c83-9d94-e5f607182930";
/** What the ready recording's box carries, by the Upload tab's rule (liveVideoFrame). The name is the take's file's, which the box never shows (C-R10). */
const LIVE_BOX = { assetId: LIVE, fileName: "pricing-bread-recording.webm", durationMs: 761_000, canEdit: true };
/** A stand-in for the Captions area the wizard hands the box (C1 b). */
const SLOT = createElement("div", { "data-slot": "captions" }, "CAPTIONS");

type Processing = Extract<RecordTabFrame, { readonly kind: "processing" }>;
/** The ready recording's box: U5, E3 or E4's Failed. */
type Ready = Extract<RecordTabFrame, { readonly kind: "ready" | "versionMaking" | "versionFailed" }>;
/** R2's box: the take uploading from the recorder's tab, with 108 of its 284 MB held. */
const TAKE: RecordTabFrame = { kind: "take", createdAt: CREATED, sizeBytes: 284 * MIB, uploadedBytes: 108 * MIB };
/** R3's box: the recording processing, its owner's, with no live video beside it. */
const PROCESSING: Processing = { kind: "processing", step: "processing", assetId: ASSET, createdAt: CREATED, sizeBytes: 284 * MIB, canRemove: true, replacing: false };
const READY: Ready = { kind: "ready", ...LIVE_BOX, done: null };
/** E3: a new version that keeps 12:16, asked for two minutes before the render. */
const MAKING: Ready = { kind: "versionMaking", ...LIVE_BOX, keptMs: 736_000, startedAt: NOW - 120_000 };
const FAILED: Ready = { kind: "versionFailed", ...LIVE_BOX };
/** U5 with E4's Done: the new version went live, 12:16 down from 12:41. */
const DONE: Ready = { kind: "ready", ...LIVE_BOX, durationMs: 736_000, done: { afterMs: 736_000, beforeMs: 761_000 } };
/** U5 for a take trimmed in the recorder while its full-length copy is made: Edit video waits (the TK design's T13). */
const WAITS: Ready = { ...READY, editWaits: true };
const FAILED_CARD: RecordTabFrame = { kind: "card", stale: false };
const [UPLOADED, CHECKED, PREPARING, WATCH] = PROCESSING_FRAME.steps;

function propsWith(over: Partial<RecordTabVideoProps> = {}): RecordTabVideoProps {
  return {
    frame: TAKE, link: { href: HREF, onOpen: jest.fn() }, draftMade: false, lessonPublished: false, keeps: null, busy: false, discarding: false,
    now: NOW, captions: null, versionLimit: null, onTryVersionAgain: jest.fn(), removing: null, onRemoveVideo: jest.fn(), onKeepVideo: jest.fn(),
    onRemove: jest.fn(), onRetryDraft: jest.fn(), onReload: jest.fn(), ...over,
  };
}
/** The Upload video tab's props for the same video, with all of its handlers. */
function uploadPropsWith(frame: UploadTabFrame, keeps: KeptContent | null, over: Partial<UploadVideoTabProps> = {}): UploadVideoTabProps {
  return {
    frame, limits: { maxUploadBytes: 16 * GIB, maxDurationSeconds: 1800 }, now: NOW, draftMade: false, lessonPublished: false, keeps,
    captions: null, seconds: null, onFile: jest.fn(), onRetry: jest.fn(), onReload: jest.fn(), onRetryUpload: jest.fn(), onCancelUpload: jest.fn(), onDismiss: jest.fn(),
    versionLimit: null, onTryVersionAgain: jest.fn(),
    discarding: false, removing: null, onRemoveVideo: jest.fn(), onKeepVideo: jest.fn(), askReplace: jest.fn(async () => true),
    onReplaceFile: jest.fn(), onReplaceOther: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(), onRemove: jest.fn(), busy: false, ...over,
  };
}

/** The element tree the function returns, with its own handlers; the components inside it aren't expanded. */
const treeOf = (props: RecordTabVideoProps): ReactElement => recordTabVideo(props) as ReactElement;
const markupOf = (props: RecordTabVideoProps): string => renderToStaticMarkup(createElement(Fragment, null, recordTabVideo(props)));
const uploadMarkupOf = (props: UploadVideoTabProps): string => renderToStaticMarkup(createElement(UploadVideoTab, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The steps list as drawn, or nothing when there is none. */
const stepsIn = (markup: string): string => /<ol[\s\S]*?<\/ol>/.exec(markup)?.[0] ?? "";
/** The class names of the markup's first button, sorted: its look, in whatever order the names are written. */
const lookOf = (markup: string): readonly string[] => (/<button[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? "").split(" ").sort();
/**
 * A video's box with its one differing control read as one mark and the Upload tab's hidden picker left out: what the two
 * tabs should draw alike. The control is Record again, as the recorder's link or, while a new version is made, the
 * switched-off button in its place, or the Upload tab's Replace video.
 */
const boxIn = (markup: string): string => markup.replace(/^<input[^>]*>/, "")
  .replace(new RegExp(`<a [^>]*>${RECORDING_FRAME.recordAgain}</a>|<button[^>]*>(${RECORDING_FRAME.recordAgain}|${VIDEO_BUTTONS.replace})</button>`), "[again]");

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
const ofType = (tree: ReactElement, type: unknown): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
/** The one Button reading this text. */
function buttonNamed(tree: ReactElement, name: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0];
}
const click = (button: ReactElement): void => (propsOf(button).onClick as () => void)();
/** The handlers the tree's elements hold, by prop name. */
const handlersIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).flatMap((element) => Object.entries(propsOf(element)).filter(([key, value]) => /^on[A-Z]/.test(key) && typeof value === "function").map(([key]) => key));
/** The tree's links: where each goes, how it opens and what it reads. */
const linksIn = (tree: ReactElement) => ofType(tree, "a").map((anchor) => {
  const { href, target, rel, onClick } = propsOf(anchor);
  return { href, target, rel, onClick, text: textIn(anchor) };
});
/** The tree's progress bars, as a screen reader gets them. */
const barsIn = (tree: ReactElement) => elementsOf(tree).filter((element) => propsOf(element).role === "progressbar").map((bar) => {
  const { "aria-label": label, "aria-valuenow": now, "aria-valuemin": min, "aria-valuemax": max } = propsOf(bar);
  return { label, now, min, max };
});
const rolesIn = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
const hasBin = (button: ReactElement): boolean => elementsOf(button).some((element) => element.type === Trash2);

describe("the lesson's recording on the Record tab", () => {
  it("R2's box: Recording and its day, uploading from the recorder tab, with the server's progress and no button", () => {
    const props = propsWith();
    const tree = treeOf(props);
    const markup = markupOf(props);
    // recorder.html:485-488, in that order. The take's length isn't drawn: the status read carries none (C-R9).
    expect(textOf(markup)).toBe([HEAD, RECORDING_FRAME.fromRecorder, SIZE, RECORDING_FRAME.carryOn].join(" "));
    expect(recordingHead(CREATED)).toBe(HEAD);
    // The box itself is read out as a status (:481), and nothing inside it is one of its own.
    expect([tree.type, propsOf(tree).role]).toEqual(["div", "status"]);
    expect(rolesIn(tree, "status")).toEqual([tree]);
    // The bar stands at what the server holds, 108 of 284 MB, under U2's label.
    expect(barsIn(tree)).toEqual([{ label: UPLOADING_FRAME.progressLabel, now: 38, min: 0, max: 100 }]);
    expect(markup).toContain('role="progressbar" aria-valuenow="38" aria-valuemin="0" aria-valuemax="100" aria-label="Upload progress"');
    expect(markup).toContain('style="width:38%"');
    expect(barsIn(treeOf(propsWith({ frame: { kind: "take", createdAt: CREATED, sizeBytes: 284 * MIB, uploadedBytes: 0 } }))).map((bar) => bar.now)).toEqual([0]);
    // The draft line only when the automatic save made the lesson (:489), after the carry-on line.
    expect(textOf(markupOf(propsWith({ draftMade: true })))).toBe([HEAD, RECORDING_FRAME.fromRecorder, SIZE, RECORDING_FRAME.carryOn, UPLOADING_FRAME.draftMade].join(" "));
    // Until the read has a size there is no share to draw: no bar and no size line.
    const unsized = propsWith({ frame: { kind: "take", createdAt: CREATED, sizeBytes: null, uploadedBytes: 0 } });
    expect(textOf(markupOf(unsized))).toBe([HEAD, RECORDING_FRAME.fromRecorder, RECORDING_FRAME.carryOn].join(" "));
    expect(barsIn(treeOf(unsized))).toEqual([]);
    // The upload runs in the recorder's tab, which has its buttons and its keep-open note: nothing here acts.
    expect([handlersIn(tree), ofType(tree, "a"), ofType(tree, "button"), ofType(tree, Button)]).toEqual([[], [], [], []]);
    expect(markup).not.toMatch(/<button|<a |Keep this tab open|Cancel upload| of 284 MB/);
  });

  it("R3's box: the steps with no start, Record again as the recorder's link, Remove for the owner", () => {
    const props = propsWith({ frame: PROCESSING });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // recorder.html:630-643: the head, the chip, the size, the four steps, the line under them, then the two buttons.
    expect(textOf(markup)).toBe([
      HEAD, PROCESSING_FRAME.chip, SIZE, `Done: ${UPLOADED}`, `Done: ${CHECKED}`, `In progress: ${PREPARING}`, `Not started: ${WATCH}`,
      PROCESSING_FRAME.takesAWhile, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
    ].join(" "));
    expect(markup).toMatch(/role="status"[^>]*><ol/);
    // The short "uploaded" state, while the file is still being checked; and a size the read doesn't have is left out.
    const atUploaded = textOf(markupOf(propsWith({ frame: { ...PROCESSING, step: "uploaded", sizeBytes: null } })));
    expect(atUploaded).toBe([
      HEAD, PROCESSING_FRAME.chip, `Done: ${UPLOADED}`, `In progress: ${CHECKED}`, `Not started: ${PREPARING}`, `Not started: ${WATCH}`,
      PROCESSING_FRAME.takesAWhile, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
    ].join(" "));
    // C-R9: no "Started just now." and no length, as the status read carries neither.
    expect(markup).not.toMatch(/Started|12:41/);
    // Record again is the recorder's own link, opened as the launcher opens it, so the next take replaces the video from
    // the recorder's tab: a link, never a button, which would open no tab. Drawn as a small outline button with no icon (:642).
    expect(linksIn(tree)).toEqual([{ href: HREF, target: "_blank", rel: "opener", onClick: props.link.onOpen, text: RECORDING_FRAME.recordAgain }]);
    const [again] = ofType(tree, "a");
    expect(elementsOf(again)).toEqual([again]);
    // Its look is the Button's own small outline, name for name, as Replace video has on the Upload tab, so a change to
    // the Button's look can't leave the link behind. A link is never disabled, so the Button's disabled: names are the
    // only ones it leaves out.
    const outline = lookOf(renderToStaticMarkup(createElement(Button, { size: "sm", variant: "outline" }))).filter((name) => !name.startsWith("disabled:"));
    expect(String(propsOf(again).className).split(" ").sort()).toEqual(outline);
    expect(ofType(tree, Button).map((button) => textIn(button))).toEqual([VIDEO_BUTTONS.remove]);
    // A lesson tab that hands no opener on leaves the link without a click of its own.
    expect(linksIn(treeOf(propsWith({ frame: PROCESSING, link: { href: HREF, onOpen: undefined } }))).map((link) => [link.href, link.onClick])).toEqual([[HREF, undefined]]);
    // Remove: ghost and small with the bin, after Record again; it drops the upload at once.
    const remove = buttonNamed(tree, VIDEO_BUTTONS.remove);
    expect([propsOf(remove).variant, propsOf(remove).size, hasBin(remove), propsOf(remove).disabled]).toEqual(["ghost", "sm", true, false]);
    click(remove);
    expect([(props.onRemove as jest.Mock).mock.calls, (props.onRetryDraft as jest.Mock).mock.calls, (props.onReload as jest.Mock).mock.calls]).toEqual([[[ASSET]], [], []]);
    // C23: only for the upload's owner, as the DELETE answers anyone else's as missing; Record again is for any manager.
    const notMine = treeOf(propsWith({ frame: { ...PROCESSING, canRemove: false } }));
    expect([ofType(notMine, Button), linksIn(notMine).map((link) => link.text), handlersIn(notMine)]).toEqual([[], [RECORDING_FRAME.recordAgain], ["onClick"]]);
    // Remove waits while the tab is busy (a pick, a save or Try again) or a Remove is out.
    for (const over of [{ busy: true }, { discarding: true }]) {
      expect(propsOf(buttonNamed(treeOf(propsWith({ frame: PROCESSING, ...over })), VIDEO_BUTTONS.remove)).disabled).toBe(true);
    }
  });

  it("R3's box beside a ready live video reads as U4 does", () => {
    const replacing: Processing = { ...PROCESSING, replacing: true };
    // R3's text as far as Record again, and whole.
    const plain = textOf(markupOf(propsWith({ frame: PROCESSING })));
    expect(plain.endsWith(` ${RECORDING_FRAME.recordAgain} ${VIDEO_BUTTONS.remove}`)).toBe(true);
    const toAgain = plain.slice(0, -VIDEO_BUTTONS.remove.length).trim();
    // An uploaded-video lesson beside its ready live video (3.2d2's decision 10): learners switch when the new one is ready,
    // and Remove reads Cancel with no bin, so it isn't read as removing the live video.
    const switching = propsWith({ frame: replacing, keeps: null });
    const switchingMarkup = markupOf(switching);
    expect(textOf(switchingMarkup)).toBe(`${toAgain} ${REPLACEMENT_FRAME.cancel} ${REPLACEMENT_FRAME.switches}`);
    // The line is the box's last, read out as a status; React writes the apostrophe as an entity.
    expect(switchingMarkup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${REPLACEMENT_FRAME.switches.replace("'", "&#x27;")}</p></div>`)).toBe(true);
    const cancel = buttonNamed(treeOf(switching), REPLACEMENT_FRAME.cancel);
    expect([propsOf(cancel).variant, propsOf(cancel).size, hasBin(cancel)]).toEqual(["ghost", "sm", false]);
    click(cancel);
    expect((switching.onRemove as jest.Mock).mock.calls).toEqual([[ASSET]]);
    // Not its owner's: no Cancel, yet the line still shows.
    expect(textOf(markupOf(propsWith({ frame: { ...replacing, canRemove: false }, keeps: null })))).toBe(`${toAgain} ${REPLACEMENT_FRAME.switches}`);
    // A YouTube lesson's or a text or code lesson's own line wins, beside a live video or not, with Remove as it is.
    for (const keeps of ["youtube", "text", "ready"] as const) {
      for (const frame of [PROCESSING, replacing]) {
        const markup = markupOf(propsWith({ frame, keeps }));
        expect([keeps, frame.replacing, textOf(markup)]).toEqual([keeps, frame.replacing, `${plain} ${KEPT_FRAME[keeps]}`]);
        expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME[keeps]}</p></div>`)).toBe(true);
      }
    }
    // With no live video beside it and nothing kept, no line.
    expect(textOf(markupOf(propsWith({ frame: PROCESSING, keeps: null })))).toBe(plain);
    // R3's note 655: "in the same states as an uploaded file (U4 and U5), except that Replace video reads Record again".
    // So for every step, kept line, live video and owner, the box reads as the Upload tab's U4 for an upload this tab
    // didn't send, with the head where the file's name is, and its steps list is the same markup.
    const rows = (["uploaded", "processing"] as const).flatMap((step) => ([null, "youtube", "text", "ready"] as const).flatMap((keeps) =>
      [false, true].flatMap((beside) => [true, false].map((canRemove) => {
        const record = markupOf(propsWith({ frame: { ...PROCESSING, step, canRemove, replacing: beside }, keeps }));
        const upload = uploadMarkupOf(uploadPropsWith({
          kind: "processing", step, assetId: ASSET, fileName: HEAD, sizeBytes: 284 * MIB, startedAt: null, sent: false, canRemove, replacing: beside,
        }, keeps));
        return {
          name: `${step}, keeps ${keeps}, ${beside ? "beside a live video" : "alone"}, ${canRemove ? "mine" : "not mine"}`,
          record: textOf(record), upload: textOf(upload).replace(VIDEO_BUTTONS.replace, RECORDING_FRAME.recordAgain),
          recordSteps: stepsIn(record), uploadSteps: stepsIn(upload), recordBox: boxIn(record), uploadBox: boxIn(upload),
        };
      }))));
    expect(rows).toHaveLength(32);
    expect(rows.filter((row) => row.record !== row.upload).map((row) => [row.name, row.record, row.upload])).toEqual([]);
    expect(rows.filter((row) => row.recordSteps === "" || row.recordSteps !== row.uploadSteps).map((row) => row.name)).toEqual([]);
    // And the rest of the box is the same markup, but for that one control, so neither tab's look drifts from the other's.
    expect(rows.filter((row) => !row.recordBox.includes("[again]") || row.recordBox !== row.uploadBox).map((row) => row.name)).toEqual([]);
  });

  it("U5 for a recording: Recording, Ready, its length, then Edit video, Record again in Replace video's place, and Remove", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: READY, onEditVideo });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // C-R10: headed "Recording", with no date. The badge on the thumbnail is for the eye; the length line reads it out.
    // The buttons changed on purpose for the owner's ask of 10 Dec (a trim for recorded video): C-R10 left Record again
    // alone here, and frames E3 (editor.html:531-535) and C1 b (the captions mock, :545-548) draw Edit video, Record again
    // and Remove, in the Upload tab's order of Edit video, Replace video and Remove.
    const shown = ["12:41", RECORDING_FRAME.head, READY_FRAME.chip, "12:41", VERSION_BUTTONS.edit, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove];
    expect(textOf(markup)).toBe([...shown, READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(/aria-hidden="true"><svg[^>]*lucide-play/);
    expect(markup).toMatch(/emerald[^"]*">Ready</);
    // The thumbnail with its badge and the Ready chip are the Upload tab's own for a ready video (U5), mark for mark.
    const u5 = uploadMarkupOf(uploadPropsWith({ kind: "ready", assetId: ASSET, fileName: RECORDING_FRAME.head, durationMs: 761_000, canEdit: true, done: null }, null));
    const thumbIn = (drawn: string): string => /<div class="[^"]*" aria-hidden="true">[\s\S]*?<\/div>/.exec(drawn)?.[0] ?? "";
    const chipIn = (drawn: string): string => /<span class="[^"]*">Ready<\/span>/.exec(drawn)?.[0] ?? "";
    expect([thumbIn(markup), chipIn(markup)]).toEqual([thumbIn(u5), chipIn(u5)]);
    expect([thumbIn(markup).includes("12:41"), chipIn(markup) !== ""]).toEqual([true, true]);
    // Record again is still the recorder's own link, where the Upload tab has Replace video; Edit video and Remove are
    // buttons. Changed with the buttons above: this pin was the link alone, with no button.
    expect(linksIn(tree)).toEqual([{ href: HREF, target: "_blank", rel: "opener", onClick: props.link.onOpen, text: RECORDING_FRAME.recordAgain }]);
    expect([ofType(tree, Button).map((button) => textIn(button)), handlersIn(tree)]).toEqual([[VERSION_BUTTONS.edit, VIDEO_BUTTONS.remove], ["onClick", "onClick", "onClick"]]);
    // A published lesson leaves the line out, and a length the read doesn't have isn't drawn.
    expect(textOf(markupOf(propsWith({ frame: READY, onEditVideo, lessonPublished: true })))).toBe(shown.join(" "));
    const unknown = markupOf(propsWith({ frame: { ...READY, durationMs: null }, onEditVideo, lessonPublished: true }));
    expect(textOf(unknown)).toBe([RECORDING_FRAME.head, READY_FRAME.chip, VERSION_BUTTONS.edit, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove].join(" "));
    expect(unknown).not.toContain("absolute bottom-1");
    // A text or code lesson's ready recording waits for the save that switches it (U5's line); U4's lines aren't U5's.
    const plain = textOf(markup);
    const waiting = markupOf(propsWith({ frame: READY, onEditVideo, keeps: "ready" }));
    expect(textOf(waiting)).toBe(`${plain} ${KEPT_FRAME.ready}`);
    expect(waiting.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    for (const keeps of ["youtube", "text"] as const) expect(textOf(markupOf(propsWith({ frame: READY, onEditVideo, keeps })))).toBe(plain);
    // No date or file name (C-R10), and neither Replace video nor Preview, which neither tab draws yet. Changed on purpose
    // with the buttons above: this pin also named Remove and Edit video while C-R10 left them out of the box.
    expect(markup).not.toMatch(/Nov 19|webm|Replace video|Preview/);
  });

  it("Edit video on the ready recording: exactly one, for someone who may edit, once the wizard hands a handler", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: READY, onEditVideo });
    const tree = treeOf(props);
    const editsIn = (drawn: ReactElement): readonly ReactElement[] => ofType(drawn, Button).filter((button) => textIn(button) === VERSION_BUTTONS.edit);
    // U5's own Edit video (upload-version-views.tsx), first in the row as frame E3 draws it (editor.html:533): outline and
    // small, with the scissors.
    expect(editsIn(tree)).toHaveLength(1);
    const [edit] = editsIn(tree);
    expect([propsOf(edit).variant, propsOf(edit).size, propsOf(edit).disabled, elementsOf(edit).some((element) => element.type === Scissors)])
      .toEqual(["outline", "sm", false, true]);
    expect(ofType(tree, Button)[0]).toBe(edit);
    // It opens the editor on the live recording, the frame's own video, and does nothing else.
    click(edit);
    expect([onEditVideo.mock.calls, (props.onRemove as jest.Mock).mock.calls, (props.onRemoveVideo as jest.Mock).mock.calls, (props.link.onOpen as jest.Mock).mock.calls])
      .toEqual([[[LIVE]], [], [], []]);
    // None without a handler, nor for someone who may not edit, in each frame of the box.
    for (const frame of [READY, MAKING, FAILED, DONE]) {
      const count = (over: Partial<RecordTabVideoProps>): number => editsIn(treeOf(propsWith({ frame, ...over }))).length;
      expect([frame.kind, count({ onEditVideo }), count({}), count({ frame: { ...frame, canEdit: false }, onEditVideo })]).toEqual([frame.kind, 1, 0, 0]);
    }
    // It waits while the tab is busy, a DELETE is out or a new version is made (editor.html:533, :548), and is on again
    // once the version failed or went live.
    const off = (frame: Ready, over: Partial<RecordTabVideoProps> = {}): unknown => propsOf(editsIn(treeOf(propsWith({ frame, onEditVideo, ...over })))[0]).disabled;
    expect([off(READY, { busy: true }), off(READY, { discarding: true }), off(MAKING), off(FAILED), off(DONE)]).toEqual([true, true, true, false, false]);
  });

  it("while the whole take is made ready for editing, Edit video is off with the owner's line under the buttons, Record again and Remove stay on, and the chip reads Ready (T13)", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: WAITS, onEditVideo });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // The owner's answer of 11 Dec (2a) to the TK design's section 5, item 1: U5's box, its chip Ready, as learners watch
    // it, Edit video off as frame E3 draws it while a version is made, and the line under the buttons, before the publish one.
    const shown = ["12:41", RECORDING_FRAME.head, READY_FRAME.chip, "12:41", VERSION_BUTTONS.edit, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove];
    expect(textOf(markup)).toBe([...shown, EDIT_WAITS_LINE, READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(/emerald[^"]*">Ready</);
    expect(markup).toContain(`</div><p class="mt-2 text-xs text-zinc-500">${EDIT_WAITS_LINE}</p><p class="mt-2 text-xs text-zinc-500">`);
    expect(textOf(markupOf(propsWith({ frame: WAITS, onEditVideo, lessonPublished: true })))).toBe([...shown, EDIT_WAITS_LINE].join(" "));
    const edit = buttonNamed(tree, VERSION_BUTTONS.edit);
    expect([propsOf(edit).disabled, propsOf(buttonNamed(tree, VIDEO_BUTTONS.remove)).disabled]).toEqual([true, false]);
    // Record again is still the recorder's own link, and Remove asks the wizard; nothing opens the editor.
    expect(linksIn(tree)).toEqual([{ href: HREF, target: "_blank", rel: "opener", onClick: props.link.onOpen, text: RECORDING_FRAME.recordAgain }]);
    click(buttonNamed(tree, VIDEO_BUTTONS.remove));
    expect([(props.onRemoveVideo as jest.Mock).mock.calls, onEditVideo.mock.calls]).toEqual([[[]], []]);
    // Only while editWaits: once the copy is made, the box is U5 again, with Edit video on and no line.
    const made = treeOf(propsWith({ frame: READY, onEditVideo }));
    expect([markupOf(propsWith({ frame: READY, onEditVideo })).includes(EDIT_WAITS_LINE), propsOf(buttonNamed(made, VERSION_BUTTONS.edit)).disabled])
      .toEqual([false, false]);
    // With no Edit video drawn (no handler, or someone who may not edit), there is nothing waiting to explain: no line.
    expect([propsWith({ frame: WAITS }), propsWith({ frame: { ...WAITS, canEdit: false }, onEditVideo })].map((over) => markupOf(over).includes(EDIT_WAITS_LINE)))
      .toEqual([false, false]);
  });

  it("E3 and E4 on the Record tab: the Upload tab's own version block, between the head and the buttons", () => {
    // E3 (editor.html:521-535): the chip, both lengths, the step and what learners see.
    const making = markupOf(propsWith({ frame: MAKING, onEditVideo: jest.fn() }));
    expect(textOf(making)).toBe([
      "12:41", RECORDING_FRAME.head, VERSION_MAKING.chip, makingLengthLine(761_000, 736_000), `In progress: ${VERSION_MAKING.step}`, makingLine(NOW - 120_000, NOW),
      VERSION_BUTTONS.edit, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished,
    ].join(" "));
    expect(making).toContain(`bg-primary/10 text-primary">${VERSION_MAKING.chip}<`);
    expect(making).toMatch(/role="status"[^>]*><ol/);
    expect(making).not.toContain(`>${READY_FRAME.chip}<`);
    // E4's Failed (editor.html:576-584): Try again makes that version again, E4's own handler, never R3's Remove or U5's.
    const failed = propsWith({ frame: FAILED, onEditVideo: jest.fn() });
    expect(textOf(markupOf(failed))).toBe([
      "12:41", RECORDING_FRAME.head, READY_FRAME.chip, "12:41", VERSION_FAILED.title, VERSION_FAILED.body, VERSION_FAILED.tryAgain,
      VERSION_BUTTONS.edit, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished,
    ].join(" "));
    const tryAgain = buttonNamed(treeOf(failed), VERSION_FAILED.tryAgain);
    expect(propsOf(tryAgain).disabled).toBe(false);
    click(tryAgain);
    expect([(failed.onTryVersionAgain as jest.Mock).mock.calls, (failed.onRemove as jest.Mock).mock.calls, (failed.onRemoveVideo as jest.Mock).mock.calls])
      .toEqual([[[LIVE]], [], []]);
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: FAILED, busy: true })), VERSION_FAILED.tryAgain)).disabled).toBe(true);
    // E4's Daily limit card in the Failed card's place while a limit met for this video stands (editor.html:591-599).
    const until = NOW + 3_600_000;
    expect(textOf(markupOf(propsWith({ frame: FAILED, versionLimit: { assetId: LIVE, until } })))).toBe([
      "12:41", RECORDING_FRAME.head, READY_FRAME.chip, "12:41", ...versionLimitLines(until, NOW), RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
      READY_FRAME.whenPublished,
    ].join(" "));
    // E4's Done (editor.html:562-570), above the buttons.
    expect(textOf(markupOf(propsWith({ frame: DONE })))).toBe([
      "12:16", RECORDING_FRAME.head, READY_FRAME.chip, "12:16", doneLine(736_000, 761_000), RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
      READY_FRAME.whenPublished,
    ].join(" "));
    // The block is the Upload tab's versionBlock, called and never copied: the view imports it, declares none of its own,
    // and takes only Edit video and its waiting line from the version views, whose other parts the block draws.
    const source = parsePage(VIEW);
    expect(importedNames(source, "@/components/tutor/upload-video-tab")).toContain("versionBlock");
    expect(nodesOf(source).filter(ts.isCallExpression).map((call) => call.expression.getText(source))).toContain("versionBlock");
    expect(functionsNamed(source, source, "versionBlock")).toEqual([]);
    // Changed on purpose for the TK design's T13: the line while Edit video waits for a take's full-length copy is the
    // shared view's too, so the two tabs draw it alike.
    expect(importedNames(source, "@/components/tutor/upload-version-views")).toEqual(["editVideoButton", "editWaitsLine"]);
  });

  it("Record again waits while a new version is made: a switched-off button in the link's place, as frame E3 draws it", () => {
    const props = propsWith({ frame: MAKING, onEditVideo: jest.fn() });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // editor.html:534 and :548: Edit video and Record again wait until the new version is done. A link can't be switched
    // off, so there is no link then: nothing opens the recorder's tab, whose take would replace the video.
    expect([linksIn(tree), markup.includes("<a ")]).toEqual([[], false]);
    // The small outline button the link is drawn as, switched off and read out so (disabled and aria-disabled, as the
    // mocks' own off tab is, editor.html:515), with no handler.
    const again = buttonNamed(tree, RECORDING_FRAME.recordAgain);
    expect([propsOf(again).variant, propsOf(again).size, propsOf(again).disabled, propsOf(again)["aria-disabled"], propsOf(again).onClick])
      .toEqual(["outline", "sm", true, "true", undefined]);
    const againTag = new RegExp(`<button[^>]*>${RECORDING_FRAME.recordAgain}</button>`).exec(markup)?.[0] ?? "";
    expect(againTag).toMatch(/ disabled="" aria-disabled="true">/);
    // It is the Upload tab's switched-off Replace video in E3, mark for mark, but for its words and aria-disabled.
    const u5 = uploadMarkupOf(uploadPropsWith({ ...MAKING, fileName: RECORDING_FRAME.head }, null));
    const replaceTag = new RegExp(`<button[^>]*>${VIDEO_BUTTONS.replace}</button>`).exec(u5)?.[0] ?? "";
    expect(againTag.replace(' aria-disabled="true"', "").replace(RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.replace)).toBe(replaceTag);
    expect(replaceTag).toContain(' disabled=""');
    // In order: Edit video, Record again, Remove; Edit video waits beside it and Remove stays on (editor.html:535).
    expect(ofType(tree, Button).map((button) => [textIn(button), propsOf(button).disabled])).toEqual([
      [VERSION_BUTTONS.edit, true], [RECORDING_FRAME.recordAgain, true], [VIDEO_BUTTONS.remove, false],
    ]);
    expect((props.link.onOpen as jest.Mock).mock.calls).toEqual([]);
    // Once the version failed or went live it is the recorder's link again; and a busy tab alone never switches it off, as
    // before, as the recorder's tab saves nothing of this wizard's.
    for (const frame of [READY, FAILED, DONE]) {
      for (const over of [{}, { busy: true }, { discarding: true }]) {
        const shown = treeOf(propsWith({ frame, ...over }));
        expect([frame.kind, over, linksIn(shown).map((link) => link.text), ofType(shown, Button).some((button) => textIn(button) === RECORDING_FRAME.recordAgain)])
          .toEqual([frame.kind, over, [RECORDING_FRAME.recordAgain], false]);
      }
    }
    // While a version is made it waits for every manager, not only one who may edit: no link and the button off for a
    // manager who may not edit, when the wizard hands no Edit video, and while the tab is busy or a DELETE is out.
    for (const over of [{ frame: { ...MAKING, canEdit: false } }, { onEditVideo: undefined }, { busy: true }, { discarding: true }]) {
      const shown = treeOf(propsWith({ frame: MAKING, onEditVideo: jest.fn(), ...over }));
      expect([over, linksIn(shown), propsOf(buttonNamed(shown, RECORDING_FRAME.recordAgain)).disabled]).toEqual([over, [], true]);
    }
  });

  it("Remove on the ready recording asks the wizard, and the Upload tab's own card stands in for the box until the save", () => {
    // U5's Remove (C1 b, editor.html:535): ghost and small with the bin, last in the row. It asks the wizard, which marks
    // the save, so nothing goes before then; never R3's Remove, which drops a recording still processing at once.
    for (const frame of [READY, MAKING, FAILED, DONE]) {
      const props = propsWith({ frame });
      const remove = buttonNamed(treeOf(props), VIDEO_BUTTONS.remove);
      expect([frame.kind, propsOf(remove).variant, propsOf(remove).size, hasBin(remove), propsOf(remove).disabled]).toEqual([frame.kind, "ghost", "sm", true, false]);
      click(remove);
      expect([frame.kind, (props.onRemoveVideo as jest.Mock).mock.calls, (props.onRemove as jest.Mock).mock.calls]).toEqual([frame.kind, [[]], []]);
      // It waits while the tab is busy or a DELETE is out; a version being made leaves it on.
      for (const over of [{ busy: true }, { discarding: true }]) {
        expect([frame.kind, over, propsOf(buttonNamed(treeOf(propsWith({ frame, ...over })), VIDEO_BUTTONS.remove)).disabled]).toEqual([frame.kind, over, true]);
      }
    }
    // Remove chosen: the card that stands in for U5 until the save (removing-video-card.tsx, unchanged, in the removal
    // mock's words), headed "Recording" as the box is (C-R10). No approved frame draws it on the Record tab: frame 3 of
    // the removal mock draws it on the Upload tab.
    const lines = [REMOVAL_WORDS.removed, REMOVAL_WORDS.untilThen, REMOVAL_WORDS.toSave];
    const props = propsWith({ frame: READY, removing: lines, onEditVideo: jest.fn(), captions: SLOT, keeps: "ready" });
    const tree = treeOf(props);
    const markup = markupOf(props);
    expect(textOf(markup)).toBe(["12:41", RECORDING_FRAME.head, "12:41", ...lines, REMOVAL_WORDS.keep].join(" "));
    // Keep the video, the undo, alone: no Edit video, Record again or Remove, and no save line or Captions area under it.
    expect([linksIn(tree), ofType(tree, Button).map((button) => textIn(button))]).toEqual([[], [REMOVAL_WORDS.keep]]);
    expect([markup.includes("CAPTIONS"), markup.includes(KEPT_FRAME.ready)]).toEqual([false, false]);
    click(buttonNamed(tree, REMOVAL_WORDS.keep));
    expect([(props.onKeepVideo as jest.Mock).mock.calls, (props.onRemoveVideo as jest.Mock).mock.calls]).toEqual([[[]], []]);
    // Keep the video waits as the Upload tab's does: while the tab is busy or a DELETE is out.
    const keepOff = (over: Partial<RecordTabVideoProps>): unknown => propsOf(buttonNamed(treeOf(propsWith({ frame: READY, removing: lines, ...over })), REMOVAL_WORDS.keep)).disabled;
    expect([keepOff({}), keepOff({ busy: true }), keepOff({ discarding: true })]).toEqual([false, true, true]);
    // The card is the Upload tab's own, mark for mark, in each frame of the box, with "Recording" in the file name's place.
    // Remove is offered to a manager who may not edit as well, so the card stands in for that manager's box too: else the
    // save would be marked while the box still showed, with no Keep the video.
    for (const frame of [READY, MAKING, FAILED, DONE].flatMap((shown) => [shown, { ...shown, canEdit: false }])) {
      const upload = boxIn(uploadMarkupOf(uploadPropsWith({ ...frame, fileName: RECORDING_FRAME.head }, null, { removing: lines })));
      expect([frame.kind, frame.canEdit, markupOf(propsWith({ frame, removing: lines }))]).toEqual([frame.kind, frame.canEdit, upload]);
    }
  });

  it("the Captions area the wizard hands in ends the ready recording's box in each of its frames, and shows nowhere else", () => {
    // C1 b (the captions mock, :551-555): the area sits last in the box, under the buttons, the save line and U5's note.
    for (const frame of [READY, MAKING, FAILED, DONE]) {
      expect([frame.kind, markupOf(propsWith({ frame, captions: SLOT })).endsWith('<div data-slot="captions">CAPTIONS</div></div>')]).toEqual([frame.kind, true]);
      const kept = markupOf(propsWith({ frame, keeps: "ready", captions: SLOT }));
      expect([frame.kind, kept.endsWith(`<p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p><div data-slot="captions">CAPTIONS</div></div>`)])
        .toEqual([frame.kind, true]);
    }
    // Not under a take on its way, a recording still processing, the off state or the draft-failed card: the area shows
    // only under a ready video (the captions mock's note, :585).
    const others: readonly RecordTabFrame[] = [TAKE, PROCESSING, { kind: "off" }, FAILED_CARD];
    expect(others.map((frame) => [frame.kind, markupOf(propsWith({ frame, captions: SLOT })).includes("CAPTIONS")])).toEqual(others.map((frame) => [frame.kind, false]));
  });

  it("the ready recording's box reads as the Upload tab's ready box, but for its head and Record again", () => {
    // R3's note 655 and frame E3's note (editor.html:548): a recording shows "in the same states as an uploaded file (U4
    // and U5), except that Replace video reads Record again". So for each frame of the box, editor, kept line, publish
    // state, wait and Captions area, the box is the Upload tab's own markup with "Recording" where the file's name is,
    // but for that one control, so neither tab's look drifts from the other's.
    const editors = [{ canEdit: true, handler: true }, { canEdit: true, handler: false }, { canEdit: false, handler: true }];
    const limit = { assetId: LIVE, until: NOW + 3_600_000 };
    const frames: ReadonlyArray<readonly [name: string, frame: Ready, limited: Partial<Pick<RecordTabVideoProps, "versionLimit">>]> = [
      ["ready", READY, {}], ["done", DONE, {}], ["making", MAKING, {}], ["making, length unknown", { ...MAKING, keptMs: null }, {}],
      ["failed", FAILED, {}], ["failed, daily limit", FAILED, { versionLimit: limit }],
      // Added on purpose for the TK design's T13: while the whole take is made ready for editing, both tabs draw it alike.
      ["ready, Edit video waiting", WAITS, {}],
    ];
    const rows = frames.flatMap(([name, frame, limited]) => editors.flatMap(({ canEdit, handler }) => ([null, "ready", "youtube"] as const).flatMap((keeps) =>
      [false, true].flatMap((lessonPublished) => [{}, { busy: true }, { discarding: true }].flatMap((wait) => [null, SLOT].map((captions) => {
        const shown = { ...frame, canEdit };
        const shared = { lessonPublished, captions, ...limited, ...wait, ...(handler ? { onEditVideo: jest.fn() } : {}) };
        const record = markupOf(propsWith({ frame: shown, keeps, ...shared }));
        const upload = uploadMarkupOf(uploadPropsWith({ ...shown, fileName: RECORDING_FRAME.head }, keeps, shared));
        return {
          name: `${name}, ${canEdit ? "may edit" : "may not edit"}${handler ? "" : ", no handler"}, keeps ${keeps}, ${lessonPublished ? "published" : "draft"}, `
            + `${JSON.stringify(wait)}, ${captions === null ? "no captions" : "captions"}`,
          record: textOf(record), upload: textOf(upload).replace(VIDEO_BUTTONS.replace, RECORDING_FRAME.recordAgain), recordBox: boxIn(record), uploadBox: boxIn(upload),
        };
      }))))));
    // 756, not 648, with T13's frame: 108 rows for each frame.
    expect(rows).toHaveLength(756);
    expect(rows.filter((row) => row.record !== row.upload).map((row) => [row.name, row.record, row.upload])).toEqual([]);
    expect(rows.filter((row) => !row.recordBox.includes("[again]") || row.recordBox !== row.uploadBox).map((row) => row.name)).toEqual([]);
  });

  it("the AI draft's off state", () => {
    const props = propsWith({ frame: { kind: "off" } });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // C-R17: the button's words and the mock's line (recorder.html:423), and nothing else: no intro and no YouTube steps.
    expect(textOf(markup)).toBe(`${RECORDING_FRAME.open} ${RECORDING_FRAME.off}`);
    // Off, yet focusable, so a screen reader reaches the line it points at: aria-disabled, never the disabled attribute.
    const buttons = ofType(tree, Button);
    expect(buttons.map((button) => [textIn(button), propsOf(button)["aria-disabled"], propsOf(button).disabled, propsOf(button).onClick]))
      .toEqual([[RECORDING_FRAME.open, "true", undefined, undefined]]);
    // The launcher's camera, so it still reads as the recorder's button.
    expect(elementsOf(buttons[0]).filter((element) => element.type === Camera)).toHaveLength(1);
    const described = propsOf(buttons[0])["aria-describedby"];
    expect(typeof described === "string" && described !== "").toBe(true);
    expect(elementsOf(tree).filter((element) => propsOf(element).id === described).map((line) => [line.type, textIn(line)])).toEqual([["p", RECORDING_FRAME.off]]);
    const tag = /<button[^>]*>/.exec(markup)?.[0] ?? "";
    expect(tag).toContain('aria-disabled="true"');
    expect(tag).toContain(`aria-describedby="${String(described)}"`);
    expect(tag).not.toMatch(/ disabled[ =>]/);
    // It looks off as U6 i's button does, name for name, less the top margin that button's own column gives it: here the
    // button is the card's first child, which the card's padding already sets down, as it does the launcher's intro.
    const u6i = lookOf(uploadMarkupOf(uploadPropsWith({ kind: "off" }, null)));
    expect(u6i).toContain("mt-4");
    expect(lookOf(markup)).toEqual(u6i.filter((name) => name !== "mt-4"));
    // Nothing opens the recorder: no link, and nothing that acts.
    expect([ofType(tree, "a"), handlersIn(tree)]).toEqual([[], []]);
    expect(markup).not.toContain("<a ");
  });

  it("the draft-failed card and its stale variant", () => {
    const props = propsWith({ frame: FAILED_CARD });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // U6 j's words in a red alert, with Try again alone (C-R11): there is no file to choose again.
    expect(textOf(markup)).toBe([DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body, DRAFT_FAILED_CARD.tryAgain].join(" "));
    expect(markup).toMatch(/^<div role="alert" class="[^"]*red/);
    expect(markup).not.toContain(DRAFT_FAILED_CARD.chooseAnother);
    // Try again saves the draft again. The card holds no link, so it can open no second recorder tab: the one that
    // opened keeps reading, and finds the lesson once it is saved.
    const tryAgain = buttonNamed(tree, DRAFT_FAILED_CARD.tryAgain);
    expect([propsOf(tryAgain).size, propsOf(tryAgain).disabled]).toEqual(["sm", false]);
    click(tryAgain);
    expect([(props.onRetryDraft as jest.Mock).mock.calls, (props.onReload as jest.Mock).mock.calls, (props.link.onOpen as jest.Mock).mock.calls]).toEqual([[[]], [], []]);
    expect([ofType(tree, "a"), handlersIn(tree)]).toEqual([[], ["onClick"]]);
    // It waits while the save is out.
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: FAILED_CARD, busy: true })), DRAFT_FAILED_CARD.tryAgain)).disabled).toBe(true);
    // The course changed in another tab: a retry would be refused again, so only Reload course is offered, in amber, with
    // C-R11's next step. It starts nothing, so it stays on while the tab is busy.
    const stale = propsWith({ frame: { kind: "card", stale: true }, busy: true });
    const staleTree = treeOf(stale);
    const staleMarkup = markupOf(stale);
    expect(textOf(staleMarkup)).toBe([COURSE_CHANGED_CARD.title, RECORD_STALE_BODY, COURSE_CHANGED_CARD.reload].join(" "));
    expect(staleMarkup).toMatch(/^<div role="alert" class="[^"]*amber/);
    expect(staleMarkup).not.toMatch(/Try again|Choose another file|choose the file again/);
    const reload = buttonNamed(staleTree, COURSE_CHANGED_CARD.reload);
    expect([propsOf(reload).size, propsOf(reload).disabled]).toEqual(["sm", undefined]);
    click(reload);
    expect([(stale.onReload as jest.Mock).mock.calls, (stale.onRetryDraft as jest.Mock).mock.calls]).toEqual([[[]], []]);
    expect([ofType(staleTree, "a"), handlersIn(staleTree)]).toEqual([[], ["onClick"]]);
  });

  it("the launcher frame draws nothing, and the module calls no hook and names the recorder only as a type", () => {
    // RecordStudio draws its own launcher when it gets null: an element that rendered nothing wouldn't be one.
    expect(recordTabVideo(propsWith({ frame: { kind: "launcher" } }))).toBeNull();
    const source = parsePage(VIEW);
    // RecordStudio calls it after an early return, so a hook in here would run on some renders only.
    const calls = nodesOf(source).filter(ts.isCallExpression).map((call) => call.expression.getText(source));
    expect(calls.filter((name) => /^(React\.)?use[A-Z]/.test(name))).toEqual([]);
    expect(calls).toContain("processingSteps");
    // The recorder's link comes in as a type alone: a value import would load the Record tab's launcher, and the two
    // video editors behind it, with every page that draws this tab's box.
    const naming = source.statements.filter(ts.isImportDeclaration)
      .filter(({ moduleSpecifier }) => ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === RECORDER);
    expect(naming.map((declaration) => declaration.getText(source))).toEqual([`import type { RecorderLink } from "${RECORDER}";`]);
    expect(importedNames(source, RECORDER)).toEqual([]);
  });
});
