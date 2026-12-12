// A change of a video's caption languages (FB-LANGS, design 3.3, 3.6 and 7.1): the settings PUT's one transaction,
// kept in its own module so caption-settings.ts stays a leaf that loads no other caption module. It locks the asset's
// row first, then the video's settings row, then, for an untick, the language's running attempt, the lock order every
// caption transaction keeps. A video with no row reads as effectiveSettings gives it, and its first change writes the
// row with the change applied. A tick of a language that holds no file puts it on due, so its translation starts by
// itself as one try ("ticking it again makes a new translation", L3); one that holds a file stays off due. An untick
// takes the language off the ticks and off due and ends its running translation, so the run sends nothing more after
// its next lease refresh; a tutor's own file is kept. A settings change never removes captions: an untick of captions a
// translation made, or that the tutor then saved from one in the editor (design 3.2, classes 1 and 2), is refused, since
// only Remove takes them, after its question (decision 15). So is a tick that would take the video past 10 languages,
// and, until Part E's switch, another spoken language than the video's own. Every refusal rolls back, writing nothing.
// Nothing here calls AWS, loads the AWS SDK (repository-boundary.test.ts) or logs.
import type { PoolClient } from "pg";
import { type AutoLanguage, isAutoLanguage } from "@/lib/media/auto-languages";
import { db } from "@/lib/server/db";
import { endRunningTranslation, translationMarks } from "./caption-lineage";
import { type CaptionRecord, hasCaptionJob, listCaptions, lockReadyAsset } from "./caption-records";
import { type CaptionSettings, effectiveSettings, lockSettings, saveSettings, writeFirstSettings } from "./caption-settings";
import { CAPTION_LANGUAGES_MAX, positiveOf, uuidOf } from "./fields";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** A change of a video's caption languages, as the settings PUT's body names it, and who makes it. */
export type SettingsChange = {
  readonly assetId: string;
  /** The spoken language the body names: until Part E it must be the video's own. */
  readonly spokenLanguage: AutoLanguage;
  /** The ticked languages the body names, different ones, the spoken one among them. */
  readonly languages: readonly AutoLanguage[];
  readonly userId: number;
};

/**
 * What changeSettings did: saved, with the settings as committed; or why not, with nothing written: the video isn't
 * ready under the lock; the body names another spoken language than the video's, which only Part E's switch may
 * change; a tick of a language that holds no file on a video that holds 10; or an untick of captions made by machine
 * or saved from them, which only Remove takes.
 */
export type SettingsChangeOutcome =
  | { readonly kind: "saved"; readonly settings: CaptionSettings }
  | { readonly kind: "not_ready" | "spoken" | "too_many" | "machine_made" };

type Refusal = Exclude<SettingsChangeOutcome["kind"], "saved">;

const refusal = (kind: Refusal): SettingsChangeOutcome => Object.freeze({ kind });
const REFUSED: Readonly<Record<Refusal, SettingsChangeOutcome>> = Object.freeze({
  not_ready: refusal("not_ready"), spoken: refusal("spoken"), too_many: refusal("too_many"), machine_made: refusal("machine_made"),
});

const AUTO_RULE = "must be an automatic caption language, such as en or es";
const LANGUAGES_RULE = "must be a list of different automatic caption languages holding the spoken one";

// Every field is checked before a connection is taken: the route builds them from the body it checked, so a bad one is a bug.
function checkedChange(value: unknown): SettingsChange {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("change must be an object naming the video, its spoken language, its ticked languages and who changes them");
  }
  const input = value as Readonly<Record<string, unknown>>;
  const assetId = uuidOf("change.assetId", input.assetId);
  const { spokenLanguage, languages } = input;
  if (!isAutoLanguage(spokenLanguage)) throw new TypeError(`change.spokenLanguage ${AUTO_RULE}`);
  const valid = Array.isArray(languages) && languages.every(isAutoLanguage) && new Set(languages).size === languages.length
    && languages.includes(spokenLanguage);
  if (!valid) throw new TypeError(`change.languages ${LANGUAGES_RULE}`);
  const userId = positiveOf("change.userId", input.userId);
  return Object.freeze({ assetId, spokenLanguage, languages: Object.freeze([...languages]), userId });
}

const fileIn = (files: readonly CaptionRecord[], language: string): string | null => files.find((file) => file.language === language)?.fileId ?? null;

// Whether any of the files is one a translation made or the tutor saved from one (classes 1 and 2): their marks are read
// only when an unticked language holds a file.
async function machineMade(client: PoolClient, assetId: string, fileIds: readonly string[]): Promise<boolean> {
  if (fileIds.length === 0) return false;
  const marks = await translationMarks(assetId, client);
  return fileIds.some((fileId) => marks.has(fileId));
}

async function changeInTransaction(client: PoolClient, change: SettingsChange): Promise<Settled<SettingsChangeOutcome>> {
  const { assetId, spokenLanguage, languages, userId } = change;
  if (!(await lockReadyAsset(client, assetId))) return rollBack(REFUSED.not_ready);
  const stored = await lockSettings(client, assetId);
  // Called only while translation is on, so a video with no row and no caption job reads as the defaults (design 3.3).
  const current = stored ?? effectiveSettings(null, { hasJobs: await hasCaptionJob(client, assetId), translateOn: true });
  if (spokenLanguage !== current.spokenLanguage) return rollBack(REFUSED.spoken);
  const files = await listCaptions(assetId, client);
  const ticks = languages.filter((language) => !current.languages.includes(language));
  const unticks = current.languages.filter((language) => !languages.includes(language));
  // A ticked language that holds no file would add one to the video once translated.
  if (files.length >= CAPTION_LANGUAGES_MAX && ticks.some((language) => fileIn(files, language) === null)) return rollBack(REFUSED.too_many);
  const unticked = unticks.map((language) => fileIn(files, language)).filter((fileId): fileId is string => fileId !== null);
  if (await machineMade(client, assetId, unticked)) return rollBack(REFUSED.machine_made);
  const held = files.map((file) => file.language);
  const settings = stored === null
    ? await writeFirstSettings(client, assetId, current, languages, held, userId)
    : await saveSettings(client, assetId, stored, languages, held, userId);
  for (const language of unticks) await endRunningTranslation(client, assetId, language);
  return commit<SettingsChangeOutcome>(Object.freeze({ kind: "saved", settings }));
}

/**
 * Changes a video's ticked languages in one transaction (design 3.3): the asset's row locked and refused unless it is
 * ready, then the settings row; a video with no row reads as the defaults while it has no caption job, else English
 * alone. Refused for another spoken language than the video's (until Part E), for a tick of a language that holds no
 * file on a video holding 10, and for an untick of captions made by machine or saved from them. Otherwise the row is
 * saved, or written as the video's first, with each newly ticked language that holds no file on due and each unticked
 * one off the ticks and off due, and each unticked language's running translation ends held. Called only while
 * translation is on.
 */
export async function changeSettings(change: SettingsChange, pool: TransactionPool = db): Promise<SettingsChangeOutcome> {
  const checkedInput = checkedChange(change);
  return withTransaction((client) => changeInTransaction(client, checkedInput), pool);
}
