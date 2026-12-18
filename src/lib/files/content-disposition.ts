/**
 * The plain copy of a file name, for filename=. A header holds no character past code point 255, and a
 * quoted string reads the double quote and the backslash specially, so each character outside space to
 * tilde, and those two, becomes "_". It goes by code point, so an accented letter or an emoji is one "_".
 */
function plainName(name: string): string {
  return Array.from(name, (character) => {
    const code = character.codePointAt(0)!;
    return code >= 0x20 && code <= 0x7e && character !== '"' && character !== "\\" ? character : "_";
  }).join("");
}

/**
 * The exact name for filename*=UTF-8'', percent-encoded down to RFC 8187's attr-char: the four characters
 * encodeURIComponent leaves as they are and attr-char doesn't allow, ' ( ) and *, are encoded too.
 */
function exactName(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * A Content-Disposition value that opens the file in the page (inline) or saves it (attachment) under its
 * name (RFC 6266): a plain ASCII copy in filename=, and the exact name in filename*, which browsers use when
 * it is there.
 */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  return `${kind}; filename="${plainName(name)}"; filename*=UTF-8''${exactName(name)}`;
}
