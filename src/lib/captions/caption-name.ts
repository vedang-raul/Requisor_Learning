// The name learners see for a caption track, cleaned and counted in the browser as the server will
// keep it (plan task 5.1e; the approved captions mock, C2 e), so the form can refuse an empty or a
// too-long name before anything is sent, and a name of unseen characters only counts as empty. The
// two patterns below are src/lib/server/media/fields.ts's own, which is server code and can't be
// imported here: they were copied byte for byte, and caption-name.test.ts holds them to it.

/** fields.ts's CAPTION_LABEL_MAX: the longest name, in characters, as media_captions.label counts them. */
export const CAPTION_NAME_MAX = 40;

// Removed from a name: control characters (whitespace aside), the zero-width space, the byte order
// mark, and the bidirectional marks, embeddings, overrides and isolates, with which one name can
// look like another. Tabs and line breaks are whitespace, so they become spaces instead. The
// zero-width non-joiner and joiner stay: Persian and Indic names and emoji sequences need them,
// and they can't reorder text.
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
// Joiners alone, or with spaces between them, show as nothing: such a name counts as empty.
const JOINERS_ONLY = /^[\p{Join_Control} ]*$/u;

/**
 * The name as the server would keep it: without unseen characters, with each run of whitespace as
 * one space, trimmed; and empty when nothing of what is left shows.
 */
export function cleanCaptionName(value: string): string {
  const clean = value.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  return JOINERS_ONLY.test(clean) ? "" : clean;
}

/** How long the cleaned name is, in characters as the server counts them: an emoji counts once. */
export const captionNameLength = (value: string): number => Array.from(cleanCaptionName(value)).length;

/** Why a name can't be used. */
export type NameProblem = "empty" | "too_long";

/** What is wrong with a name, or null for one the server takes: 1 to 40 characters once cleaned. */
export function captionNameProblem(value: string): NameProblem | null {
  const length = captionNameLength(value);
  if (length === 0) return "empty";
  return length > CAPTION_NAME_MAX ? "too_long" : null;
}
