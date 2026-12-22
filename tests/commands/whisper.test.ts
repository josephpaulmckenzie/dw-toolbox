import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scanText, whisperCommand, whisperScan } from '../../src/commands/whisper.js';

// Fake secrets, constructed for tests only — not real credentials.
const FAKE_TELEGRAM = '123456789:' + 'A'.repeat(35);
const FAKE_AWS = 'AKIA' + 'B'.repeat(16);
const FAKE_PASSWORD = 'hunter2-hunter2-hunter2';

let root: string;
let output: string[];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'dw-whisper-'));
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

describe('whisper secret scanner', () => {
  it('finds fake secrets by type and line, never returning values', () => {
    const text = [
      `const bot = "${FAKE_TELEGRAM}";`,
      `aws_key = ${FAKE_AWS}`,
      `password = "${FAKE_PASSWORD}"`,
      '-----BEGIN PRIVATE KEY-----',
      'const ok = process.env.TOKEN;',
      'api_key = "example-placeholder"',
    ].join('\n');
    const findings = scanText('/repo/config.ts', text);
    expect(findings).toEqual([
      { file: '/repo/config.ts', line: 1, type: 'Telegram bot token' },
      { file: '/repo/config.ts', line: 2, type: 'AWS access key ID' },
      { file: '/repo/config.ts', line: 3, type: 'Generic secret assignment' },
      { file: '/repo/config.ts', line: 4, type: 'Private key header' },
    ]);
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain(FAKE_TELEGRAM);
    expect(serialized).not.toContain(FAKE_AWS);
    expect(serialized).not.toContain(FAKE_PASSWORD);
  });

  it('scans a directory, skips node_modules/.git/dist and gitignored names', async () => {
    await writeFile(path.join(root, 'app.ts'), `token = "${FAKE_TELEGRAM}"\n`);
    await mkdir(path.join(root, 'node_modules'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'dep.ts'), `token = "${FAKE_TELEGRAM}"\n`);
    await mkdir(path.join(root, '.git'), { recursive: true });
    await writeFile(path.join(root, '.git', 'config'), `token = "${FAKE_TELEGRAM}"\n`);
    await writeFile(path.join(root, '.gitignore'), 'ignored.ts\n');
    await writeFile(path.join(root, 'ignored.ts'), `token = "${FAKE_TELEGRAM}"\n`);
    await writeFile(path.join(root, 'clean.ts'), 'export const x = 1;\n');

    const findings = await whisperScan(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe(path.join(root, 'app.ts'));
  });

  it('exits nonzero with findings and never prints secret values', async () => {
    await writeFile(
      path.join(root, 'leak.ts'),
      `const a = "${FAKE_TELEGRAM}";\nconst b = "${FAKE_AWS}";\npassword = "${FAKE_PASSWORD}"\n`,
    );
    await expect(whisperCommand(['scan', root])).resolves.toBe(1);
    const text = output.join('');
    expect(text).toContain('leak.ts:1');
    expect(text).toContain('Telegram bot token');
    expect(text).not.toContain(FAKE_TELEGRAM);
    expect(text).not.toContain(FAKE_AWS);
    expect(text).not.toContain(FAKE_PASSWORD);
    expect(text).not.toContain('A'.repeat(10));
  });

  it('exits zero when clean and rejects unknown subcommands', async () => {
    await writeFile(path.join(root, 'clean.ts'), 'export const x = 1;\n');
    await expect(whisperCommand(['scan', root])).resolves.toBe(0);
    expect(output.join('')).toContain('clean');
    await expect(whisperCommand(['shout'])).resolves.toBe(2);
  });
});
