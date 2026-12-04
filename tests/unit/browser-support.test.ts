// The browsers the app supports (plan task 4.2.8b, from the product owner's Y17): Next.js's own
// minimums, with Safari and iOS Safari lowered to 15. That brings in Macs on macOS 11 to 13 that
// missed updates, and iPhones from iOS 15, which before iOS 17.1 can't run hls.js but must still
// parse the app's code to show the player's message. package.json's browserslist replaces Next's
// built-in list: SWC compiles the JavaScript for it, and autoprefixer (postcss.config.mjs) keeps or
// drops CSS prefixes by it. What the build does with the CSS after PostCSS shows only in a
// production build.
import { join, resolve } from "node:path";
import autoprefixer from "autoprefixer";
import browserslist from "browserslist";
import NEXT_MINIMUMS from "next/dist/shared/lib/modern-browserslist-target";
import postcss, { type ChildNode, type Declaration, type Rule } from "postcss";

const ROOT = resolve(__dirname, "..", "..");
// A stylesheet inside the project: autoprefixer looks for the browserslist from the file it
// processes, as the build does from globals.css.
const STYLESHEET = join(ROOT, "src", "app", "globals.css");

// Safari 15.0 to 16.3, below Next's minimum on purpose (Y17).
const BELOW_NEXT_ON_PURPOSE: readonly string[] = browserslist("safari >= 15 and safari < 16.4");

// Browsers the app has never supported, which browserslist's defaults would bring in: compiling
// for them would lower syntax in every chunk for nobody.
const NEVER_SUPPORTED: readonly string[] = ["op_mini", "kaios", "ie"];

// The only families the app supports. Any other family, or an iPhone before iOS 15, would also
// lower syntax in every chunk.
const SUPPORTED_FAMILIES: readonly string[] = ["chrome", "edge", "firefox", "ios_saf", "safari"];

/**
 * The browserslist Next.js reads (next/dist/build/get-supported-browsers.js: loadConfig from the
 * project's folder, for production), resolved. Without one, browserslist falls back to its
 * defaults, as autoprefixer then does, while Next falls back to its own list.
 */
const supported = (): readonly string[] =>
  browserslist(browserslist.loadConfig({ path: ROOT, env: "production" }) ?? browserslist.defaults);

const familyOf = (browser: string): string => browser.split(" ")[0];

/** The browsers of one family older than a minimum such as "chrome 111". */
const olderThan = (minimum: string): readonly string[] => browserslist(minimum.replace(" ", " < "));

const isRule = (node: ChildNode): node is Rule => node.type === "rule";
const isVisibility = (node: ChildNode): node is Declaration => node.type === "decl" && node.prop === "visibility";

describe("package.json's browserslist", () => {
  it("the supported browsers include Safari 15 on Macs and iPhones", () => {
    const list = supported();
    expect(list).toEqual(expect.arrayContaining(["safari 15", "ios_saf 15.0-15.1", ...browserslist(NEXT_MINIMUMS)]));
    // Next's minimums hold everywhere else, so a Next upgrade that raises one shows here.
    const belowNext = NEXT_MINIMUMS.flatMap(olderThan)
      .filter((browser) => list.includes(browser) && !BELOW_NEXT_ON_PURPOSE.includes(browser));
    expect(belowNext).toEqual([]);
  });

  it("the supported browsers leave out the ones the app has never supported", () => {
    const list = supported();
    expect(list.map(familyOf).filter((family) => NEVER_SUPPORTED.includes(family))).toEqual([]);
    expect([...new Set(list.map(familyOf))].sort()).toEqual(SUPPORTED_FAMILIES);
    // Older Safari on Macs is the first test's; this is iPhones before iOS 15.
    expect(olderThan("ios_saf 15").filter((browser) => list.includes(browser))).toEqual([]);
  });

  it("autoprefixer keeps the prefixed full-screen rule for the supported browsers", async () => {
    // The prefixed rule first, as Tailwind orders the video's two classes, with nothing between
    // them (in the app's CSS the admin and tutor pages' scrollbar class sorts between them today).
    // That is where autoprefixer drops a prefixed rule when no listed browser needs the prefix.
    const css = ".video:-webkit-full-screen { visibility: visible }\n.video:fullscreen { visibility: visible }\n";
    const { root } = await postcss([autoprefixer()]).process(css, { from: STYLESHEET });
    const rules = root.nodes.filter(isRule).map((rule) => ({ selector: rule.selector, visibility: rule.nodes.find(isVisibility)?.value }));
    expect(rules).toContainEqual({ selector: ".video:-webkit-full-screen", visibility: "visible" });
    expect(rules).toContainEqual({ selector: ".video:fullscreen", visibility: "visible" });
    // A browser drops a whole rule whose selector list holds a pseudo-class it doesn't know. This
    // checks autoprefixer's own output; whether the build's minifier keeps the rules apart shows
    // only in the built CSS.
    const mixed = rules.filter(({ selector }) => selector.includes(":fullscreen") && selector.includes(":-webkit-full-screen"));
    expect(mixed).toEqual([]);
  });
});
