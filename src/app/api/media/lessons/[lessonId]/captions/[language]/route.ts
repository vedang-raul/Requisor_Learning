// GET, PUT and DELETE /api/media/lessons/<lessonId>/captions/<language>/ (plan task 5.1c;
// ARCHITECTURE.md 8.6 and 14.4): one caption track of the lesson's live video, one per language. GET serves
// the file itself, as text/vtt, to whoever may watch the lesson, never through a presigned URL, so
// a <track> holds no token; every reason not to serve it gets the same 404. PUT saves a tutor's .vtt
// or .srt file, cleaned to WebVTT, as the language's track, replacing any it had, and DELETE removes
// the track. Both are for the lesson's managers who may also manage the video: its uploader, an
// admin of its university or a super admin. A save puts the new object first, lists it in one
// transaction, and deletes the object it replaced once that has committed (P15); an object that no
// row names is deleted again at once. The files are in the original video's time: for an edit's
// live render the GET re-times the file to the edit's kept parts on each read (task 5.3c), and PUT
// still takes none; removing one still works.
// The caption editor's PUT also sends the revision it read (task 5.2s), and a save made since gets
// 409 stale instead of being overwritten; every saved PUT answers the new file's revision. GET
// answers the served file's revision in X-Caption-Revision, read from the row the file is read by,
// so the editor takes the text and its revision from one answer (task 5.1f). While an edit is live, a
// learner's track whose ?v= names another render gets the 404 (review R1). A refusal that a
// caption screen has a card for carries a code beside its words, so no screen reads the words.
// PUT takes JSON only, which no cross-site form can send, and DELETE reads no body and is no form
// method; the session cookie's SameSite=Lax keeps a cross-site fetch from carrying it.
import { randomUUID } from "node:crypto";
import { retimeCaptionVtt } from "@/lib/media/caption-retime";
import { deleteCaptionFile, putCaptionFile, readCaptionFile } from "@/lib/media/captions";
import type { DeliveryText } from "@/lib/media/delivery";
import { MIB } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canManageAsset, canManageLessonMedia, canWatchLessonMedia } from "@/lib/server/media/authorization";
import { captionFor, removeCaption, saveCaption, type CaptionSave, type NewCaption } from "@/lib/server/media/caption-records";
import { captionBoundMs, cleanCaptionText, type CleanedCaption } from "@/lib/server/media/caption-text";
import { s3Sender } from "@/lib/server/media/clients";
import { CAPTION_LABEL_MAX, CAPTION_LANGUAGES_MAX, cleanCaptionLabel, isCaptionLanguage, isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import { captionVersion } from "@/lib/server/media/playback-links";
import { getAsset } from "@/lib/server/media/repository";
import {
  NO_STORE, awsFailure, devGuardRefusal, errorNameOf, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
  type MediaRoute,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const READ = "caption_read";
const SAVE = "caption_save";
const REMOVE = "caption_delete";
// A player loads a track once the learner, or the browser's own caption setting, turns it on, and again after a reload.
const readLimiter = createRateLimiter(60, 60_000, "media:captions");
// A tutor saves or removes a track once, and again after a double click or a lost answer; PUT and DELETE share it.
const writeLimiter = createRateLimiter(10, 60_000, "media:caption-write");
// A file the browser read as text, sent in JSON with its escapes: 2 MiB holds the 1 MiB a cleaned file may come to.
const BODY_MAX_BYTES = 2 * MIB;
const VTT_TYPE = "text/vtt; charset=utf-8";
const REVISION_HEADER = "X-Caption-Revision";
const WRONG_STATE = { code: "wrong_state" } as const;
const STALE_CODE = { code: "stale" } as const;
// The codes the caption screens act on (task 5.1f): a screen shows its own approved words by the
// code, never these sentences.
const CAPTIONS_OFF = { code: "captions_off" } as const;
const BAD_NAME_CODE = { code: "caption_bad_name" } as const;
const NOT_UPLOADER = { code: "caption_not_uploader" } as const;
const EDITED_VIDEO = { code: "caption_edited_video" } as const;
const TOO_MANY_LANGUAGES = { code: "caption_too_many_languages" } as const;
// A revision as captionVersion writes it (playback-links.ts): 16 lowercase hex characters.
const REVISION = /^[0-9a-f]{16}$/;

const INVALID_LESSON = "Invalid lesson id.";
// The same answer whatever the reason: the language, the switch, who is asking, the video or the file.
const NO_CAPTIONS = "No captions are available for this lesson.";
// The same answer whether the lesson is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";
const NOT_A_CAPTION_BODY = "The request must be a JSON object with exactly a label and a text, or a label, a text and a revision.";
const BAD_NAME = `The captions' name must be 1 to ${CAPTION_LABEL_MAX} characters.`;
const NOT_READY_TO_ADD = "Captions can be added once the lesson's video is ready.";
const NOTHING_TO_REMOVE = "The lesson has no ready video to remove captions from.";
const NOT_THE_UPLOADER = "Only the video's uploader or a university admin can change its captions.";
const EDITED = "Captions can't be added to an edited video yet.";
const TOO_MANY = `A video can have captions in at most ${CAPTION_LANGUAGES_MAX} languages.`;
const STALE = "These captions were changed somewhere else. Reload them, then make your changes again.";

type Params = Promise<{ lessonId: string; language: string }>;

/** What a PUT or a DELETE has once the checks they share pass. */
type WriteGate = { readonly access: RequestAccess; readonly settings: MediaSettings; readonly lessonId: string; readonly language: string };

/**
 * A PUT's body once checked: the name as cleanCaptionLabel cleaned it, the file's text as the
 * browser read it, and, from the caption editor, the revision of the file it read (task 5.2s).
 */
type CaptionBody = { readonly label: string; readonly text: string; readonly revision?: string };

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await serveCaption(request, params);
  } catch (error) {
    return routeFailure(READ, error);
  }
}

export async function PUT(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await saveCaptionFile(request, params);
  } catch (error) {
    return routeFailure(SAVE, error);
  }
}

export async function DELETE(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await removeCaptionFile(request, params);
  } catch (error) {
    return routeFailure(REMOVE, error);
  }
}

const answer = (body: Readonly<Record<string, unknown>>): Response => Response.json(body, { headers: { "Cache-Control": NO_STORE } });

// In order: the dev guard, the session, the lesson id, the language, the settings, the captions
// switch, who may watch the lesson, the rate limit, the live video, its file in the language, and
// then the file itself.
async function serveCaption(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, READ);
  if (guard !== null) return guard;
  const access = await requireAccess("signed-in");
  if (access instanceof Response) return access;
  const { lessonId, language } = await params;
  if (!isLessonId(lessonId)) return refusal(400, INVALID_LESSON);
  if (!isCaptionLanguage(language)) return refusal(404, NO_CAPTIONS);
  const settings = settingsOrRefusal(READ);
  if (settings instanceof Response) return settings;
  if (settings.media.captions === "off") return refusal(404, NO_CAPTIONS);
  if (!(await canWatchLessonMedia(whoOf(access), lessonId))) return refusal(404, NO_CAPTIONS);
  const limited = await rateLimitRefusal(readLimiter, access.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(lessonId);
  // An edit whose stored cut list can't be read has no time to re-time its file to (getLiveMedia
  // logged it), so it serves none; its video still plays.
  if (live === null || (live.edited && live.kept === null)) return refusal(404, NO_CAPTIONS);
  const caption = await captionFor(live.assetId, language);
  if (caption === null) return refusal(404, NO_CAPTIONS);
  // A learner's track carries this revision as ?v=, for the render its session was opened on, and a session stays on
  // that render until it renews. While an edit is live, a track from another render's session gets the 404, so no file
  // timed for one render plays over another (review R1). A transcode serves whatever ?v= says: a tutor's save there
  // changes the file, never the video's times. A session on an edit after Go back to the original is a known limit
  // until its renewal.
  const revision = captionVersion(caption.fileId, live.renderId);
  if (live.edited && askedOtherRevision(request, revision)) return refusal(404, NO_CAPTIONS);
  const text = await captionTextOrRefusal(settings.media, live.assetId, caption.fileId);
  if (text instanceof Response) return text;
  // An edit's render plays only its kept parts, so its file is re-timed to them on each read
  // (task 5.3c), and a file with every cue cut is no file at all.
  const served = live.kept === null ? text : retimeCaptionVtt(text, live.kept);
  if (served === null) return refusal(404, NO_CAPTIONS);
  // The revision of the file just read, from the row it was read by, so the caption editor takes
  // the text and its revision from one answer (task 5.1f). It is the value a learner's track
  // already carries as ?v=, so it tells no one anything new.
  return new Response(served, { headers: { "Content-Type": VTT_TYPE, "Cache-Control": NO_STORE, [REVISION_HEADER]: revision } });
}

/** Whether the request's ?v= names a revision other than the given one; a request with none, as the caption editor's, never does. */
function askedOtherRevision(request: Request, revision: string): boolean {
  const asked = new URL(request.url).searchParams.get("v");
  return asked !== null && asked !== revision;
}

/**
 * The stored file's text, or the answer to give: the 404 when the bucket holds no object at the
 * file's key, logged by its event and the route alone; a 502 when S3 fails. A missing object is a
 * fault someone must find, but for one harmless race: when a save or a removal commits and deletes
 * the old object between this request's row read and its object read, this request asks for the
 * old key, and the next one reads the new row. awsFailure throws the core's DeliveryTextError on,
 * so a file that isn't text gets the generic 500.
 */
async function captionTextOrRefusal(cfg: MediaConfig, assetId: string, fileId: string): Promise<string | Response> {
  let file: DeliveryText;
  try {
    file = await readCaptionFile(cfg, s3Sender(), assetId, fileId);
  } catch (error) {
    return awsFailure(READ, error);
  }
  if (file.kind === "text") return file.text;
  console.error(JSON.stringify({ event: "media_caption_file_missing", route: READ }));
  return refusal(404, NO_CAPTIONS);
}

// The checks a PUT and a DELETE share, in order: the dev guard, a tutor's or admin's session, the
// lesson id, the language, the settings, the captions switch, who may manage the lesson's video and
// the rate limit. A PUT reads its body only after all of them.
async function writeGate(request: Request, params: Params, route: MediaRoute): Promise<WriteGate | Response> {
  const guard = devGuardRefusal(request, route);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { lessonId, language } = await params;
  if (!isLessonId(lessonId)) return refusal(400, INVALID_LESSON);
  if (!isCaptionLanguage(language)) return refusal(400, "Invalid language.");
  const settings = settingsOrRefusal(route);
  if (settings instanceof Response) return settings;
  if (settings.media.captions === "off") return refusal(503, "Captions are switched off.", CAPTIONS_OFF);
  if (!(await canManageLessonMedia(whoOf(access), lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(writeLimiter, access.userId);
  if (limited !== null) return limited;
  return { access, settings, lessonId, language };
}

// The lesson's live video, once the caller may also manage it: canManageAsset is the recaption
// check. A course's other managers have passed the lesson check and can see the video, so the 403
// tells them nothing new.
async function managedLiveOrRefusal(access: RequestAccess, lessonId: string, notReady: string): Promise<LiveMedia | Response> {
  const live = await getLiveMedia(lessonId);
  if (live === null) return refusal(409, notReady, WRONG_STATE);
  if (!(await canManageAsset(whoOf(access), live.assetId))) return refusal(403, NOT_THE_UPLOADER, NOT_UPLOADER);
  return live;
}

// Exactly { label, text }, both text, or the editor's { label, text, revision }, its revision in
// captionVersion's form: any other key, even __proto__, is refused, so a file id never comes from
// the request. Then the name, cleaned as a file name is.
async function captionBodyOrRefusal(request: Request): Promise<CaptionBody | Response> {
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, SAVE);
  if (sent instanceof Response) return sent;
  const { body } = sent;
  if (!isCaptionBody(body)) return refusal(400, NOT_A_CAPTION_BODY);
  const label = cleanCaptionLabel(body.label);
  return label === null ? refusal(400, BAD_NAME, BAD_NAME_CODE) : { label, text: body.text, revision: body.revision };
}

function isCaptionBody(body: unknown): body is CaptionBody {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  const { label, text, revision } = body as Readonly<Record<string, unknown>>;
  const revised = keys.length === 3 && keys.includes("revision") && typeof revision === "string" && REVISION.test(revision);
  return (keys.length === 2 || revised) && keys.includes("label") && keys.includes("text") && typeof label === "string" && typeof text === "string";
}

// The shared checks, the body, the live video the caller may manage, any revision's file, then the
// file, cleaned and cut at the video's length, before anything is put.
async function saveCaptionFile(request: Request, params: Params): Promise<Response> {
  const gate = await writeGate(request, params, SAVE);
  if (gate instanceof Response) return gate;
  const body = await captionBodyOrRefusal(request);
  if (body instanceof Response) return body;
  const live = await managedLiveOrRefusal(gate.access, gate.lessonId, NOT_READY_TO_ADD);
  if (live instanceof Response) return live;
  if (live.edited) return refusal(409, EDITED, EDITED_VIDEO);
  const expected = await expectedFileOrRefusal(live, gate.language, body.revision);
  if (expected instanceof Response) return expected;
  // The asset's length is the original's only while it is on its first, uncut transcode: every
  // go-live writes its render's length, an edit's too, in the statement that makes the render
  // current. So the length counts only while the asset is still on the render found above; an edit
  // that went live since gets wrong_state, as a video that has gone does, and the status is read again.
  const asset = await getAsset(live.assetId);
  if (asset === null || asset.currentRenderId !== live.renderId) return refusal(409, NOT_READY_TO_ADD, WRONG_STATE);
  const cleaned = cleanCaptionText(body.text, captionBoundMs(asset.durationMs));
  if (cleaned.kind === "refused") return refusal(400, cleaned.error, { code: cleaned.code });
  // A new id for every request, made here and never taken from the request: the file id is the
  // caption's revision, so an object, once written, never changes and a retry never reuses one.
  const caption: NewCaption = {
    assetId: live.assetId, language: gate.language, label: body.label, fileId: randomUUID(), cueCount: cleaned.cueCount, userId: gate.access.userId,
    ...expected,
  };
  return storeCaption(gate.settings.media, caption, cleaned, live.renderId);
}

/**
 * The file the editor's save expects the language to hold (task 5.2s), or the 409 stale to answer.
 * A revision is captionVersion over the file the editor read and the live render, so the
 * language's file now must give the same value, or a save made since would be overwritten without
 * a word; nothing is put. saveCaption checks the same file again under the asset's lock. With no
 * revision, as from the upload area's Replace, which overwrites on purpose, nothing is read.
 */
async function expectedFileOrRefusal(
  live: LiveMedia, language: string, revision: string | undefined,
): Promise<Pick<NewCaption, "expectedFileId"> | Response> {
  if (revision === undefined) return {};
  const current = await captionFor(live.assetId, language);
  if (current === null || captionVersion(current.fileId, live.renderId) !== revision) return refusal(409, STALE, STALE_CODE);
  return { expectedFileId: current.fileId };
}

// The object first, then its row in saveCaption's transaction, then, once that has committed, the
// delete of the object the save replaced. A failed put writes nothing. The answer carries the new
// file's revision, so the editor's next save names its own file, never a later save it hasn't read.
async function storeCaption(cfg: MediaConfig, caption: NewCaption, cleaned: CleanedCaption, renderId: string): Promise<Response> {
  try {
    await putCaptionFile(cfg, s3Sender(), caption.assetId, caption.fileId, cleaned.vtt);
  } catch (error) {
    return awsFailure(SAVE, error);
  }
  const saved = await savedOrDeleted(cfg, caption);
  if (saved.kind === "not_ready") return refusal(409, NOT_READY_TO_ADD, WRONG_STATE);
  if (saved.kind === "stale") return refusal(409, STALE, STALE_CODE);
  if (saved.kind === "too_many") return refusal(409, TOO_MANY, TOO_MANY_LANGUAGES);
  if (saved.replacedFileId !== null) await deleteCaptionAfter(cfg, caption.assetId, saved.replacedFileId, SAVE);
  return answer({
    language: caption.language, label: caption.label, cueCount: caption.cueCount,
    leftOutAfterEnd: cleaned.leftOutAfterEnd, leftOutNoLength: cleaned.leftOutNoLength, revision: captionVersion(caption.fileId, renderId),
  });
}

// The save; when it refuses or throws, the new object is deleted again first, so none is left that
// no row names.
async function savedOrDeleted(cfg: MediaConfig, caption: NewCaption): Promise<CaptionSave> {
  let saved: CaptionSave;
  try {
    saved = await saveCaption(caption);
  } catch (error) {
    await deleteCaptionAfter(cfg, caption.assetId, caption.fileId, SAVE);
    throw error;
  }
  if (saved.kind !== "saved") await deleteCaptionAfter(cfg, caption.assetId, caption.fileId, SAVE);
  return saved;
}

// The shared checks and the live video the caller may manage, then the removal in its transaction
// and the object's delete once that has committed. There is no edit check: the stored file is in
// the original's time for every render, so removing it works the same on an edited video, whose
// GET re-times it. The removal also settles the video's caption languages (FB-LANGS design 3.3),
// in the caller's name, only once canManageAsset has passed, and with translation's own switch.
async function removeCaptionFile(request: Request, params: Params): Promise<Response> {
  const gate = await writeGate(request, params, REMOVE);
  if (gate instanceof Response) return gate;
  const live = await managedLiveOrRefusal(gate.access, gate.lessonId, NOTHING_TO_REMOVE);
  if (live instanceof Response) return live;
  const removed = await removeCaption({
    assetId: live.assetId, language: gate.language, userId: gate.access.userId, translateOn: gate.settings.media.translateCaptions,
  });
  if (removed.kind === "not_ready") return refusal(409, NOTHING_TO_REMOVE, WRONG_STATE);
  if (removed.kind === "none") return answer({ removed: false });
  await deleteCaptionAfter(gate.settings.media, live.assetId, removed.fileId, REMOVE);
  return answer({ removed: true });
}

/**
 * Deletes a caption file once no row names it. A failed delete is logged by the asset's id and the
 * error's name, never the key or the file's id, and swallowed, as abortAfter does: the answer
 * already stands, no one can reach the object through the app, and the Stage C sweep removes it.
 */
async function deleteCaptionAfter(cfg: MediaConfig, assetId: string, fileId: string, route: MediaRoute): Promise<void> {
  try {
    await deleteCaptionFile(cfg, s3Sender(), assetId, fileId);
  } catch (error) {
    console.error(JSON.stringify({ event: "media_caption_delete_failed", route, assetId, error: errorNameOf(error) }));
  }
}
