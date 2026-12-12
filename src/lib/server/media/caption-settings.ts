// A video's caption languages (FB-LANGS, design 3.1 and 3.3): one media_caption_settings row per video,
// with its spoken language, its ticked languages (the spoken one among them), those whose automatic
// translation is still to start (due), and whether its automatic captions in the spoken language were
// removed once their job had completed. The lists are JSON arrays held to auto-languages.ts's allow-list
// on every read and write. A video with no row reads as the defaults while it has no caption job row and
// translation is on, and as English alone otherwise (effectiveSettings); its first change writes the
// row. Each write is one statement, run in its caller's transaction after the caller has locked the
// asset's row (caption-records.ts's lockReadyAsset), so the lock order stays the asset, then this row,
// and every value goes in as a parameter. This module loads no other caption module, so caption-records.ts
// and the translation modules can call it without a cycle, and nothing from the AWS SDK
// (repository-boundary.test.ts).
import { AUTO_LANGUAGES, type AutoLanguage, isAutoLanguage } from "@/lib/media/auto-languages";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, isCaptionLanguage, positiveOf, uuidOf } from "./fields";

/** A video's caption languages as the app reads them: frozen, the lists in AUTO_LANGUAGES' order. */
export type CaptionSettings = {
  readonly spokenLanguage: AutoLanguage;
  /** The ticked languages, the spoken one among them. */
  readonly languages: readonly AutoLanguage[];
  /** Ticked languages, never the spoken one, whose automatic translation is still to start. */
  readonly due: readonly AutoLanguage[];
  /** True once the spoken language's automatic captions were removed after their job completed. */
  readonly spokenRemoved: boolean;
};

/** What decides the settings of a video with no row: whether it has a caption job row, and whether translation is on. */
export type SettingsContext = { readonly hasJobs: boolean; readonly translateOn: boolean };

type Row = Readonly<Record<string, unknown>>;
type Names = { readonly spoken: string; readonly languages: string; readonly due: string; readonly removed: string };

// "en or es": every automatic language, as auto-languages.ts lists them.
const LANGUAGE_LIST = `${AUTO_LANGUAGES.slice(0, -1).join(", ")} or ${AUTO_LANGUAGES[AUTO_LANGUAGES.length - 1]}`;
const SPOKEN_RULE = `must be ${LANGUAGE_LIST}`;
// No more than CAPTION_LANGUAGES_MAX either, which a list of different automatic languages can't pass
// while the allow-list is shorter (caption-settings.test.ts holds that).
const LANGUAGES_RULE = `must be a list of different languages, each ${LANGUAGE_LIST}, holding the spoken one`;
const DUE_RULE = "must be a list of different ticked languages, without the spoken one";
const REMOVED_RULE = "must be true or false";
// The columns a stored row names, and the fields a settings object made in the app names.
const COLUMNS: Names = { spoken: "spoken_language", languages: "languages", due: "due", removed: "spoken_removed" };
const FIELDS: Names = { spoken: "settings.spokenLanguage", languages: "settings.languages", due: "settings.due", removed: "settings.spokenRemoved" };

const SELECT_SQL = "SELECT spoken_language, languages, due, spoken_removed FROM media_caption_settings WHERE asset_id = $1";
const LOCK_SQL = `${SELECT_SQL} FOR UPDATE`;
// The JSON arrays go in as text, since pg would send a JS array as a Postgres array. DO NOTHING: the
// defaults never replace a row; a first change finds none under its lock, so a conflict is a bug.
const INSERT_SQL = `INSERT INTO media_caption_settings (asset_id, spoken_language, languages, due, spoken_removed, updated_by)
  VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
  ON CONFLICT (asset_id) DO NOTHING RETURNING asset_id`;
// The spoken language and spoken_removed stay as they are: only Part E's switch changes the first.
const SAVE_SQL = `UPDATE media_caption_settings SET languages = $2::jsonb, due = $3::jsonb, updated_by = $4, updated_at = NOW()
  WHERE asset_id = $1 RETURNING asset_id`;
// jsonb minus text drops the string from the array. Only a ticked language that isn't the spoken one.
const UNTICK_SQL = `UPDATE media_caption_settings SET languages = languages - $2::text, due = due - $2::text, updated_by = $3, updated_at = NOW()
  WHERE asset_id = $1 AND spoken_language <> $2::text AND languages @> jsonb_build_array($2::text) RETURNING asset_id`;
// The spoken language's newest job, as media_caption_jobs_asset_idx serves it: only a complete one made
// captions from the sound, so only its removal is recorded (fromSound, design 3.6).
const NEWEST_JOB_COMPLETE = `(SELECT j.status FROM media_caption_jobs j WHERE j.asset_id = $1 AND j.language = $2
    ORDER BY j.created_at DESC, j.id DESC LIMIT 1) = 'complete'`;
const MARK_REMOVED_SQL = `UPDATE media_caption_settings SET spoken_removed = TRUE, updated_by = $3, updated_at = NOW()
  WHERE asset_id = $1 AND spoken_language = $2 AND ${NEWEST_JOB_COMPLETE} RETURNING asset_id`;
// The made-before reading with the flag set, for a video with no row. A bare parameter in the SELECT list
// would take its column's type; each is cast to state it, since $1 and $2 are also compared in the test.
const MARK_REMOVED_FIRST_SQL = `INSERT INTO media_caption_settings (asset_id, spoken_language, languages, due, spoken_removed, updated_by)
  SELECT $1::uuid, $2::varchar, $3::jsonb, $4::jsonb, TRUE, $5::int WHERE ${NEWEST_JOB_COMPLETE}
  ON CONFLICT (asset_id) DO NOTHING RETURNING asset_id`;
// Each moves the language only when it isn't there yet, so a repeat moves nothing.
const TAKE_DUE_SQL = `UPDATE media_caption_settings SET due = due - $2::text, updated_at = NOW()
  WHERE asset_id = $1 AND due @> jsonb_build_array($2::text) RETURNING asset_id`;
const PUT_DUE_SQL = `UPDATE media_caption_settings SET due = due || jsonb_build_array($2::text), updated_at = NOW()
  WHERE asset_id = $1 AND spoken_language <> $2::text AND languages @> jsonb_build_array($2::text)
    AND NOT (due @> jsonb_build_array($2::text)) RETURNING asset_id`;

function frozenSettings(spokenLanguage: AutoLanguage, languages: ReadonlySet<AutoLanguage>, due: ReadonlySet<AutoLanguage>, spokenRemoved: boolean): CaptionSettings {
  const inListOrder = (set: ReadonlySet<AutoLanguage>): readonly AutoLanguage[] => Object.freeze(AUTO_LANGUAGES.filter((language) => set.has(language)));
  return Object.freeze({ spokenLanguage, languages: inListOrder(languages), due: inListOrder(due), spokenRemoved });
}

/** What a video reads as with no row while it has no caption job and translation is on (Q3, Q10). */
export const DEFAULT_CAPTION_SETTINGS: CaptionSettings = frozenSettings("en", new Set<AutoLanguage>(["en", "es"]), new Set<AutoLanguage>(["es"]), false);

/** What a video reads as with no row otherwise: its captions were first made before translation (L1 c). */
export const MADE_BEFORE_SETTINGS: CaptionSettings = frozenSettings("en", new Set<AutoLanguage>(["en"]), new Set<AutoLanguage>(), false);

// A list of different automatic languages as a set, or null for anything else.
function languageSet(value: unknown): Set<AutoLanguage> | null {
  if (!Array.isArray(value) || !value.every(isAutoLanguage)) return null;
  const set = new Set(value);
  return set.size === value.length ? set : null;
}

function validSettings(spoken: unknown, languages: unknown, due: unknown, removed: unknown, names: Names): CaptionSettings {
  if (!isAutoLanguage(spoken)) throw new TypeError(`${names.spoken} ${SPOKEN_RULE}`);
  const ticked = languageSet(languages);
  if (ticked === null || !ticked.has(spoken)) throw new TypeError(`${names.languages} ${LANGUAGES_RULE}`);
  const pending = languageSet(due);
  if (pending === null || pending.has(spoken) || [...pending].some((language) => !ticked.has(language))) {
    throw new TypeError(`${names.due} ${DUE_RULE}`);
  }
  if (typeof removed !== "boolean") throw new TypeError(`${names.removed} ${REMOVED_RULE}`);
  return frozenSettings(spoken, ticked, pending, removed);
}

/**
 * A media_caption_settings row as the app reads it: the spoken language an automatic one, the ticked
 * languages different automatic ones holding it, due different ticked ones without it, spoken_removed a
 * boolean. Anything else is a TypeError naming the column, never its value.
 */
export function readCaptionSettings(row: unknown): CaptionSettings {
  if (typeof row !== "object" || row === null) throw new TypeError("row must be a media_caption_settings row");
  const { spoken_language, languages, due, spoken_removed } = row as Row;
  return validSettings(spoken_language, languages, due, spoken_removed, COLUMNS);
}

// Settings the app made, held to the same rules as a stored row: a caller's bug fails before any statement.
function checkedSettings(value: unknown): CaptionSettings {
  if (typeof value !== "object" || value === null) throw new TypeError("settings must be a video's caption settings");
  const { spokenLanguage, languages, due, spokenRemoved } = value as Row;
  return validSettings(spokenLanguage, languages, due, spokenRemoved, FIELDS);
}

/**
 * A video's settings: its own row when it has one; else the defaults while it has no caption job row and
 * translation is on, as a new video whose first job waits for its full-length copy or the app's 50 a day
 * (design 3.3); else English alone, as a video whose captions were first made before translation was on.
 */
export function effectiveSettings(settings: CaptionSettings | null, context: SettingsContext): CaptionSettings {
  if (typeof context !== "object" || context === null) throw new TypeError("context must be an object with hasJobs and translateOn");
  const { hasJobs, translateOn } = context;
  if (typeof hasJobs !== "boolean") throw new TypeError("context.hasJobs must be true or false");
  if (typeof translateOn !== "boolean") throw new TypeError("context.translateOn must be true or false");
  if (settings !== null) return checkedSettings(settings);
  return !hasJobs && translateOn ? DEFAULT_CAPTION_SETTINGS : MADE_BEFORE_SETTINGS;
}

/**
 * The settings after the ticked languages change to `languages` (design 3.3): a newly ticked language
 * that holds no file goes on due, so it is translated as one try ("ticking it again makes a new
 * translation", L3), while one that holds a file keeps it and stays off due; an unticked one comes off
 * the ticks and off due. The spoken language must stay ticked; it and spoken_removed are kept. `held` is
 * every language the video has a caption file in. Pure.
 */
export function changedSettings(current: CaptionSettings, languages: readonly string[], held: readonly string[]): CaptionSettings {
  const settings = checkedSettings(current);
  const ticked = languageSet(languages);
  if (ticked === null || !ticked.has(settings.spokenLanguage)) throw new TypeError(`languages ${LANGUAGES_RULE}`);
  if (!Array.isArray(held) || !held.every(isCaptionLanguage)) throw new TypeError("held must be a list of the caption languages that hold a file");
  const before = new Set(settings.languages);
  const holding = new Set(held);
  const due = new Set([
    ...settings.due.filter((language) => ticked.has(language)),
    ...[...ticked].filter((language) => !before.has(language) && !holding.has(language)),
  ]);
  return frozenSettings(settings.spokenLanguage, ticked, due, settings.spokenRemoved);
}

// A row's values in INSERT_SQL's order after the asset: the lists as JSON text.
const rowValues = (settings: CaptionSettings): readonly unknown[] =>
  [settings.spokenLanguage, JSON.stringify(settings.languages), JSON.stringify(settings.due), settings.spokenRemoved];

function autoLanguageOf(value: unknown): AutoLanguage {
  if (!isAutoLanguage(value)) throw new TypeError(`language ${SPOKEN_RULE}`);
  return value;
}

/** A video's stored settings, read without a lock, or null when it has no row. */
export async function captionSettingsFor(assetId: string, client: QueryClient = db): Promise<CaptionSettings | null> {
  checkClient(client);
  const { rows } = await client.query(SELECT_SQL, [uuidOf("assetId", assetId)]);
  return rows.length === 0 ? null : readCaptionSettings(rows[0]);
}

/** Locks and reads a video's stored settings, or gives null when it has no row. For a caller holding the asset's lock. */
export async function lockSettings(client: QueryClient, assetId: string): Promise<CaptionSettings | null> {
  checkClient(client);
  const { rows } = await client.query(LOCK_SQL, [uuidOf("assetId", assetId)]);
  return rows.length === 0 ? null : readCaptionSettings(rows[0]);
}

/**
 * Writes the defaults as a video's row, with no one as their writer, unless it has a row already: at the
 * transaction of its first caption job or its first translation, while translation is on. True when
 * written. For a caller holding the asset's lock.
 */
export async function writeDefaultSettings(client: QueryClient, assetId: string): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(INSERT_SQL, [uuidOf("assetId", assetId), ...rowValues(DEFAULT_CAPTION_SETTINGS), null]);
  return rows.length > 0;
}

/**
 * Writes a video's first row: its effective settings with the change to `languages` applied
 * (changedSettings), by the person who made it, and gives them back. For a caller holding the asset's
 * lock that found no row (lockSettings); a row there already is the caller's bug, and throws.
 */
export async function writeFirstSettings(
  client: QueryClient, assetId: string, effective: CaptionSettings, languages: readonly string[], held: readonly string[], userId: number,
): Promise<CaptionSettings> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const next = changedSettings(effective, languages, held);
  const { rows } = await client.query(INSERT_SQL, [id, ...rowValues(next), positiveOf("userId", userId)]);
  if (rows.length === 0) throw new Error("the video's caption settings were written already: lock them and save instead");
  return next;
}

/**
 * Saves a change to a video's ticked languages (changedSettings) over its row, by the person who made
 * it, and gives the new settings back. For a caller holding the asset's lock and the row's
 * (lockSettings); a video with no row is the caller's bug, and throws.
 */
export async function saveSettings(
  client: QueryClient, assetId: string, current: CaptionSettings, languages: readonly string[], held: readonly string[], userId: number,
): Promise<CaptionSettings> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const next = changedSettings(current, languages, held);
  const { rows } = await client.query(SAVE_SQL, [id, JSON.stringify(next.languages), JSON.stringify(next.due), positiveOf("userId", userId)]);
  if (rows.length === 0) throw new Error("the video has no caption settings yet: write its first ones instead");
  return next;
}

/**
 * Takes a language off a video's ticks and off due, as Remove does for any language but the spoken one
 * (design 3.3). True when it moved: never for the spoken language, one not ticked or a video with no row,
 * whose effective settings the caller writes instead when they tick the language (writeFirstSettings).
 * For a caller holding the asset's lock.
 */
export async function untickLanguage(client: QueryClient, assetId: string, language: string, userId: number): Promise<boolean> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  if (!isCaptionLanguage(language)) throw new TypeError("language must be a caption language tag, such as es or pt-BR");
  const { rows } = await client.query(UNTICK_SQL, [id, language, positiveOf("userId", userId)]);
  return rows.length > 0;
}

/**
 * Records that the spoken language's captions were removed, when its newest job is complete: they were
 * automatic, and nothing will be made from the sound for it again (L3's note; fromSound, design 3.6). The
 * test is in the statement's own SQL. `stored` is the video's row as lockSettings read it; with none, the
 * made-before reading goes in with the flag set, whatever translation is set to, so a later switch-on
 * reads it right. True when written. For a caller holding the asset's lock.
 */
export async function markSpokenRemoved(client: QueryClient, assetId: string, stored: CaptionSettings | null, userId: number): Promise<boolean> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const spoken = stored === null ? null : checkedSettings(stored).spokenLanguage;
  const user = positiveOf("userId", userId);
  const { rows } = spoken === null
    ? await client.query(MARK_REMOVED_FIRST_SQL, [id, ...rowValues(MADE_BEFORE_SETTINGS).slice(0, 3), user])
    : await client.query(MARK_REMOVED_SQL, [id, spoken, user]);
  return rows.length > 0;
}

/** Takes a language off due, as an attempt's start does; true when it was there. For a caller holding the asset's lock. */
export async function takeDue(client: QueryClient, assetId: string, language: AutoLanguage): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(TAKE_DUE_SQL, [uuidOf("assetId", assetId), autoLanguageOf(language)]);
  return rows.length > 0;
}

/**
 * Puts a ticked language that isn't the spoken one back on due, as a finish held at 10 languages or a
 * deferred restart does; true when it wasn't there. For a caller holding the asset's lock.
 */
export async function putDue(client: QueryClient, assetId: string, language: AutoLanguage): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(PUT_DUE_SQL, [uuidOf("assetId", assetId), autoLanguageOf(language)]);
  return rows.length > 0;
}
