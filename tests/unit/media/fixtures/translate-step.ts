// The translation step's and run's tests (FB-LANGS C1): a source caption file, Translate's replies, and an AWS
// script that writes each request on the test's timeline beside the records' stand-ins, so a test can check what
// ran before the answer and in what order. The S3 and Translate clients are the real ones, built by the test
// file's mocked factories with made-up credentials and this script's handler, so nothing can reach AWS. A request
// can be held open until the test lets it go, as a GET that hangs. Each test file mocks its own modules, since
// jest.mock is hoisted per file. The texts are made up.
import { captionVtt, type CaptionCue } from "@/lib/media/caption-cues";
import { TRANSLATE_BATCH_BYTES, translationBatches, type TranslationBatch } from "@/lib/media/caption-translation";
import { captionKey } from "@/lib/media/keys";
import type { StepClock } from "@/lib/server/media/caption-translate-cache";
import { SOURCE_FILE } from "./caption-translation";
import { TEST_MEDIA_CONFIG } from "./config";
import { textReply } from "./reconcile";
import { ASSET } from "./repository";
import { capturingHandler, type CannedResponse, type CapturedRequest, type CapturingHandler } from "./s3";
import { jsonReply, SOURCE_TEXT, TRANSLATED_TEXT, translateReply } from "./translate";

/** The English caption file the tests translate: SOURCE_TEXT's two lines as two cues. */
export const SOURCE_CUES: readonly CaptionCue[] = Object.freeze([
  Object.freeze({ start: 1, end: 4, text: SOURCE_TEXT.split("\n")[0] }),
  Object.freeze({ start: 4.5, end: 7.25, text: SOURCE_TEXT.split("\n")[1] }),
]);
export const SOURCE_VTT = captionVtt(SOURCE_CUES);
/** The characters the source's one batch sends: its two lines and the line break between them. */
export const SOURCE_CHARS = SOURCE_TEXT.length;

/** A caption file's key in the delivery bucket, for the tests' video. */
export const keyOf = (fileId: string): string => captionKey(TEST_MEDIA_CONFIG, ASSET, fileId);
export const SOURCE_KEY = keyOf(SOURCE_FILE);
/** The timeline's step for a read of the source file. */
export const READ_SOURCE = `s3:GET test-delivery ${SOURCE_KEY}`;
export const TRANSLATE = "tr:TranslateText";

/** S3's answer to the source's ranged read. */
export const sourceReply = (vtt: string | Uint8Array = SOURCE_VTT): CannedResponse => textReply(vtt);
/** Translate's answer: the text as TranslatedText, Spanish from English. */
export const translatedReply = (text: unknown = TRANSLATED_TEXT, changes: Readonly<Record<string, unknown>> = {}): CannedResponse =>
  jsonReply(translateReply(text, changes));
export const PUT_DONE: CannedResponse = { status: 200, headers: { etag: '"4d5a2f0b9c1e7a3b6d8f0e2c4a6b8d0f"' } };
export const DELETE_DONE: CannedResponse = { status: 204 };

/** Cues whose words are the given lines, one second each, half a second apart. */
export function cuesOf(lines: readonly string[]): readonly CaptionCue[] {
  return Object.freeze(lines.map((text, index) => Object.freeze({ start: index * 1.5, end: index * 1.5 + 1, text })));
}

/** The batches a run of these cues sends, as the step builds them. */
export const batchesOf = (cues: readonly CaptionCue[]): readonly TranslationBatch[] => translationBatches(cues, TRANSLATE_BATCH_BYTES);

type Request = Parameters<CapturingHandler["handler"]["handle"]>[0];

/** The AWS side of a test: the handler to build clients with, what it received, and how many replies it was given. */
export type AwsScript = {
  readonly handler: { readonly handle: (request: Request) => ReturnType<CapturingHandler["handler"]["handle"]> };
  readonly requests: readonly CapturedRequest[];
  readonly expected: number;
};

// One timeline step per request: Translate's operation, or S3's method, bucket and key.
function labelOf(request: Request): string {
  if (request.hostname.startsWith("translate.")) return `tr:${String(request.headers["x-amz-target"]).split(".").pop()}`;
  return `s3:${request.method} ${request.hostname.split(".")[0]} ${request.path.slice(1)}`;
}

// The body as text before it is captured, as the core's own Translate tests capture it.
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

/**
 * Replies in order, one per request, each request written on the timeline when it is sent. A request whose
 * index is in `holds` waits for that promise before it is answered.
 */
export function awsScript(timeline: string[], replies: readonly CannedResponse[], holds: ReadonlyMap<number, Promise<void>> = new Map()): AwsScript {
  const capture = capturingHandler(...replies);
  let sent = 0;
  const handle = async (request: Request) => {
    const index = sent;
    sent += 1;
    timeline.push(labelOf(request));
    await holds.get(index);
    return capture.handler.handle({ ...request, body: decoded(request.body) });
  };
  return { handler: { handle }, requests: capture.requests, expected: replies.length };
}

/** A promise and the function that settles it: a request held open until the test lets it go. */
export function gate(): { readonly until: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const until = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { until, open };
}

/** What Translate was asked in each request: the body's three fields. */
export const askedOf = (requests: readonly CapturedRequest[]): readonly unknown[] =>
  requests.filter((request) => request.hostname.startsWith("translate.")).map((request) => JSON.parse(request.body ?? "{}"));

/**
 * A step clock on which no time passes: it reads the time given, its waits end at once and its timers never fire, so
 * a run's lease renewal (review finding K2) stays out of the timeline unless a test moves the time on itself.
 */
export const stillClock = (now: () => number): StepClock => ({ now, sleep: async () => undefined, every: () => () => undefined });

/** Lets every pending promise and timer callback queued so far run. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
