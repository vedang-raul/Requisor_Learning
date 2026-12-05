// The Upload video tab (plan task 3.2b2, decision 7): it draws the frame upload-tab-frame.ts picks,
// in the approved mock's words (U1, U2, U4, U5 and U6 a, b, c, f, i, j and j's variant), and hands a
// picked or dropped file to the wizard. Jest renders it to static markup in node; the handlers are
// read from the element tree the tab returns, through a component that calls it, so its hooks run.
// 3.2c adds the line saying what learners keep until the video is ready (U4) and that a ready video
// waits for a save to switch a text or code lesson (U5).
import { join } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, functionNamed, mutated, nodesOf, ownerOf, parsePage, written } from "./fixtures/page-ast";
import { firstFile, UploadVideoTab, VIDEO_ACCEPT, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import type { UploadEntry } from "@/lib/uploads/types";
import type { UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import {
  fileLine, limitsLine, progressLine, startedLine, tooBigLines, tooLongLines, CHOOSE_FRAME, COURSE_CHANGED_CARD, DRAFT_FAILED_CARD,
  KEPT_FRAME, NOT_SAVED_FRAME, NOT_VIDEO_CARD, OPEN_UPLOADS_DRAFT_LINE, PROCESSING_FRAME, READY_FRAME, UPLOADING_FRAME,
} from "@/lib/uploads/upload-words";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LIMITS = Object.freeze({ maxUploadBytes: 16 * GIB, maxDurationSeconds: 1800 });
const UPLOAD: UploadEntry = {
  assetId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", lessonId: "intro-course-lesson-1", fileName: "week-3-supply-chains.mp4",
  sizeBytes: 1400 * MIB, source: "file", state: "sending", uploadedBytes: 644 * MIB, failure: null, done: [], startedAt: T,
  uploadedAt: null,
};
const CHOOSE: UploadTabFrame = { kind: "choose", waiting: false, openUploads: null };
const OPEN_UPLOADS = ["You already have 3 unfinished uploads: in Demand planning, Inventory basics and Course welcome.", "Let one finish, or cancel or discard one, then try again."];
/** The mock's note-primary (upload.html:132-133) in Tailwind, with the brand as the primary colour. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";

function propsWith(over: Partial<UploadVideoTabProps> = {}): UploadVideoTabProps {
  return {
    frame: CHOOSE, limits: LIMITS, now: T + 205_000, draftMade: false, lessonPublished: false, keeps: null, seconds: 2538,
    onFile: jest.fn(), onRetry: jest.fn(), onReload: jest.fn(), ...over,
  };
}

const markupOf = (props: UploadVideoTabProps): string => renderToStaticMarkup(createElement(UploadVideoTab, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** The element tree the tab returns, with its own handlers; the components inside it aren't expanded. */
function treeOf(props: UploadVideoTabProps): ReactElement {
  const tree: ReactElement[] = [];
  function Capture() {
    tree.push(UploadVideoTab(props) as ReactElement);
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
/** The text an element holds directly or through its children. */
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const buttonNamed = (tree: ReactElement, name: string): ReactElement => {
  const found = elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function" && textIn(element).includes(name));
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0];
};
const handlersIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).flatMap((element) => Object.keys(propsOf(element)).filter((key) => /^on[A-Z]/.test(key)));
const inputsIn = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === "input");

const TAB = join(__dirname, "..", "..", "src", "components", "tutor", "upload-video-tab.tsx");
/** Each hook call in the tab's file, in order: before or after UploadVideoTab's first return, or the other function it sits in. */
function hooksOf(source: ts.SourceFile): readonly string[] {
  const tab = functionNamed(source, source, "UploadVideoTab");
  const statements: readonly ts.Statement[] = tab.body !== undefined && ts.isBlock(tab.body) ? tab.body.statements : [];
  const firstReturn = statements.findIndex((statement) => nodesOf(statement).some(ts.isReturnStatement));
  return nodesOf(source).filter(ts.isCallExpression).filter((call) => /^(React\.)?use[A-Z]/.test(call.expression.getText(source))).map((call) => {
    const at = statements.findIndex((statement) => ancestorsOf(call).includes(statement));
    if (at < 0) return `in ${ownerOf(call, source)}`;
    return `${firstReturn < 0 || at < firstReturn ? "before" : "after"} the first return: ${written(statements[at], source)}`;
  });
}
const INPUT_REF = "  const inputRef = useRef<HTMLInputElement>(null);\n";
const PICK_NOTE = "  // Outside a browser there is no input behind the ref";

describe("the Upload video tab", () => {
  it("draws U1 with the server's caps", () => {
    const markup = markupOf(propsWith());
    expect(textOf(markup)).toBe([CHOOSE_FRAME.dropHere, CHOOSE_FRAME.or, CHOOSE_FRAME.choose, limitsLine(LIMITS), CHOOSE_FRAME.privacy].join(" "));
    expect(limitsLine(LIMITS)).toBe("MP4, MOV, WebM or MKV, up to 30 minutes and 16 GB.");
    // A hidden picker that takes the four containers, and a button that isn't waiting.
    expect(markup).toContain(`<input type="file" accept="${VIDEO_ACCEPT}" class="hidden"/>`);
    expect(VIDEO_ACCEPT).toBe(".mp4,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska");
    expect(markup).not.toMatch(/ disabled=""|animate-spin|role="alert"/);
    // While waiting, the button is off and spins.
    const waiting = markupOf(propsWith({ frame: { ...CHOOSE, waiting: true } }));
    expect(waiting).toMatch(/<button[^>]* disabled=""[^>]*><svg[^>]*animate-spin/);
    // U6 f above the drop zone, with its draft line only when the automatic save made the lesson.
    const tooMany = markupOf(propsWith({ frame: { ...CHOOSE, openUploads: OPEN_UPLOADS } }));
    expect(textOf(tooMany)).toBe([...OPEN_UPLOADS, CHOOSE_FRAME.dropHere, CHOOSE_FRAME.or, CHOOSE_FRAME.choose, limitsLine(LIMITS), CHOOSE_FRAME.privacy].join(" "));
    expect(tooMany).toMatch(/role="alert" class="[^"]*amber/);
    expect(textOf(markupOf(propsWith({ frame: { ...CHOOSE, openUploads: OPEN_UPLOADS }, draftMade: true })))).toContain(`${OPEN_UPLOADS[1]} ${OPEN_UPLOADS_DRAFT_LINE} ${CHOOSE_FRAME.dropHere}`);
  });

  it("hands a dropped or picked file to the wizard, and ignores drops while waiting", () => {
    const onFile = jest.fn();
    const tree = treeOf(propsWith({ onFile }));
    const zone = elementsOf(tree).find((element) => typeof propsOf(element).onDrop === "function") as ReactElement;
    const first = new File(["a"], "first.mp4", { type: "video/mp4" });
    const second = new File(["b"], "second.mp4", { type: "video/mp4" });
    const prevented = jest.fn();
    (propsOf(zone).onDragOver as (event: unknown) => void)({ preventDefault: prevented });
    (propsOf(zone).onDrop as (event: unknown) => void)({ preventDefault: prevented, dataTransfer: { files: [first, second] } });
    (propsOf(zone).onDrop as (event: unknown) => void)({ preventDefault: prevented, dataTransfer: { files: [] } });
    expect(onFile.mock.calls).toEqual([[first]]);
    expect(prevented).toHaveBeenCalledTimes(3);
    // The picker hands on its first file, then empties itself, so the same file can be picked again.
    const [input] = inputsIn(tree);
    const target = { files: [second], value: "C:\\fakepath\\second.mp4" };
    (propsOf(input).onChange as (event: unknown) => void)({ target });
    expect(onFile.mock.calls).toEqual([[first], [second]]);
    expect(target.value).toBe("");
    (propsOf(input).onChange as (event: unknown) => void)({ target: { files: [], value: "" } });
    expect(onFile).toHaveBeenCalledTimes(2);
    // The button opens the picker; with no browser input behind the ref, it does nothing.
    expect(() => (propsOf(buttonNamed(tree, CHOOSE_FRAME.choose)).onClick as () => void)()).not.toThrow();
    // With the browser's input behind the ref, it clicks that input.
    const click = jest.fn();
    (input as unknown as { readonly ref: { current: unknown } }).ref.current = { click };
    (propsOf(buttonNamed(tree, CHOOSE_FRAME.choose)).onClick as () => void)();
    expect(click).toHaveBeenCalledTimes(1);
    // While waiting, a drop still stops the browser opening the file, but picks nothing.
    const waitingFile = jest.fn();
    const waiting = treeOf(propsWith({ frame: { ...CHOOSE, waiting: true }, onFile: waitingFile }));
    const waitingZone = elementsOf(waiting).find((element) => typeof propsOf(element).onDrop === "function") as ReactElement;
    const stopped = jest.fn();
    (propsOf(waitingZone).onDrop as (event: unknown) => void)({ preventDefault: stopped, dataTransfer: { files: [first] } });
    expect([stopped.mock.calls.length, waitingFile.mock.calls.length]).toEqual([1, 0]);
  });

  it("U6 i turns choosing off", () => {
    const props = propsWith({ frame: { kind: "off" } });
    const markup = markupOf(props);
    expect(textOf(markup)).toBe(`${NOT_SAVED_FRAME.choose} ${NOT_SAVED_FRAME.hint}`);
    // Focusable, so a screen reader reaches the hint it points at; never the disabled attribute.
    const button = /<button[^>]*>/.exec(markup)?.[0] ?? "";
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toMatch(/ disabled[ =>]/);
    const describedBy = /aria-describedby="([^"]+)"/.exec(button)?.[1];
    expect(describedBy).toBeTruthy();
    expect(markup).toContain(`id="${describedBy}" class="mt-3 text-xs text-zinc-500">${NOT_SAVED_FRAME.hint}</p>`);
    // No handler, no picker and no drop words.
    const tree = treeOf(props);
    expect([handlersIn(tree), inputsIn(tree)]).toEqual([[], []]);
    expect(markup).not.toContain(CHOOSE_FRAME.dropHere);
  });

  it("U2 shows progress to screen readers", () => {
    const props = propsWith({ frame: { kind: "uploading", upload: UPLOAD } });
    const markup = markupOf(props);
    expect(markup).toContain('role="progressbar" aria-valuenow="46" aria-valuemin="0" aria-valuemax="100" aria-label="Upload progress"');
    const line = progressLine(UPLOAD, T + 205_000);
    expect(textOf(markup)).toBe([UPLOAD.fileName, UPLOADING_FRAME.chip, fileLine(UPLOAD.sizeBytes, 2538), line, UPLOADING_FRAME.keepOpen].join(" "));
    expect(line).toMatch(/^46% /);
    expect(markup).toMatch(/role="status" class="[^"]*amber[^"]*">Keep this tab open/);
    // The draft line only when the automatic save made the lesson; no Cancel until 3.2d; no picker.
    expect(textOf(markupOf({ ...props, draftMade: true }))).toContain(`${line} ${UPLOADING_FRAME.draftMade} ${UPLOADING_FRAME.keepOpen}`);
    expect(markup).not.toMatch(/Cancel|<input/);
    // A length the file didn't state is left out.
    expect(textOf(markupOf({ ...props, seconds: null }))).toContain(` ${fileLine(UPLOAD.sizeBytes, null)} ${line}`);
  });

  it("U4 lists the steps", () => {
    const processing: UploadTabFrame = { kind: "processing", step: "processing", fileName: "week-3-supply-chains.mp4", sizeBytes: 1400 * MIB, startedAt: T };
    const markup = markupOf(propsWith({ frame: processing }));
    const [uploaded, checked, preparing, ready] = PROCESSING_FRAME.steps;
    expect(textOf(markup)).toBe([
      "week-3-supply-chains.mp4", PROCESSING_FRAME.chip, fileLine(1400 * MIB, 2538),
      `Done: ${uploaded}`, `Done: ${checked}`, `In progress: ${preparing}`, `Not started: ${ready}`,
      startedLine(T, T + 205_000), PROCESSING_FRAME.takesAWhile,
    ].join(" "));
    expect(startedLine(T, T + 205_000)).toBe("Started 3 minutes ago.");
    expect(markup).toContain('<span class="sr-only">In progress: </span>');
    expect(markup).toMatch(/role="status"[^>]*><ol/);
    // The short "uploaded" state, and an upload this tab didn't send: no start, no length, no name or size it doesn't know.
    const elsewhere = markupOf(propsWith({ frame: { kind: "processing", step: "uploaded", fileName: null, sizeBytes: null, startedAt: null } }));
    expect(textOf(elsewhere)).toBe([PROCESSING_FRAME.chip, `Done: ${uploaded}`, `In progress: ${checked}`, `Not started: ${preparing}`, `Not started: ${ready}`, PROCESSING_FRAME.takesAWhile].join(" "));
    const unnamed = markupOf(propsWith({ frame: { ...processing, startedAt: null } }));
    expect(textOf(unnamed)).toContain(`${PROCESSING_FRAME.chip} ${fileLine(1400 * MIB, null)} Done:`);
    expect(markup).not.toMatch(/Replace|Remove|<input/);
  });

  it("U5 says when learners can watch", () => {
    const ready: UploadTabFrame = { kind: "ready", fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000 };
    const markup = markupOf(propsWith({ frame: ready }));
    // The badge on the thumbnail is for the eye; the length line reads it out.
    expect(textOf(markup)).toBe(["42:18", "week-3-supply-chains.mp4", READY_FRAME.chip, "42:18", READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(/aria-hidden="true"><svg[^>]*lucide-play/);
    expect(markup).toMatch(/emerald[^"]*">Ready</);
    // A published lesson leaves the line out, and nothing unknown is drawn.
    expect(textOf(markupOf(propsWith({ frame: ready, lessonPublished: true })))).toBe(["42:18", "week-3-supply-chains.mp4", READY_FRAME.chip, "42:18"].join(" "));
    expect(textOf(markupOf(propsWith({ frame: { kind: "ready", fileName: null, durationMs: null }, lessonPublished: true })))).toBe(READY_FRAME.chip);
    expect(markup).not.toMatch(/1080p|Preview|Edit video|<input/);
  });

  it("U4 says what learners keep, under the steps", () => {
    const processing: UploadTabFrame = { kind: "processing", step: "processing", fileName: "week-3-supply-chains.mp4", sizeBytes: 1400 * MIB, startedAt: T };
    const steps = textOf(markupOf(propsWith({ frame: processing })));
    // A YouTube lesson keeps its video, and a text or code lesson its text: a status line inside the video's
    // box, after the file and its steps, as U4's markup puts it.
    for (const [keeps, line] of [["youtube", KEPT_FRAME.youtube], ["text", KEPT_FRAME.text]] as const) {
      const markup = markupOf(propsWith({ frame: processing, keeps }));
      expect(textOf(markup)).toBe(`${steps} ${line}`);
      expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${line}</p></div>`)).toBe(true);
    }
    // U5's line waits for a ready video, and null says nothing.
    for (const keeps of ["ready", null] as const) expect(textOf(markupOf(propsWith({ frame: processing, keeps })))).toBe(steps);
  });

  it("U5 asks for a save to switch a text or code lesson; U2 says neither", () => {
    const ready: UploadTabFrame = { kind: "ready", fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000 };
    // After the file block, published or not, so unpublished it comes after "Learners can watch it once the
    // lesson is published.", where U5's buttons will sit above it once 3.2d draws them.
    for (const lessonPublished of [false, true]) {
      const plain = textOf(markupOf(propsWith({ frame: ready, lessonPublished })));
      const markup = markupOf(propsWith({ frame: ready, lessonPublished, keeps: "ready" }));
      expect(textOf(markup)).toBe(`${plain} ${KEPT_FRAME.ready}`);
      expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    }
    expect(textOf(markupOf(propsWith({ frame: ready, keeps: "ready" })))).toContain(`${READY_FRAME.whenPublished} ${KEPT_FRAME.ready}`);
    // U4's lines are for a video not ready yet, so U5 draws neither.
    const plainReady = textOf(markupOf(propsWith({ frame: ready })));
    for (const keeps of ["youtube", "text"] as const) expect(textOf(markupOf(propsWith({ frame: ready, keeps })))).toBe(plainReady);
    // U2 draws none, as the mock draws it.
    const uploading: UploadTabFrame = { kind: "uploading", upload: UPLOAD };
    const plainUploading = textOf(markupOf(propsWith({ frame: uploading })));
    for (const keeps of ["youtube", "text", "ready"] as const) expect(textOf(markupOf(propsWith({ frame: uploading, keeps })))).toBe(plainUploading);
  });

  it("the cards say what happened and what to do next", () => {
    const card = (shown: UploadTabFrame, over: Partial<UploadVideoTabProps> = {}) => {
      const props = propsWith({ frame: shown, ...over });
      return { markup: markupOf(props), tree: treeOf(props), props };
    };
    const choose = DRAFT_FAILED_CARD.chooseAnother;
    /** Choose another file, with the browser's input behind the picker's ref: [clicks on the picker, Try again calls]. */
    const chooseAnother = ({ tree, props }: ReturnType<typeof card>): readonly number[] => {
      const click = jest.fn();
      (inputsIn(tree)[0] as unknown as { readonly ref: { current: unknown } }).ref.current = { click };
      (propsOf(buttonNamed(tree, choose)).onClick as () => void)();
      return [click.mock.calls.length, (props.onRetry as jest.Mock).mock.calls.length];
    };
    // U6 a, b and c: red, with Choose another file, which opens the picker: a card has no drop zone, so
    // without it the tutor would be stuck on the card.
    const notVideo = card({ kind: "card", card: { kind: "refused", refusal: { kind: "not_video" } }, waiting: false });
    expect(textOf(notVideo.markup)).toBe([NOT_VIDEO_CARD.title, NOT_VIDEO_CARD.body, NOT_VIDEO_CARD.chooseAnother].join(" "));
    expect(notVideo.markup).toMatch(/role="alert" class="[^"]*red/);
    expect(inputsIn(notVideo.tree)).toHaveLength(1);
    expect(() => (propsOf(buttonNamed(notVideo.tree, choose)).onClick as () => void)()).not.toThrow();
    expect(chooseAnother(notVideo)).toEqual([1, 0]);
    const tooLong = card({ kind: "card", card: { kind: "refused", refusal: { kind: "too_long", seconds: 18_720 } }, waiting: false });
    expect(textOf(tooLong.markup)).toBe([...tooLongLines(18_720, LIMITS), choose].join(" "));
    expect(chooseAnother(tooLong)).toEqual([1, 0]);
    const tooBig = card({ kind: "card", card: { kind: "refused", refusal: { kind: "too_big", sizeBytes: 21 * GIB } }, waiting: false });
    expect(textOf(tooBig.markup)).toBe([...tooBigLines(21 * GIB, LIMITS), choose].join(" "));
    expect(chooseAnother(tooBig)).toEqual([1, 0]);
    // U6 j: red, with Try again first and Choose another file.
    const onRetry = jest.fn();
    const failed = card({ kind: "card", card: { kind: "draft_failed", stale: false, seconds: 2538 }, waiting: false }, { onRetry });
    expect(textOf(failed.markup)).toBe([DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body, DRAFT_FAILED_CARD.tryAgain, choose].join(" "));
    expect(failed.markup).toMatch(/role="alert" class="[^"]*red/);
    expect(chooseAnother(failed)).toEqual([1, 0]);
    (propsOf(buttonNamed(failed.tree, DRAFT_FAILED_CARD.tryAgain)).onClick as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
    // Its variant: amber, with only Reload course.
    const onReload = jest.fn();
    const stale = card({ kind: "card", card: { kind: "draft_failed", stale: true, seconds: null }, waiting: false }, { onReload });
    expect(textOf(stale.markup)).toBe([COURSE_CHANGED_CARD.title, COURSE_CHANGED_CARD.body, COURSE_CHANGED_CARD.reload].join(" "));
    expect(stale.markup).toMatch(/role="alert" class="[^"]*amber/);
    (propsOf(buttonNamed(stale.tree, COURSE_CHANGED_CARD.reload)).onClick as () => void)();
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(stale.props.onRetry).not.toHaveBeenCalled();
  });

  it("a card's picks wait while the page saves", () => {
    /** Each button the card draws, with whether it's off. */
    const buttons = (shown: UploadTabFrame) => elementsOf(treeOf(propsWith({ frame: shown })))
      .filter((element) => typeof propsOf(element).onClick === "function")
      .map((button) => [textIn(button), propsOf(button).disabled === true]);
    const choose = DRAFT_FAILED_CARD.chooseAnother;
    const notVideo = { kind: "refused", refusal: { kind: "not_video" } } as const;
    const failed = { kind: "draft_failed", stale: false, seconds: 2538 } as const;
    // Try again and Choose another file are off while the frame waits, so neither sends a draft beside
    // the page's own save; Reload course starts no save and stays on.
    expect(buttons({ kind: "card", card: notVideo, waiting: true })).toEqual([[choose, true]]);
    expect(buttons({ kind: "card", card: failed, waiting: true })).toEqual([[DRAFT_FAILED_CARD.tryAgain, true], [choose, true]]);
    expect(buttons({ kind: "card", card: { ...failed, stale: true }, waiting: true })).toEqual([[COURSE_CHANGED_CARD.reload, false]]);
    expect(buttons({ kind: "card", card: failed, waiting: false })).toEqual([[DRAFT_FAILED_CARD.tryAgain, false], [choose, false]]);
    // The browser's buttons carry it.
    const markup = markupOf(propsWith({ frame: { kind: "card", card: failed, waiting: true } }));
    expect(markup.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  });

  it("firstFile takes the first dropped file", () => {
    const first = new File(["a"], "first.mp4");
    expect(firstFile({ files: [first, new File(["b"], "second.mp4")] })).toBe(first);
    expect(firstFile({ files: [] })).toBeNull();
    expect(firstFile(null)).toBeNull();
  });

  it("calls its hooks on every render, before any frame returns", () => {
    // React needs the same hooks in the same order on every render, and the frame changes between
    // renders (U1 becomes U2 as an upload starts). Static markup draws each frame once and can't see
    // that, so this reads the file.
    const hooks = ["before the first return: const inputRef = useRef<HTMLInputElement>(null);", "before the first return: const hintId = useId();"];
    expect(hooksOf(parsePage(TAB))).toEqual(hooks);
    // Moved down beside pick, where it's used, the ref would be made for U1 and the cards only, and React
    // would stop the wizard when a pick's start turns U1 into U2.
    expect(hooksOf(mutated(TAB, [[INPUT_REF, ""], [PICK_NOTE, `${INPUT_REF}${PICK_NOTE}`]])))
      .toEqual([hooks[1], "after the first return: const inputRef = useRef<HTMLInputElement>(null);"]);
    // A hook in one frame's part would run only while that frame shows.
    expect(hooksOf(mutated(TAB, [["  const percent = uploadedPercent(upload);", "  const [percent] = useState(uploadedPercent(upload));"]])))
      .toEqual(["in uploadingView", ...hooks]);
  });
});
