import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendZprofileExports,
  checkNodeVersion,
  companionCommand,
  existingExports,
  isValidHostValue,
  type CompanionOptions,
} from '../../src/commands/companion.js';

let home: string;
let writes: string[];

function options(extra: CompanionOptions = {}): CompanionOptions {
  return {
    home,
    env: { HOME: home },
    write: (text) => writes.push(text),
    nodeVersion: 'v24.1.0',
    gitCheck: async () => 'git version 2.50.0',
    selfTestCheck: async () => true,
    ...extra,
  };
}

const output = (): string => writes.join('');

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-companion-home-'));
  writes = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('dw companion checks (injected)', () => {
  it('requires Node >= 24', () => {
    expect(checkNodeVersion('v24.0.0')).toEqual({ ok: true, major: 24 });
    expect(checkNodeVersion('v25.2.1').ok).toBe(true);
    expect(checkNodeVersion('v23.9.0')).toEqual({ ok: false, major: 23 });
    expect(checkNodeVersion('v20.11.0').ok).toBe(false);
    expect(checkNodeVersion('not-a-version')).toEqual({ ok: false, major: null });
  });

  it('accepts IPv4/hostname host values and rejects shell metacharacters', () => {
    expect(isValidHostValue('192.168.254.80')).toBe(true);
    expect(isValidHostValue('moto-g.local')).toBe(true);
    expect(isValidHostValue('192.168.254.999')).toBe(false);
    expect(isValidHostValue('x; rm -rf ~')).toBe(false);
    expect(isValidHostValue('$(whoami)')).toBe(false);
    expect(isValidHostValue('a b')).toBe(false);
    expect(isValidHostValue('')).toBe(false);
  });

  it('reports failed node/git/self-test checks but still exits 0', async () => {
    const code = await companionCommand(
      [],
      options({
        isTTY: false,
        nodeVersion: 'v20.11.0',
        gitCheck: async () => null,
        selfTestCheck: async () => false,
      }),
    );
    expect(code).toBe(0);
    expect(output()).toContain('✗ Node v20.11.0');
    expect(output()).toContain('Node >= 24');
    expect(output()).toContain('✗ git not found');
    expect(output()).toContain('✗ dw test self route did not answer');
  });
});

describe('dw companion plan-only modes', () => {
  it('non-TTY prints the plan, explains the exports, and writes nothing', async () => {
    const code = await companionCommand([], options({ isTTY: false }));
    expect(code).toBe(0);
    const text = output();
    expect(text).toContain('Not a terminal: plan only');
    expect(text).toContain('● Node v24.1.0');
    expect(text).toContain('● git present (git version 2.50.0)');
    expect(text).toContain('● dw test self route answers');
    for (const envVar of [
      'DW_TARDIS_PHONE_HOST',
      'DW_TARDIS_SERVER_HOST',
      'DW_TARDIS_MAC_AGENT_HOST',
    ]) {
      expect(text).toContain(envVar);
    }
    expect(text).toContain('would offer to append');
    expect(text).toContain('would offer each disabled job');
    expect(text).toContain('would offer each device');
    // Fake HOME untouched: no .zprofile, no config dirs, nothing.
    expect(await readdir(home)).toEqual([]);
  });

  it('--dry-run is plan-only even on a TTY and never prompts', async () => {
    let prompted = false;
    const code = await companionCommand(
      ['--dry-run'],
      options({
        isTTY: true,
        ask: async () => {
          prompted = true;
          return true;
        },
        askValue: async () => {
          prompted = true;
          return '';
        },
      }),
    );
    expect(code).toBe(0);
    expect(prompted).toBe(false);
    expect(output()).toContain('Dry run: plan only');
    expect(await readdir(home)).toEqual([]);
  });

  it('help shows the TARDIS door and usage; runs do not', async () => {
    expect(await companionCommand(['--help'], options())).toBe(0);
    expect(output()).toContain('POLICE');
    expect(output()).toContain('Usage: dw companion [--dry-run]');
    writes = [];
    expect(await companionCommand([], options({ isTTY: false }))).toBe(0);
    expect(output()).not.toContain('POLICE');
  });

  it('unknown arguments exit 2', async () => {
    expect(await companionCommand(['--yes'], options({ isTTY: false }))).toBe(2);
    expect(output()).toContain('Unknown companion argument');
  });
});

describe('dw companion ~/.zprofile exports', () => {
  it('existingExports sees live export lines, not comments', () => {
    const found = existingExports(
      [
        '# export DW_TARDIS_PHONE_HOST=10.0.0.1',
        'export DW_TARDIS_SERVER_HOST=192.168.254.86',
        '  export DW_TARDIS_MAC_AGENT_HOST="192.168.254.79"',
        'DW_TARDIS_PHONE_HOST=10.0.0.2',
      ].join('\n'),
    );
    expect(found.get('DW_TARDIS_SERVER_HOST')).toBe('192.168.254.86');
    expect(found.has('DW_TARDIS_MAC_AGENT_HOST')).toBe(true);
    expect(found.has('DW_TARDIS_PHONE_HOST')).toBe(false);
  });

  it('append creates .zprofile, then never duplicates or overwrites', async () => {
    const first = await appendZprofileExports(home, [
      { envVar: 'DW_TARDIS_PHONE_HOST', value: '192.168.254.80' },
      { envVar: 'DW_TARDIS_SERVER_HOST', value: '192.168.254.86' },
    ]);
    expect(first.appended).toHaveLength(2);
    const afterFirst = await readFile(path.join(home, '.zprofile'), 'utf8');
    expect(afterFirst).toContain('export DW_TARDIS_PHONE_HOST=192.168.254.80');
    expect(afterFirst).toContain('export DW_TARDIS_SERVER_HOST=192.168.254.86');

    // Second run with different values: existing lines win, untouched.
    const second = await appendZprofileExports(home, [
      { envVar: 'DW_TARDIS_PHONE_HOST', value: '10.0.0.99' },
      { envVar: 'DW_TARDIS_MAC_AGENT_HOST', value: '192.168.254.79' },
    ]);
    expect(second.appended).toEqual([
      { envVar: 'DW_TARDIS_MAC_AGENT_HOST', value: '192.168.254.79' },
    ]);
    expect(second.skipped).toEqual([{ envVar: 'DW_TARDIS_PHONE_HOST', value: '10.0.0.99' }]);
    const afterSecond = await readFile(path.join(home, '.zprofile'), 'utf8');
    expect(afterSecond).toContain('export DW_TARDIS_PHONE_HOST=192.168.254.80');
    expect(afterSecond).not.toContain('10.0.0.99');
    expect(afterSecond.match(/export DW_TARDIS_PHONE_HOST=/g)).toHaveLength(1);
    expect(afterSecond).toContain('export DW_TARDIS_MAC_AGENT_HOST=192.168.254.79');
  });

  it('appends after existing content without a trailing newline', async () => {
    await writeFile(path.join(home, '.zprofile'), 'export EDITOR=vim');
    await appendZprofileExports(home, [{ envVar: 'DW_TARDIS_PHONE_HOST', value: '10.0.0.5' }]);
    const text = await readFile(path.join(home, '.zprofile'), 'utf8');
    expect(text).toContain('export EDITOR=vim\n');
    expect(text).toContain('export DW_TARDIS_PHONE_HOST=10.0.0.5\n');
  });
});

describe('dw companion interactive walkthrough (injected prompts)', () => {
  it('per-item yes: appends chosen exports, delegates master + lan, skips the rest', async () => {
    // One export already present — must be left untouched, not offered.
    await writeFile(path.join(home, '.zprofile'), 'export DW_TARDIS_SERVER_HOST=192.168.254.86\n');
    const enabled: string[] = [];
    const pinned: string[] = [];
    const valueDefaults: string[] = [];
    const code = await companionCommand(
      [],
      options({
        isTTY: true,
        // Accept lan-pin defaults for values.
        askValue: async (_question, defaultValue) => {
          valueDefaults.push(defaultValue);
          return defaultValue;
        },
        ask: async (question) => {
          if (question.includes('DW_TARDIS_PHONE_HOST')) return true;
          if (question.includes('DW_TARDIS_MAC_AGENT_HOST')) return false;
          if (question.includes('master job dalek-scan')) return true;
          if (question.includes('master job')) return false;
          if (question.includes('dw lan expect moto')) return true;
          return false;
        },
        enableMaster: async (job) => {
          enabled.push(job);
          return 0;
        },
        pinLan: async (name, ip) => {
          pinned.push(`${name} ${ip}`);
          return 0;
        },
      }),
    );
    expect(code).toBe(0);
    // Defaults came from the lan pins (Joseph's map).
    expect(valueDefaults).toContain('192.168.254.80'); // moto / PHONE
    expect(valueDefaults).toContain('192.168.254.79'); // mac / MAC_AGENT
    const profile = await readFile(path.join(home, '.zprofile'), 'utf8');
    expect(profile).toContain('export DW_TARDIS_PHONE_HOST=192.168.254.80');
    expect(profile.match(/export DW_TARDIS_SERVER_HOST=/g)).toHaveLength(1);
    expect(profile).not.toContain('DW_TARDIS_MAC_AGENT_HOST=');
    expect(enabled).toEqual(['dalek-scan']);
    expect(pinned).toEqual(['moto 192.168.254.80']);
    expect(output()).toContain('already in ~/.zprofile');
    expect(output()).toContain('scheduled nothing by itself');
  });

  it('all-no walkthrough changes nothing', async () => {
    const code = await companionCommand(
      [],
      options({
        isTTY: true,
        askValue: async (_question, defaultValue) => defaultValue,
        ask: async () => false,
        enableMaster: async () => {
          throw new Error('must not enable');
        },
        pinLan: async () => {
          throw new Error('must not pin');
        },
      }),
    );
    expect(code).toBe(0);
    expect(await readdir(home)).toEqual([]);
  });
});
