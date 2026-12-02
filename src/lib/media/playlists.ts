import { keyPlaceholderUrl } from "./key-url";
import {
  PlaylistError,
  classifyLine,
  keyForUri,
  parseAttributes,
  playlistLines,
  quotedText,
  renderFolder,
  type Attribute,
  type PlaylistLine,
  type RenderFolder,
} from "./playlist-syntax";

// The HLS playlist rewriters (ARCHITECTURE.md 8.4 and 14.2). A render's playlists name each other
// and their segments by relative file names, and the media playlists name the content key by a
// placeholder URL. At playback the app swaps in its own URLs; at ingest the same checks fail a
// render whose playlists a rewriter would refuse. Callers pass functions that build the app's
// URLs, so the core never knows the app's routes.

/** A playlist the master names: its URI as the master writes it, and its S3 key in the delivery bucket. */
export type RenditionPlaylist = { readonly uri: string; readonly key: string };

type TagLine = Extract<PlaylistLine, { kind: "tag" }>;
type UriLine = Extract<PlaylistLine, { kind: "uri" }>;

// One output line: unchanged text, a URI line, or a tag whose URI attribute is replaced. A linked
// piece holds the object it names; each linked object gets its URL once, however often it is named.
type Piece =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "uri"; readonly link: RenditionPlaylist }
  | { readonly kind: "tag"; readonly name: string; readonly attributes: readonly Attribute[]; readonly link: RenditionPlaylist };

// A walk's result: every line's piece, and each linked object once, in order of first appearance.
type Walked = { readonly pieces: readonly Piece[]; readonly links: readonly RenditionPlaylist[] };
// One line's piece, and where the walk stands after that line.
type Step<S> = { readonly piece: Piece; readonly state: S };

const text = (line: { readonly text: string }): Piece => ({ kind: "text", text: line.text });
const linkTo = (uri: string, key: string): RenditionPlaylist => Object.freeze({ uri, key });

// What a fold returns: every line's piece, the header's first, and the state after the last line.
type Folded<S> = { readonly pieces: readonly Piece[]; readonly state: S };

// Folds the lines after the header in order: each step takes the state before its line and
// returns a new piece and a new state, changing nothing it was given. No step copies the pieces
// before it, so a walk stays linear in its lines, and a 1 MiB playlist can hold about a million.
function walkLines<S>(lines: readonly string[], start: S, step: (line: PlaylistLine, state: S) => Step<S>): Folded<S> {
  let state = start;
  const body = lines.slice(1).map((line, index) => {
    const next = step(classifyLine(line, index + 2), state);
    state = next.state;
    return next.piece;
  });
  const header: Piece = { kind: "text", text: lines[0] };
  return { pieces: Object.freeze([header, ...body]), state };
}

// A Map keeps each key where it first went in, so its values are the links in order of first
// appearance. A key names one URI in one folder, so a later link with that key equals the first.
function walked(pieces: readonly Piece[]): Walked {
  const named = pieces.flatMap((piece) => (piece.kind === "text" ? [] : [[piece.link.key, piece.link] as const]));
  return { pieces, links: Object.freeze([...new Map(named).values()]) };
}

// A tag passed through unchanged must not carry a URI, since nothing would check it, nor a #,
// since a player could read the text after it as a tag of its own.
function plainTag(tag: TagLine): Piece {
  const value = tag.value ?? "";
  if (/URI *=/i.test(value)) throw new PlaylistError("unchecked_uri", tag.line);
  if (value.includes("#")) throw new PlaylistError("inner_hash", tag.line);
  return text(tag);
}

type UriAttribute = { readonly attributes: readonly Attribute[]; readonly uri: string | undefined };

// EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF and EXT-X-MAP: URI must be a quoted string, and no other
// attribute may hold a URI (such as X-ASSET-URI), because only URI is checked and rewritten. No
// other value may hold a #, which a player could read as the start of a tag; keyForUri refuses
// one in the URI.
function uriAttribute(tag: TagLine): UriAttribute {
  const attributes = parseAttributes(tag.value ?? "");
  if (attributes === null) throw new PlaylistError("bad_attributes", tag.line);
  if (attributes.some(({ name }) => name !== "URI" && name.endsWith("URI"))) throw new PlaylistError("unchecked_uri", tag.line);
  if (attributes.some(({ name, value }) => name !== "URI" && value.includes("#"))) throw new PlaylistError("inner_hash", tag.line);
  const value = attributes.find(({ name }) => name === "URI")?.value;
  const uri = value === undefined ? undefined : quotedText(value);
  if (value !== undefined && uri === undefined) throw new PlaylistError("bad_attributes", tag.line);
  return { attributes, uri };
}

function requiredUri(tag: TagLine): { readonly attributes: readonly Attribute[]; readonly uri: string } {
  const { attributes, uri } = uriAttribute(tag);
  if (uri === undefined) throw new PlaylistError("bad_attributes", tag.line);
  return { attributes, uri };
}

// Tags a master passes through as they are. EXT-X-STREAM-INF, EXT-X-MEDIA and
// EXT-X-I-FRAME-STREAM-INF are handled apart. Every other tag is refused, among them
// EXT-X-SESSION-KEY, EXT-X-SESSION-DATA, EXT-X-DEFINE and EXT-X-CONTENT-STEERING.
const MASTER_TAGS: ReadonlySet<string> = new Set(["EXT-X-VERSION", "EXT-X-INDEPENDENT-SEGMENTS", "EXT-X-START"]);

// The key of a playlist the master names: a checked URI that ends in .m3u8, since the app's
// playlist route serves only playlists.
function playlistKey(folder: RenderFolder, uri: string, line: number): string {
  const key = keyForUri(folder, uri, line);
  if (!uri.endsWith(".m3u8")) throw new PlaylistError("not_playlist", line);
  return key;
}

function masterTag(folder: RenderFolder, tag: TagLine): Piece {
  if (tag.name === "EXT-X-MEDIA" || tag.name === "EXT-X-I-FRAME-STREAM-INF") {
    const { attributes, uri } = tag.name === "EXT-X-MEDIA" ? uriAttribute(tag) : requiredUri(tag);
    if (uri === undefined) return text(tag);
    return { kind: "tag", name: tag.name, attributes, link: linkTo(uri, playlistKey(folder, uri, tag.line)) };
  }
  if (tag.name !== "EXT-X-STREAM-INF" && !MASTER_TAGS.has(tag.name)) throw new PlaylistError("bad_tag", tag.line);
  return plainTag(tag);
}

// Where a master walk stands: whether an EXT-X-STREAM-INF waits for its URI line, and variants so far.
type MasterState = { readonly waiting: boolean; readonly variants: number };
const MASTER_START: MasterState = Object.freeze({ waiting: false, variants: 0 });

function masterStep(folder: RenderFolder, line: PlaylistLine, state: MasterState): Step<MasterState> {
  if (line.kind === "other") return { piece: text(line), state };
  if (line.kind === "uri") {
    if (!state.waiting) throw new PlaylistError("bad_structure", line.line);
    const piece: Piece = { kind: "uri", link: linkTo(line.text, playlistKey(folder, line.text, line.line)) };
    return { piece, state: { waiting: false, variants: state.variants + 1 } };
  }
  const streamInf = line.name === "EXT-X-STREAM-INF";
  if (streamInf && state.waiting) throw new PlaylistError("bad_structure", line.line);
  return { piece: masterTag(folder, line), state: { ...state, waiting: state.waiting || streamInf } };
}

function walkMaster(lines: readonly string[], folder: RenderFolder): Walked {
  const { pieces, state } = walkLines(lines, MASTER_START, (line, at) => masterStep(folder, line, at));
  if (state.waiting || state.variants === 0) throw new PlaylistError("bad_structure", null);
  return walked(pieces);
}

// Tags a media playlist passes through as they are. EXTINF, EXT-X-ENDLIST, EXT-X-KEY and
// EXT-X-MAP are handled apart. Every other tag is refused, among them EXT-X-DATERANGE (hls.js
// reads interstitial URIs from it), EXT-X-DEFINE and the low-latency tags. EXT-X-ALLOW-CACHE is
// obsolete and players ignore it, but MediaConvert's ClientCache setting can write it.
const MEDIA_TAGS: ReadonlySet<string> = new Set([
  "EXT-X-VERSION", "EXT-X-INDEPENDENT-SEGMENTS", "EXT-X-START", "EXT-X-TARGETDURATION", "EXT-X-MEDIA-SEQUENCE",
  "EXT-X-DISCONTINUITY-SEQUENCE", "EXT-X-PLAYLIST-TYPE", "EXT-X-I-FRAMES-ONLY", "EXT-X-BYTERANGE",
  "EXT-X-DISCONTINUITY", "EXT-X-PROGRAM-DATE-TIME", "EXT-X-GAP", "EXT-X-BITRATE", "EXT-X-ALLOW-CACHE",
]);

const KEY_ATTRIBUTES: ReadonlySet<string> = new Set(["METHOD", "URI", "IV", "KEYFORMAT", "KEYFORMATVERSIONS"]);
const IV = /^0[xX][0-9A-Fa-f]{32}$/;
const IDENTITY = /^"identity"$/;
const VERSIONS = /^"[0-9]+(\/[0-9]+)*"$/;

// Where a media walk stands: an EXTINF waiting for its URI line, segments so far, key seen, ended.
type MediaState = { readonly extinf: boolean; readonly segments: number; readonly keyed: boolean; readonly ended: boolean };
const MEDIA_START: MediaState = Object.freeze({ extinf: false, segments: 0, keyed: false, ended: false });
type KeyRoute = { readonly placeholder: string; readonly keyUrl: string };

const fits = (value: string | undefined, pattern: RegExp): boolean => value === undefined || pattern.test(value);

const withUrl = (attributes: readonly Attribute[], url: string): string =>
  attributes.map(({ name, value }) => `${name}=${name === "URI" ? `"${url}"` : value}`).join(",");

// The one EXT-X-KEY: AES-128 with this render's placeholder, before the first segment. The output
// names the app's key route in place of the placeholder.
function keyLine(tag: TagLine, state: MediaState, route: KeyRoute): Piece {
  if (state.keyed) throw new PlaylistError("key_count", tag.line);
  const attributes = parseAttributes(tag.value ?? "");
  if (attributes === null || attributes.some(({ name }) => !KEY_ATTRIBUTES.has(name))) {
    throw new PlaylistError("bad_attributes", tag.line);
  }
  const value = (name: string): string | undefined => attributes.find((attribute) => attribute.name === name)?.value;
  if (value("METHOD") !== "AES-128") throw new PlaylistError("key_method", tag.line);
  if (value("URI") !== `"${route.placeholder}"`) throw new PlaylistError("key_uri", tag.line);
  if (!fits(value("IV"), IV) || !fits(value("KEYFORMAT"), IDENTITY) || !fits(value("KEYFORMATVERSIONS"), VERSIONS)) {
    throw new PlaylistError("bad_attributes", tag.line);
  }
  if (state.extinf || state.segments > 0) throw new PlaylistError("key_position", tag.line);
  return { kind: "text", text: `#EXT-X-KEY:${withUrl(attributes, route.keyUrl)}` };
}

// EXTINF and EXT-X-ENDLIST may not come between an EXTINF and its URI line.
function segmentTag(tag: TagLine, state: MediaState): Piece {
  if (state.extinf) throw new PlaylistError("bad_structure", tag.line);
  return plainTag(tag);
}

// A duration and a comma, nothing more. hls.js reads any text after a duration with no comma as
// a line of its own, so it could name a segment URL or a tag this walk refuses.
const EXTINF = /^\d+(?:\.\d+)?,$/;

function extinfLine(tag: TagLine, state: MediaState): Piece {
  const piece = segmentTag(tag, state);
  if (!EXTINF.test(tag.value ?? "")) throw new PlaylistError("bad_attributes", tag.line);
  return piece;
}

function mediaTag(folder: RenderFolder, tag: TagLine, state: MediaState, route: KeyRoute): Step<MediaState> {
  switch (tag.name) {
    case "EXT-X-KEY":
      return { piece: keyLine(tag, state, route), state: { ...state, keyed: true } };
    case "EXT-X-MAP": {
      const { attributes, uri } = requiredUri(tag);
      return { piece: { kind: "tag", name: tag.name, attributes, link: linkTo(uri, keyForUri(folder, uri, tag.line)) }, state };
    }
    case "EXTINF":
      return { piece: extinfLine(tag, state), state: { ...state, extinf: true } };
    case "EXT-X-ENDLIST":
      return { piece: segmentTag(tag, state), state: { ...state, ended: true } };
    default:
      if (!MEDIA_TAGS.has(tag.name)) throw new PlaylistError("bad_tag", tag.line);
      return { piece: plainTag(tag), state };
  }
}

function segmentLine(folder: RenderFolder, line: UriLine, state: MediaState): Step<MediaState> {
  if (!state.extinf) throw new PlaylistError("bad_structure", line.line);
  const piece: Piece = { kind: "uri", link: linkTo(line.text, keyForUri(folder, line.text, line.line)) };
  return { piece, state: { ...state, extinf: false, segments: state.segments + 1 } };
}

function mediaStep(folder: RenderFolder, route: KeyRoute, line: PlaylistLine, state: MediaState): Step<MediaState> {
  if (line.kind === "other") return { piece: text(line), state };
  // Only comments and blank lines may follow EXT-X-ENDLIST.
  if (state.ended) throw new PlaylistError("bad_structure", line.line);
  return line.kind === "uri" ? segmentLine(folder, line, state) : mediaTag(folder, line, state, route);
}

function walkMedia(lines: readonly string[], folder: RenderFolder, route: KeyRoute): Walked {
  const { pieces, state } = walkLines(lines, MEDIA_START, (line, at) => mediaStep(folder, route, line, at));
  if (!state.keyed) throw new PlaylistError("key_count", null);
  if (!state.ended || state.segments === 0) throw new PlaylistError("bad_structure", null);
  return walked(pieces);
}

// A URL that goes into a URI line or a quoted attribute: printable ASCII with no space or double
// quote, so it can end neither the line nor the quotes, and no leading #, which would make a tag.
const SAFE_URL = /^[!#-~]+$/;

function checkedUrl(lead: string, url: unknown): string {
  if (typeof url === "string" && SAFE_URL.test(url) && !url.startsWith("#")) return url;
  throw new TypeError(`${lead} a URL of printable ASCII with no spaces or double quotes, not starting with #`);
}

// Each linked piece gets its link's URL: urls[i] belongs to walk.links[i]. Every linked key is in
// the map, since walked() took the links from these same pieces.
function fill(walk: Walked, urls: readonly string[]): string {
  const urlOf = new Map(walk.links.map(({ key }, index): [string, string] => [key, urls[index]]));
  const lines = walk.pieces.map((piece) => {
    if (piece.kind === "text") return piece.text;
    const url = urlOf.get(piece.link.key) as string;
    return piece.kind === "uri" ? url : `#${piece.name}:${withUrl(piece.attributes, url)}`;
  });
  return `${lines.join("\n")}\n`;
}

function textOf(field: string, value: unknown): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be the playlist's text`);
  return value;
}

function masterWalk(master: string, renderPrefix: string): Walked {
  const folder = renderFolder(renderPrefix);
  return walkMaster(playlistLines(textOf("master", master)), folder);
}

function mediaWalk(media: string, renderPrefix: string, keyUrl: string | undefined): Walked {
  const folder = renderFolder(renderPrefix);
  const placeholder = keyPlaceholderUrl(folder.renderId);
  return walkMedia(playlistLines(textOf("media", media)), folder, { placeholder, keyUrl: keyUrl ?? placeholder });
}

/**
 * The playlists a master names (variants, EXT-X-MEDIA and I-frame playlists), once each in order
 * of first appearance. Ingest runs it to check the master and stores the URIs for the play route.
 */
export function listRenditionPlaylists(master: string, renderPrefix: string): readonly RenditionPlaylist[] {
  return masterWalk(master, renderPrefix).links;
}

/** The master with each playlist URI replaced by playlistUrl(uri). The whole master is checked first. */
export function rewriteMasterPlaylist(master: string, renderPrefix: string, playlistUrl: (uri: string) => string): string {
  if (typeof playlistUrl !== "function") throw new TypeError("playlistUrl must be a function that builds a playlist's URL");
  const walk = masterWalk(master, renderPrefix);
  return fill(walk, walk.links.map(({ uri }) => checkedUrl("playlistUrl must return", playlistUrl(uri))));
}

/** The keys of a media playlist's segments and init sections, once each in order. Ingest runs it to check the playlist. */
export function listSegmentKeys(media: string, renderPrefix: string): readonly string[] {
  return Object.freeze(mediaWalk(media, renderPrefix, undefined).links.map(({ key }) => key));
}

/**
 * The media playlist with the key's placeholder replaced by keyUrl, and each segment and init
 * section URI by objectUrl(key), called once per key. The whole playlist is checked before any call.
 */
export async function rewriteMediaPlaylist(
  media: string,
  renderPrefix: string,
  objectUrl: (key: string) => Promise<string>,
  keyUrl: string,
): Promise<string> {
  if (typeof objectUrl !== "function") throw new TypeError("objectUrl must be a function that presigns a key");
  const walk = mediaWalk(media, renderPrefix, checkedUrl("keyUrl must be", keyUrl));
  const urls = await Promise.all(walk.links.map(async ({ key }) => checkedUrl("objectUrl must return", await objectUrl(key))));
  return fill(walk, urls);
}
