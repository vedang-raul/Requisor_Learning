import { join } from "node:path";
import { keyPlaceholderUrl } from "@/lib/media/key-url";
import { hlsPrefix, isUuid, renderPrefix } from "@/lib/media/keys";
import { presignGet } from "@/lib/media/playback";
import { listRenditionPlaylists, listSegmentKeys } from "@/lib/media/playlists";
import { LECTURE_V1_MASTER_PLAYLIST, LECTURE_V1_RENDITION_PLAYLISTS } from "@/lib/media/profiles/lecture-v1";
import { partPlan, signPartUrls, type UploadRef, type UploadRules } from "@/lib/media/uploads";
import type { SmokeDeps } from "./smoke-flow";
import {
  allowsOrigin,
  captureProblem,
  checkSegment,
  type FirstPacket,
  firstSegment,
  keyLineCount,
  listsName,
  placeholderKeyLines,
  type SegmentCheck,
} from "./smoke-hls";
import { discardBody, fetchWithin, SMOKE_ORIGIN } from "./smoke-http";
import {
  type Check,
  check,
  describeError,
  replyDetail,
  replyFailure,
  runCheckStep,
  runCheckStepWithValue,
  SmokeFailure,
  type StepResult,
} from "./smoke-report";

// Steps 5 to 7 of the smoke run (plan task 1.13): what the finished render shows. Each is a
// check step, so one paid run reports every finding instead of stopping at the first. Objects
// are read through presignGet, the same way the play route will hand them to a player. Step 5
// first saves each playlist's raw text, before anything parses it, so a playlist the checks
// refuse is still kept to replace the synthetic fixtures, unless it holds what the public repo
// must not.

const PRESIGN_SECONDS = 60;
const GET_TIMEOUT_MS = 60_000;
// The playlists lecture-v1 writes, by the names MediaConvert gives them: the master, then one per
// rung of the ladder (1080p, 720p and 360p). Step 5 saves them by name rather than from the
// master's links, so a master the rewriters refuse loses none.
const MASTER = LECTURE_V1_MASTER_PLAYLIST;
const RENDITIONS = LECTURE_V1_RENDITION_PLAYLISTS.length;
const PLAYLISTS: readonly string[] = Object.freeze([MASTER, ...LECTURE_V1_RENDITION_PLAYLISTS]);
// The render's ids, for the fixtures swap after the run.
const IDS_FILE = "ids.json";
const PREFLIGHT: Readonly<Record<string, string>> = Object.freeze({
  origin: SMOKE_ORIGIN,
  "access-control-request-method": "PUT",
  // A browser PUT of a video Blob sends its type, so the preflight asks for content-type.
  "access-control-request-headers": "content-type",
});
// What the first packet showed when the IV did not fit.
const IV_FINDINGS: Readonly<Record<FirstPacket, string | undefined>> = Object.freeze({
  pat: undefined,
  "bad-pat": "the first packet is a PAT whose CRC fails",
  "not-pat": "the first packet is not a PAT, so the IV could not be checked",
  garbled: "the first packet has no sync byte",
});

/** What steps 5 to 7 need from the steps before them. */
export type RenderOutputs = {
  readonly assetId: string;
  readonly renderId: string;
  /** The completed upload, for a part URL to preflight. */
  readonly upload: UploadRef;
  readonly rules: UploadRules;
  /** The test video's size in bytes, which sets the length its first part's URL is signed for. */
  readonly size: number;
  readonly contentKey: Uint8Array;
  /** Whether every part PUT's reply let the app's origin read its ETag. */
  readonly partsExposeEtag: boolean;
};

/** The files step 5 saves for a render: its ids, then the playlists lecture-v1 writes. */
export const CAPTURE_FILES: readonly string[] = Object.freeze([IDS_FILE, ...PLAYLISTS]);

/** Where one capture goes: its render's own folder, and the file in it. */
export type CaptureTarget = { readonly folder: string; readonly file: string };

/**
 * The folder and file for one capture under `folder`, for the smoke test's saver. Only a
 * canonical render id and one of CAPTURE_FILES pass, so no capture lands outside its render's folder.
 */
export function captureTarget(folder: string, renderId: string, name: string): CaptureTarget {
  if (typeof folder !== "string" || folder === "") throw new SmokeFailure("the captures folder must be a path");
  if (!isUuid(renderId)) throw new SmokeFailure("a capture's render id must be a lowercase UUID");
  if (!CAPTURE_FILES.includes(name)) throw new SmokeFailure("a capture's name must be one of the files step 5 saves");
  const render = join(folder, renderId);
  return Object.freeze({ folder: render, file: join(render, name) });
}

type Deps = Pick<SmokeDeps, "cfg" | "s3" | "fetch" | "log" | "now" | "saveCapture">;

/** Each playlist's raw text by object key, as step 5 read it for the capture. */
type Captured = ReadonlyMap<string, string>;
type Capture = { readonly key: string; readonly check: Check; readonly text: string | undefined };
type RawRead = { readonly text: string } | { readonly why: string };

const NO_MEDIAS: readonly string[] = Object.freeze([]);
const NOTHING_CAPTURED: Captured = new Map();

async function getObject(deps: Deps, key: string, headers: Readonly<Record<string, string>> = {}): Promise<Response> {
  const url = await presignGet(deps.cfg, deps.s3, key, PRESIGN_SECONDS);
  return fetchWithin(deps.fetch, url, { method: "GET", headers }, GET_TIMEOUT_MS);
}

async function getOk(deps: Deps, key: string, what: string): Promise<Response> {
  const response = await getObject(deps, key);
  if (response.status !== 200) throw await replyFailure(`${what} GET`, response);
  return response;
}

// One at a time, in order, so the calls are the same on every run. A failure stops the rest.
async function inTurn<T, R>(items: readonly T[], call: (item: T, index: number) => Promise<R>): Promise<readonly R[]> {
  return items.reduce<Promise<readonly R[]>>(async (done, item, index) => [...(await done), await call(item, index)], Promise.resolve([]));
}

// A playlist's raw text, or why it could not be read, in the words the report allows.
async function readRaw(deps: Deps, key: string): Promise<RawRead> {
  try {
    const response = await getObject(deps, key);
    if (response.status !== 200) return { why: await replyDetail(response) };
    return { text: await response.text() };
  } catch (error) {
    return { why: describeError(error) };
  }
}

// A saver that throws fails this one check. Its message, which may name a path, is never printed.
function saveWith(deps: Deps, label: string, renderId: string, name: string, text: string): Check {
  try {
    deps.saveCapture(renderId, name, text);
    return check(label, true);
  } catch (error) {
    return check(label, false, `not written: ${describeError(error)}`);
  }
}

// A refused playlist is not saved, but its text is kept, so the checks still judge it.
async function captureOne(deps: Deps, out: RenderOutputs, folder: string, name: string): Promise<Capture> {
  const key = `${folder}${name}`;
  const label = `5 ${name} is saved`;
  const read = await readRaw(deps, key);
  if ("why" in read) return { key, check: check(label, false, `not read: ${read.why}`), text: undefined };
  const refusal = captureProblem(read.text, keyPlaceholderUrl(out.renderId));
  if (refusal !== null) return { key, check: check(label, false, `refused: ${refusal.problem} at line ${refusal.line}`), text: read.text };
  return { key, check: saveWith(deps, label, out.renderId, name, read.text), text: read.text };
}

async function capturePlaylists(deps: Deps, out: RenderOutputs): Promise<StepResult<Captured>> {
  const ids = `${JSON.stringify({ assetId: out.assetId, renderId: out.renderId }, null, 2)}\n`;
  const idsSaved = saveWith(deps, "5 the render's ids are saved", out.renderId, IDS_FILE, ids);
  const folder = hlsPrefix(deps.cfg, out.assetId, out.renderId);
  const captures = await inTurn(PLAYLISTS, (name) => captureOne(deps, out, folder, name));
  const texts = captures.flatMap(({ key, text }): (readonly [string, string])[] => (text === undefined ? [] : [[key, text]]));
  return { checks: [idsSaved, ...captures.map((capture) => capture.check)], value: new Map(texts) };
}

// The text step 5 captured, so the checks judge exactly what was saved; a GET only when it has none.
async function textOf(deps: Deps, captured: Captured, key: string, what: string): Promise<string> {
  return captured.get(key) ?? (await getOk(deps, key, what)).text();
}

// The rewriters' own check, so a playlist that passes here passes ingest.
function ingestCheck(media: string, n: number, render: string): Check {
  const name = `5 rendition ${n} passes the ingest check`;
  try {
    const count = listSegmentKeys(media, render).length;
    return check(name, count > 0, `${count} segment${count === 1 ? "" : "s"}`);
  } catch (error) {
    return check(name, false, describeError(error));
  }
}

function mediaChecks(media: string, n: number, render: string, placeholder: string): readonly Check[] {
  const keys = keyLineCount(media);
  return [
    check(`5 rendition ${n} has exactly one key line`, keys === 1, `found ${keys}`),
    check(`5 rendition ${n}'s key lines name the placeholder`, keys > 0 && placeholderKeyLines(media, placeholder) === keys),
    ingestCheck(media, n, render),
  ];
}

async function readPlaylists(deps: Deps, out: RenderOutputs, captured: Captured): Promise<StepResult<readonly string[]>> {
  const render = renderPrefix(deps.cfg, out.assetId, out.renderId);
  const master = await textOf(deps, captured, `${hlsPrefix(deps.cfg, out.assetId, out.renderId)}${MASTER}`, "the master playlist");
  const links = listRenditionPlaylists(master, render);
  // In the master's order.
  const medias = await inTurn(links, (link, index) => textOf(deps, captured, link.key, `rendition ${index + 1}'s playlist`));
  const placeholder = keyPlaceholderUrl(out.renderId);
  const checks = [
    check("5 the master names three renditions", links.length === RENDITIONS, `found ${links.length}`),
    ...medias.flatMap((media, index) => mediaChecks(media, index + 1, render, placeholder)),
  ];
  return { checks, value: medias };
}

// A wrong key garbles every block, so the first packet says something about the IV only when the key works.
const ivFinding = (found: SegmentCheck): string | undefined =>
  found.keyWorks && found.firstPacket !== null ? IV_FINDINGS[found.firstPacket] : undefined;

async function checkOneSegment(deps: Deps, out: RenderOutputs, medias: readonly string[]): Promise<readonly Check[]> {
  if (medias.length === 0) throw new SmokeFailure("step 5 read no media playlist");
  const first = firstSegment(medias[0], renderPrefix(deps.cfg, out.assetId, out.renderId));
  const response = await getOk(deps, first.key, "the segment");
  const found = checkSegment(new Uint8Array(await response.arrayBuffer()), out.contentKey, first.iv);
  return [
    check("6 the segment is encrypted", found.encrypted),
    check("6 the render's content key decrypts it", found.keyWorks),
    check(first.ivFromPlaylist ? "6 the IV in the key line fits" : "6 the IV from the media sequence number fits", found.ivWorks, ivFinding(found)),
    check("6 the decrypted segment ends in PKCS#7 padding", found.padded),
  ];
}

// S3 answers a preflight from the bucket's CORS rules, so a part URL of the completed upload
// shows what a browser's preflight of a live one would get.
async function checkCors(deps: Deps, out: RenderOutputs): Promise<readonly Check[]> {
  const delivery = await getObject(deps, `${hlsPrefix(deps.cfg, out.assetId, out.renderId)}${MASTER}`, { origin: SMOKE_ORIGIN });
  await discardBody(delivery);
  const [part] = await signPartUrls(deps.cfg, deps.s3, out.upload, partPlan(out.size, out.rules).slice(0, 1), out.rules);
  const preflight = await fetchWithin(deps.fetch, part.url, { method: "OPTIONS", headers: PREFLIGHT }, GET_TIMEOUT_MS);
  await discardBody(preflight);
  const allowed = preflight.headers;
  return [
    check("7 a delivery GET from the app's origin returns 200", delivery.status === 200, `HTTP ${delivery.status}`),
    check("7 the delivery bucket allows the app's origin", allowsOrigin(delivery.headers, SMOKE_ORIGIN)),
    check("7 the originals preflight for PUT returns 200", preflight.status === 200, `HTTP ${preflight.status}`),
    check("7 the originals preflight allows the app's origin", allowsOrigin(allowed, SMOKE_ORIGIN)),
    check("7 the originals preflight allows PUT", listsName(allowed, "access-control-allow-methods", "PUT")),
    check("7 the originals preflight allows the content-type header", listsName(allowed, "access-control-allow-headers", "content-type")),
    check("7 the part PUT replies expose ETag to the app's origin", out.partsExposeEtag),
  ];
}

/**
 * Steps 5 to 7. Step 5 saves the playlists' raw text through deps.saveCapture, then checks that
 * same text; step 6 needs a media playlist from step 5; step 7 runs whatever 5 and 6 found.
 */
export async function checkOutputs(deps: Deps, out: RenderOutputs): Promise<readonly Check[]> {
  const captured = await runCheckStepWithValue(deps, "5 capture playlists", () => capturePlaylists(deps, out), NOTHING_CAPTURED);
  const playlists = await runCheckStepWithValue(deps, "5 read playlists", () => readPlaylists(deps, out, captured.value), NO_MEDIAS);
  const segment = await runCheckStep(deps, "6 fetch a segment", () => checkOneSegment(deps, out, playlists.value));
  const cors = await runCheckStep(deps, "7 check CORS", () => checkCors(deps, out));
  return Object.freeze([...captured.checks, ...playlists.checks, ...segment, ...cors]);
}
