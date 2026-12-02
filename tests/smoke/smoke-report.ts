import { MediaConfigError } from "@/lib/media/config";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import { UploadAbortError } from "@/lib/media/uploads";

// What the smoke run (plan task 1.13) prints and throws. Only step names, timings, ids and pass
// or fail may come out: a presigned URL carries the access key id, and SDK and S3 messages can
// hold bucket names, keys and ARNs. So an error is described by its name, its HTTP status, a
// system code and the IAM action an AccessDenied names, each only when it is a plain token, and
// never by its message as a whole: the product owner adds exactly that action to the policy.

/** A failure the smoke run describes itself, from fixed text and plain tokens only. */
export class SmokeFailure extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "SmokeFailure";
  }
}

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

// A word such as AccessDenied, TypeError or KMS.DisabledException. It must hold a lowercase
// letter, so an all-capitals token such as an access key id never passes for one.
const NAME = /^(?=.*[a-z])[A-Za-z][A-Za-z0-9.]{0,63}$/;
// A Node or undici system code: ENOENT, ECONNRESET, EAI_AGAIN, UND_ERR_CONNECT_TIMEOUT.
// An access key id has no underscore and does not start with E, so it fits neither form.
const SYSTEM_CODE = /^(?:E[A-Z]{2,15}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)$/;
// The action in AWS's AccessDenied wording: "User: <ARN> is not authorized to perform:
// s3:PutObject on resource: ...". It is anchored to those fixed words and must be a service this
// run calls and a PascalCase name that ends where the word ends, so an ARN, an account id or a
// bucket can never pass for it, and a token cut short is left out rather than printed.
const DENIED_ACTION = /\bnot authorized to perform: ((?:s3|kms|iam|mediaconvert):[A-Z][A-Za-z0-9]{0,63})(?=[\s.,;]|$)/;

const plain = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

const present = (part: string | undefined): part is string => part !== undefined;

/** The IAM action an AccessDenied message or S3 error body names, such as s3:PutObject, or undefined. */
export function deniedAction(text: unknown): string | undefined {
  return typeof text === "string" ? DENIED_ACTION.exec(text)?.[1] : undefined;
}

const deniedPart = (text: unknown): string | undefined => {
  const action = deniedAction(text);
  return action === undefined ? undefined : `denied ${action}`;
};

function httpStatus(metadata: unknown): number | undefined {
  const status = isObject(metadata) ? metadata.httpStatusCode : undefined;
  return Number.isSafeInteger(status) && (status as number) >= 100 && (status as number) <= 599 ? (status as number) : undefined;
}

function systemCode(error: Fields): string | undefined {
  return plain(error.code, SYSTEM_CODE) ?? (isObject(error.cause) ? plain(error.cause.code, SYSTEM_CODE) : undefined);
}

function plainDescription(error: Fields): string {
  const status = httpStatus(error.$metadata);
  return [
    plain(error.name, NAME) ?? "an error with no plain name",
    status === undefined ? undefined : `HTTP ${status}`,
    systemCode(error),
    deniedPart(error.message),
  ].filter(present).join(", ");
}

// Not instanceof Error: node:fs, undici and DOMException make errors outside Jest's sandbox.
const describePlainly = (value: unknown): string =>
  isObject(value) ? plainDescription(value) : "a thrown value that is not an error";

/**
 * A description of a thrown value that is safe to print. Errors the media core and this run
 * make from fixed text keep their detail: a SmokeFailure, a MediaConfigError (variable names
 * and rules), a PlaylistError (reason and line) and an UploadAbortError (the part check's
 * reason). Anything else gives only plain tokens.
 */
export function describeError(error: unknown): string {
  if (error instanceof SmokeFailure) return error.message;
  if (error instanceof MediaConfigError) {
    return `settings: ${error.problems.map(({ variable, reason }) => `${variable} ${reason}`).join("; ")}`;
  }
  if (error instanceof PlaylistError) {
    return `PlaylistError ${error.reason} ${error.line === null ? "in the whole playlist" : `at line ${error.line}`}`;
  }
  // The cause is the abort's own error, from S3, so it gives plain tokens only. It is described
  // once, not through describeError again, so a cause that leads back to the error cannot loop.
  if (error instanceof UploadAbortError) {
    return `UploadAbortError ${error.reason}; the abort failed with ${describePlainly(error.cause)}`;
  }
  return describePlainly(error);
}

/** The Code of an S3 XML error body, such as AccessDenied, when it is a plain word. Never the message. */
export function s3ErrorCode(body: string): string | undefined {
  const match = /<Code>([^<]{1,64})<\/Code>/.exec(body);
  return match === null ? undefined : plain(match[1], NAME);
}

/** True when an S3 error body asks for Content-MD5 or a checksum header, as Object Lock can. */
export const asksForChecksum = (body: string): boolean => /content-md5|x-amz-checksum|x-amz-sdk-checksum/i.test(body);

/** An HTTP reply that was not the one expected, by its status, S3's code, the denied action and the checksum flag only. */
export async function replyDetail(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  return [
    `HTTP ${response.status}`,
    s3ErrorCode(body),
    deniedPart(body),
    asksForChecksum(body) ? "asks for Content-MD5 or a checksum" : undefined,
  ].filter(present).join(", ");
}

/** A failure for an HTTP reply that was not the one expected, as replyDetail describes it. */
export async function replyFailure(what: string, response: Response): Promise<SmokeFailure> {
  return new SmokeFailure(`${what}: ${await replyDetail(response)}`);
}

/** Milliseconds as seconds with one decimal. */
export const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/** Where the run's lines go, and its clock. */
export type Reporter = { readonly log: (line: string) => void; readonly now: () => number };

/** A step the later steps need: it logs pass or FAIL, and a failure stops the run. */
export async function runStep<T>(reporter: Reporter, name: string, run: () => Promise<T>): Promise<T> {
  const started = reporter.now();
  try {
    const value = await run();
    reporter.log(`${name}: pass (${seconds(reporter.now() - started)} s)`);
    return value;
  } catch (error) {
    const detail = describeError(error);
    reporter.log(`${name}: FAIL (${seconds(reporter.now() - started)} s): ${detail}`);
    // A new error with no cause, so Jest prints nothing from the original.
    throw new SmokeFailure(`${name} failed: ${detail}`);
  }
}

/** One pass-or-fail result. The detail holds only numbers and plain tokens, such as "found 7". */
export type Check = { readonly name: string; readonly ok: boolean; readonly detail?: string };

export const check = (name: string, ok: boolean, detail?: string): Check =>
  Object.freeze(detail === undefined ? { name, ok } : { name, ok, detail });

export const checkLabel = ({ name, detail }: Check): string => (detail === undefined ? name : `${name} (${detail})`);

/** The labels of the checks that failed. */
export const failedChecks = (checks: readonly Check[]): readonly string[] =>
  Object.freeze(checks.filter(({ ok }) => !ok).map(checkLabel));

/** Logs each check, indented under its step, and returns the checks. */
export function reportChecks(reporter: Reporter, checks: readonly Check[]): readonly Check[] {
  checks.forEach((item) => reporter.log(`  ${checkLabel(item)}: ${item.ok ? "pass" : "FAIL"}`));
  return checks;
}

/** What a check step found, and the value it hands to the steps after it. */
export type StepResult<T> = { readonly checks: readonly Check[]; readonly value: T };

// The step's own result or, when it throws, one failed check that says why, with the fallback.
async function settled<T>(name: string, run: () => Promise<StepResult<T>>, otherwise: T): Promise<StepResult<T>> {
  try {
    return await run();
  } catch (error) {
    return { checks: [check(`${name} ran to the end`, false, describeError(error))], value: otherwise };
  }
}

/**
 * A step whose failure does not stop the run, so one paid run reports as much as it can, and
 * which hands a value on to the steps after it: its own, or `otherwise` when it throws.
 */
export async function runCheckStepWithValue<T>(
  reporter: Reporter,
  name: string,
  run: () => Promise<StepResult<T>>,
  otherwise: T,
): Promise<StepResult<T>> {
  const started = reporter.now();
  const { checks, value } = await settled(name, run, otherwise);
  const outcome = checks.every(({ ok }) => ok) ? "pass" : "FAIL";
  reporter.log(`${name}: ${outcome} (${seconds(reporter.now() - started)} s)`);
  return Object.freeze({ checks: reportChecks(reporter, checks), value });
}

/** A check step with nothing to hand on. An error becomes one failed check that says why the step stopped. */
export async function runCheckStep(reporter: Reporter, name: string, run: () => Promise<readonly Check[]>): Promise<readonly Check[]> {
  const found = await runCheckStepWithValue(reporter, name, async () => ({ checks: await run(), value: undefined }), undefined);
  return found.checks;
}
