import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkLan,
  isValidIpv4,
  lanCommand,
  normalizeMac,
  parseArpLookup,
  parseArpTable,
  readLanConfig,
  resolveLanDevices,
  type LanOptions,
} from '../../src/commands/lan.js';

let home: string;
let configPath: string;
let writes: string[];

function options(extra: LanOptions = {}): LanOptions {
  return {
    home,
    env: { HOME: home },
    configPath,
    write: (text) => writes.push(text),
    tcpProbe: async () => true,
    pingProbe: async () => true,
    arpTable: async () => [],
    arpLookup: async () => 'aa:bb:cc:dd:ee:02',
    ...extra,
  };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-lan-home-'));
  configPath = path.join(home, 'Library', 'Application Support', 'dw-toolbox', 'lan.json');
  writes = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('dw lan defaults and config', () => {
  it("defaults are Joseph's pinned map; env overrides defaults, config overrides env", async () => {
    const defaults = resolveLanDevices({ version: 1, devices: {} }, {});
    expect(defaults.map((d) => [d.name, d.ip, d.source])).toEqual([
      ['mac', '192.168.254.79', 'default'],
      ['moto', '192.168.254.80', 'default'],
      ['bulb', '192.168.254.82', 'default'],
      ['iphone', '192.168.254.86', 'default'],
      ['gateway', '192.168.254.254', 'default'],
    ]);
    expect(defaults.map((d) => d.port)).toEqual([8765, 8770, undefined, 8000, 80]);

    const env = {
      DW_TARDIS_PHONE_HOST: '192.168.254.90',
      DW_TARDIS_SERVER_HOST: '192.168.254.91',
      DW_TARDIS_MAC_AGENT_HOST: '192.168.254.92',
    };
    const fromEnv = resolveLanDevices({ version: 1, devices: {} }, env);
    expect(fromEnv.find((d) => d.name === 'moto')).toMatchObject({
      ip: '192.168.254.90',
      source: 'env',
    });
    expect(fromEnv.find((d) => d.name === 'iphone')?.ip).toBe('192.168.254.91');
    expect(fromEnv.find((d) => d.name === 'mac')?.ip).toBe('192.168.254.92');

    const fromConfig = resolveLanDevices(
      { version: 1, devices: { iphone: { ip: '192.168.254.86', mac: 'aa:bb:cc:dd:ee:ff' } } },
      env,
    );
    expect(fromConfig.find((d) => d.name === 'iphone')).toMatchObject({
      ip: '192.168.254.86',
      source: 'config',
      mac: 'aa:bb:cc:dd:ee:ff',
    });
  });

  it('expect writes the config atomically at 0600 and list shows the pin', async () => {
    await expect(
      lanCommand(['expect', 'iphone', '192.168.254.86', 'AA-BB-CC-DD-EE-FF'], options()),
    ).resolves.toBe(0);
    const text = writes.join('');
    expect(text).toContain('Pinned iphone to 192.168.254.86');
    expect(text).toContain('export DW_TARDIS_SERVER_HOST=192.168.254.86');

    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    const { config, exists } = await readLanConfig(options());
    expect(exists).toBe(true);
    expect(config.devices.iphone).toEqual({ ip: '192.168.254.86', mac: 'aa:bb:cc:dd:ee:ff' });

    // A second expect preserves the recorded MAC and other pins.
    writes = [];
    await expect(lanCommand(['expect', 'phone', '192.168.254.80'], options())).resolves.toBe(0);
    await expect(lanCommand(['expect', 'iphone', '192.168.254.87'], options())).resolves.toBe(0);
    const after = await readLanConfig(options());
    expect(after.config.devices.moto?.ip).toBe('192.168.254.80');
    expect(after.config.devices.iphone).toEqual({
      ip: '192.168.254.87',
      mac: 'aa:bb:cc:dd:ee:ff',
    });

    writes = [];
    await expect(lanCommand(['list'], options())).resolves.toBe(0);
    expect(writes.join('')).toContain('iphone');
    expect(writes.join('')).toContain('192.168.254.87:8000');
    expect(writes.join('')).toContain('[config]');
    expect(writes.join('')).toContain(configPath);
  });

  it('list without a config file documents the defaults; DW_LAN_CONFIG overrides the path', async () => {
    await expect(lanCommand(['list'], options())).resolves.toBe(0);
    expect(writes.join('')).toContain("Joseph's pinned map");
    expect(writes.join('')).toContain('192.168.254.79:8765');

    const override = path.join(home, 'elsewhere.json');
    writes = [];
    await expect(
      lanCommand(['expect', 'bulb', '192.168.254.82'], {
        home,
        env: { HOME: home, DW_LAN_CONFIG: override },
        write: (text) => writes.push(text),
      }),
    ).resolves.toBe(0);
    expect(JSON.parse(await readFile(override, 'utf8')).devices.bulb.ip).toBe('192.168.254.82');
  });

  it('expect validates name, IP, and MAC with exit 2; unknown subcommand exits 2', async () => {
    for (const args of [
      ['expect', 'Bad Name!', '192.168.254.86'],
      ['expect', 'iphone', '192.168.254.999'],
      ['expect', 'iphone', 'not-an-ip'],
      ['expect', 'iphone', '192.168.254.86', 'zz:zz'],
      ['expect', 'iphone'],
      ['expect'],
      ['bogus'],
      ['check', '--bogus'],
    ]) {
      writes = [];
      await expect(lanCommand(args, options()), args.join(' ')).resolves.toBe(2);
    }
    expect(isValidIpv4('192.168.254.86')).toBe(true);
    expect(isValidIpv4('192.168.254.086')).toBe(false);
    expect(isValidIpv4('192.168.254')).toBe(false);
    expect(normalizeMac('0:11:22:33:44:5')).toBe('00:11:22:33:44:05');
    expect(normalizeMac('aa:bb:cc:dd:ee')).toBeUndefined();
  });

  it('a corrupt config is an error, never silently ignored', async () => {
    await writeFile(path.join(home, 'lan.json'), '{nope');
    writes = [];
    await expect(
      lanCommand(['check'], { ...options(), configPath: path.join(home, 'lan.json') }),
    ).resolves.toBe(2);
    expect(writes.join('')).toContain('not valid JSON');
  });
});

describe('dw lan check', () => {
  it('all answering, no drift: exit 0, board and JSON agree', async () => {
    await expect(lanCommand([], options())).resolves.toBe(0);
    const board = writes.join('');
    expect(board).toContain('LAN CHECK');
    expect(board).toContain('192.168.254.79:8765');
    expect(board).toContain('5/5 answering, no drift');
    expect(board).not.toContain('DRIFT');

    writes = [];
    await expect(lanCommand(['check', '--json'], options())).resolves.toBe(0);
    const report = JSON.parse(writes.join(''));
    expect(report.ok).toBe(true);
    expect(report.answering).toBe(5);
    expect(report.driftDevices).toBe(0);
    expect(report.devices.map((d: { name: string }) => d.name)).toEqual([
      'mac',
      'moto',
      'bulb',
      'iphone',
      'gateway',
    ]);
  });

  it('not answering: exit 1 with a hint, no invented drift', async () => {
    const report = await checkLan(options({ tcpProbe: async (host) => host !== '192.168.254.86' }));
    expect(report.ok).toBe(false);
    const iphone = report.devices.find((d) => d.name === 'iphone')!;
    expect(iphone.answering).toBe(false);
    expect(iphone.drifts).toEqual([]);
    expect(iphone.hint).toContain('private Wi-Fi MAC');

    writes = [];
    await expect(
      lanCommand(
        ['check'],
        options({
          tcpProbe: async () => false,
          pingProbe: async () => false,
          arpLookup: async () => undefined,
        }),
      ),
    ).resolves.toBe(1);
    expect(writes.join('')).toContain('0/5 answering, 0 drift');
  });

  it('bulb answers by ARP presence or ping; gateway by ping or TCP 80', async () => {
    const arpOnly = await checkLan(
      options({
        pingProbe: async (host) => host !== '192.168.254.82',
        arpLookup: async () => 'aa:bb:cc:dd:ee:02',
      }),
    );
    expect(arpOnly.devices.find((d) => d.name === 'bulb')).toMatchObject({
      answering: true,
      arpMac: 'aa:bb:cc:dd:ee:02',
    });
    expect(arpOnly.devices.find((d) => d.name === 'bulb')?.detail).toContain('ARP entry');

    const neither = await checkLan(
      options({
        pingProbe: async () => false,
        arpLookup: async () => undefined,
        tcpProbe: async (host, port) => host === '192.168.254.254' && port === 80,
      }),
    );
    expect(neither.devices.find((d) => d.name === 'bulb')?.answering).toBe(false);
    expect(neither.devices.find((d) => d.name === 'gateway')).toMatchObject({
      answering: true,
      detail: 'answering (TCP 80)',
    });
  });

  it('drift: recorded MAC found at a different IP, with pin + export update printed', async () => {
    await lanCommand(['expect', 'iphone', '192.168.254.86', 'aa:bb:cc:dd:ee:ff'], options());
    writes = [];
    const code = await lanCommand(
      ['check'],
      options({
        tcpProbe: async (host) => host !== '192.168.254.86',
        arpTable: async () => [{ ip: '192.168.254.84', mac: 'aa:bb:cc:dd:ee:ff' }],
      }),
    );
    expect(code).toBe(1);
    const board = writes.join('');
    expect(board).toContain('DRIFT iphone');
    expect(board).toContain('found at 192.168.254.84');
    expect(board).toContain('No automatic fix');
    expect(board).toContain('private Wi-Fi');
    expect(board).toContain('dw lan expect iphone 192.168.254.84');
    expect(board).toContain('export DW_TARDIS_SERVER_HOST=192.168.254.84');
  });

  it('drift: ARP MAC mismatch at the expected IP, and stale export vs pin', async () => {
    await lanCommand(['expect', 'moto', '192.168.254.80', 'aa:bb:cc:dd:ee:01'], options());
    const report = await checkLan(
      options({
        env: { HOME: home, DW_TARDIS_PHONE_HOST: '192.168.254.99' },
        arpTable: async () => [{ ip: '192.168.254.80', mac: '11:22:33:44:55:66' }],
      }),
    );
    const moto = report.devices.find((d) => d.name === 'moto')!;
    expect(moto.answering).toBe(true);
    expect(moto.drifts.map((d) => d.kind)).toEqual(['mac-mismatch', 'env-mismatch']);
    expect(report.ok).toBe(false);
    expect(report.driftDevices).toBe(1);
  });

  it('no recorded MAC means no ARP drift is invented from absence', async () => {
    const report = await checkLan(options({ arpTable: async () => [] }));
    expect(report.ok).toBe(true);
    expect(report.devices.every((d) => d.drifts.length === 0)).toBe(true);
  });

  it('help has usage and no portrait; check runs clean', async () => {
    await expect(lanCommand(['--help'], options())).resolves.toBe(0);
    const help = writes.join('');
    expect(help).toContain('Usage: dw lan [check] [--json]');
    expect(help).toContain('dw lan expect <name> <ip> [mac]');
    expect(help).not.toContain('◉');
    writes = [];
    await lanCommand(['check'], options());
    expect(writes.join('')).not.toContain('◉');
  });
});

describe('ARP parsing', () => {
  it('parses macOS arp output, normalizes short groups, skips incomplete', () => {
    const text = [
      '? (192.168.254.79) at 0:11:22:33:44:5 on en0 ifscope [ethernet]',
      'gateway (192.168.254.254) at aa:bb:cc:dd:ee:fe on en0 ifscope [ethernet]',
      '? (192.168.254.82) at (incomplete) on en0 ifscope [ethernet]',
      '? (192.168.254.99) at <incomplete> on en0',
    ].join('\n');
    expect(parseArpTable(text)).toEqual([
      { ip: '192.168.254.79', mac: '00:11:22:33:44:05' },
      { ip: '192.168.254.254', mac: 'aa:bb:cc:dd:ee:fe' },
    ]);
    expect(parseArpLookup(text, '192.168.254.82')).toBeUndefined();
    expect(parseArpLookup(text, '192.168.254.254')).toBe('aa:bb:cc:dd:ee:fe');
  });
});
