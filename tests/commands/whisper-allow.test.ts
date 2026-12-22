import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readWhisperAllowConfig,
  whisperAllowConfigPath,
  whisperCommand,
  whisperScan,
  whisperScanDetailed,
  type WhisperOptions,
} from '../../src/commands/whisper.js';

// Fake secrets, constructed for tests only — not real credentials.
const FAKE_TELEGRAM = '123456789:' + 'A'.repeat(35);
const FAKE_AWS = 'AKIA' + 'B'.repeat(16);
const FAKE_PASSWORD = 'hunter2-hunter2-hunter2';

let root: string;
let output: string[];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'dw-whisper-allow-'));
  output = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    output.push(String(chunk));
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('whisper allowlist', () => {
  let errors: string[];
  let options: WhisperOptions;
  let configPath: string;

  beforeEach(() => {
    errors = [];
    configPath = path.join(root, 'config', 'whisper-allow.json');
    options = {
      configPath,
      cwd: root,
      write: (text) => output.push(text),
      writeError: (text) => errors.push(text),
    };
  });

  async function leakFile(name = 'fixture.ts'): Promise<string> {
    const file = path.join(root, name);
    await writeFile(file, `const bot = "${FAKE_TELEGRAM}";\nexport const x = 1;\n`);
    return file;
  }

  it('allow/list/disallow round-trip suppresses the finding, config 0600, hash only', async () => {
    const file = await leakFile();
    // Nothing seeded: a missing config is an empty allowlist.
    await expect(readWhisperAllowConfig(options)).resolves.toEqual({
      config: { version: 1, entries: [] },
      exists: false,
    });
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
    output = [];

    await expect(
      whisperCommand(['allow', 'fixture.ts:1', '--reason', 'fake test fixture'], options),
    ).resolves.toBe(0);
    expect(output.join('')).toContain(`Allowed: ${file}:1`);
    expect(output.join('')).toContain('line-content hash recorded');

    const info = await stat(configPath);
    expect(info.mode & 0o777).toBe(0o600);
    const configText = await readFile(configPath, 'utf8');
    expect(configText).not.toContain(FAKE_TELEGRAM);
    const config = JSON.parse(configText) as {
      entries: { path: string; line: number; lineHash: string; reason: string }[];
    };
    expect(config.entries).toHaveLength(1);
    expect(config.entries[0]?.path).toBe(file);
    expect(config.entries[0]?.line).toBe(1);
    expect(config.entries[0]?.lineHash).toMatch(/^[0-9a-f]{64}$/);
    expect(config.entries[0]?.reason).toBe('fake test fixture');

    output = [];
    await expect(whisperCommand(['allowed'], options)).resolves.toBe(0);
    expect(output.join('')).toContain(`${file}:1  [active]  fake test fixture`);

    output = [];
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(0);
    expect(output.join('')).toContain('Whisper scan clean');
    expect(output.join('')).toContain('1 suppressed by allowlist');
    await expect(whisperScanDetailed(root, options)).resolves.toMatchObject({
      findings: [],
      suppressed: 1,
      stale: 0,
    });

    output = [];
    await expect(whisperCommand(['disallow', 'fixture.ts:1'], options)).resolves.toBe(0);
    expect(output.join('')).toContain('Removed Whisper allowance');
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
    // Disallowing again is a clear error, not a silent no-op.
    await expect(whisperCommand(['disallow', 'fixture.ts:1'], options)).resolves.toBe(1);
    expect(errors.join('')).toContain('No Whisper allowance matches');
  });

  it('hash binding: editing the allowed line re-alerts as stale; re-allow renews', async () => {
    const file = await leakFile();
    await expect(whisperCommand(['allow', 'fixture.ts:1'], options)).resolves.toBe(0);
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(0);

    const changed = '987654321:' + 'C'.repeat(35);
    await writeFile(file, `const bot = "${changed}";\nexport const x = 1;\n`);
    output = [];
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
    const text = output.join('');
    expect(text).toContain('fixture.ts:1');
    expect(text).toContain('stale allowlist entry — line changed since it was allowed');
    expect(text).not.toContain(changed);
    await expect(whisperScanDetailed(root, options)).resolves.toMatchObject({
      suppressed: 0,
      stale: 1,
    });

    output = [];
    await expect(whisperCommand(['allowed'], options)).resolves.toBe(0);
    expect(output.join('')).toContain('[stale — line changed since allowed]');

    output = [];
    await expect(whisperCommand(['allow', 'fixture.ts:1'], options)).resolves.toBe(0);
    expect(output.join('')).toContain('Updated allowance');
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(0);
  });

  it('partial suppression keeps exit 1 and reports the suppressed count', async () => {
    await leakFile('a.ts');
    await leakFile('b.ts');
    await expect(whisperCommand(['allow', 'a.ts:1'], options)).resolves.toBe(0);
    output = [];
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
    const text = output.join('');
    expect(text).toContain('found 1 possible leaked secret(s) (1 suppressed by allowlist)');
    expect(text).toContain('b.ts:1');
    expect(text).not.toContain('a.ts:1');
  });

  it('path-only allow covers the whole file and warns it is broader', async () => {
    const file = path.join(root, 'many.ts');
    await writeFile(file, `const a = "${FAKE_TELEGRAM}";\nconst b = "${FAKE_AWS}";\n`);
    await expect(whisperCommand(['allow', 'many.ts'], options)).resolves.toBe(0);
    const text = output.join('');
    expect(text).toContain(`Allowed whole file: ${file}`);
    expect(text).toContain('WARNING: a path-only allowance suppresses every finding');

    // Even a finding added later is suppressed by a whole-file allowance.
    await writeFile(
      file,
      `const a = "${FAKE_TELEGRAM}";\nconst b = "${FAKE_AWS}";\npassword = "${FAKE_PASSWORD}"\n`,
    );
    await expect(whisperScanDetailed(root, options)).resolves.toMatchObject({
      findings: [],
      suppressed: 3,
    });
    output = [];
    await expect(whisperCommand(['allowed'], options)).resolves.toBe(0);
    expect(output.join('')).toContain('[whole file — broader allowance]');

    // A line spec does not remove a whole-file entry; the path does.
    await expect(whisperCommand(['disallow', 'many.ts:1'], options)).resolves.toBe(1);
    await expect(whisperCommand(['disallow', 'many.ts'], options)).resolves.toBe(0);
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
  });

  it('corrupt config errors loudly, never silently ignored', async () => {
    await leakFile();
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, 'not json {');
    await expect(whisperCommand(['scan', root], options)).resolves.toBe(1);
    expect(errors.join('')).toContain('allowlist config is corrupt');
    expect(output.join('')).not.toContain('clean');
    await expect(whisperScan(root, options)).rejects.toThrow('corrupt');
    await expect(whisperCommand(['allowed'], options)).resolves.toBe(1);
    await expect(whisperCommand(['allow', 'fixture.ts:1'], options)).resolves.toBe(1);

    // Structurally invalid entries are corrupt too.
    await writeFile(
      configPath,
      JSON.stringify({ version: 1, entries: [{ path: 'relative.ts', line: 1, lineHash: 'x' }] }),
    );
    await expect(readWhisperAllowConfig(options)).rejects.toThrow('corrupt');
    await writeFile(configPath, JSON.stringify({ version: 2, entries: [] }));
    await expect(readWhisperAllowConfig(options)).rejects.toThrow('corrupt');
  });

  it('config path: env override wins, default is Application Support', () => {
    expect(whisperAllowConfigPath({ env: { DW_WHISPER_ALLOW_CONFIG: '/tmp/custom.json' } })).toBe(
      '/tmp/custom.json',
    );
    expect(whisperAllowConfigPath({ home: '/Users/joseph', env: {} })).toBe(
      '/Users/joseph/Library/Application Support/dw-toolbox/whisper-allow.json',
    );
  });

  it('allow validates target and arguments', async () => {
    await leakFile();
    await expect(whisperCommand(['allow'], options)).resolves.toBe(2);
    await expect(whisperCommand(['allow', 'fixture.ts:1', '--bogus'], options)).resolves.toBe(2);
    await expect(whisperCommand(['allow', 'missing.ts:1'], options)).resolves.toBe(1);
    expect(errors.join('')).toContain('Path not found');
    await expect(whisperCommand(['allow', 'fixture.ts:99'], options)).resolves.toBe(1);
    expect(errors.join('')).toContain('out of range');
    await mkdir(path.join(root, 'subdir'));
    await expect(whisperCommand(['allow', 'subdir'], options)).resolves.toBe(1);
    expect(errors.join('')).toContain('Not a file');
    await expect(whisperCommand(['disallow'], options)).resolves.toBe(2);
    await expect(whisperCommand(['allowed', 'extra'], options)).resolves.toBe(2);
  });

  it('empty allowlist lists as empty with the allow command', async () => {
    await expect(whisperCommand(['allowed'], options)).resolves.toBe(0);
    expect(output.join('')).toContain('Whisper allowlist is empty');
    expect(output.join('')).toContain('dw whisper allow <file:line>');
  });
});
