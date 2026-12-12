// Shared types of the media core. This file holds types only: the boundary test exempts a
// module with no runtime code from needing a test file of its own.

/** Environment variables as a plain record, such as process.env. */
export type MediaEnv = Readonly<Record<string, string | undefined>>;

/** The only Regions the media settings accept: lecture video stays in the USA (plan decision 15). */
export type MediaRegion = "us-east-1" | "us-east-2" | "us-west-1" | "us-west-2";

/** Caption features: none, uploaded caption files only, or automatic captions as well. */
export type CaptionsMode = "off" | "upload" | "auto";

/** The validated media settings that loadMediaConfig returns (plan task 1.2). */
export type MediaConfig = {
  /** The MEDIA_ENV label, such as "dev"; it names caption jobs and goes into job metadata. */
  readonly env: string;
  /** True only for the label "prod", which a production build alone may use. */
  readonly production: boolean;
  readonly region: MediaRegion;
  readonly originalsBucket: string;
  readonly deliveryBucket: string;
  /** A key/ ARN, never an alias, in the same Region. */
  readonly kmsKeyArn: string;
  readonly mediaConvertRoleArn: string;
  readonly mediaConvertQueueArn: string;
  /** "" for prod; otherwise a prefix such as "dev-name/" that keeps developers apart in shared buckets. */
  readonly keyPrefix: string;
  readonly playbackUrlTtlSeconds: number;
  readonly maxUploadBytes: number;
  readonly maxDurationSeconds: number;
  readonly captions: CaptionsMode;
  /**
   * Captions machine-translated by Amazon Translate (FB-LANGS): true only for MEDIA_CAPTION_TRANSLATE
   * "on" beside automatic captions in Translate's one Region. Beside anything else "on" reads as false.
   */
  readonly translateCaptions: boolean;
};

/** The file containers an upload may declare (plan task 1.3). */
export type Container = "webm" | "mp4" | "mov" | "mkv";

/** Where an upload comes from; it decides the part size (plan task 1.8). */
export type UploadSource = "file" | "recording";

/** The states of a media asset (ARCHITECTURE.md 7.2). */
export type AssetStatus =
  | "awaiting_upload"
  | "uploading"
  | "uploaded"
  | "processing"
  | "ready"
  | "failed"
  | "rejected"
  | "quarantined"
  | "deleting"
  | "deleted";

/** The states of one render of an asset (ARCHITECTURE.md 7.3). */
export type RenderStatus = "queued" | "submitted" | "complete" | "error" | "canceled";
