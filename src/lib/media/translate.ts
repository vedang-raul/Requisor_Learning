import { TranslateClient, type TranslateClientConfig, TranslateTextCommand } from "@aws-sdk/client-translate";
import { AUTO_LANGUAGES, type AutoLanguage, isAutoLanguage, TRANSLATE_CODES } from "./auto-languages";
import { TRANSLATE_BATCH_BYTES } from "./caption-translation";
import { checkedClientOptions, type ClientOptions } from "./client-options";
import { SETTINGS_RULE, TRANSLATE_REGION, TRANSLATE_REGION_RULE } from "./rules";
import type { MediaConfig } from "./types";

// Captions machine-translated by Amazon Translate (FB-LANGS, design 3.4 and 3.5): one TranslateText call
// per batch of caption lines (caption-translation.ts), in Translate's one Region alone (rules.ts), which
// is the video's own US Region. The languages come only from auto-languages.ts's allow-list, and the
// source is always named, never auto, which would have Translate call Amazon Comprehend. Each call is
// sent once: a call the SDK tried again after a timeout could be billed twice, outside the day's
// reservation, so the caller retries throttling alone. The reply is untrusted: only its own
// TranslatedText string is read, and its TargetLanguageCode, when it gives one, must be the language
// asked for. AWS's text (an error's message) is never read, kept or put in a thrown message. Nothing
// here logs.

/** The one method the core calls on Translate. A TranslateClient fits, and so does a test's recorder. */
export type TranslateSender = Pick<TranslateClient, "send">;

/** Test-only options: made-up credentials, and a stand-in HTTP handler that records requests. */
export type TranslateClientOptions = ClientOptions<TranslateClientConfig["requestHandler"]>;

/** A Translate reply the core cannot use, such as one with no translated text. Never holds values. */
export class TranslateReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslateReplyError";
  }
}

type Fields = Readonly<Record<string, unknown>>;

// Every automatic language, as auto-languages.ts lists them: "en or es".
const LANGUAGE_LIST = `${AUTO_LANGUAGES.slice(0, -1).join(", ")} or ${AUTO_LANGUAGES[AUTO_LANGUAGES.length - 1]}`;
const TEXT_RULE = `text must be 1 to ${TRANSLATE_BATCH_BYTES} bytes as UTF-8`;
// Replaces the client's retry step on each TranslateText, as transcribe.ts does on a Start, so the call
// is sent once whatever client it goes through. Object.freeze keeps the literals the options need; tags
// stays a string[], as the SDK types it.
const ONE_TRY = Object.freeze({ name: "retryMiddleware", step: "finalizeRequest", priority: "high", override: true, tags: ["RETRY"] });
const ENCODER = new TextEncoder();

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

// Own properties only, so nothing inherited can stand in for a field of a reply.
const own = (fields: Fields, name: string): unknown => (Object.hasOwn(fields, name) ? fields[name] : undefined);

/**
 * The Translate client, in Translate's one Region alone, at the Regional endpoint
 * https://translate.<region>.amazonaws.com. It refuses settings in any other Region before anything
 * else, and sets the Region after the options, so no AWS_* variable or ~/.aws/config entry can move
 * it. Options are for tests only.
 */
export function createTranslateClient(cfg: Pick<MediaConfig, "region">, options: TranslateClientOptions = {}): TranslateClient {
  const settings: unknown = cfg;
  if (!isObject(settings)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  // Caption text goes to Translate only from settings in Translate's own Region, the video's.
  if (settings.region !== TRANSLATE_REGION) throw new TypeError(`region ${TRANSLATE_REGION_RULE}`);
  // The Region, and only the options that were set: credentials copied, the handler as given.
  const checked = checkedClientOptions(cfg, options);
  return new TranslateClient({
    // A stalled call fails instead of holding the run past its lease; the SDK's own default lets a
    // socket idle for 5 minutes. A batch of 9,000 bytes takes a few seconds, so 15 seconds of idle
    // socket is plenty. No cap on the whole request. A test's own handler, in checked, replaces these.
    requestHandler: { connectionTimeout: 3_000, socketTimeout: 15_000 },
    // Pinned against AWS_MAX_ATTEMPTS and ~/.aws/config: the run retries throttling itself.
    maxAttempts: 1,
    ...checked,
    // After the options, so this constant alone decides the Region. The SDK builds the Regional endpoint
    // from it, and these pins keep any AWS_* variable or ~/.aws/config entry from moving the client to a
    // FIPS, dual-stack or custom host.
    region: TRANSLATE_REGION,
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    ignoreConfiguredEndpointUrls: true,
  });
}

function senderOf(client: unknown): TranslateSender {
  if (!isObject(client) || typeof client.send !== "function") throw new TypeError("client must be a Translate client with a send method");
  return client as unknown as TranslateSender;
}

/**
 * Translates one batch of caption lines, their words joined by line feeds as translationBatches builds
 * them, from one automatic language to another with one TranslateText call, and answers the reply's own
 * TranslatedText, checked only for being text: alignedLines takes it from there. Throws a TypeError for
 * a bad value before anything is sent, and TranslateReplyError for a reply with no translated text of
 * its own or in another language. Any other error, AccessDeniedException and throttling among them, is
 * the caller's, unchanged.
 */
export async function translateLines(client: TranslateSender, text: string, from: AutoLanguage, to: AutoLanguage): Promise<string> {
  const sender = senderOf(client);
  if (!isAutoLanguage(from)) throw new TypeError(`from must be ${LANGUAGE_LIST}`);
  if (!isAutoLanguage(to) || to === from) throw new TypeError(`to must be ${LANGUAGE_LIST}, and not the language translated from`);
  if (typeof text !== "string" || text === "" || ENCODER.encode(text).length > TRANSLATE_BATCH_BYTES) throw new TypeError(TEXT_RULE);
  // Exactly these three fields: no Settings, so no formality, masking or brevity, and no terminology.
  const command = new TranslateTextCommand({ Text: text, SourceLanguageCode: TRANSLATE_CODES[from], TargetLanguageCode: TRANSLATE_CODES[to] });
  command.middlewareStack.add((next) => (args) => next(args), ONE_TRY);
  const reply: unknown = await sender.send(command);
  const fields: Fields = isObject(reply) ? reply : {};
  const translated = own(fields, "TranslatedText");
  if (typeof translated !== "string") throw new TranslateReplyError("TranslateText reply has no translated text of its own");
  const target = own(fields, "TargetLanguageCode");
  if (target !== undefined && target !== TRANSLATE_CODES[to]) throw new TranslateReplyError("TranslateText reply is not in the language asked for");
  return translated;
}
