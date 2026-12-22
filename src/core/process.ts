/**
 * Streaming subprocess runner. Arguments are passed directly to spawn with shell execution disabled.
 */
import { spawn } from 'node:child_process';

/** Normalized process completion result; signal-only termination is rejected. */
export interface ProcessResult {
  readonly code: number;
}

/** Injectable subprocess contract used by workflows and their tests. */
export type ProcessRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
  input?: string,
) => Promise<ProcessResult>;

/** Spawn with inherited output, optional stdin, and shell execution disabled. */
export const runProcess: ProcessRunner = (command, args, cwd, input) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd,
      stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
      shell: false,
      env: process.env,
    });

    if (input !== undefined) {
      child.stdin?.on('error', reject);
      child.stdin?.end(input);
    }
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code !== null) {
        resolve({ code });
        return;
      }

      reject(
        new Error(
          signal
            ? `Process ${command} terminated by signal ${signal}`
            : `Process ${command} closed without an exit code`,
        ),
      );
    });
  });
