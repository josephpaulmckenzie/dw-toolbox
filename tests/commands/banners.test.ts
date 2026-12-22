import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { helpWithPortrait, renderBanner } from '../../src/commands/banners.js';
import { dalekCommand } from '../../src/commands/dalek.js';
import { angelCommand } from '../../src/commands/angel.js';
import { whisperCommand } from '../../src/commands/whisper.js';

let home: string;
let output: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-banner-home-'));
  output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

describe('roster portraits in help only', () => {
  it('renders plain portraits for dalek, angel, whisper, and cyberman', () => {
    for (const kind of ['dalek', 'angel', 'whisper', 'cyberman'] as const) {
      const banner = renderBanner(kind, false);
      const lines = banner.split('\n');
      expect(lines.length).toBeGreaterThanOrEqual(
        kind === 'cyberman' ? 5 : kind === 'whisper' ? 10 : 12,
      );
      expect(lines.length).toBeLessThanOrEqual(kind === 'dalek' ? 24 : 16);
      expect(banner).not.toContain('\x1b[');
      expect(renderBanner(kind, true)).toContain('\x1b[');
    }
    // Joseph-supplied Whisper Man art, blank lines kept as pasted.
    expect(renderBanner('whisper', false)).toBe(
      [
        '    .---.',
        '',
        '    |   |',
        '    |   |',
        '  __|___|__',
        '',
        '   | o o |',
        '   |  ^  |',
        '   \\wwwww/',
        "    '---'",
      ].join('\n'),
    );
    // Mini Cyberman head, exact; eyes flare only when colored.
    expect(renderBanner('cyberman', false)).toBe(
      [
        '     ╭───────╮',
        '   ┌─┤ ◉   ◉ ├─┐',
        '   │ │   ▲   │ │',
        '   └─┤ ┌───┐ ├─┘',
        '     ╰─┴───┴─╯',
      ].join('\n'),
    );
    expect(renderBanner('cyberman', true)).toContain('\x1b[1;97m◉');
    expect(helpWithPortrait('dalek', 'HELP', false)).toContain('EXTERMINATE!');
    expect(helpWithPortrait('dalek', 'HELP', false)).not.toContain('\x1b[');
  });

  it('runs Dalek scan without art and shows the portrait in help', async () => {
    await mkdir(path.join(home, 'Desktop'), { recursive: true });
    await mkdir(path.join(home, 'Downloads'), { recursive: true });
    expect(await dalekCommand(['scan'], { home })).toBe(0);
    expect(output).not.toContain(renderBanner('dalek', false));
    expect(output).not.toContain('EXTERMINATE!');
    expect(output).toContain('DALEK SCAN — read-only, nothing deleted.');

    output = '';
    expect(await dalekCommand(['scan', '--quiet'], { home })).toBe(0);
    expect(output).not.toContain(renderBanner('dalek', false));
    expect(output).toContain('DALEK SCAN — read-only, nothing deleted.');

    output = '';
    expect(await dalekCommand(['--help'], { home })).toBe(0);
    expect(output).toContain(renderBanner('dalek', false));
    expect(output).toContain('Usage: dw dalek scan');
  });

  it('keeps exterminate dry-run paths clear, without art', async () => {
    await mkdir(path.join(home, 'Desktop'), { recursive: true });
    const shot = path.join(home, 'Desktop', 'Screenshot 2026-12-21 at 1.00.00 PM.png');
    await writeFile(shot, 'png');
    expect(await dalekCommand(['exterminate', '--screenshots'], { home })).toBe(0);
    expect(output).not.toContain(renderBanner('dalek', false));
    expect(output).toContain('EXTERMINATE — dry run. Nothing will be moved.');
    expect(output).toContain(shot);
  });

  it('runs Angel list without art and shows the portrait in help', async () => {
    expect(await angelCommand(['list'], { home })).toBe(0);
    expect(output).not.toContain(renderBanner('angel', false));
    expect(output).toContain('No angel snapshots yet.');

    output = '';
    expect(await angelCommand(['list', '--no-animation'], { home })).toBe(0);
    expect(output).not.toContain(renderBanner('angel', false));

    output = '';
    expect(await angelCommand(['--help'], { home })).toBe(0);
    expect(output).toContain(renderBanner('angel', false));
    expect(output).toContain('Usage: dw angel snapshot');
  });

  it('runs Whisper scan without art and shows the portrait in help', async () => {
    const target = path.join(home, 'clean.txt');
    await writeFile(target, 'nothing to see here\n');
    expect(await whisperCommand(['scan', target])).toBe(0);
    expect(output).not.toContain(renderBanner('whisper', false));
    expect(output).not.toContain('\\wwwww/');
    expect(output).toContain('Whisper scan clean');

    output = '';
    expect(await whisperCommand(['scan', target, '--quiet'])).toBe(0);
    expect(output).not.toContain(renderBanner('whisper', false));
    expect(output).toContain('Whisper scan clean');

    output = '';
    expect(await whisperCommand(['--help'])).toBe(0);
    expect(output).toContain(renderBanner('whisper', false));
    expect(output).toContain('Usage: dw whisper scan');
  });
});
