import type { MediaConvertClient } from "@aws-sdk/client-mediaconvert";
import type { S3Client } from "@aws-sdk/client-s3";
import type { TranscribeClient } from "@aws-sdk/client-transcribe";
import { createMediaConvertClient } from "@/lib/media/jobs";
import { SETTINGS_RULE } from "@/lib/media/rules";
import { createS3Client, type S3Sender } from "@/lib/media/s3-client";
import { createTranscribeClient } from "@/lib/media/transcribe";
import type { MediaConfig } from "@/lib/media/types";
import { getMediaSettings, type MediaSettings } from "./settings";

// The app's AWS clients (Phase 1 review, CF-6). Routes get their clients only from here, so a
// route test can replace this one module with offline clients.

type Clients = {
  readonly presigner: S3Client;
  readonly sender: S3Sender;
  readonly mediaConvert: MediaConvertClient;
  readonly transcribe: TranscribeClient;
};

const ACCOUNT_ID = /^\d{12}$/;

/**
 * The account that owns the media buckets: the account in MEDIA_KMS_KEY_ARN, whose key is in
 * the same account, so no new setting is needed (K5a).
 */
export function expectedBucketOwner(cfg: Pick<MediaConfig, "kmsKeyArn">): string {
  const settings: unknown = cfg;
  if (typeof settings !== "object" || settings === null) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const arn: unknown = (settings as { readonly kmsKeyArn?: unknown }).kmsKeyArn;
  const account = typeof arn === "string" ? arn.split(":")[4] : undefined;
  if (account === undefined || !ACCOUNT_ID.test(account)) {
    throw new TypeError("kmsKeyArn must be a KMS key ARN with a 12-digit account id");
  }
  return account;
}

// A second S3 client whose every send names the bucket owner, so S3 refuses a bucket in any
// other account. Only send is handed out: the presigner copies a client's middleware into its
// URLs, so this client must never presign, and no caller can take the middleware off.
function ownerCheckedSender(cfg: MediaConfig): S3Sender {
  const ExpectedBucketOwner = expectedBucketOwner(cfg);
  const client = createS3Client(cfg);
  // A new input on each send, so the caller's command is left as it was.
  client.middlewareStack.add(
    (next) => (args) => next({ ...args, input: { ...args.input, ExpectedBucketOwner } }),
    { step: "initialize", name: "mediaExpectedBucketOwner" },
  );
  return Object.freeze({ send: client.send.bind(client) });
}

// The presigning client carries no ExpectedBucketOwner, and its type still fits S3Sender, so its
// send always refuses. getSignedUrl builds URLs from a copy of the client's middleware and never
// calls send. The property can't be written or deleted, so no caller can put send back.
function presignOnlyClient(cfg: MediaConfig): S3Client {
  const client = createS3Client(cfg);
  Object.defineProperty(client, "send", {
    value: async (): Promise<never> => {
      throw new TypeError("presignS3() only presigns: send through s3Sender(), which carries ExpectedBucketOwner");
    },
  });
  return client;
}

let built: { readonly settings: MediaSettings; readonly clients: Clients } | undefined;

// Built once per settings object. getMediaSettings keeps its first settings for the process,
// so in a running server that is once; tests that read new settings get new clients.
function clients(): Clients {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("The media clients need MEDIA_PIPELINE=on");
  if (built === undefined || built.settings !== settings) {
    const cfg = settings.media;
    const made = {
      presigner: presignOnlyClient(cfg),
      sender: ownerCheckedSender(cfg),
      mediaConvert: createMediaConvertClient(cfg),
      transcribe: createTranscribeClient(cfg),
    };
    built = { settings, clients: Object.freeze(made) };
  }
  return built.clients;
}

/** An S3 client from createS3Client, for signPartUrls, presignGet and presignAudioGet only: its send always refuses. */
export function presignS3(): S3Client {
  return clients().presigner;
}

/** For every server-side S3 call: each send carries ExpectedBucketOwner. It cannot presign. */
export function s3Sender(): S3Sender {
  return clients().sender;
}

/** The MediaConvert client from createMediaConvertClient. */
export function mediaConvertClient(): MediaConvertClient {
  return clients().mediaConvert;
}

/** The Transcribe client from createTranscribeClient, for automatic captions. */
export function transcribeClient(): TranscribeClient {
  return clients().transcribe;
}
