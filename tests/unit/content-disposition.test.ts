import { contentDisposition } from "@/lib/files/content-disposition";

/**
 * The Content-Disposition value for a file a route sends back: a plain ASCII copy of the name in
 * filename=, for browsers that read only that, and the exact name in filename*=UTF-8'' (RFC 6266 with
 * RFC 8187), which browsers use when it is there.
 */
const E_ACUTE = String.fromCodePoint(0xe9);
const EMOJI = String.fromCodePoint(0x1f600);
const TAB = String.fromCharCode(9);
const DELETE = String.fromCharCode(0x7f);
const BACKSLASH = String.fromCharCode(92);
const LINE_BREAK = String.fromCharCode(13, 10);

describe("contentDisposition", () => {
  it("copies an ASCII name as is and percent-encodes it in filename*", () => {
    expect(contentDisposition("attachment", "My Essay.pdf")).toBe(`attachment; filename="My Essay.pdf"; filename*=UTF-8''My%20Essay.pdf`);
    expect(contentDisposition("inline", "My Essay.pdf")).toBe(`inline; filename="My Essay.pdf"; filename*=UTF-8''My%20Essay.pdf`);
    expect(contentDisposition("attachment", "~draft v2.txt")).toBe(`attachment; filename="~draft v2.txt"; filename*=UTF-8''~draft%20v2.txt`);
  });

  it.each([
    ["an accented letter", E_ACUTE, "%C3%A9"],
    ["an emoji", EMOJI, "%F0%9F%98%80"],
    ["a tab", TAB, "%09"],
    ["a delete character", DELETE, "%7F"],
  ])("turns %s, which is outside printable ASCII, into one underscore in the plain copy", (_what, character, encoded) => {
    expect(contentDisposition("attachment", `a${character}b.txt`)).toBe(`attachment; filename="a_b.txt"; filename*=UTF-8''a${encoded}b.txt`);
  });

  it("turns the double quote and the backslash into underscores in the plain copy", () => {
    expect(contentDisposition("inline", `a"b${BACKSLASH}c.txt`)).toBe(`inline; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`);
  });

  it("percent-encodes apostrophes, brackets and asterisks in the exact copy", () => {
    expect(contentDisposition("attachment", "it's (draft)*.pdf")).toBe(`attachment; filename="it's (draft)*.pdf"; filename*=UTF-8''it%27s%20%28draft%29%2A.pdf`);
  });

  it("gives a value a header accepts as is, for every name these tests use", () => {
    const names = [
      "My Essay.pdf",
      "~draft v2.txt",
      `R${E_ACUTE}sum${E_ACUTE} (1).pdf`,
      `a"b${BACKSLASH}c${LINE_BREAK}d.pdf`,
      "it's (draft)*.pdf",
      ...[E_ACUTE, EMOJI, TAB, DELETE].map((character) => `a${character}b.txt`),
    ];
    for (const name of names) {
      for (const kind of ["inline", "attachment"] as const) {
        const value = contentDisposition(kind, name);
        const headers = new Headers();
        expect(() => headers.set("Content-Disposition", value)).not.toThrow();
        expect(headers.get("Content-Disposition")).toBe(value);
      }
    }
  });
});
