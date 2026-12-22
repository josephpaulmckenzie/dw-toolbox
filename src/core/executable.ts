/**
 * PATH lookup helper that deliberately ignores empty PATH entries and never invokes a shell.
 */
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

/**
 * Resolve an executable from PATH without invoking a shell.
 * Empty PATH entries are ignored so the current directory is never searched implicitly.
 */
export async function findExecutable(
  command: string,
  searchPath = process.env.PATH ?? '',
): Promise<string | undefined> {
  if (!command || command.includes(path.sep) || (path.delimiter === ';' && command.includes('/'))) {
    return undefined;
  }

  for (const directory of searchPath.split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, command);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue searching PATH.
    }
  }

  return undefined;
}
