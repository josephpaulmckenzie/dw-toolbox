import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractCommandCenterVersion,
  renderStatusBoard,
  renderTardisFrame,
  synthesizeWheezeWav,
  tardisCommand,
  tardisFrames,
  type TardisCheckResult,
} from '../../src/commands/tardis.js';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-tardis-home-'));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

const fakeResults: TardisCheckResult[] = [
  {
    name: 'Command Center (this Mac)',
    target: '127.0.0.1:8771',
    ok: true,
    detail: 'answering on http://127.0.0.1:8771 (v1.10.7)',
  },
  {
    name: 'Moto G — CybermanWatch phone API',
    target: '192.168.1.80:8770',
    ok: false,
    detail: 'not answering',
    hint: 'bridge off, phone asleep, or LAN address changed (DW_TARDIS_PHONE_HOST)',
  },
  {
    name: 'AiDot lights',
    target: 'via Command Center',
    ok: null,
    detail: 'check state in the Command Center dashboard',
  },
];

describe('tardis materialization', () => {
  it('generates fading frames with a flashing lamp, ending solid', () => {
    const frames = tardisFrames(true);
    expect(frames.length).toBeGreaterThanOrEqual(6);
    for (const frame of frames) {
      expect(frame).toContain('POLICE  BOX');
      expect(frame.split('\n')).toHaveLength(frames[0]!.split('\n').length);
    }
    // Lamp alternates on/off across frames.
    expect(frames[0]).toContain('( * )');
    expect(frames[1]).toContain('(   )');
    // Early frames are dim, the last is bright bold blue.
    expect(frames[0]).toContain('\x1b[2m');
    expect(frames[frames.length - 1]).toContain('\x1b[1;34m');
    // Plain rendering carries no ANSI escapes.
    expect(renderTardisFrame(1, true, false)).not.toContain('\x1b[');
    expect(tardisFrames(false).join('')).not.toContain('\x1b[');
  });

  it('synthesizes a valid PCM WAV wheeze with sane levels', () => {
    const wav = synthesizeWheezeWav(1, 22050);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(22050);
    expect(wav.readUInt16LE(34)).toBe(16); // bits per sample
    expect(wav.length).toBe(44 + 22050 * 2);
    // Not silence, not clipping.
    let peak = 0;
    for (let offset = 44; offset < wav.length; offset += 2) {
      peak = Math.max(peak, Math.abs(wav.readInt16LE(offset)));
    }
    expect(peak).toBeGreaterThan(1000);
    expect(peak).toBeLessThan(32767);
    // Deterministic: same input, same bytes.
    expect(synthesizeWheezeWav(1, 22050).equals(wav)).toBe(true);
  });

  it('renders the status board from check results', () => {
    const board = renderStatusBoard(fakeResults);
    expect(board).toContain('The TARDIS has materialized');
    expect(board).toContain('● Command Center (this Mac)');
    expect(board).toContain('✗ Moto G — CybermanWatch phone API');
    expect(board).toContain('not answering');
    expect(board).toContain('DW_TARDIS_PHONE_HOST');
    expect(board).toContain('○ AiDot lights');
    expect(board).toContain('1/2 systems answering');
  });

  it('non-TTY run prints static box + board, no sound, exit 0', async () => {
    const writes: string[] = [];
    const playSound = vi.fn(async () => undefined);
    const code = await tardisCommand([], {
      home,
      isTTY: false,
      checks: async () => fakeResults,
      playSound,
      write: (text) => writes.push(text),
    });
    expect(code).toBe(0);
    expect(playSound).not.toHaveBeenCalled();
    const text = writes.join('');
    expect(text).toContain('POLICE  BOX');
    expect(text).not.toContain('\x1b[');
    expect(text).toContain('systems answering');
  });

  it('TTY run animates, plays sound, hides and restores the cursor', async () => {
    const writes: string[] = [];
    const playSound = vi.fn(async () => undefined);
    const code = await tardisCommand([], {
      home,
      isTTY: true,
      frameDelayMs: 0,
      checks: async () => fakeResults,
      playSound,
      write: (text) => writes.push(text),
    });
    expect(code).toBe(0);
    expect(playSound).toHaveBeenCalledTimes(1);
    const text = writes.join('');
    expect(text).toContain('\x1b[?25l'); // hide cursor
    expect(text).toContain('\x1b[?25h'); // restore cursor
    expect(text).toContain('The TARDIS has materialized');
  });

  it('--quiet on a TTY skips animation and sound', async () => {
    const writes: string[] = [];
    const playSound = vi.fn(async () => undefined);
    const code = await tardisCommand(['--quiet'], {
      home,
      isTTY: true,
      frameDelayMs: 0,
      checks: async () => fakeResults,
      playSound,
      write: (text) => writes.push(text),
    });
    expect(code).toBe(0);
    expect(playSound).not.toHaveBeenCalled();
    expect(writes.join('')).not.toContain('\x1b[?25l');
  });

  it('rejects unknown arguments and serves help', async () => {
    const writes: string[] = [];
    const write = (text: string): void => void writes.push(text);
    await expect(tardisCommand(['--warp'], { home, write })).resolves.toBe(2);
    await expect(tardisCommand(['--help'], { home, write })).resolves.toBe(0);
    await expect(tardisCommand(['back', '--help'], { home, write })).resolves.toBe(0);
    const text = writes.join('');
    expect(text).toContain('Usage: dw tardis');
    expect(text).toContain('dw tardis back');
    expect(text).toContain('DW_TARDIS_PHONE_HOST');
  });
});

describe('Command Center version extraction', () => {
  it('prefers the labeled version over earlier version-like numbers', () => {
    // Regression: dw tardis reported v1.8.9 while Command Center v1.10.7
    // was running, because an earlier asset/update string matched first.
    const body =
      '<script>const lib = "1.8.9";</script>' +
      '<button title="About: Command Center v1.10.7 — localhost only"></button>' +
      "<script>alert('Cyberman Command Center v1.10.7')</script>";
    expect(extractCommandCenterVersion(body)).toBe('1.10.7');
  });

  it('falls back to a generic version and returns undefined when absent', () => {
    expect(extractCommandCenterVersion('serving v2.3.4 now')).toBe('2.3.4');
    expect(extractCommandCenterVersion('no version here')).toBeUndefined();
  });
});

describe('tardis back (Angel time travel)', () => {
  async function seedSnapshot(name: string, createdAt: string): Promise<void> {
    const dir = path.join(home, 'Documents', 'Archive', 'angel-snapshots');
    await mkdir(dir, { recursive: true });
    const source = path.join(home, 'Documents', 'Code');
    await writeFile(
      path.join(dir, `${name}.manifest.json`),
      JSON.stringify({
        name,
        createdAt,
        source,
        archive: path.join(dir, `${name}.tar.gz`),
        fileCount: 42,
        sourceBytes: 1000,
        archiveBytes: 500,
        sha256: '0'.repeat(64),
      }),
    );
  }

  it('lists snapshots and prints dry-run restore for the latest', async () => {
    await seedSnapshot('angel-20261220-100000', '2026-12-20T10:00:00.000Z');
    await seedSnapshot('angel-20261221-183701', '2026-12-21T18:37:01.000Z');
    const writes: string[] = [];
    const code = await tardisCommand(['back'], {
      home,
      write: (text) => writes.push(text),
    });
    expect(code).toBe(0);
    const text = writes.join('');
    expect(text).toContain('dry-run only');
    expect(text).toContain('angel-20261221-183701');
    expect(text).toContain('angel-20261220-100000');
    expect(text).toContain('tar -xzf');
    expect(text).toContain('--strip-components=1');
    // Nothing extracted.
    await expect(
      access(path.join(home, 'Documents', 'Code-restored-angel-20261221-183701')),
    ).rejects.toThrow();
  });

  it('travels to a named snapshot and rejects unknown names', async () => {
    await seedSnapshot('angel-20261220-100000', '2026-12-20T10:00:00.000Z');
    const writes: string[] = [];
    const write = (text: string): void => void writes.push(text);
    await expect(tardisCommand(['back', 'angel-20261220-100000'], { home, write })).resolves.toBe(
      0,
    );
    await expect(tardisCommand(['back', 'angel-nope'], { home, write })).resolves.toBe(1);
    expect(writes.join('')).toContain('No snapshot named angel-nope');
  });

  it('with no snapshots, suggests capturing one', async () => {
    const writes: string[] = [];
    const code = await tardisCommand(['back'], {
      home,
      write: (text) => writes.push(text),
    });
    expect(code).toBe(1);
    expect(writes.join('')).toContain('dw angel snapshot');
  });
});
