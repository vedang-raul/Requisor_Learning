// A machine translation's run (FB-LANGS design 3.4, Run and Finish), after the answer that scheduled it: each
// batch of caption lines goes to Amazon Translate once, under a lease the run refreshes before every call, retries
// included, before the put and before the finish, and also every 30 s while the put runs or a batch waits for a
// limiter turn (LEASE_RENEW_MS), and again before a call whose turn came 5 s or more after the last refresh
// (TURN_FRESH_MS). Each refresh raises sent_chars to the batches sent so far, the one about to go included, so a
// throttled re-send never counts its batch again and the last refresh writes exactly the reservation. A refresh
// that finds no starting row means an untick, a Remove, a tutor's save into the language or a restart ended the
// attempt, or its video is no longer live, which ends it video_gone (review finding K1): the run sends nothing
// more. Line i of a reply takes caption i's times exactly, a line over a caption's limit is split inside them, and
// output past the file's caps stops the run at that batch. The cleaned file goes under a new id, and the finish
// lists it or the object is deleted again. Logs hold fixed event names, the step and an error's name only: never
// caption text, translated text or AWS's message, which can name the account.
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
/**
 * A run waits for a limiter turn at most this long by the step's clock, and only then fails (review finding K3): a count
 * of waits failed runs that had paid for their earlier batches whenever many ran at once.
 */
const LIMIT_WAIT_MS = 60_000;
// A throttled call is not processed, so it is sent again (I), at most this many times, after 1 s, 2 s and 4 s.
const THROTTLE_RETRIES = 3;
const THROTTLE_WAIT_MS = 1_000;
const THROTTLED: readonly string[] = ["TooManyRequestsException", "ThrottlingException"];
/**
 * While the finished file's put runs (review finding K2: a put can take 99 s, 3 attempts of a 3 s connection and a 30 s
 * idle socket, s3-client.ts) or a batch waits for a limiter turn (K3), the lease is renewed this often, a third of its
 * 90 seconds.
 */
export const LEASE_RENEW_MS = 30_000;
/**
 * A turn that comes this long or more after the lease's last refresh refreshes it once more before its call (review
 * findings H1 and R1): an untick, a Remove, a save or a replaced video that ended the attempt during the wait then
 * stops the run before it sends, as when 10 waits of at most a second bounded the wait. A shorter wait adds nothing.
 */
const TURN_FRESH_MS = 5_000;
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

// One limiter turn, waiting each limited turn's retry time for at most LIMIT_WAIT_MS by the step's clock, with the lease
// renewed with `sent` every LEASE_RENEW_MS meanwhile (K3) and once more before a turn that came TURN_FRESH_MS or more
// after the last refresh (H1, R1): "turn" when one came, "limited" when none came in time, or ENDED when a refresh
// found the attempt ended, so nothing more is sent.
async function limiterTurn(id: string, sent: number): Promise<"turn" | "limited" | Ended> {
  const clock = stepClock();
  const started = clock.now();
  let renewed = started;
  for (;;) {
    const { limited, retryAfterMs } = await translateLimiter.check(TRANSLATE_KEY);
    const now = clock.now();
    if (!limited) return now - renewed < TURN_FRESH_MS || (await refreshLease(id, sent)) ? "turn" : ENDED;
    if (now - started >= LIMIT_WAIT_MS) return "limited";
    if (now - renewed >= LEASE_RENEW_MS) {
      if (!(await refreshLease(id, sent))) return ENDED;
      renewed = now;
    }
    await clock.sleep(retryAfterMs);
  }
}

// One batch's TranslateText, its lease refreshed with `sent` before each call, retries included: the reply's own
// text, or ENDED when the attempt ended, by this run's failure or by another's write.
async function sentBatch(client: TranslateSender, translation: TranslationRecord, batch: TranslationBatch, sent: number): Promise<string | Ended> {
  for (let retry = 0; ; retry += 1) {
    if (!(await refreshLease(translation.id, sent))) return ENDED;
    const turn = await limiterTurn(translation.id, sent);
    if (turn === ENDED) return ENDED;
    if (turn === "limited") {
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

// The work, with the lease renewed every LEASE_RENEW_MS by the step's clock meanwhile and the timer cleared once it is
// done, whatever it did (K2). A renewal that fails is logged by the error's name alone; one that finds the attempt ended
// changes nothing here, since the refresh before the finish finds that too.
async function whileRenewing<T>({ id, charCount }: TranslationRecord, work: () => Promise<T>): Promise<T> {
  const stop = stepClock().every(LEASE_RENEW_MS, () => {
    void refreshLease(id, charCount).catch((error: unknown) => log("media_translate_failed", { step: "renew_lease", error: errorNameOf(error) }));
  });
  try {
    return await work();
  } finally {
    stop();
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
    await whileRenewing(translation, () => putCaptionFile(cfg, s3, assetId, fileId, vtt));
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
