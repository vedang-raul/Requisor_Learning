// A machine translation's run (FB-LANGS design 3.4, Run and Finish), after the answer that scheduled it: each
// batch of caption lines goes to Amazon Translate once, under a lease the run refreshes before every call, retries
// included, before the put and before the finish. Each refresh raises sent_chars to the batches sent so far, the
// one about to go included, so a throttled re-send never counts its batch again and the last refresh writes
// exactly the reservation. A refresh that finds no starting row means an untick, a Remove or a restart ended the
// attempt: the run sends nothing more. Line i of a reply takes caption i's times exactly, a line over a caption's
// limit is split inside them, and output past the file's caps stops the run at that batch. The cleaned file goes
// under a new id, and the finish lists it or the object is deleted again. Logs hold fixed event names, the step and
// an error's name only: never caption text, translated text or AWS's message, which can name the account.
import { randomUUID } from "node:crypto";
import { captionVtt, type CaptionCue } from "@/lib/media/caption-cues";
import { deleteCaptionFile, putCaptionFile } from "@/lib/media/captions";
import { alignedLines, OUTPUT_START, outputTotals, translatedCues, type OutputTotals, type TranslationBatch } from "@/lib/media/caption-translation";
import type { S3Sender } from "@/lib/media/s3-client";
import { TranslateReplyError, translateLines, type TranslateSender } from "@/lib/media/translate";
import type { MediaConfig } from "@/lib/media/types";
import { createRateLimiter } from "@/lib/server/rate-limit";
import { captionBoundMs, cleanCaptionText } from "./caption-text";
import { stepClock } from "./caption-translate-cache";
import { failTranslation, finishTranslation, refreshLease, type TranslationError, type TranslationFinish, type TranslationRecord } from "./caption-translations";
import { s3Sender } from "./clients";
import { fullLengthCopy } from "./full-length-copy";
import { errorNameOf } from "./route-gates";
import { getMediaSettings } from "./settings";
import { translateClient } from "./translate-client";

/** The source as one start read it: its cues, the batches they make, and the characters those send. */
export type PreparedSource = { readonly cues: readonly CaptionCue[]; readonly batches: readonly TranslationBatch[]; readonly chars: number };

/** A started attempt with its source, ready to run: the run reads nothing from S3 again. */
export type Runnable = { readonly translation: TranslationRecord; readonly prepared: PreparedSource };

// Translate's quota is the account's, so every instance and every run share one count in the shared database: 5
// calls in a one-second window.
const translateLimiter = createRateLimiter(5, 1000, "media:translate");
const TRANSLATE_KEY = "account";
/** A limited turn waits its retry time, at most this many times, and then the run fails. */
const LIMIT_WAITS = 10;
// A throttled call is not processed, so it is sent again (I), at most this many times, after 1 s, 2 s and 4 s.
const THROTTLE_RETRIES = 3;
const THROTTLE_WAIT_MS = 1_000;
const THROTTLED: readonly string[] = ["TooManyRequestsException", "ThrottlingException"];
const ENDED = Symbol("ended");
const MOVED: TranslationFinish = Object.freeze({ kind: "moved" });

type Ended = typeof ENDED;

function log(event: string, details: Readonly<Record<string, string>>): void {
  console.error(JSON.stringify({ event, ...details }));
}

function settingsOf(): MediaConfig {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("The translation run needs the media settings");
  return settings.media;
}

// The run's own checks refusing what Translate gave: the attempt fails with the fixed code, logged by a reason code.
async function refused(translation: TranslationRecord, code: TranslationError, reason: string): Promise<Ended> {
  log("media_translate_output_refused", { reason });
  await failTranslation(translation.id, code);
  return ENDED;
}

// One limiter turn, waiting a limited turn's retry time at most LIMIT_WAITS times; false when no turn came.
async function limiterTurn(): Promise<boolean> {
  for (let waits = 0; ; waits += 1) {
    const { limited, retryAfterMs } = await translateLimiter.check(TRANSLATE_KEY);
    if (!limited) return true;
    if (waits === LIMIT_WAITS) return false;
    await stepClock().sleep(retryAfterMs);
  }
}

// One batch's TranslateText, its lease refreshed with `sent` before each call, retries included: the reply's own
// text, or ENDED when the attempt ended, by this run's failure or by another's write.
async function sentBatch(client: TranslateSender, translation: TranslationRecord, batch: TranslationBatch, sent: number): Promise<string | Ended> {
  for (let retry = 0; ; retry += 1) {
    if (!(await refreshLease(translation.id, sent))) return ENDED;
    if (!(await limiterTurn())) {
      log("media_translate_failed", { step: "translate_limit" });
      await failTranslation(translation.id, "translate_failed");
      return ENDED;
    }
    try {
      return await translateLines(client, batch.text, translation.sourceLanguage, translation.language);
    } catch (error) {
      if (THROTTLED.includes(errorNameOf(error)) && retry < THROTTLE_RETRIES) {
        await stepClock().sleep(THROTTLE_WAIT_MS * 2 ** retry);
        continue;
      }
      log("media_translate_failed", { step: "translate", error: errorNameOf(error) });
      await failTranslation(translation.id, error instanceof TranslateReplyError ? "output_unexpected" : "translate_failed");
      return ENDED;
    }
  }
}

// Every batch in order: the translated captions at their source captions' times, or ENDED.
async function translatedFile(translation: TranslationRecord, prepared: PreparedSource): Promise<readonly CaptionCue[] | Ended> {
  const client = translateClient();
  const cues: CaptionCue[] = [];
  let sent = 0;
  let totals: OutputTotals = OUTPUT_START;
  for (const batch of prepared.batches) {
    sent += batch.chars;
    const reply = await sentBatch(client, translation, batch, sent);
    if (reply === ENDED) return ENDED;
    const lines = alignedLines(batch, reply);
    if (lines === null) return refused(translation, "output_unexpected", "lines");
    const pieces = translatedCues(prepared.cues, batch, lines);
    if (pieces === null) return refused(translation, "output_refused", "pieces");
    totals = outputTotals(totals, pieces);
    if (totals.passed) return refused(translation, "output_refused", "size");
    cues.push(...pieces);
  }
  return cues;
}

// After the commit, as the caption route's deletes: a failure is logged by the error's name and swallowed.
async function cleanup(call: () => Promise<void>): Promise<void> {
  try {
    await call();
  } catch (error) {
    log("media_translate_cleanup_failed", { step: "delete_caption", error: errorNameOf(error) });
  }
}

// The finish, or MOVED when the lease's refresh finds the attempt ended. Any throw drops the new object first.
async function finished(translation: TranslationRecord, fileId: string, cueCount: number, dropNew: () => Promise<void>): Promise<TranslationFinish> {
  const { id, assetId, charCount } = translation;
  try {
    return (await refreshLease(id, charCount)) ? await finishTranslation({ id, assetId, fileId, cueCount }) : MOVED;
  } catch (error) {
    await dropNew();
    throw error;
  }
}

// The cleaned file under a new id, then the finish; the object a finish didn't list goes, and so does the file a
// Translate again replaced, after the commit.
async function stored(cfg: MediaConfig, s3: S3Sender, translation: TranslationRecord, vtt: string, cueCount: number): Promise<void> {
  const { id, assetId, charCount } = translation;
  if (!(await refreshLease(id, charCount))) return;
  // A new id for every file, made here.
  const fileId = randomUUID();
  try {
    await putCaptionFile(cfg, s3, assetId, fileId, vtt);
  } catch (error) {
    log("media_translate_failed", { step: "put_caption", error: errorNameOf(error) });
    await failTranslation(id, "store_failed");
    return;
  }
  const dropNew = () => cleanup(() => deleteCaptionFile(cfg, s3, assetId, fileId));
  const finish = await finished(translation, fileId, cueCount, dropNew);
  if (finish.kind !== "saved") return dropNew();
  const replaced = finish.replacedFileId;
  if (replaced !== null) await cleanup(() => deleteCaptionFile(cfg, s3, assetId, replaced));
}

/**
 * Runs a started attempt to its end, after the answer: its batches through Translate, the translated file cleaned
 * as a tutor's upload is, against the full-length copy's length (the original's time, as automatic English is), put
 * under a new id, and finished. Any failure ends the attempt failed with a fixed code, its reservation lowered to
 * what it sent. Throws only for a fault outside Translate and S3, such as the database's; the lease then restarts it.
 */
export async function runTranslation(run: Runnable): Promise<void> {
  const cfg = settingsOf();
  const { translation, prepared } = run;
  const cues = await translatedFile(translation, prepared);
  if (cues === ENDED) return;
  const copy = await fullLengthCopy(translation.assetId);
  const cleaned = cleanCaptionText(captionVtt(cues), captionBoundMs(copy?.durationMs ?? null));
  if (cleaned.kind !== "ok") {
    await refused(translation, "output_refused", cleaned.code);
    return;
  }
  await stored(cfg, s3Sender(), translation, cleaned.vtt, cleaned.cueCount);
}
