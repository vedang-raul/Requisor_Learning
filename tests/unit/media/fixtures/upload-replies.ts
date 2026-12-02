// S3's and MediaConvert's replies for the parts and complete route tests (build 2.5b), as the SDK
// reads them from the wire, and the browser's part reports that go with them. The upload is
// DECLARED_SIZE in 16 MiB parts: three whole parts and a 2 MiB tail.
import { JOB_ID } from "./mediaconvert";
import { s3ErrorReply, type CannedResponse } from "./s3";
import { DECLARED_SIZE } from "./upload-routes";

const MIB = 1024 * 1024;
const XMLNS = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
const xml = (body: string): CannedResponse =>
  ({ status: 200, headers: { "content-type": "application/xml" }, body: `<?xml version="1.0" encoding="UTF-8"?>${body}` });

/** The part sizes of DECLARED_SIZE's plan. */
export const PLANNED_SIZES: readonly number[] = Object.freeze([16 * MIB, 16 * MIB, 16 * MIB, 2 * MIB]);
/** Parts as [part number, size]: by default every part of the plan. */
export type ListedPart = readonly [partNumber: number, size: number];
export const ALL_PARTS: readonly ListedPart[] = Object.freeze(PLANNED_SIZES.map((size, index): ListedPart => [index + 1, size]));

/** The ETag S3 gives a part, which the browser reports back. */
export const etagOf = (partNumber: number): string => `etag-${partNumber}`;

/** A part report as the browser sends it: the ETag as UploadPart's reply gave it, quotes and all. */
export const reportOf = (partNumber: number, size: number = PLANNED_SIZES[partNumber - 1]) =>
  ({ partNumber, etag: `"${etagOf(partNumber)}"`, size });

/** A part the server recorded, as the fake database holds it. */
export const storedOf = (assetId: string, partNumber: number, size: number = PLANNED_SIZES[partNumber - 1]) =>
  ({ assetId, partNumber, etag: etagOf(partNumber), size });

const partXml = ([partNumber, size]: ListedPart): string =>
  `<Part><PartNumber>${partNumber}</PartNumber><ETag>&quot;${etagOf(partNumber)}&quot;</ETag><Size>${size}</Size></Part>`;

/** ListParts' reply: the parts S3 holds. */
export const listedReply = (parts: readonly ListedPart[] = ALL_PARTS): CannedResponse =>
  xml(`<ListPartsResult ${XMLNS}><IsTruncated>false</IsTruncated>${parts.map(partXml).join("")}</ListPartsResult>`);

/** CompleteMultipartUpload's reply. */
export const COMPLETED_REPLY: CannedResponse = xml(`<CompleteMultipartUploadResult ${XMLNS}><ETag>&quot;final-4&quot;</ETag></CompleteMultipartUploadResult>`);

/** HeadObject's reply for the object a Complete made: its size, and an ETag that counts its parts. */
export const headReply = (size: number = DECLARED_SIZE, parts = 4): CannedResponse =>
  ({ status: 200, headers: { "content-length": String(size), etag: `"0a1b2c3d4e5f60718293a4b5c6d7e8f9-${parts}"` } });

const MP4_START = [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]; // a box's size, then "ftyp"
const WEBM_START = [0x1a, 0x45, 0xdf, 0xa3]; // the EBML magic

/** The sniff's ranged GetObject: 64 bytes that open an MP4 or a WebM. */
export function sniffReply(kind: "mp4" | "webm" = "mp4"): CannedResponse {
  const bytes = new Uint8Array(64).fill(0x5a);
  bytes.set(kind === "mp4" ? MP4_START : WEBM_START);
  return { status: 206, headers: { "content-length": "64", "content-range": `bytes 0-63/${DECLARED_SIZE}` }, body: bytes };
}

/** DeleteObject's and AbortMultipartUpload's reply. */
export const NO_CONTENT: CannedResponse = Object.freeze({ status: 204 });
/** S3's refusal for a call the role may not make, which the SDK does not retry. */
export const ACCESS_DENIED: CannedResponse = s3ErrorReply(403, "AccessDenied");
/** S3's answer for an upload id it no longer holds. */
export const NO_SUCH_UPLOAD_REPLY: CannedResponse = s3ErrorReply(404, "NoSuchUpload");
/** HeadObject's answer for no object: a bare 404. */
export const NOT_FOUND: CannedResponse = Object.freeze({ status: 404 });

/** CreateJob's reply with the new job's id. */
export const JOB_CREATED: CannedResponse = {
  status: 201, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id: JOB_ID } }),
};
/** MediaConvert's refusal, whose prose names the account as AWS's can; BadRequestException is never retried. */
export const JOB_REFUSED: CannedResponse = {
  status: 400,
  headers: { "content-type": "application/json", "x-amzn-errortype": "BadRequestException" },
  body: JSON.stringify({ message: "arn:aws:iam::111122223333:role/test-mediaconvert can't be passed" }),
};
