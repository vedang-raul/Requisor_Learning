import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript";
import { runtimeReferences } from "./module-references";

// Which repo files and packages a module loads when it runs, found by following the repo files
// it loads, through module-references.ts's scan. repository-boundary.test.ts walks the same way
// with its own copy, which came first.

/** The repo root, and the src/ folder that "@/" imports name. */
export const ROOT = join(__dirname, "..", "..", "..", "..");
export const SRC = join(ROOT, "src");

/** Every repo file a module loads, the module first, and every package or built-in it names. */
export type ModuleLoads = { readonly files: readonly string[]; readonly packages: readonly string[] };

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

/** The repo file an import names, or null for a package. */
function localFile(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
    : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (base === null) return null;
  const found = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find((path) => existsSync(path) && statSync(path).isFile());
  if (found === undefined) throw new Error(`${relative(ROOT, from)} imports ${specifier}, which names no file`);
  return found;
}

/** What the module at the given absolute path loads when it runs, directly or through its imports. */
export function loadsFrom(entry: string): ModuleLoads {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of runtimeReferences(parse(file))) {
      const local = localFile(file, specifier);
      if (local === null) packages.add(specifier);
      else queue.push(local);
    }
  }
  return { files: [...files], packages: [...packages] };
}
