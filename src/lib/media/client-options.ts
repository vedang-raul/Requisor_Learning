import { isMediaRegion, REGION_RULE, SETTINGS_RULE } from "./rules";
import type { MediaConfig, MediaRegion } from "./types";

// The argument checks the AWS clients share: s3-client.ts, jobs.ts and transcribe.ts build their
// clients from what these return, so they differ only in the SDK settings each one pins. No SDK here.

/** Fixed credentials for tests. The app leaves them out and uses the SDK's default chain. */
export type StaticCredentials = {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
};

/** Test-only client options: made-up credentials, and a stand-in HTTP handler that records requests. */
export type ClientOptions<Handler> = {
  readonly credentials?: StaticCredentials;
  readonly requestHandler?: Handler;
};

/** The settings' Region and the options that were set, ready to spread into an SDK client's settings. */
export type CheckedClientOptions<Handler> = ClientOptions<Handler> & { readonly region: MediaRegion };

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** The settings' Region, checked as if the settings came from plain JavaScript. */
export function checkedRegion(cfg: Pick<MediaConfig, "region">): MediaRegion {
  const settings: unknown = cfg;
  if (!isObject(settings)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const { region } = settings;
  if (!isMediaRegion(region)) throw new TypeError(`region ${REGION_RULE}`);
  return region;
}

// A copy, because the SDK writes a $source field into the credentials object it is given.
function copiedCredentials(credentials: unknown): StaticCredentials | undefined {
  if (credentials === undefined) return undefined;
  if (!isObject(credentials)) throw new TypeError("credentials must be an object");
  const { accessKeyId, secretAccessKey, sessionToken } = credentials;
  if (!isText(accessKeyId) || !isText(secretAccessKey) || !(sessionToken === undefined || isText(sessionToken))) {
    throw new TypeError("credentials must have a non-empty accessKeyId and secretAccessKey");
  }
  return sessionToken === undefined ? { accessKeyId, secretAccessKey } : { accessKeyId, secretAccessKey, sessionToken };
}

function checkedHandler<Handler>(handler: unknown): Handler | undefined {
  if (handler === undefined) return undefined;
  if (isObject(handler) && typeof handler.handle === "function") return handler as Handler;
  throw new TypeError("requestHandler must be an object with a handle method");
}

/**
 * Checks a client's settings and options, in that order, and returns the Region with copies of
 * the options that were set. An option left out gets no key, so the SDK's own default applies.
 * The result is frozen; the credentials copy is not, because the SDK writes into it.
 */
export function checkedClientOptions<Handler>(
  cfg: Pick<MediaConfig, "region">,
  options: ClientOptions<Handler>,
): CheckedClientOptions<Handler> {
  const region = checkedRegion(cfg);
  const given: unknown = options;
  if (!isObject(given)) throw new TypeError("options must be an object");
  const credentials = copiedCredentials(given.credentials);
  const requestHandler = checkedHandler<Handler>(given.requestHandler);
  return Object.freeze({
    region,
    ...(credentials === undefined ? {} : { credentials }),
    ...(requestHandler === undefined ? {} : { requestHandler }),
  });
}
