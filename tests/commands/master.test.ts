import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MASTER_JOBS,
  describeSchedule,
  masterCommand,
  parseScheduleArgs,
  readMasterConfig,
  renderPlist,
  type MasterOptions,
} from '../../src/commands/master.js';
import { renderBanner } from '../../src/commands/banners.js';

let home: string;
let output: string;
let options: MasterOptions;
let launchctlLog: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-master-home-'));
  output = '';
  launchctlLog = path.join(home, 'launchctl.log');
  const stub = path.join(home, 'launchctl-stub.sh');
  await writeFile(stub, `#!/bin/sh\necho "$@" >> '${launchctlLog}'\nexit 0\n`);
  await chmod(stub, 0o755);
  options = {
    home,
    env: { HOME: home },
    write: (text) => {
      output += text;
    },
    launchctlPath: stub,
    cliPath: '/opt/dw/dist/cli.js',
    nodePath: '/opt/node/bin/node',
    uid: 501,
    now: new Date('2026-12-21T21:53:00Z'),
  };
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('dw master scheduler', { timeout: 30_000 }, () => {
  it('lists all jobs disabled by default with schedules and no last run', async () => {
    expect(await masterCommand(['list'], options)).toBe(0);
    for (const job of MASTER_JOBS) expect(output).toContain(job);
    expect(output).toContain('disabled');
    expect(output).not.toContain('ENABLED');
    expect(output).toContain('weekly Sunday 03:00');
    expect(output).toContain('last run: never');
    expect(output).toContain('Nothing runs on a schedule until you enable it by name.');
    // Bare dw master is list; runs carry no portrait.
    output = '';
    expect(await masterCommand([], options)).toBe(0);
    expect(output).not.toContain(renderBanner('master', false));
  });

  it('shows the Master portrait in help only', async () => {
    expect(await masterCommand(['--help'], options)).toBe(0);
    expect(output).toContain('THE MASTER');
    expect(output).toContain('Usage: dw master list');
    expect(output).toContain('angel-snapshot');
  });

  it('parses schedules and rejects bad ones', () => {
    expect(parseScheduleArgs(['--daily', '09:30'])).toEqual({
      kind: 'daily',
      hour: 9,
      minute: 30,
    });
    expect(parseScheduleArgs(['--weekly', 'mon', '03:00'])).toEqual({
      kind: 'weekly',
      weekday: 1,
      hour: 3,
      minute: 0,
    });
    expect(parseScheduleArgs(['--every', '6h'])).toEqual({ kind: 'interval', hours: 6 });
    expect(parseScheduleArgs([])).toBeUndefined();
    expect(() => parseScheduleArgs(['--daily', '25:00'])).toThrow('valid time');
    expect(() => parseScheduleArgs(['--weekly', 'funday', '03:00'])).toThrow('weekday');
    expect(() => parseScheduleArgs(['--every', '0h'])).toThrow('1..720');
    expect(() => parseScheduleArgs(['--daily', '09:00', '--every', '6h'])).toThrow('only one');
    expect(describeSchedule({ kind: 'interval', hours: 6 })).toBe('every 6h');
  });

  it('renders a LaunchAgent plist with calendar and interval schedules', () => {
    const argv = [
      '/opt/node/bin/node',
      '/opt/dw/dist/cli.js',
      'master',
      'run',
      'dalek-scan',
      '--scheduled',
    ];
    const daily = renderPlist(
      'dalek-scan',
      { kind: 'daily', hour: 9, minute: 0 },
      argv,
      '/tmp/x.log',
    );
    expect(daily).toContain('<string>com.joseph.dw-master.dalek-scan</string>');
    expect(daily).toContain('<key>StartCalendarInterval</key>');
    expect(daily).toContain('<key>Hour</key>');
    expect(daily).toContain('<string>--scheduled</string>');
    expect(daily).toContain('<key>RunAtLoad</key>\n  <false/>');
    const weekly = renderPlist(
      'angel-snapshot',
      { kind: 'weekly', weekday: 0, hour: 3, minute: 0 },
      argv,
      '/tmp/x.log',
    );
    expect(weekly).toContain('<key>Weekday</key>\n    <integer>0</integer>');
    const interval = renderPlist('sonic-scan', { kind: 'interval', hours: 6 }, argv, '/tmp/x.log');
    expect(interval).toContain('<key>StartInterval</key>\n  <integer>21600</integer>');
  });

  it('enables a job: plist, config 0600, launchctl bootstrap, exact printout', async () => {
    expect(
      await masterCommand(['enable', 'angel-snapshot', '--weekly', 'sun', '03:00'], options),
    ).toBe(0);
    expect(output).toContain('angel-snapshot enabled, weekly Sunday 03:00');
    expect(output).toContain('master run angel-snapshot --scheduled');
    expect(output).toContain('aborts if Whisper finds possible secrets');

    const plist = await readFile(
      path.join(home, 'Library', 'LaunchAgents', 'com.joseph.dw-master.angel-snapshot.plist'),
      'utf8',
    );
    expect(plist).toContain('com.joseph.dw-master.angel-snapshot');
    const configPath = path.join(
      home,
      'Library',
      'Application Support',
      'dw-toolbox',
      'master.json',
    );
    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    const config = await readMasterConfig(options);
    expect(config.jobs['angel-snapshot']).toMatchObject({
      enabled: true,
      schedule: { kind: 'weekly', weekday: 0, hour: 3, minute: 0 },
      forceSecrets: false,
    });
    const calls = await readFile(launchctlLog, 'utf8');
    expect(calls).toContain('bootstrap gui/501');
    expect(calls).toContain('com.joseph.dw-master.angel-snapshot.plist');

    output = '';
    expect(await masterCommand(['list'], options)).toBe(0);
    expect(output).toContain('ENABLED');
  });

  it('records --force-secrets only for angel-snapshot', async () => {
    expect(await masterCommand(['enable', 'angel-snapshot', '--force-secrets'], options)).toBe(0);
    expect(output).toContain('--force-secrets recorded');
    const config = await readMasterConfig(options);
    expect(config.jobs['angel-snapshot']?.forceSecrets).toBe(true);
    expect(config.jobs['angel-snapshot']?.schedule).toEqual({
      kind: 'weekly',
      weekday: 0,
      hour: 3,
      minute: 0,
    });

    output = '';
    expect(await masterCommand(['enable', 'dalek-scan', '--force-secrets'], options)).toBe(2);
    expect(output).toContain('only applies to angel-snapshot');
  });

  it('disables a job: bootout, plist removed, config updated', async () => {
    await masterCommand(['enable', 'dalek-scan', '--daily', '09:00'], options);
    output = '';
    expect(await masterCommand(['disable', 'dalek-scan'], options)).toBe(0);
    expect(output).toContain('dalek-scan disabled');
    await expect(
      stat(path.join(home, 'Library', 'LaunchAgents', 'com.joseph.dw-master.dalek-scan.plist')),
    ).rejects.toThrow();
    const config = await readMasterConfig(options);
    expect(config.jobs['dalek-scan']?.enabled).toBe(false);
    expect(await readFile(launchctlLog, 'utf8')).toContain(
      'bootout gui/501/com.joseph.dw-master.dalek-scan',
    );
  });

  it('is plist-only with a clear message off macOS', async () => {
    const linux: MasterOptions = { ...options, platform: 'linux' };
    delete linux.launchctlPath;
    expect(await masterCommand(['enable', 'sonic-scan', '--every', '6h'], linux)).toBe(0);
    expect(output).toContain('not macOS — plist written only');
    const config = await readMasterConfig(linux);
    expect(config.jobs['sonic-scan']?.schedule).toEqual({ kind: 'interval', hours: 6 });
  });

  it('runs each job through injected runners, logs, and records last run', async () => {
    for (const job of MASTER_JOBS) {
      output = '';
      const code = await masterCommand(['run', job], {
        ...options,
        runners: { [job]: async () => ({ exitCode: 0, summary: `${job} ok` }) },
      });
      expect(code, job).toBe(0);
      expect(output).toContain(`${job} (manual) exit 0: ${job} ok`);
      const log = await readFile(
        path.join(home, 'Library', 'Logs', 'dw-toolbox', `master-${job}.log`),
        'utf8',
      );
      expect(log).toContain(`${job} ok`);
    }
    const config = await readMasterConfig(options);
    for (const job of MASTER_JOBS) {
      expect(config.jobs[job]?.lastExitCode).toBe(0);
      expect(config.jobs[job]?.lastResult).toBe(`${job} ok`);
      expect(config.jobs[job]?.enabled ?? false).toBe(false);
    }
    output = '';
    expect(await masterCommand(['log', 'dalek-scan'], options)).toBe(0);
    expect(output).toContain('master-dalek-scan.log');
    expect(output).toContain('dalek-scan ok');
  });

  it('scheduled angel-snapshot aborts on Whisper findings without --force-secrets', async () => {
    const code = path.join(home, 'Documents', 'Code', 'repo');
    await mkdir(code, { recursive: true });
    // Fake fixture secret, built dynamically so this test file itself
    // does not trip the Whisper sweep of the dw-toolbox tree.
    const fixture = `export const api${'_key'} = "fixture-${'secret'}-value";\n`;
    await writeFile(path.join(code, 'config.ts'), fixture);
    const exit = await masterCommand(['run', 'angel-snapshot', '--scheduled'], options);
    expect(exit).toBe(1);
    expect(output).toBe(''); // scheduled runs write to the log, not stdout
    const log = await readFile(
      path.join(home, 'Library', 'Logs', 'dw-toolbox', 'master-angel-snapshot.log'),
      'utf8',
    );
    expect(log).toContain('(scheduled) exit 1');
    expect(log).toContain('Snapshot aborted: possible secrets');
    expect(log).not.toContain('fixture-secret-value');
    await expect(
      stat(path.join(home, 'Documents', 'Archive', 'angel-snapshots')),
    ).rejects.toThrow();
    const config = await readMasterConfig(options);
    expect(config.jobs['angel-snapshot']?.lastExitCode).toBe(1);
  });

  it('rejects unknown jobs and subcommands with exit 2 listing jobs', async () => {
    for (const argv of [
      ['enable', 'git-sync'],
      ['disable', 'exterminate'],
      ['run', 'deploy'],
      ['log', 'bogus'],
      ['scheme'],
      ['enable'],
    ]) {
      output = '';
      expect(await masterCommand(argv, options), argv.join(' ')).toBe(2);
      expect(output).toContain('angel-snapshot');
    }
  });
});
