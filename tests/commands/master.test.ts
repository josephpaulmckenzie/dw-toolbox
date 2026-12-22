import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MASTER_JOBS,
  describeSchedule,
  masterCommand,
  masterResultNeedsNotify,
  parseScheduleArgs,
  readMasterConfig,
  renderPlist,
  validateNotifyEndpoint,
  type MasterNotifyFetch,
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

describe('dw master notify', { timeout: 30_000 }, () => {
  // Built dynamically so this fixture never trips the Whisper sweep.
  const fixtureToken = ['fixture', 'notify', 'value'].join('-');
  const endpoint = 'https://phone.example.test:8770/notify';

  function mockFetch(response: { ok: boolean; status: number } = { ok: true, status: 200 }) {
    const calls: { url: string; init: Parameters<MasterNotifyFetch>[1] }[] = [];
    const fetchFn: MasterNotifyFetch = async (url, init) => {
      calls.push({ url, init });
      return response;
    };
    return { calls, fetchFn };
  }

  function withToken(extra: NodeJS.ProcessEnv = {}): MasterOptions {
    return { ...options, env: { HOME: home, DW_NOTIFY_TOKEN: fixtureToken, ...extra } };
  }

  async function jobLog(job: string): Promise<string> {
    return readFile(path.join(home, 'Library', 'Logs', 'dw-toolbox', `master-${job}.log`), 'utf8');
  }

  async function fallbackLines(): Promise<Record<string, unknown>[]> {
    const text = await readFile(
      path.join(home, 'Library', 'Logs', 'dw-toolbox', 'master-notify.jsonl'),
      'utf8',
    );
    return text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it('is OFF by default, status shows endpoint unset, on/off persist in 0600 config', async () => {
    expect(await masterCommand(['notify', 'status'], options)).toBe(0);
    expect(output).toContain('Master notify: OFF (default OFF)');
    expect(output).toContain('Endpoint: unset');
    expect(output).toContain('no default/guessed phone endpoint');
    expect(output).toContain('phone-side endpoint is still needed');
    expect((await readMasterConfig(options)).notify).toBeUndefined();

    output = '';
    expect(await masterCommand(['notify', 'on', '--endpoint', endpoint], options)).toBe(0);
    expect(output).toContain('Master notify: ON');
    expect(output).toContain(`Endpoint: ${endpoint}`);
    const configPath = path.join(
      home,
      'Library',
      'Application Support',
      'dw-toolbox',
      'master.json',
    );
    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    expect(await readFile(configPath, 'utf8')).not.toContain(fixtureToken);
    expect((await readMasterConfig(options)).notify).toEqual({ enabled: true, endpoint });

    // Bare notify is status; off keeps the endpoint for a later on.
    output = '';
    expect(await masterCommand(['notify'], options)).toBe(0);
    expect(output).toContain('Master notify: ON');
    expect(await masterCommand(['notify', 'off'], options)).toBe(0);
    expect((await readMasterConfig(options)).notify).toEqual({ enabled: false, endpoint });
    expect(await masterCommand(['notify', 'on'], options)).toBe(0);
    expect((await readMasterConfig(options)).notify).toEqual({ enabled: true, endpoint });
    expect(await masterCommand(['notify', 'off', '--clear-endpoint'], options)).toBe(0);
    expect((await readMasterConfig(options)).notify).toEqual({ enabled: false });

    // Toggling notify never disturbs job state, and vice versa.
    await masterCommand(['enable', 'dalek-scan', '--daily', '09:00'], options);
    await masterCommand(['notify', 'on', '--endpoint', endpoint], options);
    const config = await readMasterConfig(options);
    expect(config.jobs['dalek-scan']?.enabled).toBe(true);
    expect(config.notify).toEqual({ enabled: true, endpoint });
  });

  it('rejects bad endpoints and unknown notify arguments with exit 2', async () => {
    for (const bad of [
      'not-a-url',
      'http://phone.example.test/notify',
      'https://user:pass@phone.example.test/notify',
      'https://phone.example.test/notify#frag',
    ]) {
      output = '';
      expect(await masterCommand(['notify', 'on', '--endpoint', bad], options), bad).toBe(2);
      expect((await readMasterConfig(options)).notify).toBeUndefined();
    }
    expect(validateNotifyEndpoint('http://127.0.0.1:8770/notify')).toBe(
      'http://127.0.0.1:8770/notify',
    );
    for (const argv of [
      ['notify', 'maybe'],
      ['notify', 'status', 'extra'],
      ['notify', 'test', '--endpoint', endpoint],
      ['notify', 'on', '--endpoint'],
      ['notify', 'on', '--bogus'],
    ]) {
      output = '';
      expect(await masterCommand(argv, options), argv.join(' ')).toBe(2);
    }
  });

  it('scheduled findings POST a JSON summary with the env token, never logging it', async () => {
    const { calls, fetchFn } = mockFetch();
    const opts = { ...withToken(), notifyFetch: fetchFn };
    await masterCommand(['notify', 'on', '--endpoint', endpoint], opts);
    output = '';
    const code = await masterCommand(['run', 'whisper-scan', '--scheduled'], {
      ...opts,
      runners: {
        'whisper-scan': async () => ({
          exitCode: 1,
          summary: '3 possible leaked secret(s)',
          counts: { findings: 3, suppressed: 1 },
        }),
      },
    });
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(endpoint);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.timeoutMs).toBe(5_000);
    expect(calls[0]!.init.tls).toEqual({ rejectUnauthorized: true });
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${fixtureToken}`);
    expect(JSON.parse(calls[0]!.init.body)).toEqual({
      source: 'dw-master',
      job: 'whisper-scan',
      verdict: 'findings',
      counts: { findings: 3, suppressed: 1 },
      exitCode: 1,
      summary: '3 possible leaked secret(s)',
      timestamp: '2026-12-21T21:53:00.000Z',
    });
    const log = await jobLog('whisper-scan');
    expect(log).toContain(`notify: sent to ${endpoint} (HTTP 200)`);
    expect(log).not.toContain(fixtureToken);
    expect(output).not.toContain(fixtureToken);
    const configText = await readFile(
      path.join(home, 'Library', 'Application Support', 'dw-toolbox', 'master.json'),
      'utf8',
    );
    expect(configText).not.toContain(fixtureToken);
  });

  it('sends only for scheduled non-clean results while notify is on', async () => {
    const { calls, fetchFn } = mockFetch();
    const opts = { ...withToken(), notifyFetch: fetchFn };
    const findings = {
      runners: {
        'sonic-scan': async () => ({
          exitCode: 1,
          summary: '2 finding(s)',
          counts: { findings: 2 },
        }),
      },
    };
    // Notify still OFF: scheduled findings send nothing.
    await masterCommand(['run', 'sonic-scan', '--scheduled'], { ...opts, ...findings });
    expect(calls).toHaveLength(0);

    await masterCommand(['notify', 'on', '--endpoint', endpoint], opts);
    // Clean scheduled result: nothing.
    await masterCommand(['run', 'sonic-scan', '--scheduled'], {
      ...opts,
      runners: {
        'sonic-scan': async () => ({
          exitCode: 0,
          summary: 'no findings',
          counts: { findings: 0 },
        }),
      },
    });
    expect(calls).toHaveLength(0);
    // Manual findings run: nothing (scheduled only).
    await masterCommand(['run', 'sonic-scan'], { ...opts, ...findings });
    expect(calls).toHaveLength(0);
    // Exit-0 but non-clean counts (dalek junk / doctor attention): sends.
    await masterCommand(['run', 'dalek-scan', '--scheduled'], {
      ...opts,
      runners: {
        'dalek-scan': async () => ({
          exitCode: 0,
          summary: 'junk reclaimable',
          counts: { items: 4, reclaimableBytes: 123 },
        }),
      },
    });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.init.body)).toMatchObject({
      job: 'dalek-scan',
      verdict: 'findings',
      counts: { items: 4 },
      exitCode: 0,
    });
    expect(masterResultNeedsNotify({ exitCode: 0, summary: 'x', counts: { attention: 1 } })).toBe(
      true,
    );
    expect(masterResultNeedsNotify({ exitCode: 0, summary: 'x', counts: { findings: 0 } })).toBe(
      false,
    );
  });

  it('missing endpoint or token writes the fallback file and logs, no crash', async () => {
    const { calls, fetchFn } = mockFetch();
    // On, but no endpoint configured.
    const noEndpoint = { ...withToken(), notifyFetch: fetchFn };
    await masterCommand(['notify', 'on'], noEndpoint);
    const code = await masterCommand(['run', 'dalek-scan', '--scheduled'], {
      ...noEndpoint,
      runners: {
        'dalek-scan': async () => ({ exitCode: 0, summary: 'junk', counts: { items: 1 } }),
      },
    });
    expect(code).toBe(0);
    expect(calls).toHaveLength(0);
    expect(await jobLog('dalek-scan')).toContain('notify: not sent (endpoint unset)');
    let lines = await fallbackLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ job: 'dalek-scan', verdict: 'findings' });
    const fallbackPath = path.join(home, 'Library', 'Logs', 'dw-toolbox', 'master-notify.jsonl');
    expect((await stat(fallbackPath)).mode & 0o777).toBe(0o600);

    // Endpoint set, token missing from the environment.
    const noToken = { ...options, notifyFetch: fetchFn };
    await masterCommand(['notify', 'on', '--endpoint', endpoint], noToken);
    output = '';
    expect(await masterCommand(['notify', 'status'], noToken)).toBe(0);
    expect(output).toContain('not set');
    await masterCommand(['run', 'sonic-scan', '--scheduled'], {
      ...noToken,
      runners: { 'sonic-scan': async () => ({ exitCode: 1, summary: '1 finding(s)' }) },
    });
    expect(calls).toHaveLength(0);
    expect(await jobLog('sonic-scan')).toContain('notify: not sent (DW_NOTIFY_TOKEN not set)');
    lines = await fallbackLines();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ job: 'sonic-scan', verdict: 'findings' });
  });

  it('DW_NOTIFY_INSECURE=1 is the only opt-in that disables TLS verification', async () => {
    await masterCommand(['notify', 'on', '--endpoint', endpoint], options);
    for (const [value, rejectUnauthorized] of [
      [undefined, true],
      ['true', true],
      ['0', true],
      ['1', false],
    ] as const) {
      const { calls, fetchFn } = mockFetch();
      const opts = {
        ...withToken(value === undefined ? {} : { DW_NOTIFY_INSECURE: value }),
        notifyFetch: fetchFn,
      };
      output = '';
      expect(await masterCommand(['notify', 'status'], opts)).toBe(0);
      if (value === '1') {
        expect(output).toContain('WARNING DW_NOTIFY_INSECURE=1');
        expect(output).toContain('certificate verification OFF');
      } else {
        expect(output).toContain('certificate verification on (default)');
      }
      await masterCommand(['run', 'sonic-scan', '--scheduled'], {
        ...opts,
        runners: { 'sonic-scan': async () => ({ exitCode: 1, summary: '1 finding(s)' }) },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.init.tls.rejectUnauthorized).toBe(rejectUnauthorized);
    }
  });

  it('a failed POST is logged, falls back, and never fails the job', async () => {
    await masterCommand(['notify', 'on', '--endpoint', endpoint], options);
    const throwing: MasterNotifyFetch = async () => {
      throw new Error(`connect failed using ${fixtureToken}`);
    };
    const code = await masterCommand(['run', 'dalek-scan', '--scheduled'], {
      ...withToken(),
      notifyFetch: throwing,
      runners: {
        'dalek-scan': async () => ({ exitCode: 0, summary: 'junk', counts: { items: 2 } }),
      },
    });
    expect(code).toBe(0);
    const log = await jobLog('dalek-scan');
    expect(log).toContain('notify: not sent (POST');
    expect(log).toContain('[redacted]');
    expect(log).not.toContain(fixtureToken);
    expect(await fallbackLines()).toHaveLength(1);

    const { fetchFn } = mockFetch({ ok: false, status: 500 });
    const code500 = await masterCommand(['run', 'sonic-scan', '--scheduled'], {
      ...withToken(),
      notifyFetch: fetchFn,
      runners: { 'sonic-scan': async () => ({ exitCode: 1, summary: '1 finding(s)' }) },
    });
    expect(code500).toBe(1); // the job's own exit code, unchanged by notify
    expect(await jobLog('sonic-scan')).toContain('returned HTTP 500');
    expect(await fallbackLines()).toHaveLength(2);
  });

  it('notify test sends a test payload only when explicitly run', async () => {
    const { calls, fetchFn } = mockFetch();
    const opts = { ...withToken(), notifyFetch: fetchFn };
    // No endpoint yet: explicit test falls back and exits 1, sends nothing.
    output = '';
    expect(await masterCommand(['notify', 'test'], opts)).toBe(1);
    expect(output).toContain('Master notify test: not sent (endpoint unset)');
    expect(calls).toHaveLength(0);
    expect(await fallbackLines()).toHaveLength(1);

    // Endpoint set but notify still OFF: explicit test still sends,
    // so the endpoint can be proven before enabling.
    await masterCommand(['notify', 'on', '--endpoint', endpoint], opts);
    await masterCommand(['notify', 'off'], opts);
    output = '';
    expect(await masterCommand(['notify', 'test'], opts)).toBe(0);
    expect(output).toContain(`Master notify test: sent to ${endpoint} (HTTP 200)`);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.init.body)).toMatchObject({
      job: 'master-notify-test',
      verdict: 'test',
    });
    expect(output).not.toContain(fixtureToken);
  });

  it('help and list document notify; count-facing surfaces stay master-scoped', async () => {
    output = '';
    expect(await masterCommand(['--help'], options)).toBe(0);
    expect(output).toContain('dw master notify on|off|status [--endpoint URL]');
    expect(output).toContain('DW_NOTIFY_TOKEN');
    expect(output).toContain('DW_NOTIFY_INSECURE=1');
    expect(output).toContain('master-notify.jsonl');
    output = '';
    expect(await masterCommand(['list'], options)).toBe(0);
    expect(output).toContain('Master notify: OFF');
  });
});
