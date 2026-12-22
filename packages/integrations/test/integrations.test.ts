import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CiRunSchema,
  createEmptySeedState,
  type AppSettings,
  type CiRun,
  type IntegrationItem,
  type ReleaseState,
  type ReviewItem,
} from '@dynamic/protocol';
import {
  ApprovalPolicy,
  DEFAULT_GITHUB_DOWNLOAD_MIRRORS,
  DEFAULT_RELEASE_REPO,
  DefaultIntegrationsGateway,
  GitHubCliAdapter,
  McpClientHost,
  ReleaseManager,
  buildMirrorDownloadUrls,
  canUpdateNow,
  checkForAppUpdate,
  compareSemver,
  computeSha256,
  createIntegrationsGateway,
  evaluateApprovalAction,
  evaluateMergeGate,
  extractSemverFromAssetName,
  extractSourceLabel,
  isReleaseNewer,
  parseReleaseNotes,
  resolveRunningBuildTag,
  mapGhChecksToCiRun,
  parseSha256Sums,
  parseUnifiedDiff,
  rankDownloadCandidates,
  selectHotUpdateAsset,
  selectPlatformReleaseAsset,
  verifyFileSha256,
  verifySha256,
  type CommandRunner,
  type FetchLike,
} from '../src/index.js';

function cloneSeedSettings(): AppSettings {
  return structuredClone(createEmptySeedState().settings);
}

function makeReleaseState(): ReleaseState {
  return {
    currentVersion: '0.9.3',
    availableVersion: '0.9.4',
    phase: null,
    keptVersions: ['0.9.2', '0.9.1'],
    releases: [
      { ver: '0.9.4', date: '2026-12-20', prs: [214], notes: ['Dual merge gate'] },
      { ver: '0.9.3', date: '2026-12-19', prs: [210], notes: ['Channel grouping'] },
      { ver: '0.9.2', date: '2026-12-18', prs: [205], notes: ['Session view modes'] },
      { ver: '0.9.1', date: '2026-12-17', prs: [201], notes: ['Usage telemetry'] },
    ],
    devBuild: {
      ver: '0.9.5-dev.3',
      branch: 'main',
      device: 'local',
      port: 5174,
      dataDir: '~/.dynamic-dev',
      status: 'online',
    },
  };
}

function makeIntegrations(): IntegrationItem[] {
  return [
    { id: 'gh', cat: 'cli', name: 'GitHub CLI', icon: 'merge', where: ['local'], on: true },
    { id: 'github-mcp', cat: 'mcp', name: 'GitHub MCP', icon: 'merge', where: ['PR'], on: true },
  ];
}

function makeCiRun(result: 'ok' | 'fail' | 'run'): CiRun {
  return {
    pr: 128,
    provider: 'GitHub Actions',
    runs: [
      {
        n: 1,
        time: '10:21',
        result,
        dur: '2m 10s',
        checks:
          result === 'ok'
            ? [
                { name: 'Lint', status: 'ok', dur: '30s' },
                { name: 'Test', status: 'ok', dur: '1m 40s' },
              ]
            : result === 'fail'
              ? [
                  { name: 'Lint', status: 'fail', dur: '25s', note: 'unused var' },
                  { name: 'Test', status: 'skip', dur: '—' },
                ]
              : [
                  { name: 'Lint', status: 'ok', dur: '30s' },
                  { name: 'Test', status: 'run', dur: '' },
                ],
      },
    ],
  };
}

function makeReview(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    pr: 128,
    title: 'Test PR',
    thread: 'T-139',
    project: 'shop',
    repo: 'you/shop-app',
    branch: 'agent/t-139',
    author: 'Claude',
    model: 'claude-sonnet-4-5',
    time: '10:16',
    dur: '40s',
    tokens: '9.6K',
    files: [{ path: 'src/a.ts', add: 10, del: 2 }],
    add: 10,
    del: 2,
    state: 'done',
    verdict: 'ok',
    risk: 'low',
    round: 1,
    summary: 'Looks good.',
    findings: [],
    ...overrides,
  };
}

describe('ApprovalPolicy & CI/Review Dual Merge Gate', () => {
  it('evaluates default L0/L1/L2 approval matrix and honors settings overrides', () => {
    const settings = cloneSeedSettings();

    expect(evaluateApprovalAction('read', settings)).toMatchObject({
      level: 'L0',
      allowed: true,
      requiresAsk: false,
    });
    expect(evaluateApprovalAction('commit', settings)).toMatchObject({
      level: 'L0',
      allowed: true,
      requiresAsk: false,
    });
    expect(evaluateApprovalAction('push', settings)).toMatchObject({
      level: 'L1',
      allowed: true,
      requiresAsk: false,
    });
    expect(evaluateApprovalAction('draft', settings)).toMatchObject({
      level: 'L1',
      allowed: true,
      requiresAsk: false,
    });
    for (const highRisk of ['merge', 'force', 'delete', 'release'] as const) {
      expect(evaluateApprovalAction(highRisk, settings)).toMatchObject({
        level: 'L2',
        allowed: false,
        requiresAsk: true,
      });
    }

    // Override `commit` to L2 and `push` to L0
    settings.approval.commit = 'L2';
    settings.approval.push = 'L0';
    expect(evaluateApprovalAction('commit', settings)).toMatchObject({
      level: 'L2',
      allowed: false,
      requiresAsk: true,
    });
    expect(evaluateApprovalAction('a.push', settings)).toMatchObject({
      level: 'L0',
      allowed: true,
      requiresAsk: false,
    });

    // `release.ask = true` enforces L2 even if `approval.release` was lowered
    settings.approval.release = 'L1';
    settings.release.ask = false;
    expect(evaluateApprovalAction('release', settings)).toMatchObject({
      level: 'L1',
      allowed: true,
      requiresAsk: false,
    });
    settings.release.ask = true;
    expect(evaluateApprovalAction('release', settings)).toMatchObject({
      level: 'L2',
      allowed: false,
      requiresAsk: true,
    });

    // Unknown action fails safe to L2
    expect(evaluateApprovalAction('unknown.dangerous.op', settings)).toMatchObject({
      level: 'L2',
      allowed: false,
      requiresAsk: true,
    });
  });

  it('returns exact dual merge gate button labels across all 4 CI x Review combinations', () => {
    const settings = cloneSeedSettings();
    const ciPass = makeCiRun('ok');
    const ciFail = makeCiRun('fail');
    const reviewPass = makeReview({ verdict: 'ok', findings: [] });
    const reviewBlocked = makeReview({
      verdict: 'block',
      findings: [
        {
          id: 'f1',
          sev: 'P1',
          file: 'src/auth.ts',
          line: 12,
          title: 'Missing token check',
          body: 'Token expiry is not checked',
          code: [{ line: '12', sign: '+', code: 'return token;' }],
          fix: 'Verify expiry before returning',
          state: 'open',
        },
      ],
    });

    // 1. Both pass -> 批准合并
    expect(evaluateMergeGate(ciPass, reviewPass, settings)).toMatchObject({
      canMerge: true,
      buttonLabel: '批准合并',
      ciPassed: true,
      reviewPassed: true,
    });

    // 2. CI fails, Review passes -> 等 CI 通过
    expect(evaluateMergeGate(ciFail, reviewPass, settings)).toMatchObject({
      canMerge: false,
      buttonLabel: '等 CI 通过',
      ciPassed: false,
      reviewPassed: true,
    });

    // 3. CI passes, Review fails -> 等审查通过
    expect(evaluateMergeGate(ciPass, reviewBlocked, settings)).toMatchObject({
      canMerge: false,
      buttonLabel: '等审查通过',
      ciPassed: true,
      reviewPassed: false,
    });

    // 4. Both fail -> 等 CI 和审查
    expect(evaluateMergeGate(ciFail, reviewBlocked, settings)).toMatchObject({
      canMerge: false,
      buttonLabel: '等 CI 和审查',
      ciPassed: false,
      reviewPassed: false,
    });
  });

  it('enforces review.block severity threshold and ci.required / review.required toggles', () => {
    const settings = cloneSeedSettings();
    const ciPass = makeCiRun('ok');
    const ciFail = makeCiRun('fail');

    const p2FindingReview = makeReview({
      verdict: 'ok',
      findings: [
        {
          id: 'f-p2',
          sev: 'P2',
          file: 'src/x.ts',
          line: 5,
          title: 'Prefer const',
          body: 'Use const',
          code: [],
          fix: 'Change let to const',
          state: 'open',
        },
      ],
    });

    // Default block='P1': P2 does NOT block
    expect(evaluateMergeGate(ciPass, p2FindingReview, settings)).toMatchObject({
      canMerge: true,
      buttonLabel: '批准合并',
      reviewPassed: true,
    });

    // Stricter block='P2': P2 now blocks
    settings.review.block = 'P2';
    expect(evaluateMergeGate(ciPass, p2FindingReview, settings)).toMatchObject({
      canMerge: false,
      buttonLabel: '等审查通过',
      reviewPassed: false,
    });

    // Ignoring or fixing the finding unblocks review
    p2FindingReview.findings[0].state = 'fixed';
    expect(evaluateMergeGate(ciPass, p2FindingReview, settings)).toMatchObject({
      canMerge: true,
      buttonLabel: '批准合并',
      reviewPassed: true,
    });

    // Turning off ci.required bypasses failing CI
    settings.ci.required = false;
    expect(evaluateMergeGate(ciFail, p2FindingReview, settings)).toMatchObject({
      canMerge: true,
      buttonLabel: '批准合并',
      ciPassed: true,
      reviewPassed: true,
    });

    // ApprovalPolicy stateful wrapper delegates cleanly
    const policy = new ApprovalPolicy(settings);
    expect(policy.checkLevel('merge')).toBe('L2');
    expect(policy.evaluateMergeGate(ciFail, p2FindingReview).canMerge).toBe(true);
  });
});

describe('ReleaseManager (idle gating, rollback, GitHub check, SHA-256)', () => {
  it('enforces idle-session gating unless forced or rel.idle is disabled', () => {
    const settings = cloneSeedSettings();
    settings.release.auto = true;
    settings.release.idle = true;

    expect(canUpdateNow(2, settings)).toMatchObject({
      allowed: false,
      shouldPauseActiveSessions: false,
      waitingSessions: 2,
    });

    expect(canUpdateNow(0, settings)).toMatchObject({
      allowed: true,
      shouldPauseActiveSessions: false,
      waitingSessions: 0,
    });

    // Forced manual update allows updating even with running sessions
    expect(canUpdateNow(2, settings, { force: true })).toMatchObject({
      allowed: true,
      shouldPauseActiveSessions: true,
      waitingSessions: 2,
    });

    // Disabling idle wait allows update with running sessions
    settings.release.idle = false;
    expect(canUpdateNow(1, settings)).toMatchObject({
      allowed: true,
      shouldPauseActiveSessions: true,
    });

    // Disabling auto-update blocks non-forced update
    settings.release.auto = false;
    expect(canUpdateNow(0, settings)).toMatchObject({
      allowed: false,
    });
  });

  it('pauses auto-update on manual rollback and keeps previous versions', () => {
    const settings = cloneSeedSettings();
    settings.release.auto = true;

    const manager = new ReleaseManager({ initialState: makeReleaseState() });

    // Apply available update 0.9.4 first
    const applied = manager.applyUpdate();
    expect(applied.ok).toBe(true);
    expect(applied.currentVersion).toBe('0.9.4');
    expect(applied.state.keptVersions).toContain('0.9.3');
    expect(applied.state.availableVersion).toBeNull();

    // Manual rollback to 0.9.3 must pause rel.auto
    const rb = manager.rollback('0.9.3', settings);
    expect(rb.ok).toBe(true);
    expect(rb.currentVersion).toBe('0.9.3');
    expect(rb.autoUpdatePaused).toBe(true);
    expect(rb.settings.release.auto).toBe(false);
    expect(rb.state.keptVersions).toContain('0.9.4');
    expect(rb.state.availableVersion).toBe('0.9.4');

    // Automatic health-check rollback does not pause rel.auto
    const autoSettings = cloneSeedSettings();
    autoSettings.release.auto = true;
    const autoRb = manager.rollback('0.9.2', autoSettings, { automatic: true });
    expect(autoRb.ok).toBe(true);
    expect(autoRb.autoUpdatePaused).toBe(false);
    expect(autoRb.settings.release.auto).toBe(true);

    // Reject rollback to unkept version
    const badRb = manager.rollback('0.1.0', settings);
    expect(badRb.ok).toBe(false);
  });

  it('checks GitHub Releases respecting stable/beta channel and falls back gracefully offline', async () => {
    const settings = cloneSeedSettings();
    settings.release.channel = 'stable';

    const mockFetch: FetchLike = async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => [
        {
          tag_name: 'v0.9.6-beta.1',
          draft: false,
          prerelease: true,
          published_at: '2026-12-21T01:00:00Z',
          body: '- Beta feature (#301)',
        },
        {
          tag_name: 'v0.9.5',
          draft: false,
          prerelease: false,
          published_at: '2026-12-20T12:00:00Z',
          body: '- Stable release fix (#299)',
        },
      ],
    });

    const mgr = new ReleaseManager({
      initialState: makeReleaseState(),
      repo: 'you/dynamic',
      fetchImpl: mockFetch,
    });

    const stableRes = await mgr.checkForUpdates(settings);
    expect(stableRes.online).toBe(true);
    expect(stableRes.updateAvailable).toBe(true);
    expect(stableRes.availableVersion).toBe('0.9.5');
    expect(stableRes.latestEntry?.prs).toEqual([299]);

    settings.release.channel = 'beta';
    const betaRes = await mgr.checkForUpdates(settings);
    expect(betaRes.availableVersion).toBe('0.9.6-beta.1');
    expect(compareSemver('0.9.6-beta.1', '0.9.5')).toBeGreaterThan(0);

    // Offline fallback never throws
    const offlineMgr = new ReleaseManager({
      initialState: makeReleaseState(),
      repo: 'you/dynamic',
      fetchImpl: async () => {
        throw new Error('ENOTFOUND api.github.com');
      },
    });
    const offlineRes = await offlineMgr.checkForUpdates(settings);
    expect(offlineRes.online).toBe(false);
    expect(offlineRes.updateAvailable).toBe(false);
    expect(offlineRes.error).toContain('ENOTFOUND');
    expect(offlineMgr.getState().phase).toBe('error');
  });

  it('matches platform installer assets, parses SHA256SUMS.txt, and compares build tags', async () => {
    const sampleAssets = [
      {
        name: 'Dynamicode_0.1.1_x64_en-US.msi',
        size: 1000,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_x64_en-US.msi',
      },
      {
        name: 'Dynamicode_0.1.1_x64-setup.exe',
        size: 2048,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_x64-setup.exe',
      },
      {
        name: 'Dynamicode_0.1.1_aarch64.dmg',
        size: 3000,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_aarch64.dmg',
      },
      {
        name: 'Dynamicode_0.1.1_x64.dmg',
        size: 3100,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_x64.dmg',
      },
      {
        name: 'Dynamicode_0.1.1_amd64.deb',
        size: 4000,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_amd64.deb',
      },
      {
        name: 'Dynamicode_0.1.1_amd64.AppImage',
        size: 4200,
        browser_download_url: 'https://example.test/Dynamicode_0.1.1_amd64.AppImage',
      },
    ];

    expect(selectPlatformReleaseAsset(sampleAssets, 'win32', 'x64')?.name).toBe(
      'Dynamicode_0.1.1_x64-setup.exe',
    );
    expect(
      selectPlatformReleaseAsset(
        sampleAssets.filter((a) => !a.name.endsWith('-setup.exe')),
        'win32',
        'x64',
      )?.name,
    ).toBe('Dynamicode_0.1.1_x64_en-US.msi');
    expect(selectPlatformReleaseAsset(sampleAssets, 'darwin', 'arm64')?.name).toBe(
      'Dynamicode_0.1.1_aarch64.dmg',
    );
    expect(selectPlatformReleaseAsset(sampleAssets, 'darwin', 'x64')?.name).toBe(
      'Dynamicode_0.1.1_x64.dmg',
    );
    expect(selectPlatformReleaseAsset(sampleAssets, 'linux', 'x64')?.name).toBe(
      'Dynamicode_0.1.1_amd64.AppImage',
    );
    expect(
      selectPlatformReleaseAsset(
        sampleAssets.filter((a) => !a.name.endsWith('.AppImage')),
        'linux',
        'x64',
      )?.name,
    ).toBe('Dynamicode_0.1.1_amd64.deb');

    // Build tag comparison (CI builds & stable releases)
    expect(isReleaseNewer('v0.1.0-ci.12', '0.1.0', 'v0.1.0-ci.11')).toBe(true);
    expect(isReleaseNewer('v0.1.0-ci.11', '0.1.0', 'v0.1.0-ci.11')).toBe(false);
    expect(isReleaseNewer('v0.1.1', '0.1.0', 'v0.1.0-ci.12')).toBe(true);
    expect(isReleaseNewer('v0.1.0', '0.1.0', 'v0.1.0-ci.12')).toBe(true);

    // Exhaustive equal/older/newer semver & build-tag matrix (v0.1.3 regression guard)
    expect(isReleaseNewer('v0.1.2', '0.1.2', 'pr-3', '0.1.2')).toBe(false);
    expect(isReleaseNewer('pr-3', '0.1.2', 'pr-3', '0.1.2')).toBe(false);
    expect(isReleaseNewer('v0.1.1', '0.1.2', 'pr-3', '0.1.1')).toBe(false);
    expect(isReleaseNewer('v0.1.3', '0.1.2', 'pr-3', '0.1.3')).toBe(true);
    expect(isReleaseNewer('pr-3', '0.1.2', 'pr-3', '0.1.3')).toBe(true);
    expect(isReleaseNewer('v0.1.2-ci.15', '0.1.2', 'v0.1.2-ci.14', '0.1.2')).toBe(true);
    expect(isReleaseNewer('v0.1.2-ci.14', '0.1.2', 'v0.1.2-ci.14', '0.1.2')).toBe(false);
    expect(isReleaseNewer('v0.1.2-ci.13', '0.1.2', 'v0.1.2-ci.14', '0.1.2')).toBe(false);
    expect(isReleaseNewer('v0.1.0-ci.12', '0.1.2', 'v0.1.0-ci.11', '0.1.0')).toBe(false);
    expect(isReleaseNewer('pr-4', '0.1.2', 'pr-3')).toBe(false);

    const expectedHash = computeSha256('installer-bytes');
    const sums = parseSha256Sums(
      `${expectedHash}  ./dist/Dynamicode_0.1.1_x64-setup.exe\n# comment\n`,
    );
    expect(sums.get('Dynamicode_0.1.1_x64-setup.exe')).toBe(expectedHash);

    // End-to-end checkForUpdates fetching releases JSON + SHA256SUMS.txt
    const settings = cloneSeedSettings();
    settings.release.channel = 'beta';
    const requestedUrls: string[] = [];

    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/releases?per_page=15')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => [
            {
              tag_name: 'v0.1.0-ci.12',
              html_url: `https://github.com/${DEFAULT_RELEASE_REPO}/releases/tag/v0.1.0-ci.12`,
              draft: false,
              prerelease: true,
              published_at: '2026-12-21T08:00:00Z',
              body: '- Real updater support (#12)',
              assets: [
                {
                  name: 'Dynamicode_0.1.0-ci.12_x64-setup.exe',
                  size: 15,
                  browser_download_url:
                    'https://objects.example.test/Dynamicode_0.1.0-ci.12_x64-setup.exe',
                },
                {
                  name: 'SHA256SUMS.txt',
                  size: 120,
                  browser_download_url: 'https://objects.example.test/SHA256SUMS.txt',
                },
              ],
            },
          ],
        };
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({}),
          text: async () => `${expectedHash}  Dynamicode_0.1.0-ci.12_x64-setup.exe\n`,
        };
      }
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({}),
      };
    };

    const mgr = new ReleaseManager({
      initialState: {
        ...makeReleaseState(),
        currentVersion: '0.1.0',
        availableVersion: null,
        repo: undefined,
      },
      currentBuildTag: 'v0.1.0-ci.11',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: mockFetch,
    });

    const res = await mgr.checkForUpdates(settings);
    expect(requestedUrls[0]).toBe(
      `https://api.github.com/repos/${DEFAULT_RELEASE_REPO}/releases?per_page=15`,
    );
    expect(res.online).toBe(true);
    expect(res.repo).toBe(DEFAULT_RELEASE_REPO);
    expect(res.updateAvailable).toBe(true);
    expect(res.availableTag).toBe('v0.1.0-ci.12');
    expect(res.availableAssetName).toBe('Dynamicode_0.1.0-ci.12_x64-setup.exe');
    expect(res.availableAssetSize).toBe(15);
    expect(res.availableDownloadUrl).toBe(
      'https://objects.example.test/Dynamicode_0.1.0-ci.12_x64-setup.exe',
    );
    expect(res.availableSha256).toBe(expectedHash);
    expect(res.lastCheckedAt).toBeTruthy();
    expect(res.releases).toHaveLength(1);
    expect(mgr.getState().availableSha256).toBe(expectedHash);
  });

  it('offers the formal release over a later CI build of the same version, with readable notes', async () => {
    const release = (tag: string, publishedAt: string, body: string) => ({
      tag_name: tag,
      draft: false,
      prerelease: false,
      published_at: publishedAt,
      body,
      assets: [
        {
          name: 'Dynamicode_0.1.11_x64-setup.exe',
          size: 1,
          browser_download_url: `https://objects.example.test/${tag}/setup.exe`,
        },
      ],
    });
    const body = '\uFEFF### 修复\n\n> 引言\n\n- **红点**：看 `会话` 时不出现\n- [链接](https://example.test)';
    const mgr = new ReleaseManager({
      initialState: { ...makeReleaseState(), currentVersion: '0.1.10', availableVersion: null },
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => [
          release('v0.1.11-ci.29', '2026-12-22T04:06:11Z', '- `setup.exe` (63M)'),
          release('v0.1.11', '2026-12-22T04:05:26Z', body),
        ],
      }),
    });

    const res = await mgr.checkForUpdates(cloneSeedSettings());
    expect(res.availableTag).toBe('v0.1.11');
    expect(res.availableDownloadUrl).toContain('/v0.1.11/');
    expect(res.releases).toHaveLength(1);
    expect(res.releases[0].notes).toEqual(['红点：看 会话 时不出现', '链接']);
    expect(res.releases[0].body?.startsWith('### 修复')).toBe(true);
    expect(parseReleaseNotes('只有一段 **话**')).toEqual(['只有一段 话']);
  });

  it('ignores the shell build tag once a hot bundle is running, so the same version is not offered again', () => {
    const shell = 'v0.1.11-ci.29';
    expect(resolveRunningBuildTag({ DYNAMIC_BUILD_TAG: shell })).toBe(shell);
    const hot = resolveRunningBuildTag({ DYNAMIC_BUILD_TAG: shell, DYNAMIC_RUNNING_VERSION: '0.1.11' }, shell);
    expect(hot).toBe('');
    expect(isReleaseNewer('v0.1.11', '0.1.11', hot, '0.1.11')).toBe(false);
    expect(isReleaseNewer('v0.1.12', '0.1.11', hot, '0.1.12')).toBe(true);
  });

  it('handles v0.1.0 -> pr-3 upgrade picking highest semver asset (0.1.1 over 0.1.0) with SHA256', async () => {
    expect(extractSemverFromAssetName('Dynamicode_0.1.1_x64-setup.exe')).toBe('0.1.1');
    expect(extractSemverFromAssetName('Dynamicode_0.1.0_x64-setup.exe')).toBe('0.1.0');
    expect(extractSemverFromAssetName('Dynamicode_0.1.1-beta.2_aarch64.dmg')).toBe('0.1.1-beta.2');

    const sha010 = computeSha256('installer-0.1.0');
    const sha011 = computeSha256('installer-0.1.1');

    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes('/releases?per_page=15')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => [
            {
              tag_name: 'pr-3',
              name: 'PR #3 Build',
              html_url: `https://github.com/${DEFAULT_RELEASE_REPO}/releases/tag/pr-3`,
              draft: false,
              prerelease: true,
              published_at: '2026-12-21T09:00:00Z',
              body: '- Upgrade to 0.1.1 (#3)',
              assets: [
                // Intentionally put older 0.1.0 asset FIRST to ensure highest semver wins
                {
                  name: 'Dynamicode_0.1.0_x64-setup.exe',
                  size: 10_000,
                  browser_download_url:
                    'https://objects.example.test/pr-3/Dynamicode_0.1.0_x64-setup.exe',
                },
                {
                  name: 'Dynamicode_0.1.1_x64-setup.exe',
                  size: 12_345,
                  browser_download_url:
                    'https://objects.example.test/pr-3/Dynamicode_0.1.1_x64-setup.exe',
                },
                {
                  name: 'SHA256SUMS.txt',
                  size: 200,
                  browser_download_url: 'https://objects.example.test/pr-3/SHA256SUMS.txt',
                },
              ],
            },
          ],
        };
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({}),
          text: async () =>
            `${sha010}  Dynamicode_0.1.0_x64-setup.exe\n${sha011}  Dynamicode_0.1.1_x64-setup.exe\n`,
        };
      }
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };

    const res = await checkForAppUpdate({
      currentVersion: '0.1.0',
      channel: 'beta',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: mockFetch,
    });

    expect(res.online).toBe(true);
    expect(res.hasUpdate).toBe(true);
    expect(res.updateAvailable).toBe(true);
    expect(res.latestVersion).toBe('0.1.1');
    expect(res.availableVersion).toBe('0.1.1');
    expect(res.availableTag).toBe('pr-3');
    expect(res.availableAssetName).toBe('Dynamicode_0.1.1_x64-setup.exe');
    expect(res.availableAssetSize).toBe(12_345);
    expect(res.availableDownloadUrl).toBe(
      'https://objects.example.test/pr-3/Dynamicode_0.1.1_x64-setup.exe',
    );
    expect(res.availableSha256).toBe(sha011);

    // Even when currentBuildTag is already 'pr-3' from an earlier 0.1.0 build, 0.1.1 > 0.1.0 still triggers update!
    const sameTagRes = await checkForAppUpdate({
      currentVersion: '0.1.0',
      currentBuildTag: 'pr-3',
      channel: 'beta',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: mockFetch,
    });
    expect(sameTagRes.hasUpdate).toBe(true);
    expect(sameTagRes.latestVersion).toBe('0.1.1');
    expect(sameTagRes.availableAssetName).toBe('Dynamicode_0.1.1_x64-setup.exe');

    // Once upgraded to 0.1.1 on pr-3, no further update is reported
    const upToDateRes = await checkForAppUpdate({
      currentVersion: '0.1.1',
      currentBuildTag: 'pr-3',
      channel: 'beta',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: mockFetch,
    });
    expect(upToDateRes.hasUpdate).toBe(false);
    expect(upToDateRes.updateAvailable).toBe(false);
  });

  it('reconciles stale persisted 0.1.0 snapshot when running 0.1.1 and cleans up stale downloaded installer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dynamic-reconcile-'));
    try {
      const staleInstaller = join(dir, 'Dynamicode_0.1.1_x64-setup.exe');
      writeFileSync(staleInstaller, 'fake-installer-bytes', 'utf8');
      expect(existsSync(staleInstaller)).toBe(true);

      const staleState = {
        ...makeReleaseState(),
        currentVersion: '0.1.0',
        keptVersions: ['0.1.0'],
        availableVersion: '0.1.1',
        availableTag: 'v0.1.1',
        availableUrl: 'https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/v0.1.1',
        availableAssetName: 'Dynamicode_0.1.1_x64-setup.exe',
        availableAssetSize: 20,
        availableDownloadUrl: 'https://objects.example.test/Dynamicode_0.1.1_x64-setup.exe',
        availableSha256: 'a'.repeat(64),
        phase: 'ready' as const,
        downloadedPath: staleInstaller,
        downloadProgress: 1,
        error: null,
      };

      const mgr = new ReleaseManager({ initialState: staleState });
      const changed = mgr.reconcileRunningVersion('0.1.1');
      expect(changed).toBe(true);

      const reconciled = mgr.getState();
      expect(reconciled.currentVersion).toBe('0.1.1');
      expect(reconciled.keptVersions[0]).toBe('0.1.1');
      expect(reconciled.keptVersions).toContain('0.1.0');
      expect(reconciled.availableVersion).toBeNull();
      expect(reconciled.availableTag).toBeUndefined();
      expect(reconciled.availableUrl).toBeUndefined();
      expect(reconciled.availableAssetName).toBeUndefined();
      expect(reconciled.availableAssetSize).toBeUndefined();
      expect(reconciled.availableDownloadUrl).toBeUndefined();
      expect(reconciled.availableSha256).toBeUndefined();
      expect(reconciled.phase).toBeNull();
      expect(reconciled.downloadedPath).toBeUndefined();
      expect(reconciled.downloadProgress).toBeUndefined();
      expect(reconciled.error).toBeNull();
      expect(existsSync(staleInstaller)).toBe(false);

      // Idempotent on second reconciliation
      expect(mgr.reconcileRunningVersion('0.1.1')).toBe(false);

      // Constructor automatically reconciles when options.runningVersion is supplied (including pr-3 tag)
      const autoMgr = new ReleaseManager({
        initialState: {
          ...staleState,
          availableTag: 'pr-3',
          downloadedPath: join(dir, 'non-existent-fake.exe'),
        },
        runningVersion: '0.1.1',
      });
      expect(autoMgr.getState().currentVersion).toBe('0.1.1');
      expect(autoMgr.getState().availableVersion).toBeNull();
      expect(autoMgr.getState().phase).toBeNull();
      expect(autoMgr.getState().downloadedPath).toBeUndefined();

      // Preserves genuinely newer pending update (0.1.2 > 0.1.1)
      const newerMgr = new ReleaseManager({
        initialState: {
          ...staleState,
          availableVersion: '0.1.2',
          availableTag: 'v0.1.2',
          availableAssetName: 'Dynamicode_0.1.2_x64-setup.exe',
          downloadedPath: join(dir, 'Dynamicode_0.1.2_x64-setup.exe'),
        },
        runningVersion: '0.1.1',
      });
      expect(newerMgr.getState().currentVersion).toBe('0.1.1');
      expect(newerMgr.getState().availableVersion).toBe('0.1.2');
      expect(newerMgr.getState().phase).toBe('ready');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('streams installer download, verifies SHA-256, and deletes file on mismatch', async () => {
    const chunk1 = Buffer.from('installer-part-1-');
    const chunk2 = Buffer.from('installer-part-2');
    const fullBytes = Buffer.concat([chunk1, chunk2]);
    const validSha256 = computeSha256(fullBytes);

    const makeStreamFetch = (): FetchLike => async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-length' ? String(fullBytes.byteLength) : null,
      },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunk1);
          controller.enqueue(chunk2);
          controller.close();
        },
      }),
      json: async () => ({}),
    });

    const dir = mkdtempSync(join(tmpdir(), 'dynamic-upd-'));
    try {
      const mgr = new ReleaseManager({
        initialState: makeReleaseState(),
        fetchImpl: makeStreamFetch(),
      });

      const progressEvents: number[] = [];
      const downloaded = await mgr.downloadUpdate({
        downloadUrl: 'https://objects.example.test/Dynamicode_0.9.4_x64-setup.exe',
        updatesDir: dir,
        tag: 'v0.9.4',
        assetName: 'Dynamicode_0.9.4_x64-setup.exe',
        expectedSha256: validSha256,
        onProgress: (p) => progressEvents.push(p),
      });

      expect(downloaded.verified).toBe(true);
      expect(downloaded.sha256).toBe(validSha256);
      expect(downloaded.bytes).toBe(fullBytes.byteLength);
      expect(existsSync(downloaded.downloadedPath)).toBe(true);
      expect(readFileSync(downloaded.downloadedPath).equals(fullBytes)).toBe(true);
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      expect(progressEvents[progressEvents.length - 1]).toBe(1);
      expect(mgr.getState().phase).toBe('ready');
      expect(mgr.getState().downloadedPath).toBe(downloaded.downloadedPath);

      // SHA-256 mismatch must throw and delete the partial/downloaded file
      const badDir = join(dir, 'bad-check');
      await expect(
        mgr.downloadUpdate({
          downloadUrl: 'https://objects.example.test/Dynamicode_0.9.5_x64-setup.exe',
          updatesDir: badDir,
          tag: 'v0.9.5',
          assetName: 'Dynamicode_0.9.5_x64-setup.exe',
          expectedSha256: 'f'.repeat(64),
        }),
      ).rejects.toThrow(/SHA-256/i);

      expect(existsSync(join(badDir, 'v0.9.5', 'Dynamicode_0.9.5_x64-setup.exe'))).toBe(false);
      expect(existsSync(join(badDir, 'v0.9.5', 'Dynamicode_0.9.5_x64-setup.exe.part'))).toBe(false);
      expect(mgr.getState().phase).toBe('error');
      expect(mgr.getState().downloadedPath).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deduplicates concurrent downloadUpdate() calls so they share one fetch and valid SHA-256', async () => {
    const chunk1 = Buffer.from('concurrent-installer-chunk-1-');
    const chunk2 = Buffer.from('concurrent-installer-chunk-2');
    const fullBytes = Buffer.concat([chunk1, chunk2]);
    const validSha256 = computeSha256(fullBytes);

    let fetchCount = 0;
    const delayedFetch: FetchLike = async () => {
      fetchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-length' ? String(fullBytes.byteLength) : null,
        },
        body: new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(chunk1);
            await new Promise((resolve) => setTimeout(resolve, 25));
            controller.enqueue(chunk2);
            controller.close();
          },
        }),
        json: async () => ({}),
      };
    };

    const dir = mkdtempSync(join(tmpdir(), 'dynamic-concurrent-upd-'));
    try {
      const mgr = new ReleaseManager({
        initialState: makeReleaseState(),
        fetchImpl: delayedFetch,
      });

      const opts = {
        downloadUrl: 'https://objects.example.test/Dynamicode_0.1.5_x64-setup.exe',
        updatesDir: dir,
        tag: 'v0.1.5',
        assetName: 'Dynamicode_0.1.5_x64-setup.exe',
        expectedSha256: validSha256,
      };

      const p1 = mgr.downloadUpdate(opts);
      const p2 = mgr.downloadUpdate(opts);
      expect(p1).toBe(p2);

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(fetchCount).toBe(1);
      expect(r1).toEqual(r2);
      expect(r1.verified).toBe(true);
      expect(r1.sha256).toBe(validSha256);
      expect(r1.bytes).toBe(fullBytes.byteLength);
      expect(existsSync(r1.downloadedPath)).toBe(true);
      expect(readFileSync(r1.downloadedPath).equals(fullBytes)).toBe(true);

      // After settlement, a subsequent call starts a fresh download cleanly
      const r3 = await mgr.downloadUpdate(opts);
      expect(fetchCount).toBe(2);
      expect(r3.verified).toBe(true);
      expect(r3.sha256).toBe(validSha256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds mirror download candidate URLs safely with strict HTTPS & GitHub host checks', () => {
    const ghUrl =
      'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.7/Dynamicode_0.1.7_x64-setup.exe';
    const objUrl =
      'https://objects.githubusercontent.com/github-production-release-asset/Dynamicode.exe';

    expect(buildMirrorDownloadUrls(ghUrl, 'auto')).toEqual([
      ...DEFAULT_GITHUB_DOWNLOAD_MIRRORS.map((m) => `${m}${ghUrl}`),
      ghUrl,
    ]);
    expect(buildMirrorDownloadUrls(ghUrl, undefined)).toEqual(
      buildMirrorDownloadUrls(ghUrl, 'auto'),
    );
    expect(buildMirrorDownloadUrls(objUrl, '')).toEqual([
      ...DEFAULT_GITHUB_DOWNLOAD_MIRRORS.map((m) => `${m}${objUrl}`),
      objUrl,
    ]);

    expect(buildMirrorDownloadUrls(ghUrl, 'direct')).toEqual([ghUrl]);
    expect(buildMirrorDownloadUrls(ghUrl, 'none')).toEqual([ghUrl]);
    expect(buildMirrorDownloadUrls(ghUrl, 'off')).toEqual([ghUrl]);

    // Custom HTTPS mirror (with and without trailing slash)
    expect(buildMirrorDownloadUrls(ghUrl, 'https://my-gh.example.com')).toEqual([
      `https://my-gh.example.com/${ghUrl}`,
      ghUrl,
    ]);
    expect(buildMirrorDownloadUrls(ghUrl, 'https://my-gh.example.com/prefix/')).toEqual([
      `https://my-gh.example.com/prefix/${ghUrl}`,
      ghUrl,
    ]);

    // Custom {url} placeholder
    expect(buildMirrorDownloadUrls(ghUrl, 'https://proxy.example.com/get?target={url}')).toEqual([
      `https://proxy.example.com/get?target=${ghUrl}`,
      ghUrl,
    ]);

    // Reject insecure http:// or invalid strings -> fall back to official direct
    expect(buildMirrorDownloadUrls(ghUrl, 'http://insecure.example.com/')).toEqual([ghUrl]);
    expect(buildMirrorDownloadUrls(ghUrl, 'not-a-valid-url')).toEqual([ghUrl]);

    // Non-GitHub URLs are never wrapped
    const otherUrl = 'https://cdn.example.com/Dynamicode.exe';
    expect(buildMirrorDownloadUrls(otherUrl, 'auto')).toEqual([otherUrl]);
    expect(buildMirrorDownloadUrls(otherUrl, 'https://my-gh.example.com/')).toEqual([otherUrl]);
  });

  it('downloads via mirror without leaking Authorization token, and falls back on 502 or SHA-256 tamper', async () => {
    const ghUrl =
      'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.7/Dynamicode_0.1.7_x64-setup.exe';
    const goodBytes = Buffer.from('authentic-dynamicode-v0.1.7-installer');
    const goodSha256 = computeSha256(goodBytes);
    const tamperedBytes = Buffer.from('tampered-malicious-bytes');

    const dir = mkdtempSync(join(tmpdir(), 'dynamic-mirror-upd-'));
    try {
      // 1) Mirror succeeds with valid SHA-256, and NEVER receives Authorization header
      const mirrorCalls: Array<{ url: string; auth?: string }> = [];
      const mirrorOkFetch: FetchLike = async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        mirrorCalls.push({ url, auth: headers.Authorization });
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: {
            get: (n: string) =>
              n.toLowerCase() === 'content-length' ? String(goodBytes.byteLength) : null,
          },
          arrayBuffer: async () =>
            goodBytes.buffer.slice(goodBytes.byteOffset, goodBytes.byteOffset + goodBytes.byteLength),
          json: async () => ({}),
        };
      };

      const mgr1 = new ReleaseManager({
        initialState: makeReleaseState(),
        fetchImpl: mirrorOkFetch,
      });

      const res1 = await mgr1.downloadUpdate({
        downloadUrl: ghUrl,
        updatesDir: join(dir, 'ok'),
        tag: 'v0.1.7',
        assetName: 'Dynamicode_0.1.7_x64-setup.exe',
        expectedSha256: goodSha256,
        downloadMirror: 'auto',
        enableMirrorRacing: false,
        token: 'ghp_secret_token_must_not_leak',
      });

      expect(res1.verified).toBe(true);
      expect(res1.usedMirror).toBe(true);
      expect(res1.usedUrl).toBe(`${DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]}${ghUrl}`);
      expect(mirrorCalls).toHaveLength(1);
      expect(mirrorCalls[0].auth).toBeUndefined();

      // 2) Mirrors return HTTP 502, tampered bytes (SHA-256 mismatch), or network errors
      //    -> falls back cleanly to official GitHub direct (with token)
      const fallbackCalls: Array<{ url: string; auth?: string }> = [];
      const fallbackFetch: FetchLike = async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        fallbackCalls.push({ url, auth: headers.Authorization });

        if (url === `${DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]}${ghUrl}`) {
          return { ok: false, status: 502, statusText: 'Bad Gateway', json: async () => ({}) };
        }
        if (url === `${DEFAULT_GITHUB_DOWNLOAD_MIRRORS[1]}${ghUrl}`) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            arrayBuffer: async () =>
              tamperedBytes.buffer.slice(
                tamperedBytes.byteOffset,
                tamperedBytes.byteOffset + tamperedBytes.byteLength,
              ),
            json: async () => ({}),
          };
        }
        if (url !== ghUrl) {
          throw new Error('ECONNRESET');
        }
        // Official GitHub direct
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: {
            get: (n: string) =>
              n.toLowerCase() === 'content-length' ? String(goodBytes.byteLength) : null,
          },
          arrayBuffer: async () =>
            goodBytes.buffer.slice(goodBytes.byteOffset, goodBytes.byteOffset + goodBytes.byteLength),
          json: async () => ({}),
        };
      };

      const mgr2 = new ReleaseManager({
        initialState: makeReleaseState(),
        fetchImpl: fallbackFetch,
      });

      const res2 = await mgr2.downloadUpdate({
        downloadUrl: ghUrl,
        updatesDir: join(dir, 'fallback'),
        tag: 'v0.1.7',
        assetName: 'Dynamicode_0.1.7_x64-setup.exe',
        expectedSha256: goodSha256,
        downloadMirror: 'auto',
        enableMirrorRacing: false,
        token: 'ghp_secret_direct_only',
      });

      expect(res2.verified).toBe(true);
      expect(res2.usedMirror).toBe(false);
      expect(res2.usedUrl).toBe(ghUrl);
      expect(res2.sha256).toBe(goodSha256);
      expect(readFileSync(res2.downloadedPath).equals(goodBytes)).toBe(true);

      // Verify all mirrors had NO Authorization header, while official direct DID receive it
      expect(fallbackCalls).toHaveLength(DEFAULT_GITHUB_DOWNLOAD_MIRRORS.length + 1);
      for (let i = 0; i < DEFAULT_GITHUB_DOWNLOAD_MIRRORS.length; i += 1) {
        expect(fallbackCalls[i].auth).toBeUndefined();
      }
      const directCall = fallbackCalls[fallbackCalls.length - 1];
      expect(directCall.url).toBe(ghUrl);
      expect(directCall.auth).toBe('Bearer ghp_secret_direct_only');

      // 3) SHA256SUMS.txt mirror fallback when direct fetch fails and asset.digest is absent
      const sumsUrl =
        'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.7/SHA256SUMS.txt';
      const sumsCalls: Array<{ url: string; auth?: string }> = [];
      const sumsFallbackFetch: FetchLike = async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        sumsCalls.push({ url, auth: headers.Authorization });

        if (url.includes('/releases?per_page=15')) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            json: async () => [
              {
                tag_name: 'v0.1.7',
                draft: false,
                prerelease: false,
                published_at: '2026-12-22T02:00:00Z',
                body: '- Mirror support',
                assets: [
                  {
                    name: 'Dynamicode_0.1.7_x64-setup.exe',
                    size: goodBytes.byteLength,
                    browser_download_url: ghUrl,
                  },
                  {
                    name: 'SHA256SUMS.txt',
                    size: 120,
                    browser_download_url: sumsUrl,
                  },
                ],
              },
            ],
          };
        }
        if (url === sumsUrl) {
          throw new Error('ETIMEDOUT');
        }
        if (url === `${DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]}${sumsUrl}`) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            json: async () => ({}),
            text: async () => `${goodSha256}  Dynamicode_0.1.7_x64-setup.exe\n`,
          };
        }
        return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
      };

      const mgr3 = new ReleaseManager({
        initialState: {
          ...makeReleaseState(),
          currentVersion: '0.1.6',
          availableVersion: null,
        },
        platform: 'win32',
        arch: 'x64',
        fetchImpl: sumsFallbackFetch,
      });

      const settings = cloneSeedSettings();
      settings.release.channel = 'stable';
      const checkRes = await mgr3.checkForUpdates(settings, { token: 'ghp_no_leak' });
      expect(checkRes.online).toBe(true);
      expect(checkRes.availableSha256).toBe(goodSha256);
      const mirrorSumsCall = sumsCalls.find(
        (c) => c.url === `${DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]}${sumsUrl}`,
      );
      expect(mirrorSumsCall).toBeDefined();
      expect(mirrorSumsCall?.auth).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('races mirrors in parallel and selects the fastest mirror over slower ones', async () => {
    const ghUrl =
      'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/Dynamicode_0.1.9_x64-setup.exe';
    const fastMirror = DEFAULT_GITHUB_DOWNLOAD_MIRRORS[2]; // edgeone.gh-proxy.org
    const slowMirror = DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]; // hk.gh-proxy.com
    const probeBytes = Buffer.alloc(65_536, 0x42);

    const candidates = buildMirrorDownloadUrls(ghUrl, 'auto');
    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();

      if (url === `${fastMirror}${ghUrl}`) {
        await new Promise((r) => setTimeout(r, 5));
        return {
          ok: true,
          status: 206,
          statusText: 'Partial Content',
          headers: {
            get: (n: string) =>
              n.toLowerCase() === 'content-range' ? `bytes 0-65535/10485760` : null,
          },
          arrayBuffer: async () =>
            probeBytes.buffer.slice(probeBytes.byteOffset, probeBytes.byteOffset + probeBytes.byteLength),
          json: async () => ({}),
        };
      }
      if (url === `${slowMirror}${ghUrl}`) {
        await new Promise((r) => setTimeout(r, 90));
        return {
          ok: true,
          status: 206,
          statusText: 'Partial Content',
          headers: {
            get: (n: string) =>
              n.toLowerCase() === 'content-range' ? `bytes 0-65535/10485760` : null,
          },
          arrayBuffer: async () =>
            probeBytes.buffer.slice(probeBytes.byteOffset, probeBytes.byteOffset + probeBytes.byteLength),
          json: async () => ({}),
        };
      }
      return { ok: false, status: 503, statusText: 'Service Unavailable', json: async () => ({}) };
    };

    const ranked = await rankDownloadCandidates(candidates, ghUrl, mockFetch, {
      enableMirrorRacing: true,
      probeTimeoutMs: 2_000,
    });

    expect(ranked[0].url).toBe(`${fastMirror}${ghUrl}`);
    expect(ranked[0].sourceLabel).toBe(extractSourceLabel(fastMirror));
    expect(ranked[0].supportsRange).toBe(true);
    expect(ranked[0].totalBytes).toBe(10_485_760);
    expect(ranked[1].url).toBe(`${slowMirror}${ghUrl}`);
    expect(ranked[ranked.length - 1].url).toBe(ghUrl);
    expect(ranked[ranked.length - 1].isOfficialDirect).toBe(true);
  });

  it('downloads 256 KB via concurrent HTTP 206 Range chunks, verifies SHA-256, reports telemetry, and fails over a broken chunk', async () => {
    const ghUrl =
      'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/Dynamicode_0.1.9_x64-setup.exe';
    const totalSize = 256 * 1024;
    const payload = Buffer.alloc(totalSize);
    for (let i = 0; i < totalSize; i += 1) {
      payload[i] = (i * 31 + 17) & 0xff;
    }
    const expectedSha256 = computeSha256(payload);

    const fastMirror = DEFAULT_GITHUB_DOWNLOAD_MIRRORS[1]; // cdn.gh-proxy.org
    const backupMirror = DEFAULT_GITHUB_DOWNLOAD_MIRRORS[0]; // hk.gh-proxy.com
    let failedChunk2Once = false;
    let rangeChunkRequests = 0;

    const rangeFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rangeHeader = headers.Range ?? headers.range;

      // Mirror racing: fastMirror is fastest, backupMirror is slower, others fail
      const isFast = url === `${fastMirror}${ghUrl}`;
      const isBackup = url === `${backupMirror}${ghUrl}`;
      const isDirect = url === ghUrl;

      if (!isFast && !isBackup && !isDirect) {
        return { ok: false, status: 502, statusText: 'Bad Gateway', json: async () => ({}) };
      }

      if (!isDirect) {
        expect(headers.Authorization).toBeUndefined();
      }

      if (isBackup && rangeHeader === 'bytes=0-65535') {
        await new Promise((r) => setTimeout(r, 60));
      } else if (isFast && rangeHeader === 'bytes=0-65535') {
        await new Promise((r) => setTimeout(r, 5));
      }

      const match = rangeHeader ? /^bytes=(\d+)-(\d+)$/.exec(rangeHeader) : null;
      if (!match) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: {
            get: (n: string) =>
              n.toLowerCase() === 'content-length' ? String(totalSize) : null,
          },
          arrayBuffer: async () =>
            payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
          json: async () => ({}),
        };
      }

      const start = Number.parseInt(match[1], 10);
      const end = Math.min(totalSize - 1, Number.parseInt(match[2], 10));

      // Inject a single-chunk failure on fastMirror for chunk #2 (offset 65536) to test per-chunk failover
      if (isFast && start === 65_536 && !failedChunk2Once) {
        failedChunk2Once = true;
        return { ok: false, status: 500, statusText: 'Chunk Glitched', json: async () => ({}) };
      }

      if (rangeHeader !== 'bytes=0-65535') {
        rangeChunkRequests += 1;
      }

      const slice = payload.subarray(start, end + 1);
      return {
        ok: true,
        status: 206,
        statusText: 'Partial Content',
        headers: {
          get: (n: string) => {
            const lower = n.toLowerCase();
            if (lower === 'content-range') return `bytes ${start}-${end}/${totalSize}`;
            if (lower === 'content-length') return String(slice.byteLength);
            return null;
          },
        },
        arrayBuffer: async () =>
          slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
        json: async () => ({}),
      };
    };

    const dir = mkdtempSync(join(tmpdir(), 'dynamic-range-upd-'));
    try {
      const mgr = new ReleaseManager({
        initialState: makeReleaseState(),
        fetchImpl: rangeFetch,
      });

      const metaEvents: Array<{
        progress: number;
        speedBytesPerSec: number;
        sourceLabel: string;
      }> = [];

      const res = await mgr.downloadUpdate({
        downloadUrl: ghUrl,
        updatesDir: dir,
        tag: 'v0.1.9',
        assetName: 'Dynamicode_0.1.9_x64-setup.exe',
        expectedSha256,
        downloadMirror: 'auto',
        concurrency: 4,
        chunkSizeBytes: 32 * 1024,
        token: 'ghp_range_secret',
        onProgress: (progress, _received, _total, meta) => {
          if (meta) {
            metaEvents.push({
              progress,
              speedBytesPerSec: meta.speedBytesPerSec,
              sourceLabel: meta.sourceLabel,
            });
          }
        },
      });

      expect(failedChunk2Once).toBe(true);
      expect(rangeChunkRequests).toBe(8); // 256 KB / 32 KB = 8 chunks
      expect(res.verified).toBe(true);
      expect(res.usedMirror).toBe(true);
      expect(res.usedUrl).toBe(`${fastMirror}${ghUrl}`);
      expect(res.sha256).toBe(expectedSha256);
      expect(res.bytes).toBe(totalSize);
      expect(readFileSync(res.downloadedPath).equals(payload)).toBe(true);
      expect(metaEvents.length).toBeGreaterThanOrEqual(8);
      expect(metaEvents.some((e) => e.speedBytesPerSec > 0)).toBe(true);
      expect(metaEvents.some((e) => e.sourceLabel === 'cdn.gh-proxy.org')).toBe(true);
      expect(metaEvents.some((e) => e.sourceLabel === 'hk.gh-proxy.com')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('matches hot-update bundle asset and populates availableHot* fields with SHA-256', async () => {
    const hotSha = computeSha256('hot-tar-gz-0.1.9');
    const fullSha = computeSha256('full-setup-0.1.9');

    const assets = [
      {
        name: 'Dynamicode_0.1.9_x64-setup.exe',
        size: 160_000_000,
        browser_download_url:
          'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/Dynamicode_0.1.9_x64-setup.exe',
      },
      {
        name: 'dynamicode-v0.1.8-hot.tar.gz',
        size: 1_200_000,
        browser_download_url:
          'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/dynamicode-v0.1.8-hot.tar.gz',
      },
      {
        name: 'dynamicode-v0.1.9-hot.tar.gz',
        size: 1_550_000,
        browser_download_url:
          'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/dynamicode-v0.1.9-hot.tar.gz',
      },
      {
        name: 'SHA256SUMS.txt',
        size: 256,
        browser_download_url:
          'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.9/SHA256SUMS.txt',
      },
    ];

    expect(selectHotUpdateAsset(assets)?.name).toBe('dynamicode-v0.1.9-hot.tar.gz');

    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes('/releases?per_page=15')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => [
            {
              tag_name: 'v0.1.9',
              draft: false,
              prerelease: false,
              published_at: '2026-12-22T03:00:00Z',
              body: '- Incremental hot-update bundle (#9)',
              assets,
            },
          ],
        };
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({}),
          text: async () =>
            `${fullSha}  Dynamicode_0.1.9_x64-setup.exe\n${hotSha}  dynamicode-v0.1.9-hot.tar.gz\n`,
        };
      }
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };

    const mgr = new ReleaseManager({
      initialState: {
        ...makeReleaseState(),
        currentVersion: '0.1.8',
        availableVersion: null,
      },
      platform: 'win32',
      arch: 'x64',
      fetchImpl: mockFetch,
    });

    const settings = cloneSeedSettings();
    settings.release.channel = 'stable';

    const check = await mgr.checkForUpdates(settings);
    expect(check.online).toBe(true);
    expect(check.updateAvailable).toBe(true);
    expect(check.availableAssetName).toBe('Dynamicode_0.1.9_x64-setup.exe');
    expect(check.availableSha256).toBe(fullSha);
    expect(check.availableHotAssetName).toBe('dynamicode-v0.1.9-hot.tar.gz');
    expect(check.availableHotAssetSize).toBe(1_550_000);
    expect(check.availableHotDownloadUrl).toContain('dynamicode-v0.1.9-hot.tar.gz');
    expect(check.availableHotSha256).toBe(hotSha);

    const st = mgr.getState();
    expect(st.availableHotAssetName).toBe('dynamicode-v0.1.9-hot.tar.gz');
    expect(st.availableHotSha256).toBe(hotSha);

    // Reconciling to 0.1.9 clears both full & hot available fields
    expect(mgr.reconcileRunningVersion('0.1.9')).toBe(true);
    expect(mgr.getState().availableHotAssetName).toBeUndefined();
    expect(mgr.getState().availableHotDownloadUrl).toBeUndefined();
    expect(mgr.getState().availableHotSha256).toBeUndefined();
  });

  it('verifies SHA-256 checksums for buffers and files', async () => {
    const payload = 'dynamic-ade-release-artifact-v0.9.5';
    const digest = computeSha256(payload);

    expect(verifySha256(payload, digest).valid).toBe(true);
    expect(verifySha256(payload, `sha256:${digest.toUpperCase()}`).valid).toBe(true);
    expect(verifySha256(payload, '0'.repeat(64)).valid).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'dynamic-rel-'));
    try {
      const filePath = join(dir, 'artifact.bin');
      writeFileSync(filePath, payload, 'utf8');
      const fileCheck = await verifyFileSha256(filePath, digest);
      expect(fileCheck.valid).toBe(true);
      expect(fileCheck.actual).toBe(digest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('GitHubCliAdapter (L1 gh CLI wrapper)', () => {
  it('gracefully handles missing gh CLI, unauthenticated state, and non-GitHub repos', async () => {
    const missingRunner: CommandRunner = async () => ({
      exitCode: null,
      stdout: '',
      stderr: '',
      errorCode: 'ENOENT',
      message: 'spawn gh ENOENT',
    });
    const missingGh = new GitHubCliAdapter({ runner: missingRunner });
    const missingRes = await missingGh.checkAuthStatus();
    expect(missingRes.available).toBe(false);
    expect(missingRes.reason).toBe('missing_cli');

    const unauthRunner: CommandRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'You are not logged into any GitHub hosts. Run gh auth login to authenticate.',
    });
    const unauthGh = new GitHubCliAdapter({ runner: unauthRunner });
    const unauthRes = await unauthGh.listPullRequests();
    expect(unauthRes.available).toBe(false);
    expect(unauthRes.reason).toBe('unauthenticated');

    const nonRepoRunner: CommandRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'failed to run git: fatal: not a git repository (or any of the parent directories)',
    });
    const nonRepoGh = new GitHubCliAdapter({ runner: nonRepoRunner });
    const nonRepoRes = await nonRepoGh.viewPullRequest(128);
    expect(nonRepoRes.available).toBe(false);
    expect(nonRepoRes.reason).toBe('not_github_repo');
  });

  it('parses gh PR list, checks -> CiRun, unified diff, draft PR creation, and merge', async () => {
    const sampleDiff = [
      'diff --git a/src/login.ts b/src/login.ts',
      'index 1111111..2222222 100644',
      '--- a/src/login.ts',
      '+++ b/src/login.ts',
      '@@ -10,3 +10,4 @@ export function login() {',
      '   const ok = true;',
      '-  return false;',
      '+  return ok;',
      '+  // done',
    ].join('\n');

    const runner: CommandRunner = async ({ args }) => {
      if (args[0] === 'auth') {
        return {
          exitCode: 0,
          stdout: 'github.com\n  ✓ Logged in to github.com account octocat (keyring)',
          stderr: '',
        };
      }
      if (args[0] === 'pr' && args[1] === 'list') {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              number: 128,
              title: 'Refactor login',
              state: 'OPEN',
              isDraft: false,
              headRefName: 'agent/t-139-login',
              baseRefName: 'main',
              additions: 2,
              deletions: 1,
              changedFiles: 1,
            },
          ]),
          stderr: '',
        };
      }
      if (args[0] === 'pr' && args[1] === 'checks') {
        return {
          exitCode: 8, // gh exits 8 when a check fails while still returning JSON
          stdout: JSON.stringify([
            {
              name: 'Lint',
              state: 'FAILURE',
              bucket: 'fail',
              startedAt: '2026-12-20T10:00:00Z',
              completedAt: '2026-12-20T10:00:41Z',
              description: '2 unused imports',
            },
            {
              name: 'Typecheck',
              state: 'SUCCESS',
              bucket: 'pass',
              startedAt: '2026-12-20T10:00:00Z',
              completedAt: '2026-12-20T10:01:02Z',
            },
          ]),
          stderr: '',
        };
      }
      if (args[0] === 'pr' && args[1] === 'diff') {
        return { exitCode: 0, stdout: sampleDiff, stderr: '' };
      }
      if (args[0] === 'run' && args[1] === 'view') {
        return { exitCode: 0, stdout: 'ERROR: lint failed at line 3', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'create') {
        return { exitCode: 0, stdout: 'https://github.com/you/shop-app/pull/135\n', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        return { exitCode: 0, stdout: 'Merged pull request #128', stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: `unexpected args: ${args.join(' ')}` };
    };

    const gh = new GitHubCliAdapter({ runner });

    const auth = await gh.checkAuthStatus();
    expect(auth.available).toBe(true);
    expect(auth.data?.account).toBe('octocat');

    const prs = await gh.listPullRequests({ state: 'open' });
    expect(prs.available).toBe(true);
    expect(prs.data).toHaveLength(1);
    expect(prs.data?.[0].number).toBe(128);

    const checks = await gh.getPullRequestChecks(128);
    expect(checks.available).toBe(true);
    const validatedCiRun = CiRunSchema.parse(checks.data);
    expect(validatedCiRun.runs[0].result).toBe('fail');
    expect(validatedCiRun.runs[0].checks[0]).toMatchObject({
      name: 'Lint',
      status: 'fail',
      dur: '41s',
      note: '2 unused imports',
    });
    expect(validatedCiRun.runs[0].checks[1]).toMatchObject({
      name: 'Typecheck',
      status: 'ok',
      dur: '1m 02s',
    });

    const diff = await gh.getPullRequestDiff(128);
    expect(diff.available).toBe(true);
    expect(diff.data?.totalAdd).toBe(2);
    expect(diff.data?.totalDel).toBe(1);
    expect(diff.data?.files[0]).toEqual({ path: 'src/login.ts', add: 2, del: 1 });

    const log = await gh.getRunFailedLog(999);
    expect(log.data).toContain('lint failed');

    const draft = await gh.createDraftPullRequest({ title: 'WIP login' });
    expect(draft.data?.prNumber).toBe(135);

    const merged = await gh.mergePullRequest(128, { method: 'squash', deleteBranch: true });
    expect(merged.data?.merged).toBe(true);

    // Direct pure helpers
    expect(parseUnifiedDiff(sampleDiff).fileDiffs[0].lines).toHaveLength(4);
    const mapped = mapGhChecksToCiRun(128, [{ name: 'Build', bucket: 'pass' }]);
    expect(mapped.runs[0].result).toBe('ok');
  });
});

describe('McpClientHost (L2 JSON-RPC 2.0 stdio MCP client)', () => {
  const MOCK_MCP_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const req = JSON.parse(line);
      if (req.id === undefined) return;
      if (req.method === 'initialize') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock-mcp', version: '1.0.0' }
          }
        }) + '\\n');
      } else if (req.method === 'tools/list') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object' } }]
          }
        }) + '\\n');
      } else if (req.method === 'tools/call') {
        const text = (req.params && req.params.arguments && req.params.arguments.text) || '';
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            content: [{ type: 'text', text: 'echo:' + text }],
            isError: false
          }
        }) + '\\n');
      } else if (req.method === 'resources/list') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            resources: [{ uri: 'memo://readme', name: 'README', mimeType: 'text/plain' }]
          }
        }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32601, message: 'Method not found: ' + req.method }
        }) + '\\n');
      }
    });
  `;

  it('connects to a stdio MCP server, runs initialize/tools/resources, tracks scopes, and shuts down cleanly', async () => {
    const host = new McpClientHost({ defaultRequestTimeoutMs: 5_000 });
    try {
      const init = await host.connectServer({
        id: 'mock-echo',
        name: 'Mock Echo MCP',
        command: process.execPath,
        args: ['-e', MOCK_MCP_SCRIPT],
      });

      expect(init.serverInfo?.name).toBe('mock-mcp');
      expect(host.getServerStatus('mock-echo')?.state).toBe('connected');

      host.attachToScope('mock-echo', { projectId: 'shop', taskId: 'T-139' });
      expect(host.listServersForScope({ projectId: 'shop' })).toHaveLength(1);
      expect(host.listServersForScope({ taskId: 'T-139' })).toHaveLength(1);
      expect(host.listServersForScope({ projectId: 'other' })).toHaveLength(0);

      const tools = await host.listTools('mock-echo');
      expect(tools.map((t) => t.name)).toEqual(['echo']);

      const callRes = await host.callTool('mock-echo', 'echo', { text: 'hello-dynamic' });
      expect(callRes.isError).toBe(false);
      expect(callRes.content[0].text).toBe('echo:hello-dynamic');

      const resources = await host.listResources('mock-echo');
      expect(resources[0]).toMatchObject({ uri: 'memo://readme', name: 'README' });

      host.detachFromScope('mock-echo', { taskId: 'T-139' });
      expect(host.listServersForScope({ taskId: 'T-139' })).toHaveLength(0);
    } finally {
      await host.disconnectAll();
    }

    expect(host.getServerStatus('mock-echo')?.state).toBe('disconnected');
  });

  it('rejects requests cleanly on timeout and cleans up child process', async () => {
    const HANGING_SCRIPT = `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const req = JSON.parse(line);
        if (req.method === 'initialize') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { protocolVersion: '2024-11-05', capabilities: {} }
          }) + '\\n');
        }
        // Intentionally ignore tools/list & tools/call to trigger per-request timeout
      });
    `;

    const host = new McpClientHost({
      defaultConnectTimeoutMs: 5_000,
      defaultRequestTimeoutMs: 5_000,
      defaultShutdownTimeoutMs: 500,
    });
    try {
      await host.connectServer({
        id: 'slow-mcp',
        name: 'Slow MCP',
        command: process.execPath,
        args: ['-e', HANGING_SCRIPT],
      });

      await expect(host.listTools('slow-mcp', { timeoutMs: 200 })).rejects.toThrow(/timed out/i);
      await expect(
        host.callTool('slow-mcp', 'slow_op', {}, { timeoutMs: 200 }),
      ).rejects.toThrow(/timed out/i);
    } finally {
      await host.disconnectAll();
    }
  });
});

describe('DefaultIntegrationsGateway facade', () => {
  it('enforces approval policy, routes gh & release tools, and respects enabled flags', async () => {
    const settings = cloneSeedSettings();
    const integrations = makeIntegrations();
    const releaseState = makeReleaseState();
    const runner: CommandRunner = async ({ args }) => {
      if (args[0] === 'pr' && args[1] === 'list') {
        return { exitCode: 0, stdout: '[]', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        return { exitCode: 0, stdout: 'Merged', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const gateway = createIntegrationsGateway({
      settings,
      integrations,
      releaseState,
      github: { runner },
    });

    expect(gateway).toBeInstanceOf(DefaultIntegrationsGateway);
    expect(gateway.list().length).toBe(integrations.length);
    expect(gateway.checkApprovalLevel('read')).toBe('L0');
    expect(gateway.checkApprovalLevel('merge')).toBe('L2');

    // L0 read works immediately
    const listRes = await gateway.invokeTool({
      integrationId: 'gh',
      action: 'pr.list',
      args: {},
    });
    expect(listRes.ok).toBe(true);
    expect(listRes.data).toEqual([]);

    // L2 merge is blocked until approved
    const blockedMerge = await gateway.invokeTool({
      integrationId: 'gh',
      action: 'pr.merge',
      args: { prNumber: 128 },
    });
    expect(blockedMerge.ok).toBe(false);
    expect(blockedMerge.approvalRequired).toBe('L2');

    // L2 merge succeeds once explicitly approved
    const approvedMerge = await gateway.invokeTool({
      integrationId: 'gh',
      action: 'pr.merge',
      args: { prNumber: 128, __approved: true },
    });
    expect(approvedMerge.ok).toBe(true);

    // Disabling an integration blocks invocation
    expect(gateway.setEnabled('gh', false)).toBe(true);
    const disabledRes = await gateway.invokeTool({
      integrationId: 'gh',
      action: 'pr.list',
      args: {},
    });
    expect(disabledRes.ok).toBe(false);
    expect(disabledRes.error).toContain('未启用');
  });
});
