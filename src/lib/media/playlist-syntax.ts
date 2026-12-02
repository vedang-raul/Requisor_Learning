import { renderPrefix as buildRenderPrefix } from "./keys";

// HLS playlist syntax (RFC 8216) for the playlist rewriters in playlists.ts. Strict on purpose:
// a playlist comes from S3, and anything a player could read as a URI must be checked before a
// rewritten playlist reaches one (ARCHITECTURE.md 8.4).

/** Why a playlist was refused. Each has a fixed message; none ever holds a value from the playlist. */
export type PlaylistProblem =
  | "too_long"
  | "not_text"
  | "no_header"
  | "bad_tag"
  | "bad_attributes"
  | "unchecked_uri"
  | "inner_hash"
  | "absolute_uri"
  | "rooted_uri"
  | "query_or_fragment"
  | "backslash"
  | "encoded_dot"
  | "outside_render"
  | "dot_dot"
  | "bad_uri"
  | "not_playlist"
  | "bad_structure"
  | "key_count"
  | "key_method"
  | "key_uri"
  | "key_position";

const RULES: Readonly<Record<PlaylistProblem, string>> = {
  too_long: "the playlist is over 1 MiB",
  not_text: "a line may hold only printable ASCII and must end in LF or CRLF",
  no_header: "the first line must be #EXTM3U",
  bad_tag: "the tag is misspelled or not allowed in this kind of playlist",
  bad_attributes: "the tag's attribute list is malformed, or lacks or has an attribute it must not",
  unchecked_uri: "the tag carries a URI that the rewriter does not check",
  inner_hash: "a # may only start a line, not appear inside a comment or a tag's value",
  absolute_uri: "a URI must be relative, with no scheme",
  rooted_uri: "a URI must not start with a slash",
  query_or_fragment: "a URI must not have a query or a fragment",
  backslash: "a URI must not have a backslash",
  encoded_dot: "a URI must not have an encoded dot",
  outside_render: "a URI must stay inside the render's folder",
  dot_dot: "a URI must not have two dots in a row",
  bad_uri: "a URI must be one file name of letters, digits, dots, underscores and hyphens",
  not_playlist: "a master playlist may name only .m3u8 playlists",
  bad_structure: "the tags and URI lines are out of order, or one the playlist needs is missing",
  key_count: "a media playlist must have exactly one EXT-X-KEY",
  key_method: "EXT-X-KEY must use METHOD=AES-128",
  key_uri: "EXT-X-KEY must name this render's placeholder key URL",
  key_position: "EXT-X-KEY must come before the first segment",
};

// playlists.ts checks its own arguments; these guards hold any other caller of the helpers.
const isLine = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

function mustBeString(field: string, value: unknown): asserts value is string {
  if (typeof value !== "string") throw new TypeError(`${field} must be a string`);
}

function mustBeLine(value: unknown): asserts value is number {
  if (!isLine(value)) throw new TypeError("line must be a whole number from 1");
}

// An own key only: "toString" is in every object, and would put a function into the message.
function errorMessage(reason: unknown, line: unknown): string {
  if (typeof reason !== "string" || !Object.prototype.hasOwnProperty.call(RULES, reason)) {
    throw new TypeError("reason must be one of the PlaylistProblem names");
  }
  if (line !== null && !isLine(line)) throw new TypeError("line must be null or a whole number from 1");
  return `${line === null ? "playlist" : `playlist line ${line}`}: ${RULES[reason as PlaylistProblem]}`;
}

/** A playlist the rewriters refuse: the rule it broke and its line (null for the whole playlist). */
export class PlaylistError extends Error {
  readonly reason: PlaylistProblem;
  readonly line: number | null;

  constructor(reason: PlaylistProblem, line: number | null) {
    super(errorMessage(reason, line));
    this.name = "PlaylistError";
    this.reason = reason;
    this.line = line;
  }
}

const MAX_CHARS = 1_048_576;
// Printable ASCII only. Players end lines at more than LF (hls.js's patterns also stop at a lone
// CR, U+2028 and U+2029) and URL parsers drop tabs, so any of those could hide a URI from us.
const PRINTABLE = /^[ -~]*$/;

/** The playlist's lines without their LF or CRLF ends. Throws PlaylistError when the text rules fail. */
export function playlistLines(text: string): readonly string[] {
  mustBeString("text", text);
  if (text.length > MAX_CHARS) throw new PlaylistError("too_long", null);
  const split = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const lines = split.length > 1 && split[split.length - 1] === "" ? split.slice(0, -1) : split;
  const bad = lines.findIndex((line) => !PRINTABLE.test(line));
  if (bad !== -1) throw new PlaylistError("not_text", bad + 1);
  if (lines[0] !== "#EXTM3U") throw new PlaylistError("no_header", 1);
  return Object.freeze(lines);
}

/** One line of a playlist: a tag, a URI line, or a line passed through as it is (a comment or blank). */
export type PlaylistLine =
  | {
    readonly kind: "tag";
    readonly line: number;
    readonly text: string;
    readonly name: string;
    readonly value: string | undefined;
  }
  | { readonly kind: "uri"; readonly line: number; readonly text: string }
  | { readonly kind: "other"; readonly line: number; readonly text: string };

const TAG = /^#(EXT[A-Z0-9-]*)(?::(.*))?$/;

/**
 * Sorts one line. Any line starting with #EXT in any case is a tag and must be spelled exactly,
 * since a player might read #ext-x-key as EXT-X-KEY. Other # lines are comments, and may hold no
 * second #: hls.js finds master tags anywhere in the text, not only at the start of a line.
 */
export function classifyLine(text: string, line: number): PlaylistLine {
  mustBeString("text", text);
  mustBeLine(line);
  if (text.slice(0, 4).toUpperCase() === "#EXT") {
    const match = TAG.exec(text);
    if (match === null) throw new PlaylistError("bad_tag", line);
    return { kind: "tag", line, text, name: match[1], value: match[2] };
  }
  if (!text.startsWith("#")) return text === "" ? { kind: "other", line, text } : { kind: "uri", line, text };
  if (text.includes("#", 1)) throw new PlaylistError("inner_hash", line);
  return { kind: "other", line, text };
}

/** One NAME=value pair of a tag's attribute list. A quoted value keeps its quotes. */
export type Attribute = { readonly name: string; readonly value: string };

// RFC 8216 4.2: an uppercase name, =, then a quoted string or a value with no quote, comma or
// space, then a comma or the end. Nothing else: no spaces around names, as some players allow.
const ATTRIBUTE = /^([A-Z0-9-]+)=("[^"]*"|[^", ]+)(,|$)/;

/** The attributes in order, or null when the list is empty or malformed, or names one twice. */
export function parseAttributes(list: string): readonly Attribute[] | null {
  mustBeString("list", list);
  const found: Attribute[] = [];
  // A Set keeps the repeat check linear: a 1 MiB line can hold tens of thousands of names.
  const names = new Set<string>();
  let rest = list;
  while (rest !== "") {
    const match = ATTRIBUTE.exec(rest);
    if (match === null || names.has(match[1])) return null;
    names.add(match[1]);
    found.push(Object.freeze({ name: match[1], value: match[2] }));
    rest = rest.slice(match[0].length);
    if (match[3] === "," && rest === "") return null;
  }
  return found.length === 0 ? null : Object.freeze(found);
}

/** The text inside a quoted-string value, or undefined when the value is not one. */
export function quotedText(value: string): string | undefined {
  mustBeString("value", value);
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : undefined;
}

/** A render's folder in the delivery bucket, its HLS folder, and its id. */
export type RenderFolder = { readonly renderPrefix: string; readonly hlsPrefix: string; readonly renderId: string };

const RENDER_PREFIX = /^(.*)assets\/([^/]+)\/renders\/([^/]+)\/$/;
const RENDER_PREFIX_RULE = "renderPrefix must be a render's prefix: <keyPrefix>assets/<assetId>/renders/<renderId>/";

// keys.ts builds the prefix again from its parts, so only a prefix it would build gets through.
function rebuiltPrefix(keyPrefix: string, assetId: string, renderId: string): string | undefined {
  try {
    return buildRenderPrefix({ keyPrefix }, assetId, renderId);
  } catch {
    return undefined;
  }
}

// The folder renderFolder returns for the prefix, or undefined when it is not a render's prefix.
// The pattern is anchored, so match[0] is the whole prefix.
function folderOf(renderPrefix: unknown): RenderFolder | undefined {
  const match = typeof renderPrefix === "string" ? RENDER_PREFIX.exec(renderPrefix) : null;
  if (match === null || rebuiltPrefix(match[1], match[2], match[3]) !== renderPrefix) return undefined;
  return Object.freeze({ renderPrefix: match[0], hlsPrefix: `${match[0]}hls/`, renderId: match[3] });
}

/** Reads a render's prefix, `<keyPrefix>assets/<assetId>/renders/<renderId>/`, as renderPrefix() in keys.ts builds it. */
export function renderFolder(renderPrefix: string): RenderFolder {
  const folder = folderOf(renderPrefix);
  if (folder === undefined) throw new TypeError(RENDER_PREFIX_RULE);
  return folder;
}

// Only a folder as renderFolder builds it: a hand-made hlsPrefix would widen the keys a URI can name.
function isRenderFolder(folder: unknown): folder is RenderFolder {
  if (typeof folder !== "object" || folder === null) return false;
  const { renderPrefix, hlsPrefix, renderId } = folder as Readonly<Record<string, unknown>>;
  const made = folderOf(renderPrefix);
  return made !== undefined && made.hlsPrefix === hlsPrefix && made.renderId === renderId;
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// One file name, as MediaConvert writes into a single folder. No slash, no percent sign.
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const RESOLVE_ORIGIN = "https://render.invalid/";

// The first rule a URI breaks, in a fixed order so each refusal names the plainest reason.
function uriProblem(folder: RenderFolder, uri: string): PlaylistProblem | undefined {
  // A URL parser drops spaces at either end, which would turn " //host/x" into a host.
  if (uri.trim() !== uri) return "bad_uri";
  if (SCHEME.test(uri)) return "absolute_uri";
  if (uri.startsWith("/")) return "rooted_uri";
  if (uri.includes("?") || uri.includes("#")) return "query_or_fragment";
  if (uri.includes("\\")) return "backslash";
  if (/%2e/i.test(uri)) return "encoded_dot";
  // Resolved the way a player would, against the playlist's own folder.
  const resolved = new URL(uri, `${RESOLVE_ORIGIN}${folder.hlsPrefix}`).href;
  if (!resolved.startsWith(`${RESOLVE_ORIGIN}${folder.renderPrefix}`)) return "outside_render";
  if (uri.includes("..")) return "dot_dot";
  return FILE_NAME.test(uri) ? undefined : "bad_uri";
}

/** The S3 key a URI in one of the render's playlists names. Throws PlaylistError for a URI it refuses. */
export function keyForUri(folder: RenderFolder, uri: string, line: number): string {
  if (!isRenderFolder(folder)) throw new TypeError("folder must be a render folder as renderFolder returns it");
  mustBeString("uri", uri);
  mustBeLine(line);
  const problem = uriProblem(folder, uri);
  if (problem !== undefined) throw new PlaylistError(problem, line);
  return `${folder.hlsPrefix}${uri}`;
}
