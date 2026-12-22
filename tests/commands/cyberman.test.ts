import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandCenterUrl, cybermanCommand } from '../../src/commands/cyberman.js';
import { renderBanner } from '../../src/commands/banners.js';
import { commandAliases, resolveCommandAlias } from '../../src/commands/roster-aliases.js';
import type { TardisCheckResult } from '../../src/commands/tardis.js';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-cyberman-home-'));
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
    name: 'CybermanMac agent (this Mac)',
    target: '127.0.0.1:8765',
    ok: false,
    detail: 'not answering',
    hint: 'agent may not be running on this Mac',
  },
  {
    name: 'Moto G — CybermanWatch phone API',
    target: '192.168.1.80:8770',
    ok: false,
    detail: 'not answering',
    hint: 'bridge off, phone asleep, or LAN address changed (DW_TARDIS_PHONE_HOST)',
  },
  {
    name: 'iPhone 7 — CybermanServer',
    target: '192.168.1.82:8000',
    ok: true,
    detail: 'answering',
  },
];

describe('cyberman status (no art on run)', () => {
  it('renders the status board from mocked checks, quiet and non-TTY', async () => {
    let out = '';
    const code = await cybermanCommand([], {
      home,
      isTTY: false,
      checks: async () => fakeResults,
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(out).toContain('DELETE. DELETE.');
    expect(out).toContain('Cyberman systems status:');
    expect(out).toContain('● Command Center (this Mac)');
    expect(out).toContain('✗ CybermanMac agent (this Mac)');
    expect(out).toContain('hint: agent may not be running on this Mac');
    expect(out).toContain('2/4 systems answering. You will be upgraded.');
    // No art on run: no head, no ANSI, no cursor games.
    expect(out).not.toContain('╭───────╮');
    expect(out).not.toContain('\x1b[');
  });

  it('accepts the explicit status subcommand and --quiet on a TTY', async () => {
    let out = '';
    const code = await cybermanCommand(['status', '--quiet'], {
      home,
      isTTY: true,
      checks: async () => fakeResults,
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(out).toContain('You will be upgraded.');
    expect(out).not.toContain('\x1b[?25l');
  });

  it('shows no head and no animation on a TTY run', async () => {
    let out = '';
    const code = await cybermanCommand([], {
      home,
      isTTY: true,
      checks: async () => fakeResults,
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(out).not.toContain('╭───────╮');
    expect(out).not.toContain('\x1b[?25l');
    expect(out).toContain('DELETE. DELETE.');
  });

  it('rejects unknown arguments with usage', async () => {
    const code = await cybermanCommand(['assimilate'], {
      home,
      isTTY: false,
      checks: async () => fakeResults,
      write: () => undefined,
    });
    expect(code).toBe(2);
  });
});

describe('cyberman open', () => {
  it('opens the Command Center URL through the injected opener', async () => {
    let out = '';
    const opened: string[] = [];
    const code = await cybermanCommand(['open'], {
      home,
      env: {},
      openUrl: async (url) => {
        opened.push(url);
        return true;
      },
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(opened).toEqual(['http://127.0.0.1:8771']);
    expect(out).toContain('Opening Command Center: http://127.0.0.1:8771');
  });

  it('prints the URL when no opener is available and honors host env vars', async () => {
    let out = '';
    const code = await cybermanCommand(['open'], {
      home,
      env: { DW_CYBERMAN_CC_HOST: '192.168.1.50' },
      openUrl: async () => false,
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(out).toContain('Command Center dashboard: http://192.168.1.50:8771');
    expect(commandCenterUrl({ DW_TARDIS_CC_HOST: '10.0.0.9' })).toBe('http://10.0.0.9:8771');
  });
});

describe('cyberman upgrade', () => {
  it('does nothing and explains when cc-update is missing', async () => {
    let out = '';
    let ran = false;
    const code = await cybermanCommand(['upgrade'], {
      home,
      runUpgrade: async () => {
        ran = true;
        return 0;
      },
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(1);
    expect(ran).toBe(false);
    expect(out).toContain('cc-update not found');
    expect(out).toContain('nothing upgraded');
  });

  it('runs ~/bin/cc-update when present and propagates its exit code', async () => {
    await mkdir(path.join(home, 'bin'), { recursive: true });
    const ccUpdate = path.join(home, 'bin', 'cc-update');
    await writeFile(ccUpdate, '#!/bin/sh\nexit 0\n');
    await chmod(ccUpdate, 0o755);
    let out = '';
    const seen: string[] = [];
    const code = await cybermanCommand(['upgrade'], {
      home,
      runUpgrade: async (ccUpdatePath) => {
        seen.push(ccUpdatePath);
        return 7;
      },
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(7);
    expect(seen).toEqual([ccUpdate]);
    expect(out).toContain('Upgrading Command Center');
  });
});

describe('cyberman help and roster aliases', () => {
  it('prints help with the mutating upgrade called out', async () => {
    let out = '';
    const code = await cybermanCommand(['--help'], {
      home,
      write: (text) => {
        out += text;
      },
    });
    expect(code).toBe(0);
    expect(out).toContain(renderBanner('cyberman', false));
    expect(out).toContain('Usage: dw cyberman [status] [--no-animation] [--quiet]');
    expect(out).toContain('MUTATING');
    expect(out).toContain('dw cybermen');
    expect(out).toContain('192.168.1.80');
  });

  it('routes all five roster aliases to canonical commands', async () => {
    expect(commandAliases).toEqual({
      daleks: 'dalek',
      angels: 'angel',
      whisperman: 'whisper',
      whispermen: 'whisper',
      cybermen: 'cyberman',
    });
    for (const [alias, canonical] of Object.entries(commandAliases)) {
      expect(resolveCommandAlias(alias)).toBe(canonical);
    }
    expect(resolveCommandAlias('dalek')).toBe('dalek');
    // The dispatcher actually uses the alias resolver for commands and
    // help topics, and every canonical target is a registered route.
    const cli = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');
    expect(cli).toContain('resolveCommandAlias(rawCommand)');
    expect(cli).toContain('resolveCommandAlias(args[0])');
    for (const canonical of new Set(Object.values(commandAliases))) {
      expect(cli).toContain(`${canonical}: () =>`);
    }
  });
});
