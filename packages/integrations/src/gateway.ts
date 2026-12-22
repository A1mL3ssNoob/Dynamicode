import type {
  AppSettings,
  ApprovalLevel,
  CiRun,
  IntegrationInvocation,
  IntegrationInvocationResult,
  IntegrationItem,
  IntegrationsGateway,
  ReleaseState,
  ReviewItem,
} from '@dynamic/protocol';
import {
  ApprovalPolicy,
  type ApprovalAction,
  type ApprovalEvaluation,
  type MergeGateResult,
} from './approval-policy.js';
import {
  GitHubCliAdapter,
  type GitHubCliAdapterOptions,
} from './github-cli.js';
import { McpClientHost, type McpClientHostOptions } from './mcp-host.js';
import {
  DEFAULT_RELEASE_REPO,
  ReleaseManager,
  type ReleaseManagerOptions,
} from './release-manager.js';

export interface IntegrationsGatewayOptions {
  settings: AppSettings;
  integrations?: IntegrationItem[];
  releaseState?: ReleaseState;
  github?: GitHubCliAdapter | GitHubCliAdapterOptions;
  mcp?: McpClientHost | McpClientHostOptions;
  releaseManager?: ReleaseManager | Omit<ReleaseManagerOptions, 'initialState'>;
}

const DEFAULT_RELEASE_STATE: ReleaseState = {
  currentVersion: '0.1.0',
  availableVersion: null,
  phase: null,
  keptVersions: [],
  releases: [],
  repo: DEFAULT_RELEASE_REPO,
  devBuild: {
    ver: '0.1.0-dev',
    branch: 'main',
    device: 'local',
    port: 5174,
    dataDir: '~/.dynamic-dev',
    status: 'offline',
  },
};

function resolveApprovalActionForInvocation(req: IntegrationInvocation): string {
  const { integrationId, action } = req;

  if (integrationId === 'gh' || integrationId === 'github-cli') {
    switch (action) {
      case 'auth.status':
      case 'pr.list':
      case 'pr.view':
      case 'pr.diff':
      case 'pr.checks':
      case 'run.log_failed':
        return 'read';
      case 'pr.create_draft':
      case 'draft':
        return 'draft';
      case 'pr.merge':
      case 'merge':
        return 'merge';
      default:
        return action;
    }
  }

  if (integrationId === 'release' || integrationId === 'release-manager') {
    switch (action) {
      case 'check':
      case 'can_update':
      case 'download':
      case 'status':
        return 'read';
      case 'apply':
      case 'rollback':
      case 'publish':
        return 'release';
      default:
        return action;
    }
  }

  if (action === 'tools/list' || action === 'resources/list') {
    return 'read';
  }

  return action;
}

/**
 * Cohesive facade implementing `@dynamic/protocol`'s `IntegrationsGateway`.
 *
 * Combines:
 * - L0/L1/L2 ApprovalPolicy + CI/Review dual merge gate
 * - L1 Native GitHub CLI Adapter (`gh`)
 * - L2 Standard MCP Client Host (JSON-RPC 2.0 over stdio)
 * - Self-Update & Rollback ReleaseManager
 */
export class DefaultIntegrationsGateway implements IntegrationsGateway {
  public readonly approvalPolicy: ApprovalPolicy;
  public readonly github: GitHubCliAdapter;
  public readonly mcp: McpClientHost;
  public readonly releaseManager: ReleaseManager;

  private integrations: IntegrationItem[];

  constructor(options: IntegrationsGatewayOptions) {
    this.approvalPolicy = new ApprovalPolicy(structuredClone(options.settings));
    this.integrations = structuredClone(options.integrations ?? []);

    this.github =
      options.github instanceof GitHubCliAdapter
        ? options.github
        : new GitHubCliAdapter(options.github);

    this.mcp =
      options.mcp instanceof McpClientHost ? options.mcp : new McpClientHost(options.mcp);

    if (options.releaseManager instanceof ReleaseManager) {
      this.releaseManager = options.releaseManager;
    } else {
      this.releaseManager = new ReleaseManager({
        initialState: options.releaseState ?? DEFAULT_RELEASE_STATE,
        ...(options.releaseManager ?? {}),
      });
    }
  }

  getSettings(): AppSettings {
    return this.approvalPolicy.getSettings();
  }

  updateSettings(settings: AppSettings): void {
    this.approvalPolicy.updateSettings(structuredClone(settings));
  }

  list(): IntegrationItem[] {
    return structuredClone(this.integrations);
  }

  setEnabled(integrationId: string, on: boolean): boolean {
    const item = this.integrations.find((i) => i.id === integrationId);
    if (!item) return false;
    item.on = on;
    return true;
  }

  upsertIntegration(item: IntegrationItem): void {
    const idx = this.integrations.findIndex((i) => i.id === item.id);
    if (idx === -1) {
      this.integrations.push(structuredClone(item));
    } else {
      this.integrations[idx] = structuredClone(item);
    }
  }

  checkApprovalLevel(action: string): ApprovalLevel {
    return this.approvalPolicy.checkLevel(action);
  }

  evaluateApproval(action: ApprovalAction | string): ApprovalEvaluation {
    return this.approvalPolicy.evaluate(action);
  }

  evaluateMergeGate(
    ciRun: CiRun | null | undefined,
    review: ReviewItem | null | undefined,
  ): MergeGateResult {
    return this.approvalPolicy.evaluateMergeGate(ciRun, review);
  }

  async invokeTool(req: IntegrationInvocation): Promise<IntegrationInvocationResult> {
    const registered = this.integrations.find((i) => i.id === req.integrationId);
    if (registered && !registered.on) {
      return {
        ok: false,
        error: `集成 "${registered.name}" (${registered.id}) 当前未启用。`,
      };
    }

    const approvalAction = resolveApprovalActionForInvocation(req);
    const evaluation = this.approvalPolicy.evaluate(approvalAction);
    const alreadyApproved = req.args.__approved === true;

    if (evaluation.requiresAsk && !alreadyApproved) {
      return {
        ok: false,
        approvalRequired: evaluation.level,
        error: evaluation.reason,
      };
    }

    // 1. L1 GitHub CLI Adapter
    if (req.integrationId === 'gh' || req.integrationId === 'github-cli') {
      return this.invokeGitHub(req.action, req.args);
    }

    // 2. Release Manager
    if (req.integrationId === 'release' || req.integrationId === 'release-manager') {
      return this.invokeRelease(req.action, req.args);
    }

    // 3. L2 MCP Client Host
    const mcpServerId = req.integrationId.startsWith('mcp:')
      ? req.integrationId.slice(4)
      : req.integrationId;

    if (this.mcp.hasServer(mcpServerId)) {
      return this.invokeMcp(mcpServerId, req.action, req.args);
    }

    return {
      ok: false,
      error: `未找到可用的集成处理器: "${req.integrationId}"`,
    };
  }

  private async invokeGitHub(
    action: string,
    args: Record<string, unknown>,
  ): Promise<IntegrationInvocationResult> {
    const cwd = typeof args.cwd === 'string' ? args.cwd : undefined;

    switch (action) {
      case 'auth.status': {
        const res = await this.github.checkAuthStatus(cwd);
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.list': {
        const state =
          args.state === 'open' ||
          args.state === 'closed' ||
          args.state === 'merged' ||
          args.state === 'all'
            ? args.state
            : undefined;
        const limit = typeof args.limit === 'number' ? args.limit : undefined;
        const res = await this.github.listPullRequests({ state, limit, cwd });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.view': {
        const prNumber = Number(args.prNumber ?? args.pr);
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          return { ok: false, error: 'pr.view 需要有效的正整数 prNumber' };
        }
        const res = await this.github.viewPullRequest(prNumber, { cwd });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.diff': {
        const prNumber = Number(args.prNumber ?? args.pr);
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          return { ok: false, error: 'pr.diff 需要有效的正整数 prNumber' };
        }
        const res = await this.github.getPullRequestDiff(prNumber, { cwd });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.checks': {
        const prNumber = Number(args.prNumber ?? args.pr);
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          return { ok: false, error: 'pr.checks 需要有效的正整数 prNumber' };
        }
        const runNumber = typeof args.runNumber === 'number' ? args.runNumber : undefined;
        const res = await this.github.getPullRequestChecks(prNumber, { cwd, runNumber });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'run.log_failed': {
        const runId = args.runId;
        if (typeof runId !== 'string' && typeof runId !== 'number') {
          return { ok: false, error: 'run.log_failed 需要 runId' };
        }
        const res = await this.github.getRunFailedLog(runId, { cwd });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.create_draft':
      case 'draft': {
        if (typeof args.title !== 'string' || !args.title.trim()) {
          return { ok: false, error: 'pr.create_draft 需要非空 title' };
        }
        const res = await this.github.createDraftPullRequest({
          title: args.title,
          body: typeof args.body === 'string' ? args.body : undefined,
          base: typeof args.base === 'string' ? args.base : undefined,
          head: typeof args.head === 'string' ? args.head : undefined,
          cwd,
        });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      case 'pr.merge':
      case 'merge': {
        const prNumber = Number(args.prNumber ?? args.pr);
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          return { ok: false, error: 'pr.merge 需要有效的正整数 prNumber' };
        }
        const method =
          args.method === 'merge' || args.method === 'squash' || args.method === 'rebase'
            ? args.method
            : undefined;
        const deleteBranch = typeof args.deleteBranch === 'boolean' ? args.deleteBranch : undefined;
        const res = await this.github.mergePullRequest(prNumber, { method, deleteBranch, cwd });
        return res.available && !res.error
          ? { ok: true, data: res.data }
          : { ok: false, data: res, error: res.error };
      }
      default:
        return { ok: false, error: `不支持的 GitHub CLI 动作: "${action}"` };
    }
  }

  private async invokeRelease(
    action: string,
    args: Record<string, unknown>,
  ): Promise<IntegrationInvocationResult> {
    const settings = this.getSettings();

    switch (action) {
      case 'status':
        return { ok: true, data: this.releaseManager.getState() };
      case 'check': {
        const repo = typeof args.repo === 'string' ? args.repo : undefined;
        const token = typeof args.token === 'string' ? args.token : undefined;
        const res = await this.releaseManager.checkForUpdates(settings, { repo, token });
        return { ok: true, data: res };
      }
      case 'can_update': {
        const activeSessions =
          typeof args.activeSessionsCount === 'number' ? args.activeSessionsCount : 0;
        const force = args.force === true;
        return {
          ok: true,
          data: this.releaseManager.canUpdateNow(activeSessions, settings, { force }),
        };
      }
      case 'download': {
        if (typeof args.updatesDir !== 'string' || !args.updatesDir.trim()) {
          return { ok: false, error: 'download 需要 updatesDir' };
        }
        try {
          const res = await this.releaseManager.downloadUpdate({
            updatesDir: args.updatesDir,
            downloadUrl: typeof args.downloadUrl === 'string' ? args.downloadUrl : undefined,
            tag: typeof args.tag === 'string' ? args.tag : undefined,
            assetName: typeof args.assetName === 'string' ? args.assetName : undefined,
            expectedSha256:
              typeof args.expectedSha256 === 'string' ? args.expectedSha256 : undefined,
            downloadMirror:
              typeof args.downloadMirror === 'string'
                ? args.downloadMirror
                : settings.release.downloadMirror,
            token: typeof args.token === 'string' ? args.token : undefined,
          });
          return { ok: true, data: res };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
      case 'apply': {
        const targetVersion =
          typeof args.targetVersion === 'string' ? args.targetVersion : undefined;
        const res = this.releaseManager.applyUpdate(targetVersion);
        return res.ok ? { ok: true, data: res } : { ok: false, data: res, error: res.error };
      }
      case 'rollback': {
        if (typeof args.targetVersion !== 'string' || !args.targetVersion.trim()) {
          return { ok: false, error: 'rollback 需要 targetVersion' };
        }
        const automatic = args.automatic === true;
        const res = this.releaseManager.rollback(args.targetVersion, settings, { automatic });
        if (res.ok) {
          this.updateSettings(res.settings);
          return { ok: true, data: res };
        }
        return { ok: false, data: res, error: res.error };
      }
      default:
        return { ok: false, error: `不支持的 ReleaseManager 动作: "${action}"` };
    }
  }

  private async invokeMcp(
    serverId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<IntegrationInvocationResult> {
    try {
      if (action === 'tools/list') {
        const tools = await this.mcp.listTools(serverId);
        return { ok: true, data: tools };
      }
      if (action === 'resources/list') {
        const resources = await this.mcp.listResources(serverId);
        return { ok: true, data: resources };
      }
      if (action === 'tools/call') {
        const toolName = typeof args.name === 'string' ? args.name : '';
        if (!toolName) {
          return { ok: false, error: 'MCP tools/call 需要非空 name' };
        }
        const toolArgs =
          args.arguments && typeof args.arguments === 'object'
            ? (args.arguments as Record<string, unknown>)
            : {};
        const result = await this.mcp.callTool(serverId, toolName, toolArgs);
        return { ok: !result.isError, data: result };
      }

      const cleanArgs = { ...args };
      delete cleanArgs.__approved;
      const result = await this.mcp.callTool(serverId, action, cleanArgs);
      return { ok: !result.isError, data: result };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createIntegrationsGateway(
  options: IntegrationsGatewayOptions,
): DefaultIntegrationsGateway {
  return new DefaultIntegrationsGateway(options);
}
