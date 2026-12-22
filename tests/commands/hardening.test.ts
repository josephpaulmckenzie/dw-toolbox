import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanupPreview, cleanupSafe, piHealth } from '../../src/commands/system.js';
import { verifyCommand, noVncCommand, mcpCommand } from '../../src/commands/special.js';
describe('cleanup safety boundaries', () => {
  it('distinguishes absent cache paths from unsafe symlinks in the preview', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-preview-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-outside-'));
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await symlink(outside, path.join(root, '.pytest_cache'));
      await cleanupPreview(root);
      const output = spy.mock.calls.map((call) => String(call[0])).join('');
      expect(output).toContain('[absent] tests/e2e/__pycache__');
      expect(output).toContain('[unsafe path skipped] .pytest_cache');
      expect(output).toContain('This deliberately excludes .tmp');
    } finally {
      spy.mockRestore();
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not remove anything without explicit confirmation', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-'));
    try {
      const f = path.join(root, '.pytest_cache');
      await mkdir(f);
      await writeFile(path.join(f, 'keep'), 'keep');
      await cleanupSafe(root, false);
      await expect(
        import('node:fs/promises').then((fs) => fs.readFile(path.join(f, 'keep'), 'utf8')),
      ).resolves.toBe('keep');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('removes only explicitly eligible cache directories after confirmation', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-'));
    try {
      const cache = path.join(root, '.pytest_cache'),
        uploads = path.join(root, 'uploads');
      await mkdir(cache);
      await mkdir(uploads);
      await writeFile(path.join(cache, 'cache'), 'discard');
      await writeFile(path.join(uploads, 'keep'), 'preserve');
      await cleanupSafe(root, true);
      await expect(import('node:fs/promises').then((fs) => fs.access(cache))).rejects.toThrow();
      await expect(
        import('node:fs/promises').then((fs) => fs.readFile(path.join(uploads, 'keep'), 'utf8')),
      ).resolves.toBe('preserve');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('does not follow an eligible cache symlink outside the project', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'cv-outside-'));
    try {
      await writeFile(path.join(outside, 'keep'), 'preserve');
      await symlink(outside, path.join(root, '.pytest_cache'));
      await cleanupSafe(root, true);
      await expect(
        import('node:fs/promises').then((fs) => fs.readFile(path.join(outside, 'keep'), 'utf8')),
      ).resolves.toBe('preserve');
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
  it('does not traverse a symlinked parent directory during cleanup', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-cleanup-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'cv-outside-'));
    try {
      const externalCache = path.join(outside, 'tests', 'e2e', '__pycache__');
      await mkdir(externalCache, { recursive: true });
      await writeFile(path.join(externalCache, 'keep'), 'preserve');
      await symlink(path.join(outside, 'tests'), path.join(root, 'tests'));
      await cleanupSafe(root, true);
      await expect(
        import('node:fs/promises').then((fs) =>
          fs.readFile(path.join(externalCache, 'keep'), 'utf8'),
        ),
      ).resolves.toBe('preserve');
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
describe('Raspberry Pi health command', { timeout: 30_000 }, () => {
  it('sends the read-only diagnostic script to remote bash stdin', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-pi-health-'));
    const bin = path.join(root, 'bin');
    const capture = path.join(root, 'remote-script.txt');
    const oldPath = process.env.PATH;
    const oldCapture = process.env.CV_PI_SCRIPT_CAPTURE;
    try {
      await mkdir(bin);
      const ssh = path.join(bin, 'ssh');
      await writeFile(ssh, '#!/bin/sh\ncat > "$CV_PI_SCRIPT_CAPTURE"\n');
      await (await import('node:fs/promises')).chmod(ssh, 0o755);
      process.env.PATH = bin + path.delimiter + (oldPath ?? '');
      process.env.CV_PI_SCRIPT_CAPTURE = capture;
      await expect(piHealth('joe@raspberry-pi')).resolves.toBe(0);
      await expect(piHealth('-v@raspberry-pi')).rejects.toThrow(
        'Usage: dw pi-health user@raspberry-pi-host',
      );
      const remoteScript = await (await import('node:fs/promises')).readFile(capture, 'utf8');
      expect(remoteScript).toContain('hostname');
      expect(remoteScript).toContain('systemctl is-active motion');
      expect(remoteScript).toContain('tailscale status');
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      if (oldCapture === undefined) delete process.env.CV_PI_SCRIPT_CAPTURE;
      else process.env.CV_PI_SCRIPT_CAPTURE = oldCapture;
      await rm(root, { recursive: true, force: true });
    }
  });
});
describe('verification option safety', { timeout: 30_000 }, () => {
  it('rejects unsupported browsers before invoking Docker', async () => {
    await expect(verifyCommand(['--browser', 'safari'])).rejects.toThrow('Invalid browser');
  });
  it('rejects all-disabled verification', async () => {
    await expect(verifyCommand(['--skip-check', '--skip-build', '--skip-e2e'])).rejects.toThrow(
      'All verification tasks are disabled',
    );
  });
  it('requires HTTPS staging base URL', async () => {
    const prior = process.env.STAGING_BASE_URL;
    delete process.env.STAGING_BASE_URL;
    try {
      await expect(verifyCommand(['--staging-smoke'])).rejects.toThrow('STAGING_BASE_URL');
    } finally {
      if (prior !== undefined) process.env.STAGING_BASE_URL = prior;
    }
  });
  it('builds and invokes the pinned Linux verifier through mocked Colima/Docker', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-verify-run-'));
    const home = path.join(root, 'home'),
      bin = path.join(root, 'bin'),
      project = path.join(root, 'project'),
      log = path.join(root, 'calls.log');
    const oldHome = process.env.HOME,
      oldPath = process.env.PATH;
    try {
      await mkdir(bin, { recursive: true });
      await mkdir(project, { recursive: true });
      await writeFile(
        path.join(project, 'package.json'),
        JSON.stringify({
          scripts: {
            check: 'true',
            'check:lambda-web': 'true',
            'test:e2e': 'true',
            'test:staging:smoke': 'true',
          },
        }),
      );
      await writeFile(path.join(project, 'package-lock.json'), '{}');
      await writeFile(path.join(project, 'requirements-e2e.txt'), 'playwright==1.65.2');
      await writeFile(log, '');
      const mock = async (name: string, body: string) => {
        const f = path.join(bin, name);
        await writeFile(
          f,
          "#!/bin/sh\nprintf '" + name + ' %s\n\' "$*" >> \'' + log + "'\n" + body + '\n',
        );
        await (await import('node:fs/promises')).chmod(f, 0o755);
      };
      await mock('colima', 'exit 0');
      await mock('docker', 'exit 0');
      process.env.HOME = home;
      process.env.PATH = bin + path.delimiter + oldPath;
      expect(await verifyCommand([project, '--skip-build', '--skip-e2e'])).toBe(0);
      const calls = await (await import('node:fs/promises')).readFile(log, 'utf8');
      expect(calls).toContain('docker --context colima build');
      expect(calls).toContain('docker --context colima run');
      const dockerfile = await (
        await import('node:fs/promises')
      ).readFile(path.join(home, 'Library/Caches/cv-toolkit/verify-image/Dockerfile'), 'utf8');
      expect(dockerfile).toContain('FROM ubuntu:24.04');
      expect(dockerfile).toContain('NODE_VERSION=24.22.0');
      expect(dockerfile).toContain('PLAYWRIGHT_VERSION=1.65.2');
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
  it('replaces a symlinked saved project setting without modifying its target', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-verify-symlink-'));
    const cfg = path.join(root, 'config');
    const project = path.join(root, 'project');
    const outside = path.join(root, 'outside.txt');
    const saved = path.join(cfg, 'collectors-vault/project-dir');
    const old = process.env.XDG_CONFIG_HOME;
    try {
      await mkdir(path.dirname(saved), { recursive: true });
      await mkdir(project);
      await writeFile(path.join(project, 'package.json'), '{}');
      await writeFile(path.join(project, 'package-lock.json'), '{}');
      await writeFile(path.join(project, 'requirements-e2e.txt'), 'playwright==1.65.2');
      await writeFile(outside, 'preserve this file');
      await symlink(outside, saved);
      process.env.XDG_CONFIG_HOME = cfg;
      await expect(verifyCommand(['--set-project', project])).resolves.toBe(0);
      await expect((await import('node:fs/promises')).readFile(outside, 'utf8')).resolves.toBe(
        'preserve this file',
      );
      const savedStat = await (await import('node:fs/promises')).lstat(saved);
      expect(savedStat.isSymbolicLink()).toBe(false);
      expect(savedStat.isFile()).toBe(true);
      await expect((await import('node:fs/promises')).readFile(saved, 'utf8')).resolves.toContain(
        project,
      );
    } finally {
      if (old === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = old;
      await rm(root, { recursive: true, force: true });
    }
  });
  it('saves a validated project path with private permissions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-verify-'));
    const cfg = await mkdtemp(path.join(tmpdir(), 'cv-config-'));
    const old = process.env.XDG_CONFIG_HOME;
    try {
      await writeFile(path.join(root, 'package.json'), '{}');
      await writeFile(path.join(root, 'package-lock.json'), '{}');
      await writeFile(path.join(root, 'requirements-e2e.txt'), 'playwright==1.65.2');
      process.env.XDG_CONFIG_HOME = cfg;
      expect(await verifyCommand(['--set-project', root])).toBe(0);
      const saved = path.join(cfg, 'collectors-vault/project-dir');
      await expect((await import('node:fs/promises')).readFile(saved, 'utf8')).resolves.toContain(
        root,
      );
      expect((await stat(saved)).mode & 0o777).toBe(0o600);
    } finally {
      if (old === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = old;
      await rm(root, { recursive: true, force: true });
      await rm(cfg, { recursive: true, force: true });
    }
  });
});
describe('MCP lifecycle command', { timeout: 30_000 }, () => {
  it('rejects missing or unknown actions with usage status 2', async () => {
    await expect(mcpCommand([])).resolves.toBe(2);
    await expect(mcpCommand(['launch'])).resolves.toBe(2);
    await expect(mcpCommand(['start', 'extra'])).resolves.toBe(2);
  });
  it('reports MCP server and tunnel process IDs without launching either', async () => {
    const bin = await mkdtemp(path.join(tmpdir(), 'cv-mcp-bin-'));
    const old = process.env.PATH;
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const ps = path.join(bin, 'ps');
      await writeFile(
        ps,
        "#!/bin/sh\nprintf '%s\n' '111 /opt/node /chatgpt-mac-terminal-mcp/dist/server.js' '222 /Users/test/bin/tunnel-client run --profile collectors-vault-mac'\nexit 0\n",
      );
      await (await import('node:fs/promises')).chmod(ps, 0o755);
      process.env.PATH = bin + path.delimiter + (old ?? '');
      expect(await mcpCommand(['status'])).toBe(0);
      const output = spy.mock.calls.map((x) => String(x[0])).join('');
      expect(output).toContain('\nMCP SERVICE STATUS\n');
      expect(output).toContain('  [RUNNING] MCP server   PID(s): 111');
      expect(output).toContain('  [RUNNING] Tunnel       PID(s): 222');
      expect(output).toContain('The live log viewer runs in its own Terminal tab.');
    } finally {
      spy.mockRestore();
      if (old === undefined) delete process.env.PATH;
      else process.env.PATH = old;
      await rm(bin, { recursive: true, force: true });
    }
  }, 20_000);
  it('starts the established MCP launcher without changing its behavior', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'cv-mcp-'));
    const old = process.env.HOME;
    try {
      const bin = path.join(home, 'bin');
      await mkdir(bin);
      const log = path.join(home, 'calls');
      await writeFile(path.join(bin, 'cv-mcp'), '#!/bin/bash\nprintf start > ' + log + '\n');
      await (await import('node:fs/promises')).chmod(path.join(bin, 'cv-mcp'), 0o755);
      process.env.HOME = home;
      expect(await mcpCommand(['start'])).toBe(0);
      await expect((await import('node:fs/promises')).readFile(log, 'utf8')).resolves.toBe('start');
    } finally {
      if (old === undefined) delete process.env.HOME;
      else process.env.HOME = old;
      await rm(home, { recursive: true, force: true });
    }
  });
});
describe('noVNC local config safety', () => {
  it('redacts every .env value and omits comment text from config output', async () => {
    const lab = await mkdtemp(path.join(tmpdir(), 'cv-novnc-'));
    const old = process.env.CV_NOVNC_LAB_DIR;
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await writeFile(path.join(lab, 'compose.yaml'), 'services: {}');
      await writeFile(
        path.join(lab, '.env'),
        'NOVNC_PORT=6080\n  VNC_PASSWORD=do-not-leak\nAPI_TOKEN=also-secret\n# COMMENT_SECRET=comment-secret\n',
      );
      process.env.CV_NOVNC_LAB_DIR = lab;
      await noVncCommand(['config']);
      const output = spy.mock.calls.map((x) => String(x[0])).join('');
      expect(output).toContain('NOVNC_PORT=[REDACTED]');
      expect(output).toContain('VNC_PASSWORD=[REDACTED]');
      expect(output).toContain('API_TOKEN=[REDACTED]');
      expect(output).not.toContain('6080');
      expect(output).not.toContain('do-not-leak');
      expect(output).not.toContain('also-secret');
      expect(output).not.toContain('comment-secret');
      expect(output).not.toContain('compose-secret');
      expect(output).not.toContain('compose-token');
    } finally {
      spy.mockRestore();
      if (old === undefined) delete process.env.CV_NOVNC_LAB_DIR;
      else process.env.CV_NOVNC_LAB_DIR = old;
      await rm(lab, { recursive: true, force: true });
    }
  });
  it('rejects an invalid port before opening a browser', async () => {
    const lab = await mkdtemp(path.join(tmpdir(), 'cv-novnc-'));
    const old = process.env.CV_NOVNC_LAB_DIR;
    try {
      await writeFile(path.join(lab, 'compose.yaml'), 'services: {}');
      await writeFile(path.join(lab, '.env'), 'NOVNC_PORT=70000\n');
      process.env.CV_NOVNC_LAB_DIR = lab;
      await expect(noVncCommand(['open'])).rejects.toThrow('not a valid TCP port');
    } finally {
      if (old === undefined) delete process.env.CV_NOVNC_LAB_DIR;
      else process.env.CV_NOVNC_LAB_DIR = old;
      await rm(lab, { recursive: true, force: true });
    }
  });
});
