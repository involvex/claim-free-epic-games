import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** True when running inside a `bun compile` executable (virtual FS is read-only). */
const isCompiledExe =
  /[~]BUN[/\\]/i.test(__dirname) || /[/\\]\$bunfs[/\\]/i.test(__dirname);

/** Writable project root: cwd for compiled exe, otherwise repo root next to `src/`. */
export const projectRoot = isCompiledExe
  ? process.cwd()
  : path.resolve(__dirname, "..");

export const dataDir = (s: string) => path.resolve(projectRoot, "data", s);
