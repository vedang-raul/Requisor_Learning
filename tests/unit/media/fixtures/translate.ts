import {
  InternalServerException, InvalidRequestException, ServiceUnavailableException, TextSizeLimitExceededException, TooManyRequestsException,
  TranslateServiceException, UnsupportedLanguagePairException,
} from "@aws-sdk/client-translate";
import type { TranslateSender } from "@/lib/media/translate";
import { loose } from "./errors";
import { type CannedResponse, fakeS3, type SentCommand } from "./s3";

// Stand-ins for Amazon Translate in the caption translation tests (FB-LANGS B5). As with the S3,
// MediaConvert and Transcribe stand-ins, nothing here can reach AWS: every request goes to a recorder
// or a capturing handler, and the credentials are made up. The texts are made up too.

/**
 * The message of every fake Translate error. Like AWS's own messages it names an ARN, the account
 * and the action, so a test can check that no core message repeats it. It never holds the code.
 * 111122223333 is the account AWS uses in its documentation.
 */
export const TRANSLATE_ERROR_MESSAGE =
  "User: arn:aws:iam::111122223333:user/test-uploader is not authorized to perform: translate:TranslateText because no identity-based policy allows it";

/** A batch's lines as translateLines sends them: one caption's words per line. */
export const SOURCE_TEXT = "Good morning, everyone.\nToday we look at how cells divide.";

/** A made-up reply to SOURCE_TEXT, one line per line sent. */
export const TRANSLATED_TEXT = "Buenos dias a todos.\nHoy vemos como se dividen las celulas.";

/** A recorder fake: fakeS3's recorder (s3.ts), typed as the Translate client translate.ts takes. */
export type FakeTranslate = { readonly client: TranslateSender; readonly sent: readonly SentCommand[] };

/** Replies are queued per command class name, "TranslateTextCommand"; a queued Error is thrown. */
export function fakeTranslate(replies: Readonly<Record<string, readonly unknown[]>> = {}): FakeTranslate {
  const fake = fakeS3(replies);
  return { client: loose<TranslateSender>(fake.client), sent: fake.sent };
}

type ModeledError = new (options: {
  readonly message: string;
  readonly $metadata: { readonly httpStatusCode: number };
}) => TranslateServiceException;

// The errors Translate documents for TranslateText that these tests use, each with a class of its own in the SDK.
const MODELED: Readonly<Record<string, ModeledError>> = {
  InternalServerException, InvalidRequestException, ServiceUnavailableException, TextSizeLimitExceededException, TooManyRequestsException,
  UnsupportedLanguagePairException,
};

/**
 * A Translate error as the SDK throws it: the code as its name, AWS's prose as its message, the
 * status in $metadata. A code TranslateText doesn't model, such as AccessDeniedException, comes as a
 * TranslateServiceException named for the code. Queued in fakeTranslate, it makes the call fail.
 */
export function translateException(name: string, status: number): TranslateServiceException {
  const $metadata = { httpStatusCode: status };
  if (Object.hasOwn(MODELED, name)) return new MODELED[name]({ message: TRANSLATE_ERROR_MESSAGE, $metadata });
  return new TranslateServiceException({ name, $fault: status < 500 ? "client" : "server", $metadata, message: TRANSLATE_ERROR_MESSAGE });
}

/** The made-up refusal a key without translate:TranslateText gets: AWS's AccessDeniedException, HTTP 400. */
export const accessDenied = (): TranslateServiceException => translateException("AccessDeniedException", 400);

const JSON_TYPE = "application/x-amz-json-1.1";

/** A Translate error reply as it comes over the wire: the AWS JSON 1.1 error shape. */
export const wireError = (name: string, status = 400): CannedResponse => ({
  status,
  headers: { "content-type": JSON_TYPE, "x-amzn-errortype": name },
  body: JSON.stringify({ __type: name, Message: TRANSLATE_ERROR_MESSAGE }),
});

/** A 200 reply with a JSON body, as Translate answers. */
export const jsonReply = (body: unknown): CannedResponse => ({ status: 200, headers: { "content-type": JSON_TYPE }, body: JSON.stringify(body) });

/** TranslateText's reply from English to Spanish, with any other fields. */
export const translateReply = (text: unknown = TRANSLATED_TEXT, changes: Readonly<Record<string, unknown>> = {}) => ({
  TranslatedText: text,
  SourceLanguageCode: "en",
  TargetLanguageCode: "es",
  ...changes,
});
