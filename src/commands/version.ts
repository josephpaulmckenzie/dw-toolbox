/**
 * Version reporting. package.json is the single source of truth; it is
 * read at runtime relative to this module so source checkouts and
 * packaged installs (dist/commands/version.js -> ../../package.json)
 * both resolve the same file. `dw --version` / `dw version` are meta
 * routes like `dw help` and do not count as leaf commands.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Read the version from the package.json beside the install root. */
export async function toolkitVersion(): Promise<string> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      version?: string;
    };
    if (pkg.version) return pkg.version;
  } catch {
    // Fall through to the packaged-safe fallback below.
  }
  return 'unknown';
}

/** Print `dw-toolbox <version> (Doctor Who edition)`. */
export async function versionCommand(): Promise<number> {
  process.stdout.write(`dw-toolbox ${await toolkitVersion()} (Doctor Who edition)\n`);
  return 0;
}
