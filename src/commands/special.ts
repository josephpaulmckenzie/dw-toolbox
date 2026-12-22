/**
 * Higher-level workflows that coordinate verification containers, deployment handoff, MCP lifecycle launchers, noVNC, and toolkit diagnostics.
 */
import {
  mkdir,
  writeFile,
  readFile,
  readdir,
  stat,
  access,
  chmod,
  mkdtemp,
  rename,
  rm,
  lstat,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandOutput } from '../core/command.js';
import { runProcess } from '../core/process.js';
async function has(p: string): Promise<boolean> {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
const reportDir = () =>
  process.env.CV_REPORT_DIR || path.join(os.homedir(), 'Library/Logs/cv-toolkit');
/** Write a mode-restricted JSON snapshot of project and host diagnostics. */
export async function jsonReport(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  const out = reportDir();
  await mkdir(out, { recursive: true, mode: 0o700 });
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const file = path.join(out, `project-report-${stamp}.json`);
  const run = async (cmd: string, args: string[], cwd = repo) => {
    try {
      return await commandOutput(cmd, args, cwd);
    } catch (e) {
      return 'unavailable: ' + (e instanceof Error ? e.message : String(e));
    }
  };
  const data = {
    project: repo,
    generated_at: new Date().toISOString(),
    platform: os.platform() + ' ' + os.release(),
    python: await run('python3', ['--version']),
    node: await run('node', ['--version']),
    npm: await run('npm', ['--version']),
    git_branch: await run('git', ['branch', '--show-current']),
    git_commit: await run('git', ['rev-parse', 'HEAD']),
    git_status: await run('git', ['status', '--short', '--branch']),
    disk: await run('df', ['-h', os.homedir()], os.homedir()),
  };
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  process.stdout.write(file + '\n');
  return 0;
}
/** Write a private recovery-readiness report using configuration names and local metadata only. */
export async function recoveryPlan(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  const out = reportDir();
  await mkdir(out, { recursive: true, mode: 0o700 });
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const file = path.join(out, `recovery-readiness-${stamp}.txt`);
  const lines = [
    "Collector's Vault Recovery Readiness",
    'Generated: ' + new Date().toString(),
    'Repository: ' + repo,
    '',
    '=== LOCAL BACKEND CONFIGURATION (names only; values are not printed) ===',
  ];
  for (const f of ['.env.example', 'infrastructure/template.yaml'])
    if (await has(path.join(repo, f))) lines.push(f + ' present');
  try {
    const p = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
      scripts?: Record<string, string>;
    };
    lines.push(
      'Package: ' + p.name + ' ' + p.version,
      'Relevant scripts: ' +
        Object.keys(p.scripts ?? {})
          .filter((k) => /backup|test|build|deploy|typecheck/i.test(k))
          .join(', '),
    );
  } catch {}
  lines.push('', '=== STORAGE-RELATED CONFIGURATION KEYS ===');
  const keys = new Set<string>();
  const scan = async (d: string): Promise<void> => {
    if (!(await has(d))) return;
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (['.git', 'node_modules', 'dist'].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await scan(f);
      else if (e.isFile() && /\.(ts|js|json|yaml|yml)$/.test(e.name)) {
        const text = await readFile(f, 'utf8');
        for (const m of text.matchAll(
          /\b(?:CATALOG_STORAGE_BACKEND|CATALOG_[A-Z0-9_]*PATH|UPLOAD_[A-Z0-9_]*PATH|S3_[A-Z0-9_]*BUCKET|DYNAMODB_[A-Z0-9_]*TABLE)\b/g,
        ))
          keys.add(m[0]);
      }
    }
  };
  await scan(path.join(repo, 'src'));
  await scan(path.join(repo, 'infrastructure'));
  lines.push(...[...keys].sort(), '', '=== LOCAL CANDIDATE DIRECTORIES (review manually) ===');
  for (const d of ['data', 'uploads', 'catalog', '.data'])
    if (await has(path.join(repo, d))) {
      try {
        lines.push(await commandOutput('du', ['-sh', d], repo));
      } catch {
        const s = await stat(path.join(repo, d));
        lines.push(d + ': ' + (s.isDirectory() ? 'directory' : 'file'));
      }
    }
  lines.push('', '=== GIT STATE ===');
  try {
    lines.push(await commandOutput('git', ['status', '--short', '--branch'], repo));
  } catch {
    lines.push('Git unavailable');
  }
  lines.push('', '=== AWS IDENTITY ===');
  try {
    lines.push(
      await commandOutput('aws', ['sts', 'get-caller-identity', '--output', 'json'], repo),
    );
  } catch {
    lines.push('AWS identity unavailable; no credentials or permissions.');
  }
  lines.push(
    '',
    'This report does not read .env contents, secret values, catalog records, or database items.',
    'It does not create backups or change cloud resources.',
  );
  await writeFile(file, lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
  process.stdout.write('Recovery readiness report saved: ' + file + '\n');
  return 0;
}
/** Runs the pinned Linux verification workflow without changing AWS resources. */
export async function verifyCommand(args: readonly string[]): Promise<number> {
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    config = path.join(configRoot, 'collectors-vault/project-dir');
  let projectArg = '',
    browser = 'all',
    check = true,
    build = true,
    e2e = true,
    staging = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--set-project') {
      const v = args[++i];
      if (!v) throw new Error('--set-project requires a directory path.');
      const p = path.resolve(v);
      for (const f of ['package.json', 'package-lock.json', 'requirements-e2e.txt'])
        if (!(await has(path.join(p, f))))
          throw new Error('Project is missing required file: ' + f);
      await mkdir(path.dirname(config), { recursive: true, mode: 0o700 });
      const tempDir = await mkdtemp(path.join(path.dirname(config), '.project-dir-'));
      const tempFile = path.join(tempDir, 'project-dir');
      try {
        await writeFile(tempFile, p + '\n', { mode: 0o600, flag: 'wx' });
        await chmod(tempFile, 0o600);
        await rename(tempFile, config);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
      process.stdout.write('Verification project saved: ' + p + '\n');
      return 0;
    }
    if (a === '--repo' || a === '-C') {
      projectArg = args[++i] ?? '';
      if (!projectArg) throw new Error(a + ' requires a directory path.');
      continue;
    }
    if (a === '--browser') {
      browser = args[++i] ?? '';
      if (!browser) throw new Error('--browser requires all, chromium, or webkit.');
      continue;
    }
    if (a === '--skip-check') {
      check = false;
      continue;
    }
    if (a === '--skip-build') {
      build = false;
      continue;
    }
    if (a === '--skip-e2e') {
      e2e = false;
      continue;
    }
    if (a === '--staging-smoke') {
      staging = true;
      continue;
    }
    if (a === '--help' || a === '-h') {
      process.stdout.write(
        [
          'Usage: dw project verify [PROJECT_PATH] [OPTIONS]',
          'Runs the pinned Linux verification workflow using the configured Colima/Docker environment.',
          'PROJECT_PATH or --repo PATH / -C PATH selects the repository. --browser all|chromium|webkit selects E2E browser coverage (default: all).',
          '--skip-check skips the project check command; --skip-build skips the build; --skip-e2e skips browser tests.',
          '--staging-smoke runs the staging smoke path and requires STAGING_BASE_URL to be a valid HTTPS URL without embedded credentials.',
          '--set-project PATH validates and saves the default project directory under the user config directory, then exits without running verification.',
          'Default run performs check, build, and E2E. Do not use skip flags to claim full verification.',
          '',
        ].join('\n'),
      );
      return 0;
    }
    if (a.startsWith('--')) throw new Error('Unknown verification option: ' + a);
    if (projectArg) throw new Error('Only one project directory may be supplied.');
    projectArg = a;
  }
  if (!['all', 'chromium', 'webkit'].includes(browser))
    throw new Error("Invalid browser '" + browser + "'. Use all, chromium, or webkit.");
  if (!check && !build && !e2e && !staging) throw new Error('All verification tasks are disabled.');
  if (staging) {
    const base = process.env.STAGING_BASE_URL ?? '';
    let u: URL;
    try {
      u = new URL(base);
    } catch {
      throw new Error('--staging-smoke requires a valid STAGING_BASE_URL.');
    }
    if (u.protocol !== 'https:' || u.username || u.password)
      throw new Error('STAGING_BASE_URL must be an HTTPS URL without embedded credentials.');
  }
  if (!projectArg && process.env.CV_PROJECT_DIR) projectArg = process.env.CV_PROJECT_DIR;
  if (!projectArg && (await has(config))) {
    const savedConfig = await lstat(config);
    if (!savedConfig.isFile())
      throw new Error('Saved project setting must be a regular file, not a symlink or directory.');
    projectArg = (await readFile(config, 'utf8')).trim();
  }
  if (!projectArg) {
    try {
      projectArg = await commandOutput('git', ['rev-parse', '--show-toplevel']);
    } catch {
      projectArg = process.cwd();
    }
  }
  const project = path.resolve(projectArg);
  if (!(await has(project)) || !(await stat(project)).isDirectory())
    throw new Error('Project directory does not exist: ' + project);
  for (const f of ['package.json', 'package-lock.json', 'requirements-e2e.txt'])
    if (!(await has(path.join(project, f))))
      throw new Error('Project is missing required file: ' + f);
  const pkg = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  if (check && !pkg.scripts?.check) throw new Error('Project package.json has no check script.');
  if (build && !pkg.scripts?.['check:lambda-web'])
    throw new Error('Project package.json has no check:lambda-web script.');
  if (e2e && !pkg.scripts?.['test:e2e'])
    throw new Error('Project package.json has no test:e2e script.');
  if (staging && !pkg.scripts?.['test:staging:smoke'])
    throw new Error('Project package.json has no test:staging:smoke script.');
  const cache = path.join(os.homedir(), 'Library/Caches/cv-toolkit/verify-image');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const dockerfile = `FROM ubuntu:24.04
ARG NODE_VERSION=24.22.0
ARG TARGETARCH
ARG PLAYWRIGHT_VERSION=1.65.2
ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils python3 python3-venv python3-pip sudo openssl libnss3-tools libatomic1 && rm -rf /var/lib/apt/lists/*
RUN set -eux; case "\${TARGETARCH:-amd64}" in amd64) NODE_ARCH=x64;; arm64) NODE_ARCH=arm64;; *) exit 1;; esac; curl -fsSL "https://nodejs.org/dist/v\${NODE_VERSION}/node-v\${NODE_VERSION}-linux-\${NODE_ARCH}.tar.xz" -o /tmp/node.tar.xz; mkdir -p /opt/node; tar -xJf /tmp/node.tar.xz --strip-components=1 -C /opt/node; rm /tmp/node.tar.xz
ENV PATH="/opt/node/bin:/opt/e2e-venv/bin:\${PATH}"
WORKDIR /workspace
RUN python3 -m venv /opt/e2e-venv && /opt/e2e-venv/bin/python -m pip install --no-cache-dir --upgrade pip && /opt/e2e-venv/bin/python -m pip install --no-cache-dir "playwright==\${PLAYWRIGHT_VERSION}" && /opt/e2e-venv/bin/python -m playwright install --with-deps chromium webkit
`;
  await writeFile(path.join(cache, 'Dockerfile'), dockerfile, { mode: 0o600 });
  const colima = await runProcess('colima', ['status'], project)
    .then((x) => x.code === 0)
    .catch(() => false);
  if (!colima) {
    process.stdout.write('Colima is stopped; starting the dedicated Linux verification engine.\n');
    const c = await runProcess(
      'colima',
      ['start', '--cpu', '4', '--memory', '4', '--disk', '50'],
      project,
    );
    if (c.code !== 0) return c.code;
  }
  const info = await runProcess('docker', ['--context', 'colima', 'info'], project);
  if (info.code !== 0) throw new Error('Colima Docker engine is unavailable.');
  const image = 'cv-toolkit-e2e:node24.22.0-playwright1.65.2-noble';
  process.stdout.write('Building pinned Linux verification image: ' + image + '\n');
  const built = await runProcess(
    'docker',
    [
      '--context',
      'colima',
      'build',
      '--pull',
      '--tag',
      image,
      '--file',
      path.join(cache, 'Dockerfile'),
      cache,
    ],
    project,
  );
  if (built.code !== 0) return built.code;
  let script =
    'set -Eeuo pipefail\nnpm ci\nnode --version\npython --version\npython -m playwright --version\n';
  if (check) script += 'npm run check\n';
  if (build) script += 'npm run check:lambda-web\n';
  if (e2e) script += 'npm run test:e2e -- --browser ' + browser + '\n';
  if (staging) script += 'npm run test:staging:smoke\n';
  const dockerArgs = [
    '--context',
    'colima',
    'run',
    '--rm',
    '--init',
    '--ipc=host',
    '--volume',
    project + ':/workspace',
    '--tmpfs',
    '/workspace/node_modules:rw,exec,size=2g',
    '--workdir',
    '/workspace',
    '--env',
    'CI=1',
  ];
  if (process.env.STAGING_BASE_URL)
    dockerArgs.push('--env', 'STAGING_BASE_URL=' + process.env.STAGING_BASE_URL);
  dockerArgs.push(image, 'bash', '-lc', script);
  process.stdout.write('Running selected checks inside the pinned Linux container.\n');
  const result = await runProcess('docker', dockerArgs, project);
  if (result.code === 0) {
    process.stdout.write('All requested Linux verification checks passed.\n');
    if (build)
      process.stdout.write(
        'Lambda deployment package is expected at ' + path.join(project, '.lambda-web') + '\n',
      );
  }
  return result.code;
}
/** Hand deployment arguments to cv-deploy inside the configured, already-running container. */
export async function deployCommand(args: readonly string[]): Promise<number> {
  const container = process.env.CV_TOOLKIT_CONTAINER || 'cv-toolkit-deploy';
  if (args.includes('--help') || args.includes('-h')) {
    try {
      await commandOutput('docker', ['info']);
      const state = await commandOutput('docker', [
        'inspect',
        '--format',
        '{{.State.Status}}',
        container,
      ]);
      if (state === 'running')
        return (
          await runProcess(
            'docker',
            ['exec', '-it', container, 'cv-deploy', ...args],
            process.cwd(),
          )
        ).code;
    } catch {}
    process.stdout.write(
      [
        'cv-deploy - guarded Collector’s Vault staging deployment inside the CV Toolkit container',
        'Usage: dw deploy [cv-deploy options]',
        'Forwards all arguments to the cv-deploy executable in CV_TOOLKIT_CONTAINER (default: cv-toolkit-deploy).',
        'Common options: --help | --resume CHANGE_SET_NAME. Run dw deploy --help when the container is running for the full container-owned option list.',
        'The container validates the approved source branch, reviews a CloudFormation change set, requires exact approval, executes only the approved change set, and runs health checks.',
        'This can modify AWS resources. Never treat help or review output as deployment approval.',
        '',
      ].join('\n'),
    );
    return 0;
  }
  try {
    await commandOutput('docker', ['info']);
  } catch {
    throw new Error('Docker is not available. Start Docker Desktop or Colima, then retry.');
  }
  try {
    await commandOutput('docker', ['container', 'inspect', container]);
  } catch {
    throw new Error(`Container '${container}' was not found. Check the CV Toolkit installation.`);
  }
  const state = await commandOutput('docker', [
    'inspect',
    '--format',
    '{{.State.Status}}',
    container,
  ]);
  if (state !== 'running')
    throw new Error(
      `Container '${container}' is not running (state: ${state}). Start it with docker start ${container}`,
    );
  return (
    await runProcess('docker', ['exec', '-it', container, 'cv-deploy', ...args], process.cwd())
  ).code;
}
/** Manage the local noVNC lab; config output reveals setting names only and redacts all values. */
export async function noVncCommand(args: readonly string[]): Promise<number> {
  const lab = path.resolve(
    process.env.CV_NOVNC_LAB_DIR || path.join(os.homedir(), 'Documents/Code/novnc-lab'),
  );
  const action = args[0] || 'help';
  if (['help', '--help', '-h'].includes(action)) {
    process.stdout.write(
      [
        'Usage: dw novnc {start|stop|restart|status|open|logs|config|password|shell}',
        'start creates/starts the local noVNC lab; stop stops it; restart restarts the desktop container.',
        'status reports container state; logs shows container logs; open launches the local VNC browser page.',
        'config displays compose settings and .env variable names with values redacted.',
        'password securely prompts for a new VNC password and writes the local .env with restrictive permissions.',
        'shell opens an interactive shell in the desktop container. Lifecycle/password/shell actions change local state.',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if (!(await has(path.join(lab, 'compose.yaml'))))
    throw new Error('noVNC lab not found at ' + lab);
  const run = (a: string[]) => runProcess('docker', a, lab);
  if (action === 'config') {
    const compose = (await readFile(path.join(lab, 'compose.yaml'), 'utf8'))
      .split('\n')
      .map((line) =>
        /password|secret|token|credential|private.?key|access.?key/i.test(line)
          ? line.replace(/([:=]\s*).+$/, '$1[REDACTED]')
          : line,
      )
      .join('\n');
    process.stdout.write('noVNC lab: ' + lab + '\n' + compose);
    const env = path.join(lab, '.env');
    if (await has(env)) {
      const text = await readFile(env, 'utf8');
      process.stdout.write(
        '\nLocal setting names (.env; all values redacted):\n' +
          text
            .split('\n')
            .map((line) => {
              const setting = line.trim();
              if (!setting || setting.startsWith('#')) return undefined;
              const separator = setting.indexOf('=');
              return separator < 0 ? setting : setting.slice(0, separator).trim() + '=[REDACTED]';
            })
            .filter((line): line is string => line !== undefined)
            .join('\n') +
          '\n',
      );
    } else process.stdout.write('\nNo .env file. dw novnc start creates it from .env.example.\n');
    return 0;
  }
  if (action === 'open') {
    const env = (await has(path.join(lab, '.env')))
      ? await readFile(path.join(lab, '.env'), 'utf8')
      : '';
    const raw =
      env
        .split('\n')
        .find((x) => x.startsWith('NOVNC_PORT='))
        ?.split('=')[1]
        ?.trim() || '6080';
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('NOVNC_PORT in .env is not a valid TCP port.');
    return (await runProcess('open', [`http://localhost:${port}/vnc.html`], lab)).code;
  }
  if (action === 'password') {
    const py = `from getpass import getpass\nfrom pathlib import Path\nimport os,re,shutil,tempfile,sys\nenv=Path(sys.argv[1]); example=Path(sys.argv[2])\nif env.is_symlink(): raise SystemExit("Refusing symlinked .env")\nif not env.exists():\n if not example.is_file(): raise SystemExit("ERROR: .env.example is missing.")\n shutil.copy2(example,env)\np=getpass("New VNC password (8–64 letters, digits, _ or -): ")\nc=getpass("Confirm VNC password: ")\nif p!=c: raise SystemExit("ERROR: passwords do not match.")\nif not re.fullmatch(r"[A-Za-z0-9_-]{8,64}",p): raise SystemExit("ERROR: use 8–64 letters, digits, underscore, or hyphen.")\nlines=env.read_text().splitlines(); out=[]; found=False\nfor line in lines:\n if re.match(r"^\\s*VNC_PASSWORD\\s*=",line):\n  if not found: out.append("VNC_PASSWORD="+p); found=True\n else: out.append(line)\nif not found: out.append("VNC_PASSWORD="+p)\nfd,tmp=tempfile.mkstemp(prefix=".env.",dir=env.parent)\ntry:\n with os.fdopen(fd,"w") as f: f.write("\\n".join(out)+"\\n")\n os.chmod(tmp,0o600); os.replace(tmp,env)\nfinally:\n if os.path.exists(tmp): os.unlink(tmp)\nprint("VNC password updated; .env permissions set to 600.")\nprint("Classic VNC authentication uses only the first 8 characters.")\nprint("Run dw novnc start to recreate the container and apply it.")\n`;
    return (
      await runProcess(
        'python3',
        ['-c', py, path.join(lab, '.env'), path.join(lab, '.env.example')],
        lab,
      )
    ).code;
  }
  if (['start', 'stop', 'status', 'logs', 'shell'].includes(action)) {
    await commandOutput('docker', ['info'], lab);
  }
  if (action === 'start') return (await runProcess('./scripts/start.sh', [], lab)).code;
  if (action === 'stop') return (await runProcess('./scripts/stop.sh', [], lab)).code;
  if (action === 'status') return (await runProcess('./scripts/status.sh', [], lab)).code;
  if (action === 'logs') return (await runProcess('./scripts/logs.sh', [], lab)).code;
  if (action === 'restart') {
    await commandOutput('docker', ['info'], lab);
    const ids = await commandOutput('docker', ['compose', 'ps', '-q', 'desktop'], lab);
    if (!ids) throw new Error('The desktop container does not exist. Run dw novnc start first.');
    return (await runProcess('docker', ['compose', 'restart', 'desktop'], lab)).code;
  }
  if (action === 'shell')
    return (await runProcess('docker', ['compose', 'exec', 'desktop', 'sh'], lab)).code;
  throw new Error('Unknown noVNC command: ' + action);
}
/** Delegates MCP lifecycle operations to established launchers to preserve their behavior. */
export async function mcpCommand(args: readonly string[]): Promise<number> {
  const bin = path.join(os.homedir(), 'bin'),
    start = path.join(bin, 'cv-mcp'),
    stop = path.join(bin, 'cv-mcp-stop');
  const usage = () =>
    process.stdout.write(
      [
        'Usage: dw mcp {start|stop|status|restart}',
        'status checks MCP server and tunnel processes without changing them.',
        'start launches the MCP server, tunnel, and live log Terminal tabs; stop terminates the server and tunnel; restart performs stop then start.',
        'Uses the installed ~/bin/cv-mcp and ~/bin/cv-mcp-stop helper scripts.',
        '',
      ].join('\n'),
    );
  if (args.length === 1 && ['help', '-h', '--help'].includes(args[0]!)) {
    usage();
    return 0;
  }
  if (args.length !== 1 || !['start', 'stop', 'status', 'restart'].includes(args[0]!)) {
    usage();
    return 2;
  }
  const action = args[0]!;
  if (action === 'status') {
    const check = async (label: string, pattern: string) => {
      let pids: string[] = [];
      try {
        const processes = await commandOutput('ps', ['-axo', 'pid=,command=']);
        const matcher = new RegExp(pattern);
        pids = processes.split('\n').flatMap((line) => {
          const match = line.trim().match(/^(\d+)\s+(.*)$/);
          return match && matcher.test(match[2]!) ? [match[1]!] : [];
        });
      } catch {}
      if (pids.length)
        process.stdout.write(
          '  [RUNNING] ' + label.padEnd(12) + ' PID(s): ' + pids.join(' ') + '\n',
        );
      else process.stdout.write('  [STOPPED] ' + label + '\n');
    };
    process.stdout.write('\nMCP SERVICE STATUS\n────────────────────────────────────\n');
    await check('MCP server', '[n]ode .*chatgpt-mac-terminal-mcp/dist/server.js');
    await check('Tunnel', '[t]unnel-client run --profile collectors-vault-mac');
    process.stdout.write('\nThe live log viewer runs in its own Terminal tab.\n');
    return 0;
  }
  const target = action === 'stop' ? stop : start;
  if (!(await has(target))) throw new Error('Required MCP helper not found: ' + target);
  if (action === 'start') {
    process.stdout.write('Starting MCP server, tunnel, and log viewer...\n');
    return (await runProcess('bash', [target], process.cwd())).code;
  }
  if (action === 'stop') {
    process.stdout.write('Stopping MCP services...\n');
    return (await runProcess('bash', [target], process.cwd())).code;
  }
  process.stdout.write('Restarting MCP services...\n');
  if (!(await has(stop))) throw new Error('Required MCP helper not found: ' + stop);
  const stopped = await runProcess('bash', [stop], process.cwd());
  if (stopped.code !== 0) return stopped.code;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  return (await runProcess('bash', [start], process.cwd())).code;
}
/** Run one focused Vitest suite from the compiled toolkit repository root. */
export async function runToolkitSuite(name: 'integration' | 'hardening'): Promise<number> {
  const file = name === 'integration' ? 'integration.test.ts' : 'hardening.test.ts';
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  if (!(await has(path.join(root, 'tests', 'commands', file)))) {
    process.stderr.write(
      'The ' +
        name +
        ' suite is available only from a DW Toolbox source checkout; packaged installs exclude test files.\n',
    );
    return 2;
  }
  return (await runProcess('npm', ['test', '--', 'tests/commands/' + file], root)).code;
}
/** Check expected legacy command registrations and npm scripts, then run integration and hardening suites. */
export async function toolkitSelfTest(): Promise<number> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const required = [
    'git status',
    'project snapshot',
    'doctor',
    'sonic',
    'master',
    'companion',
    'update',
    'release',
    'completion',
    'project test',
    'project preflight',
    'git release-check',
    'git sync',
    'project verify',
    'deploy',
    'aws whoami',
    'aws audit',
    'aws stack',
    'aws lambda',
    'aws api',
    'aws iam',
    'aws cost',
    'aws backup-inventory',
    'aws changeset',
    'aws recovery-inventory',
    'aws dynamodb-backup',
    'mac disk',
    'mac large-files',
    'mac network',
    'docker',
    'novnc',
    'mcp',
    'mac backup',
    'mac startup',
    'pi-health',
    'git check',
    'git recovery',
    'backup source',
    'backup verify',
    'cleanup preview',
    'cleanup safe',
    'backup recovery-plan',
    'data backup',
    'data verify',
    'data restore-drill',
    'vault-integrity',
    'project config-check',
    'node audit',
    'playwright',
    'project report',
    'test self',
    'test integration',
    'test hardening',
    'integration-audit',
    'dalek',
    'angel',
    'whisper',
    'tardis',
    'cyberman',
    'lan',
  ];
  // Old one-word names stay as permanent aliases; checked, not counted.
  const aliasRequired: Readonly<Record<string, string>> = {
    status: 'git status',
    'git-check': 'git check',
    'git-recovery': 'git recovery',
    sync: 'git sync',
    'release-check': 'git release-check',
    snapshot: 'project snapshot',
    test: 'project test',
    preflight: 'project preflight',
    verify: 'project verify',
    'config-check': 'project config-check',
    'report-json': 'project report',
    'self-test': 'test self',
    'integration-test': 'test integration',
    'hardening-test': 'test hardening',
    backup: 'backup source',
    'backup-verify': 'backup verify',
    'recovery-plan': 'backup recovery-plan',
    'data-backup': 'data backup',
    'data-verify': 'data verify',
    'data-restore-drill': 'data restore-drill',
    'cleanup-preview': 'cleanup preview',
    'cleanup-safe': 'cleanup safe',
    disk: 'mac disk',
    'large-files': 'mac large-files',
    network: 'mac network',
    'mac-backup': 'mac backup',
    'mac-startup': 'mac startup',
    'node-audit': 'node audit',
    'aws-whoami': 'aws whoami',
    'aws-audit': 'aws audit',
    'aws-stack': 'aws stack',
    'aws-lambda': 'aws lambda',
    'aws-api': 'aws api',
    'aws-iam': 'aws iam',
    'aws-cost': 'aws cost',
    'aws-backup-inventory': 'aws backup-inventory',
    'aws-changeset': 'aws changeset',
    'aws-recovery-inventory': 'aws recovery-inventory',
    'aws-dynamodb-backup': 'aws dynamodb-backup',
  };
  const sourcePath = path.join(root, 'src', 'cli.ts');
  if (!(await has(sourcePath))) {
    const cliPath = path.join(root, 'dist', 'cli.js');
    if (!(await has(cliPath))) {
      process.stderr.write('Packaged CLI entry point is missing.\n');
      return 1;
    }
    const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      bin?: Record<string, string>;
    };
    if (packageJson.bin?.['dw'] !== './dist/cli.js') {
      process.stderr.write('Package does not expose the expected dw executable.\n');
      return 1;
    }
    for (const name of required) {
      try {
        const help = await commandOutput(
          process.execPath,
          [cliPath, 'help', ...name.split(' ')],
          root,
        );
        if (!help.includes('Usage:')) throw new Error('usage line missing');
      } catch (error) {
        process.stderr.write(
          'Packaged CLI help failed for ' +
            name +
            ': ' +
            (error instanceof Error ? error.message : String(error)) +
            '\n',
        );
        return 1;
      }
    }
    for (const name of Object.keys(aliasRequired)) {
      try {
        const help = await commandOutput(process.execPath, [cliPath, 'help', name], root);
        if (!help.includes('Usage:')) throw new Error('usage line missing');
      } catch (error) {
        process.stderr.write(
          'Packaged CLI alias help failed for ' +
            name +
            ': ' +
            (error instanceof Error ? error.message : String(error)) +
            '\n',
        );
        return 1;
      }
    }
    try {
      const version = await commandOutput(process.execPath, [cliPath, '--version'], root);
      if (!version.startsWith('dw-toolbox ')) throw new Error('version line missing');
    } catch (error) {
      process.stderr.write(
        'Packaged CLI version route failed: ' +
          (error instanceof Error ? error.message : String(error)) +
          '\n',
      );
      return 1;
    }
    process.stdout.write(
      'Packaged CLI self-test PASSED (' +
        required.length +
        ' command help routes, ' +
        Object.keys(aliasRequired).length +
        ' alias help routes).\n',
    );
    return 0;
  }
  const source = await readFile(sourcePath, 'utf8');
  const routesStart = source.indexOf('const routes:');
  const routesOpen = routesStart >= 0 ? source.indexOf('{', routesStart) : -1;

  let routesClose = -1;
  if (routesOpen >= 0) {
    let depth = 0;
    for (let i = routesOpen; i < source.length; i++) {
      if (source[i] === '{') depth++;
      if (source[i] === '}') {
        depth--;
        if (depth === 0) {
          routesClose = i;
          break;
        }
      }
    }
  }

  if (routesOpen < 0 || routesClose < 0) {
    process.stderr.write('Could not locate CLI routes object.\n');
    return 1;
  }

  const routesSource = source.slice(routesOpen + 1, routesClose);
  const registered = new Set(
    [...routesSource.matchAll(/^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/gm)].map(
      (match) => match[1] ?? match[2] ?? match[3],
    ),
  );

  const missing = required.filter((name) =>
    name === 'git sync' ? !/command\s*===\s*['"]git sync['"]/.test(source) : !registered.has(name),
  );

  if (missing.length) {
    process.stderr.write('Missing CLI routes: ' + missing.join(', ') + '\n');
    return 1;
  }
  const missingAliases = Object.entries(aliasRequired).filter(([oldName, canonical]) => {
    const pattern = new RegExp("(?:'" + oldName + "'|" + oldName + ")\\s*:\\s*'" + canonical + "'");
    return !pattern.test(source);
  });
  if (missingAliases.length) {
    process.stderr.write(
      'Missing CLI aliases: ' +
        missingAliases.map(([oldName, canonical]) => oldName + ' -> ' + canonical).join(', ') +
        '\n',
    );
    return 1;
  }
  if (!/['"]--version['"]/.test(source)) {
    process.stderr.write('Missing CLI version route: dw --version\n');
    return 1;
  }
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  for (const name of ['build', 'typecheck', 'test', 'check', 'audit'])
    if (!pkg.scripts?.[name]) {
      process.stderr.write('Missing npm script: ' + name + '\n');
      return 1;
    }
  process.stdout.write(
    'All ' +
      required.length +
      ' canonical command names are registered; old one-word names remain as permanent aliases (dw help aliases).\n',
  );
  for (const suite of ['integration', 'hardening'] as const) {
    const code = await runToolkitSuite(suite);
    if (code !== 0) return code;
  }
  process.stdout.write('DW Toolbox TypeScript self-test PASSED.\n');
  return 0;
}
