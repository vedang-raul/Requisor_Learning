// The pin that src/lib/player imports nothing from src/components (plan task 4.2.12, after 4.2.10's
// review), with the checks that its reading of a specifier is right. Task 4.2.12a moved it here
// from player-state.test.ts, under the same describe name, so each test keeps its name.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { moduleReferences } from "../media/fixtures/module-references";

describe("src/lib/player", () => {
  const ROOT = resolve(__dirname, "..", "..", "..");
  const SRC = join(ROOT, "src");
  const PLAYER_DIR = join(SRC, "lib", "player");
  const COMPONENTS = join(SRC, "components");
  const STATE_MODULE = join(PLAYER_DIR, "player-state.ts");
  const CODE_FILE = /\.[cm]?[jt]sx?$/;

  function codeFilesIn(dir: string): readonly string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return codeFilesIn(path);
      return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
    });
  }

  /** Whether a specifier in the given file names something under src/components: "@/" is src/, and "./" or "../" start at the file's folder. */
  function intoComponents(fromFile: string, specifier: string): boolean {
    const target = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
      : specifier.startsWith("./") || specifier.startsWith("../") ? resolve(dirname(fromFile), specifier) : null;
    return target !== null && (target === COMPONENTS || target.startsWith(COMPONENTS + sep));
  }

  it.each(["@/components/lesson/uploaded-video/video-overlay", "@/components", "../../components/ui/button", "./../../components/lesson/hls-player"])(
    "the check takes %s, from a player module, for src/components",
    (specifier) => {
      expect(intoComponents(STATE_MODULE, specifier)).toBe(true);
    },
  );

  it.each(["@/lib/player/renewal", "./renewal", "../utils", "@/components-extra/x", "components/lesson/x", "react"])(
    "the check does not take %s for src/components",
    (specifier) => {
      expect(intoComponents(STATE_MODULE, specifier)).toBe(false);
    },
  );

  // A component may use the player's types, never the other way round, so the pure helpers stay
  // free of React and of the components' own imports (4.2.10's review).
  it("imports nothing from src/components", () => {
    const files = codeFilesIn(PLAYER_DIR);
    expect(files).toContain(STATE_MODULE);
    const naming = files.flatMap((file) => {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      return moduleReferences(source).filter((specifier) => intoComponents(file, specifier)).map((specifier) => `${relative(ROOT, file)}: ${specifier}`);
    });
    expect(naming).toEqual([]);
  });
});
