import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DeviceNodeSchema,
  WorkerJobResultSchema,
  WsClientMessageSchema,
  type CliProviderAdapter,
  type WsClientMessage,
} from '@dynamic/protocol';
import {
  assertValidRepoRelativePath,
  computeCpuPercentFromDeltas,
  detectLineEnding,
  discoverNodeCapabilities,
  execRun,
  fsGlob,
  fsPatch,
  fsRead,
  gitCommit,
  gitDiff,
  gitStatus,
  gitWorktreeCreate,
  gitWorktreeRemove,
  listWorkspaceChanges,
  prepareWorkspace,
  removeWorkspace,
  normalizeLineEndings,
  normalizeToPosix,
  parsePosixDfOutput,
  parseWindowsLogicalDisksJson,
  PathTraversalError,
  resetCpuSampleBaseline,
  resolveSafeRepoPath,
  resolveWorkerConfigFromEnv,
  sampleDiskVolumes,
  sampleSystemMetrics,
  toRepoRelativePosix,
  WorkerCliRunner,
  WorkerDaemon,
  type WorkerWebSocketLike,
} from '../src/index.js';

const tempDirs: string[] = [];

async function createTempDir(prefix = 'dynamic-worker-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

class MockWorkerSocket implements WorkerWebSocketLike {
  readyState = 0; // CONNECTING
  readonly sent: WsClientMessage[] = [];
  closed = false;

  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  addEventListener(type: string, listener: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  send(data: string): void {
    const parsed = WsClientMessageSchema.parse(JSON.parse(data));
    this.sent.push(parsed);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3; // CLOSED
    this.emit('close', { code, reason });
  }

  simulateOpen(): void {
    this.readyState = 1; // OPEN
    this.emit('open');
  }

  simulateServerMessage(msg: unknown): void {
    this.emit('message', { data: JSON.stringify(msg) });
  }

  simulateDrop(code = 1006): void {
    this.readyState = 3;
    this.emit('close', { code, reason: 'network drop' });
  }

  private emit(type: string, payload?: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      fn(payload);
    }
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 20,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('path-utils: Cross-platform POSIX normalization & traversal defense', () => {
  it('normalizes Windows backslashes and POSIX paths safely inside repoRoot', () => {
    const root = path.resolve(os.tmpdir(), 'dynamic-repo-root');
    expect(normalizeToPosix('src\\app\\Home.tsx')).toBe('src/app/Home.tsx');
    expect(assertValidRepoRelativePath('src\\app\\..\\components/Button.tsx')).toBe(
      'src/components/Button.tsx',
    );

    const nativeFromPosix = resolveSafeRepoPath(root, 'src/app/Home.tsx');
    const nativeFromWin = resolveSafeRepoPath(root, 'src\\app\\Home.tsx');
    expect(nativeFromPosix).toBe(path.join(root, 'src', 'app', 'Home.tsx'));
    expect(nativeFromWin).toBe(nativeFromPosix);

    expect(toRepoRelativePosix(root, nativeFromPosix)).toBe('src/app/Home.tsx');
  });

  it('rejects path traversal, absolute paths, drive letters, UNC paths, and null bytes', () => {
    const root = path.resolve(os.tmpdir(), 'dynamic-repo-root');
    const forbiddenInputs = [
      '../secret.txt',
      'src/../../etc/passwd',
      '..\\..\\Windows\\win.ini',
      '/etc/passwd',
      '\\Windows\\System32',
      'C:\\Users\\admin\\.ssh\\id_rsa',
      'D:/Dynamic/secret',
      'C:relative-drive.txt',
      '\\\\server\\share\\file.txt',
      '//server/share/file.txt',
      'src/file\0.ts',
      '',
    ];

    for (const bad of forbiddenInputs) {
      expect(() => resolveSafeRepoPath(root, bad), `Expected rejection for "${bad}"`).toThrow(
        PathTraversalError,
      );
    }

    expect(() => toRepoRelativePosix(root, path.resolve(root, '..', 'outside.txt'))).toThrow(
      PathTraversalError,
    );
  });

  it('detects and normalizes LF / CRLF line endings', () => {
    expect(detectLineEnding('a\nb\nc')).toBe('lf');
    expect(detectLineEnding('a\r\nb\r\nc')).toBe('crlf');
    expect(detectLineEnding('a\r\nb\nc')).toBe('mixed');
    expect(detectLineEnding('single-line')).toBe('none');

    expect(normalizeLineEndings('a\r\nb\rc\n', 'lf')).toBe('a\nb\nc\n');
    expect(normalizeLineEndings('a\nb\n', 'crlf')).toBe('a\r\nb\r\n');
  });
});

describe('primitives/fs: fsRead, fsPatch, fsGlob', () => {
  it('reads, patches (replace, search-replace, line-range, unified diff), and globs safely', async () => {
    const root = await createTempDir();

    // Create nested file via fsPatch replace
    const created = await fsPatch(root, 'src/app/Home.tsx', {
      mode: 'replace',
      content: 'export const title = "Hello";\nexport const count = 1;\nexport const ready = false;\n',
      createIfMissing: true,
    });
    expect(created.ok).toBe(true);
    expect(created.created).toBe(true);
    expect(created.path).toBe('src/app/Home.tsx');

    // Full read & ranged read
    const fullRead = await fsRead(root, 'src/app/Home.tsx');
    expect(fullRead.totalLines).toBe(4);
    expect(fullRead.content).toContain('export const title = "Hello";');

    const ranged = await fsRead(root, 'src/app/Home.tsx', { startLine: 2, endLine: 3 });
    expect(ranged.startLine).toBe(2);
    expect(ranged.endLine).toBe(3);
    expect(ranged.content).toBe('export const count = 1;\nexport const ready = false;');

    // Search-replace patch
    const patched = await fsPatch(root, 'src/app/Home.tsx', {
      mode: 'search-replace',
      edits: [{ search: 'ready = false', replace: 'ready = true' }],
    });
    expect(patched.ok).toBe(true);
    expect(patched.diff.some((d) => d.kind === 'add' && d.code.includes('ready = true'))).toBe(true);

    // Unified diff patch
    const unified = [
      '@@ -1,3 +1,3 @@',
      ' export const title = "Hello";',
      '-export const count = 1;',
      '+export const count = 42;',
      ' export const ready = true;',
    ].join('\n');
    await fsPatch(root, 'src/app/Home.tsx', { mode: 'unified', diff: unified });

    const afterUnified = await fsRead(root, 'src/app/Home.tsx');
    expect(afterUnified.content).toContain('export const count = 42;');

    // Glob
    await fsPatch(root, 'src/utils/math.ts', 'export const add = (a: number, b: number) => a + b;\n');
    await fsPatch(root, 'node_modules/pkg/index.js', 'module.exports = {};\n');

    const tsFiles = await fsGlob(root, 'src/**/*.{ts,tsx}');
    expect(tsFiles).toEqual(['src/app/Home.tsx', 'src/utils/math.ts']);

    // Traversal rejection
    await expect(fsRead(root, '../outside.txt')).rejects.toThrow(PathTraversalError);
    await expect(fsPatch(root, '../outside.txt', 'nope')).rejects.toThrow(PathTraversalError);
    await expect(fsGlob(root, '../**/*')).rejects.toThrow(PathTraversalError);
  });

  it('writes atomically via temp file + rename without leaving .tmp artifacts and blocks symlink escapes', async () => {
    const root = await createTempDir('dynamic-atomic-');
    const outsideDir = await createTempDir('dynamic-outside-');
    const outsideFile = path.join(outsideDir, 'secret.txt');
    await fs.writeFile(outsideFile, 'top-secret\n', 'utf8');

    // Atomic create + overwrite should leave zero stray .tmp files
    await fsPatch(root, 'config.json', '{"version":1}\n');
    await fsPatch(root, 'config.json', '{"version":2}\n');
    const entries = await fs.readdir(root);
    expect(entries).toEqual(['config.json']);
    expect((await fsRead(root, 'config.json')).content).toBe('{"version":2}\n');

    // Symlink / junction pointing outside repoRoot must be blocked by realpathSync check
    const linkDir = path.join(root, 'escaped-dir');
    let symlinkCreated = false;
    try {
      await fs.symlink(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    if (symlinkCreated) {
      await expect(fsRead(root, 'escaped-dir/secret.txt')).rejects.toThrow(PathTraversalError);
      await expect(fsPatch(root, 'escaped-dir/secret.txt', 'overwrite')).rejects.toThrow(
        PathTraversalError,
      );
    }
  });
});

describe('primitives/git: status, diff, commit, worktree', () => {
  it('runs real local git status, diff, commit, worktree create & remove cleanly', async () => {
    const repo = await createTempDir('dynamic-git-test-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'Dynamic Tester'], { cwd: repo, windowsHide: true });
    execFileSync('git', ['config', 'user.email', 'tester@dynamic.local'], { cwd: repo, windowsHide: true });

    await fsPatch(repo, 'README.md', '# Dynamic Test\nline 2\n');
    const c1 = await gitCommit(repo, 'initial commit', { stageAll: true });
    expect(c1.ok).toBe(true);
    expect(c1.commitHash).toBeTruthy();

    await fsPatch(repo, 'README.md', '# Dynamic Test\nline 2 updated\nline 3\n');
    const status = await gitStatus(repo);
    expect(status.ok).toBe(true);
    expect(status.branch).toBe('main');
    expect(status.clean).toBe(false);
    expect(status.unstaged.map((e) => e.path)).toContain('README.md');

    const diff = await gitDiff(repo);
    expect(diff.ok).toBe(true);
    expect(diff.totalAdd).toBeGreaterThanOrEqual(2);
    expect(diff.files.some((f) => f.path === 'README.md')).toBe(true);

    const c2 = await gitCommit(repo, 'update readme', { paths: ['README.md'] });
    expect(c2.ok).toBe(true);

    // Worktree create & remove
    const wtDir = path.join(await createTempDir('dynamic-wt-parent-'), 'wt-feat');
    const wtCreate = await gitWorktreeCreate(repo, 'agent/test-branch', wtDir);
    expect(wtCreate.ok).toBe(true);
    expect(wtCreate.branch).toBe('agent/test-branch');
    expect(wtCreate.headCommit).toBe(c2.commitHash);

    const wtRead = await fsRead(wtDir, 'README.md');
    expect(wtRead.content).toContain('line 2 updated');

    const wtRemove = await gitWorktreeRemove(repo, wtDir, { force: true });
    expect(wtRemove.ok).toBe(true);
  }, 15_000);
});

describe('primitives/exec: cross-platform execRun', () => {
  it('executes a real command on the current OS and streams stdout', async () => {
    const chunks: string[] = [];
    const res = await execRun({
      command: process.execPath,
      args: ['-e', 'console.log("dynamic-worker-ok"); console.error("warn-line");'],
      onData: (chunk) => chunks.push(`${chunk.stream}:${chunk.data}`),
    });

    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe('dynamic-worker-ok');
    expect(res.stderr.trim()).toBe('warn-line');
    expect(chunks.some((c) => c.includes('dynamic-worker-ok'))).toBe(true);
  }, 15_000);

  it('aborts a long-running command via AbortSignal', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120);

    const res = await execRun({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => console.log("late"), 10000);'],
      signal: controller.signal,
    });
    clearTimeout(timer);

    expect(res.ok).toBe(false);
    expect(res.aborted).toBe(true);
  }, 15_000);

  it('truncates multi-byte UTF-8 CJK output cleanly without garbled replacement characters', async () => {
    const res = await execRun({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("你好世界动态代码平台测试输出")'],
      maxOutputBytes: 10, // 3 UTF-8 bytes per CJK char -> fits exactly 3 chars (9 bytes), not a broken 4th char
    });
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.stdout).toBe('你好世');
    expect(res.stdout).not.toContain('\uFFFD');
  }, 15_000);
});

describe('capabilities: multi-disk parsing & node discovery', () => {
  it('computes CPU usage percentage from delta ticks instead of cumulative boot average', () => {
    // Cumulative since boot would be 1750 / 11000 = 16%, but delta is 750 / 1000 = 75%!
    expect(
      computeCpuPercentFromDeltas({ busy: 1000, total: 10_000 }, { busy: 1750, total: 11_000 }),
    ).toBe(75);
    expect(
      computeCpuPercentFromDeltas({ busy: 5000, total: 20_000 }, { busy: 5000, total: 21_000 }),
    ).toBe(0);
    expect(
      computeCpuPercentFromDeltas({ busy: 100, total: 500 }, { busy: 100, total: 500 }),
    ).toBe(0);

    resetCpuSampleBaseline();
    const first = sampleSystemMetrics();
    const second = sampleSystemMetrics();
    expect(first.cpu).toBeGreaterThanOrEqual(0);
    expect(first.cpu).toBeLessThanOrEqual(100);
    expect(second.cpu).toBeGreaterThanOrEqual(0);
    expect(second.cpu).toBeLessThanOrEqual(100);
  });

  it('parses Windows multi-drive JSON arrays and single-object responses accurately', () => {
    const gb = 1024 ** 3;
    // Multi-partition 3 TB Windows PC (unsorted input -> sorted by drive letter)
    const multiJson = JSON.stringify([
      {
        DeviceID: 'E:',
        VolumeName: 'Games',
        Size: 1024 * gb,
        FreeSpace: 400 * gb,
      },
      {
        DeviceID: 'C:',
        VolumeName: 'Windows',
        Size: 512 * gb,
        FreeSpace: 212 * gb,
      },
      {
        DeviceID: 'D:',
        VolumeName: '',
        Size: 1536 * gb,
        FreeSpace: 1000 * gb,
      },
      {
        DeviceID: 'Z:',
        VolumeName: 'EmptyCD',
        Size: 0,
        FreeSpace: 0,
      },
    ]);

    const parsedMulti = parseWindowsLogicalDisksJson(multiJson);
    expect(parsedMulti).not.toBeNull();
    expect(parsedMulti!.diskGb).toEqual([1460, 3072]);
    expect(parsedMulti!.diskVolumes).toEqual([
      { mount: 'C:', label: 'Windows', usedGb: 300, totalGb: 512 },
      { mount: 'D:', usedGb: 536, totalGb: 1536 },
      { mount: 'E:', label: 'Games', usedGb: 624, totalGb: 1024 },
    ]);

    // Single-drive PowerShell ConvertTo-Json bare object response
    const singleJson = JSON.stringify({
      DeviceID: 'c:',
      VolumeName: 'OS',
      Size: 500 * gb,
      FreeSpace: 125 * gb,
    });
    const parsedSingle = parseWindowsLogicalDisksJson(singleJson);
    expect(parsedSingle).not.toBeNull();
    expect(parsedSingle!.diskGb).toEqual([375, 500]);
    expect(parsedSingle!.diskVolumes).toEqual([
      { mount: 'C:', label: 'OS', usedGb: 375, totalGb: 500 },
    ]);
  });

  it('parses POSIX df -kP output for Linux and macOS, filtering virtual mounts and deduplicating devices', () => {
    const linuxDf = [
      'Filesystem     1024-blocks      Used Available Capacity Mounted on',
      'udev               8192000         0   8192000       0% /dev',
      'tmpfs              1638400      2048   1636352       1% /run',
      '/dev/nvme0n1p2   524288000 209715200 314572800      40% /',
      '/dev/nvme0n1p2   524288000 209715200 314572800      40% /var/lib/docker',
      '/dev/loop0          102400    102400         0     100% /snap/core/1',
      '/dev/sda1       1048576000 314572800 734003200      30% /mnt/Data',
      'overlay          524288000 209715200 314572800      40% /var/lib/docker/overlay2',
    ].join('\n');

    const parsedLinux = parsePosixDfOutput(linuxDf, 'linux');
    expect(parsedLinux).not.toBeNull();
    expect(parsedLinux!.diskGb).toEqual([500, 1500]);
    expect(parsedLinux!.diskVolumes).toEqual([
      { mount: '/', usedGb: 200, totalGb: 500 },
      { mount: '/mnt/Data', label: 'Data', usedGb: 300, totalGb: 1000 },
    ]);

    const macDf = [
      'Filesystem       1024-blocks      Used Available Capacity Mounted on',
      '/dev/disk3s1s1     524288000  20971520 209715200      10% /',
      'devfs                    200       200         0     100% /dev',
      '/dev/disk3s5       524288000 280000000 209715200      57% /System/Volumes/Data',
      '/dev/disk3s6       524288000   1048576 209715200       1% /System/Volumes/VM',
      'map auto_home              0         0         0     100% /System/Volumes/Data/home',
      '/dev/disk4s1      1048576000 419430400 629145600      40% /Volumes/External SSD',
    ].join('\n');

    const parsedMac = parsePosixDfOutput(macDf, 'darwin');
    expect(parsedMac).not.toBeNull();
    expect(parsedMac!.diskVolumes).toEqual([
      { mount: '/', usedGb: 300, totalGb: 500 },
      { mount: '/Volumes/External SSD', label: 'External SSD', usedGb: 400, totalGb: 1000 },
    ]);
    expect(parsedMac!.diskGb).toEqual([700, 1500]);
  });

  it('samples real local host disks and discovers OS, arch, host metrics, local CLIs, and real CLI auth status', async () => {
    const diskAgg = await sampleDiskVolumes();
    expect(diskAgg.diskGb[1]).toBeGreaterThan(0);
    expect(diskAgg.diskGb[0]).toBeGreaterThanOrEqual(0);
    expect(diskAgg.diskGb[0]).toBeLessThanOrEqual(diskAgg.diskGb[1]);
    expect(diskAgg.diskVolumes.length).toBeGreaterThanOrEqual(1);
    for (const vol of diskAgg.diskVolumes) {
      expect(vol.mount.length).toBeGreaterThan(0);
      expect(vol.totalGb).toBeGreaterThan(0);
      expect(vol.usedGb).toBeGreaterThanOrEqual(0);
    }

    const discovered = await discoverNodeCapabilities({
      workerId: 'test-node-1',
      workerName: 'Test Node',
      cliTimeoutMs: 2500,
      skipTailscale: true,
    });

    expect(() => DeviceNodeSchema.parse(discovered.device)).not.toThrow();
    expect(discovered.device.id).toBe('test-node-1');
    expect(['macos', 'windows', 'linux']).toContain(discovered.device.os);
    expect(discovered.device.arch).toBe(os.arch());
    expect(discovered.device.capabilities).toContain('fs');
    expect(discovered.device.capabilities).toContain('git');
    expect(discovered.device.capabilities).toContain('exec');
    expect(discovered.device.mem[1]).toBeGreaterThan(0);
    expect(discovered.device.disk[1]).toBeGreaterThan(0);
    expect(discovered.device.diskVolumes?.length).toBeGreaterThanOrEqual(1);

    // Real CLI account status attached onto DeviceNode
    expect(Array.isArray(discovered.cliAccounts)).toBe(true);
    expect(discovered.device.cliAccounts).toEqual(discovered.cliAccounts);
    const probedProviders = discovered.cliAccounts.map((a) => a.provider);
    expect(probedProviders).toEqual(
      expect.arrayContaining(['claude', 'codex', 'antigravity', 'github']),
    );

    // Unauthenticated probed AI CLIs must never be reported in cliProviders
    for (const acc of discovered.cliAccounts) {
      if (
        acc.provider === 'claude' ||
        acc.provider === 'codex' ||
        acc.provider === 'antigravity'
      ) {
        if (acc.authenticated) {
          expect(discovered.device.cliProviders).toContain(acc.provider);
        } else {
          expect(discovered.device.cliProviders).not.toContain(acc.provider);
        }
      }
    }
  }, 20_000);
});

describe('WorkerDaemon: WebSocket RPC dispatch, explicit sandbox opt-in, reconnect & env config', () => {
  it('resolves Hub URL and isolation config from environment variables', () => {
    const devCfg = resolveWorkerConfigFromEnv({
      DYNAMIC_PORT: '5174',
      DYNAMIC_WORKER_TOKEN: 'dev-secret',
      DYNAMIC_WORKER_ID: 'win-dev-1',
    });
    expect(devCfg.hubUrl).toBe('ws://127.0.0.1:5174/ws/worker');
    expect(devCfg.token).toBe('dev-secret');
    expect(devCfg.workerId).toBe('win-dev-1');

    const explicitCfg = resolveWorkerConfigFromEnv({
      DYNAMIC_HUB_URL: 'wss://dynamic.tailnet.ts.net/ws/worker',
      DYNAMIC_PORT: '5174',
    });
    expect(explicitCfg.hubUrl).toBe('wss://dynamic.tailnet.ts.net/ws/worker');
  });

  it('registers on connect and executes fs.read, exec.run, explicit sandbox cli.turn, and rejects missing native CLI', async () => {
    const root = await createTempDir('dynamic-daemon-');
    await fsPatch(root, 'hello.txt', 'hello from worker test\n');

    const sockets: MockWorkerSocket[] = [];

    // Mock an unavailable native `claude` driver so we verify ZERO silent fallback to sandbox
    const missingClaudeDriver: CliProviderAdapter = {
      provider: 'claude',
      probe: async () => ({
        provider: 'claude',
        installed: false,
        supportsStreaming: true,
        supportsResume: true,
        supportsAcp: false,
        defaultSandbox: 'workspace-write',
      }),
      runTurn: async () => {
        throw new Error('Should never run when probe().installed === false');
      },
    };

    const cliRunner = new WorkerCliRunner({
      gatewayOptions: {
        drivers: { claude: missingClaudeDriver },
      },
      sandboxStepDelayMs: 0,
    });

    const daemon = new WorkerDaemon({
      hubUrl: 'ws://127.0.0.1:5173/ws/worker',
      token: 'tok-test-123',
      workerId: 'worker-test-node',
      defaultCwd: root,
      reconnectInitialDelayMs: 60,
      reconnectMaxDelayMs: 240,
      heartbeatIntervalMs: 60_000,
      cliRunner,
      capabilitiesOptions: {
        skipTailscale: true,
        skipCliAccounts: true,
        cliTimeoutMs: 1000,
      },
      transportFactory: () => {
        const sock = new MockWorkerSocket();
        sockets.push(sock);
        return sock;
      },
    });

    await daemon.start();
    expect(sockets).toHaveLength(1);
    const sock = sockets[0];
    sock.simulateOpen();

    // 1. Registered capabilities with token & diskVolumes, plus heartbeat includes diskVolumes
    expect(sock.sent).toHaveLength(1);
    const regMsg = sock.sent[0];
    expect(regMsg.type).toBe('ws:worker.register');
    if (regMsg.type === 'ws:worker.register') {
      expect(regMsg.device.id).toBe('worker-test-node');
      expect(regMsg.token).toBe('tok-test-123');
      expect(regMsg.device.diskVolumes?.length).toBeGreaterThanOrEqual(1);
    }

    expect(daemon.sendHeartbeat()).toBe(true);
    const hbMsg = sock.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.heartbeat' }> =>
        m.type === 'ws:worker.heartbeat',
    );
    expect(hbMsg).toBeDefined();
    expect(hbMsg!.disk[1]).toBeGreaterThan(0);
    expect(hbMsg!.diskVolumes?.length).toBeGreaterThanOrEqual(1);

    // 2. Dispatch fs.read job
    sock.simulateServerMessage({
      type: 'ws:worker.job',
      job: {
        id: 'job-fs-1',
        kind: 'fs.read',
        repoPath: root,
        payload: { path: 'hello.txt' },
      },
    });

    await waitForCondition(() =>
      sock.sent.some((m) => m.type === 'ws:worker.result' && m.result.jobId === 'job-fs-1'),
    );
    const fsMsg = sock.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.result' }> =>
        m.type === 'ws:worker.result' && m.result.jobId === 'job-fs-1',
    )!;
    expect(WorkerJobResultSchema.parse(fsMsg.result).ok).toBe(true);
    expect((fsMsg.result.data as { content: string }).content).toBe('hello from worker test\n');

    // 3. Dispatch exec.run job
    sock.simulateServerMessage({
      type: 'ws:worker.job',
      job: {
        id: 'job-exec-1',
        kind: 'exec.run',
        repoPath: root,
        payload: {
          command: process.execPath,
          args: ['-e', 'process.stdout.write("rpc-exec-42")'],
        },
      },
    });

    await waitForCondition(() =>
      sock.sent.some((m) => m.type === 'ws:worker.result' && m.result.jobId === 'job-exec-1'),
    );
    const execMsg = sock.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.result' }> =>
        m.type === 'ws:worker.result' && m.result.jobId === 'job-exec-1',
    )!;
    expect(execMsg.result.ok).toBe(true);
    expect((execMsg.result.data as { stdout: string }).stdout).toBe('rpc-exec-42');

    // 4. Dispatch cli.turn WITH explicit sandboxMode: true -> streams chunks & succeeds
    sock.simulateServerMessage({
      type: 'ws:worker.job',
      job: {
        id: 'job-cli-sandbox',
        kind: 'cli.turn',
        sessionId: 'sess-sb-1',
        repoPath: root,
        payload: {
          model: 'opus',
          provider: 'claude',
          prompt: 'Verify explicit sandbox streaming',
          sandboxMode: true,
        },
      },
    });

    await waitForCondition(() =>
      sock.sent.some((m) => m.type === 'ws:worker.result' && m.result.jobId === 'job-cli-sandbox'),
    );
    const cliChunks = sock.sent.filter(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.chunk' }> =>
        m.type === 'ws:worker.chunk' && m.jobId === 'job-cli-sandbox',
    );
    expect(cliChunks.length).toBeGreaterThanOrEqual(4);
    expect(cliChunks.some((c) => c.chunk.kind === 'thinking')).toBe(true);
    expect(cliChunks.some((c) => c.chunk.kind === 'done')).toBe(true);

    const cliSandboxResult = sock.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.result' }> =>
        m.type === 'ws:worker.result' && m.result.jobId === 'job-cli-sandbox',
    )!;
    expect(cliSandboxResult.result.ok).toBe(true);

    // 5. Dispatch cli.turn WITHOUT sandboxMode -> MUST reject missing CLI (no silent sandbox fallback!)
    sock.simulateServerMessage({
      type: 'ws:worker.job',
      job: {
        id: 'job-cli-native-missing',
        kind: 'cli.turn',
        sessionId: 'sess-native-1',
        repoPath: root,
        payload: {
          model: 'opus',
          provider: 'claude',
          prompt: 'Run real claude CLI',
        },
      },
    });

    await waitForCondition(() =>
      sock.sent.some(
        (m) => m.type === 'ws:worker.result' && m.result.jobId === 'job-cli-native-missing',
      ),
    );
    const nativeFail = sock.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:worker.result' }> =>
        m.type === 'ws:worker.result' && m.result.jobId === 'job-cli-native-missing',
    )!;
    expect(nativeFail.result.ok).toBe(false);
    expect(nativeFail.result.error).toContain('CLI claude 未安装或未登录');

    // 6. Verify exponential backoff & automatic reconnect after drop
    expect(daemon.computeReconnectDelayMs(0)).toBe(60);
    expect(daemon.computeReconnectDelayMs(1)).toBe(120);
    expect(daemon.computeReconnectDelayMs(2)).toBe(240);
    expect(daemon.computeReconnectDelayMs(5)).toBe(240);

    sock.simulateDrop();
    expect(daemon.getState()).toBe('reconnecting');

    await waitForCondition(() => sockets.length === 2, 2000);
    sockets[1].simulateOpen();
    expect(daemon.getState()).toBe('connected');
    expect(sockets[1].sent.some((m) => m.type === 'ws:worker.register')).toBe(true);

    await daemon.stop();
    expect(daemon.getState()).toBe('stopped');
  }, 15_000);

  it('handles terminal.open / terminal.input / terminal.close and job.abort via WorkerDaemon', async () => {
    const root = await createTempDir('dynamic-term-');
    const sockets: MockWorkerSocket[] = [];

    const daemon = new WorkerDaemon({
      hubUrl: 'ws://127.0.0.1:5173/ws/worker',
      workerId: 'worker-term-node',
      defaultCwd: root,
      capabilitiesOptions: { skipTailscale: true, skipCliAccounts: true, cliTimeoutMs: 1000 },
      transportFactory: () => {
        const sock = new MockWorkerSocket();
        sockets.push(sock);
        return sock;
      },
    });

    await daemon.start();
    const sock = sockets[0];
    sock.simulateOpen();

    // Open interactive shell session
    const openRes = await daemon.executeJob({
      id: 'job-term-open',
      kind: 'terminal.open',
      repoPath: root,
      payload: { ptyId: 'pty-test-1', cols: 100, rows: 30 },
    });
    expect(openRes.ok).toBe(true);
    expect((openRes.data as { ptyId: string }).ptyId).toBe('pty-test-1');

    // Send input and wait for streamed ws:terminal.data output
    const newline = process.platform === 'win32' ? '\r\n' : '\n';
    const inputRes = await daemon.executeJob({
      id: 'job-term-in',
      kind: 'terminal.input',
      payload: { ptyId: 'pty-test-1', data: `echo dynamic-pty-ping${newline}` },
    });
    expect(inputRes.ok).toBe(true);

    await waitForCondition(
      () =>
        sock.sent.some(
          (m) =>
            m.type === 'ws:terminal.data' &&
            m.ptyId === 'pty-test-1' &&
            m.data.includes('dynamic-pty-ping'),
        ),
      10_000,
    );

    // Resize and close terminal
    const resizeRes = await daemon.executeJob({
      id: 'job-term-resize',
      kind: 'terminal.resize',
      payload: { ptyId: 'pty-test-1', cols: 132, rows: 40 },
    });
    expect(resizeRes.ok).toBe(true);

    const closeRes = await daemon.executeJob({
      id: 'job-term-close',
      kind: 'terminal.close',
      payload: { ptyId: 'pty-test-1' },
    });
    expect(closeRes.ok).toBe(true);

    // Test job.abort on a long-running exec.run
    const slowJobPromise = daemon.executeJob({
      id: 'job-slow-exec',
      kind: 'exec.run',
      repoPath: root,
      payload: {
        command: process.execPath,
        args: ['-e', 'setTimeout(() => console.log("never"), 10000);'],
      },
    });

    await new Promise((r) => setTimeout(r, 80));
    const abortRes = await daemon.executeJob({
      id: 'job-abort-1',
      kind: 'job.abort',
      payload: { targetJobId: 'job-slow-exec' },
    });
    expect(abortRes.ok).toBe(true);
    expect((abortRes.data as { aborted: boolean }).aborted).toBe(true);

    const slowRes = await slowJobPromise;
    expect(slowRes.ok).toBe(false);
    expect((slowRes.data as { aborted: boolean }).aborted).toBe(true);

    await daemon.stop();
  }, 15_000);

  it('aborts orphaned CLI jobs on WS disconnect, disposes drivers on stop, guards double start(), and emits ws:terminal.exit', async () => {
    const root = await createTempDir('dynamic-hygiene-');
    const sockets: MockWorkerSocket[] = [];
    let cliSignalAborted = false;
    let driverDisposed = false;

    const slowCliDriver: CliProviderAdapter & { dispose(): void } = {
      provider: 'claude',
      probe: async () => ({
        provider: 'claude',
        installed: true,
        supportsStreaming: true,
        supportsResume: true,
        supportsAcp: false,
        defaultSandbox: 'workspace-write',
      }),
      runTurn: async (_req, _onChunk, signal) =>
        new Promise((resolve) => {
          const onAbort = (): void => {
            cliSignalAborted = true;
            resolve({ ok: false, text: '', error: 'aborted' });
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      dispose: () => {
        driverDisposed = true;
      },
    };

    const daemon = new WorkerDaemon({
      hubUrl: 'ws://127.0.0.1:5173/ws/worker',
      workerId: 'worker-hygiene-node',
      defaultCwd: root,
      reconnectInitialDelayMs: 50,
      reconnectMaxDelayMs: 200,
      heartbeatIntervalMs: 60_000,
      cliRunner: new WorkerCliRunner({
        gatewayOptions: { drivers: { claude: slowCliDriver } },
      }),
      capabilitiesOptions: { skipTailscale: true, skipCliAccounts: true, cliTimeoutMs: 1000 },
      transportFactory: () => {
        const sock = new MockWorkerSocket();
        sockets.push(sock);
        return sock;
      },
    });

    // Guard double start() — second start() while connecting/connected must NOT open another socket
    await daemon.start();
    expect(sockets).toHaveLength(1);
    const sock1 = sockets[0];
    sock1.simulateOpen();
    await daemon.start();
    expect(sockets).toHaveLength(1);

    // Verify natural shell exit emits ws:terminal.exit
    const openRes = await daemon.executeJob({
      id: 'job-term-exit-open',
      kind: 'terminal.open',
      repoPath: root,
      payload: { ptyId: 'pty-exit-1' },
    });
    expect(openRes.ok).toBe(true);
    const newline = process.platform === 'win32' ? '\r\n' : '\n';
    await daemon.executeJob({
      id: 'job-term-exit-cmd',
      kind: 'terminal.input',
      payload: { ptyId: 'pty-exit-1', data: `exit${newline}` },
    });
    await waitForCondition(
      () => sock1.sent.some((m) => m.type === 'ws:terminal.exit' && m.ptyId === 'pty-exit-1'),
      10_000,
    );
    const exitMsg = sock1.sent.find(
      (m): m is Extract<WsClientMessage, { type: 'ws:terminal.exit' }> =>
        m.type === 'ws:terminal.exit' && m.ptyId === 'pty-exit-1',
    )!;
    expect(exitMsg.exitCode).toBe(0);

    // Start a long-running CLI job, then drop WS -> orphaned job MUST be aborted immediately!
    sock1.simulateServerMessage({
      type: 'ws:worker.job',
      job: {
        id: 'job-orphan-cli',
        kind: 'cli.turn',
        sessionId: 'sess-orphan',
        repoPath: root,
        payload: {
          model: 'opus',
          provider: 'claude',
          prompt: 'Long running turn',
        },
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    sock1.simulateDrop();
    await waitForCondition(() => cliSignalAborted, 2000);
    expect(cliSignalAborted).toBe(true);

    // Reconnects automatically after disconnect
    await waitForCondition(() => sockets.length === 2, 2000);

    // Stopping daemon disposes native CLI driver cleanly
    await daemon.stop();
    expect(driverDisposed).toBe(true);
    expect(daemon.getState()).toBe('stopped');
  }, 20_000);

  it('reconnects automatically when Hub stops responding to ws:ping (pong liveness timeout)', async () => {
    const root = await createTempDir('dynamic-pong-');
    const sockets: MockWorkerSocket[] = [];

    const daemon = new WorkerDaemon({
      hubUrl: 'ws://127.0.0.1:5173/ws/worker',
      workerId: 'worker-pong-node',
      defaultCwd: root,
      reconnectInitialDelayMs: 50,
      reconnectMaxDelayMs: 200,
      heartbeatIntervalMs: 80,
      capabilitiesOptions: { skipTailscale: true, skipCliAccounts: true, cliTimeoutMs: 1000 },
      transportFactory: () => {
        const sock = new MockWorkerSocket();
        sockets.push(sock);
        return sock;
      },
    });

    await daemon.start();
    expect(sockets).toHaveLength(1);
    const sock1 = sockets[0];
    sock1.simulateOpen();

    // Send no ws:pong on sock1 -> daemon emits ws:ping, then force-closes sock1 (> 2.5 * 80ms) & opens sock2
    await waitForCondition(() => sock1.sent.some((m) => m.type === 'ws:ping'), 2000);
    await waitForCondition(() => sock1.closed && sockets.length === 2, 2000);
    expect(sock1.closed).toBe(true);

    // Verify ws:pong updates latency cleanly on the reconnected socket
    const sock2 = sockets[1];
    sock2.simulateOpen();
    sock2.simulateServerMessage({ type: 'ws:pong', ts: new Date().toISOString() });
    await new Promise((r) => setTimeout(r, 30));
    expect(daemon.getState()).toBe('connected');

    await daemon.stop();
    expect(daemon.getState()).toBe('stopped');
  }, 15_000);

  it('forwards cli.turn attachments cleanly and delegates prewarmProvider to native driver', async () => {
    const root = await createTempDir('dynamic-att-');
    let capturedAttachments: unknown;
    let capturedPrompt: string | undefined;
    let prewarmCalled = false;

    const mockAntigravityDriver: CliProviderAdapter & { prewarm(): Promise<boolean> } = {
      provider: 'antigravity',
      probe: async () => ({
        provider: 'antigravity',
        installed: true,
        supportsStreaming: true,
        supportsResume: true,
        supportsAcp: true,
        defaultSandbox: 'workspace-write',
      }),
      prewarm: async () => {
        prewarmCalled = true;
        return true;
      },
      runTurn: async (req, onChunk) => {
        capturedPrompt = req.prompt;
        capturedAttachments = req.attachments;
        onChunk({ kind: 'text', text: 'Reviewed attached screenshot.' });
        onChunk({ kind: 'done', exitCode: 0 });
        return { ok: true, text: 'Reviewed attached screenshot.', exitCode: 0 };
      },
    };

    const cliRunner = new WorkerCliRunner({
      gatewayOptions: {
        drivers: { antigravity: mockAntigravityDriver },
      },
    });

    expect(await cliRunner.prewarmProvider('antigravity')).toBe(true);
    expect(prewarmCalled).toBe(true);

    const daemon = new WorkerDaemon({
      hubUrl: 'ws://127.0.0.1:5173/ws/worker',
      workerId: 'worker-att-node',
      defaultCwd: root,
      cliRunner,
      capabilitiesOptions: { skipTailscale: true, skipCliAccounts: true, cliTimeoutMs: 1000 },
    });

    const sampleAttachments = [
      {
        id: 'att-img-1.png',
        kind: 'image' as const,
        name: 'screenshot.png',
        mimeType: 'image/png',
        size: 128,
        url: '/api/attachments/att-img-1.png',
        path: path.join(root, 'screenshot.png'),
        dataBase64: 'iVBORw0KGgo=',
      },
    ];

    const res = await daemon.executeJob({
      id: 'job-cli-attachments',
      kind: 'cli.turn',
      sessionId: 'sess-att-1',
      repoPath: root,
      payload: {
        model: 'google/gemini-2.5-pro',
        provider: 'antigravity',
        prompt: '',
        attachments: sampleAttachments,
      },
    });

    expect(res.ok).toBe(true);
    expect(capturedPrompt).toBe('');
    expect(capturedAttachments).toEqual(sampleAttachments);

    await daemon.stop();
  }, 15_000);
});

describe('A task gets its own copy of the code', () => {
  async function createRepo(): Promise<{ home: string; repo: string }> {
    const home = await createTempDir('dynamic-home-');
    const repo = path.join(await createTempDir('dynamic-proj-'), 'shop');
    await fs.mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    await fs.writeFile(path.join(repo, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-m', 'init');
    return { home, repo };
  }

  it('leaves the user folder alone, sees every change and keeps two tasks apart', async () => {
    const { home, repo } = await createRepo();
    const one = await prepareWorkspace({ taskId: 'T-1', branch: 'agent/t-1', localPath: repo, home });
    const two = await prepareWorkspace({ taskId: 'T-1', branch: 'agent/t-1', localPath: repo, home });
    expect(one).toMatchObject({ ok: true, branch: 'agent/t-1', isolated: true });
    expect(two).toMatchObject({ ok: true, branch: 'agent/t-1-2' });
    expect(one.path!.startsWith(home)).toBe(true);

    const clean = await listWorkspaceChanges(one.path!, one.baseCommit);
    expect(clean.files).toEqual([]);
    await fs.writeFile(path.join(one.path!, '新文件.txt'), 'x');
    await fs.writeFile(path.join(one.path!, 'a.txt'), 'two\n');
    const dirty = await listWorkspaceChanges(one.path!, one.baseCommit);
    expect(dirty.files.sort()).toEqual(['a.txt', '新文件.txt'].sort());
    expect(dirty.revision).not.toBe(clean.revision);
    expect((await listWorkspaceChanges(one.path!, one.baseCommit)).revision).toBe(dirty.revision);

    // Committing what was changed still counts as changed
    execFileSync('git', ['add', '.'], { cwd: one.path! });
    execFileSync('git', ['-c', 'user.email=t@e.c', '-c', 'user.name=t', 'commit', '-m', 'x'], {
      cwd: one.path!,
      stdio: 'pipe',
    });
    expect((await listWorkspaceChanges(one.path!, one.baseCommit)).files).toHaveLength(2);
    expect((await listWorkspaceChanges(two.path!, two.baseCommit)).files).toEqual([]);
    expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');

    // Reopening after the folder is gone brings the work back from its branch
    expect((await removeWorkspace(one.path!, home)).ok).toBe(true);
    const again = await prepareWorkspace({
      taskId: 'T-1',
      branch: 'agent/t-1',
      localPath: repo,
      home,
      reopen: true,
    });
    expect(again).toMatchObject({ ok: true, path: one.path, baseCommit: one.baseCommit });
    expect((await fs.readFile(path.join(again.path!, 'a.txt'), 'utf8')).trim()).toBe('two');
  }, 30_000);

  it('never deletes unfinished work or anything outside its own folder', async () => {
    const { home, repo } = await createRepo();
    const task = await prepareWorkspace({ taskId: 'T-1', localPath: repo, home });
    await fs.writeFile(path.join(task.path!, 'draft.txt'), 'x');
    expect((await removeWorkspace(task.path!, home)).ok).toBe(false);
    expect(await fs.readFile(path.join(task.path!, 'draft.txt'), 'utf8')).toBe('x');
    expect((await removeWorkspace(repo, home)).ok).toBe(false);
    expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');
  }, 30_000);

  it('clones a project that has no folder here, works in a plain folder, and says what is missing', async () => {
    const { home, repo } = await createRepo();
    const cloned = await prepareWorkspace({
      taskId: 'T-9',
      repo: `file://${repo.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`,
      home,
    });
    expect(cloned).toMatchObject({ ok: true, isolated: true, branch: 'agent/t-9' });
    expect((await fs.readFile(path.join(cloned.path!, 'a.txt'), 'utf8')).trim()).toBe('one');

    const plain = await createTempDir('dynamic-plain-');
    expect(await prepareWorkspace({ taskId: 'T-2', localPath: plain, home })).toMatchObject({
      ok: true,
      path: plain,
      isolated: false,
    });
    const gone = await prepareWorkspace({ taskId: 'T-3', localPath: path.join(plain, 'nope'), home });
    expect(gone.ok).toBe(false);
    expect(gone.error).toContain('找不到项目目录');
  }, 30_000);
});
