/**
 * Captured-output subprocess helper for commands whose stdout is needed by the caller.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Options controlling a captured-output subprocess invocation. */
export interface CommandOutputOptions {
  readonly cwd?: string;
  readonly maxBuffer?: number;
  readonly timeoutMs?: number;
  /** Include stderr after stdout for tools that emit successful output on stderr. */
  readonly includeStderr?: boolean;
}

/**
 * Runs a command without a shell and returns trimmed stdout (plus stderr when requested).
 * Arguments are passed as an array to avoid shell interpolation.
 */
export async function commandOutput(
  command: string,
  args: readonly string[],
  options: CommandOutputOptions | string = {},
): Promise<string> {
  const config = typeof options === 'string' ? { cwd: options } : options;
  const result = await execFileAsync(command, [...args], {
    cwd: config.cwd ?? process.cwd(),
    encoding: 'utf8',
    maxBuffer: config.maxBuffer ?? 16 * 1024 * 1024,
    timeout: config.timeoutMs ?? 30_000,
    env: process.env,
    windowsHide: true,
  });

  return (config.includeStderr ? result.stdout + result.stderr : result.stdout).trimEnd();
}
