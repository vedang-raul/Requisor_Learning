import type { UploadRef, UploadRules } from "@/lib/media/uploads";

// Shared values for the upload tests. The asset id is made up; the bucket and prefix are the
// ones in fixtures/config.ts.

export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;

export const ASSET = "3f2b8c1e-6d4a-4e7b-9c2d-1a5f0e8b7c6d";
export const KEY = `dev-test/assets/${ASSET}/source.webm`;
export const UPLOAD: UploadRef = Object.freeze({ key: KEY, uploadId: "test-upload-id" });

/** The Bucket, Key and UploadId that every command about UPLOAD carries. */
export const TARGET = Object.freeze({ Bucket: "test-originals", Key: KEY, UploadId: "test-upload-id" });

/** 16 MiB parts under a 100 MiB cap: at most 7 parts, the last one 4 MiB at most. */
export const RULES: UploadRules = Object.freeze({ partSize: 16 * MIB, maxParts: 7, maxBytes: 100 * MIB });

/** A part in a ListParts reply, as the SDK parses it: S3 sends the ETag in quotes. */
export const s3Part = (partNumber: number, size = 16 * MIB, etag = `"etag-${partNumber}"`) =>
  Object.freeze({ PartNumber: partNumber, ETag: etag, Size: size, LastModified: new Date(0) });

/** A ListParts reply. With a next marker it is truncated, as S3 marks a page with more to come. */
export const listPage = (parts: readonly unknown[], next?: string) =>
  Object.freeze(next === undefined ? { IsTruncated: false, Parts: parts } : { IsTruncated: true, NextPartNumberMarker: next, Parts: parts });
