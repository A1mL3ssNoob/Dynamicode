import {
  rankModelsForRule,
  rebalanceWeights,
  resolveProviderForModel,
  type RouteRankingResult,
} from '@dynamic/model-gateway';
import { DEFAULT_ROUTING_WEIGHTS } from '@dynamic/protocol';
import type {
  CliProviderKind,
  DeviceNode,
  DispatchBrief,
  ModelDefinition,
  PlanStep,
  Project,
  ReasoningEffort,
  RoutingRule,
  RoutingStrategy,
  WorkspaceSnapshot,
} from '@dynamic/protocol';

export type WorkCategory = 'backend' | 'front' | 'debug' | 'vision' | 'research';

export interface DeviceRoutingRequirements {
  prompt: string;
  project?: Project | null;
  cliProvider?: CliProviderKind;
  preferredDeviceId?: string;
  requiredTools?: string[];
  requiredOs?: DeviceNode['os'];
}

export interface DeviceCandidateScore {
  deviceId: string;
  deviceName: string;
  score: number;
  reasons: string[];
}

export interface DeviceSelectionResult {
  device: DeviceNode | null;
  deviceId: string;
  online: boolean;
  reason: string;
  candidates: DeviceCandidateScore[];
  skippedOfflineDevices: string[];
}

export interface ModelSelectionInput {
  snapshot: WorkspaceSnapshot;
  ruleId: string;
  manualOverrideModelId?: string;
}

export interface ModelSelectionResult {
  ruleId: string;
  ruleName: string;
  modelId: string;
  modelName: string;
  cliProvider?: CliProviderKind;
  effort?: ReasoningEffort;
  strategy: RoutingStrategy;
  isManualOverride: boolean;
  filteredByInstalledClis: boolean;
  installedCliProviders: CliProviderKind[];
  ranking: RouteRankingResult | null;
  reason: string;
  rationale: string;
}

export interface GuideRewriteInput {
  snapshot: WorkspaceSnapshot;
  ruleId: string;
  instruction?: string;
}

export interface GuideRewriteResult {
  rule: RoutingRule;
  ranking: RouteRankingResult | null;
  summary: string;
  changedModel: boolean;
  previousModelId: string;
  newModelId: string;
}

export interface ExecutionPlan {
  workCategory: WorkCategory;
  model: ModelSelectionResult;
  device: DeviceSelectionResult;
  steps: PlanStep[];
  brief: DispatchBrief;
}

function detectImplicitTaskCapabilities(prompt: string): {
  needsXcode: boolean;
  needsAndroid: boolean;
  needsGpu: boolean;
  needsPlaywright: boolean;
  needsDocker: boolean;
} {
  const lower = prompt.toLowerCase();
  return {
    needsXcode: /\b(xcode|ios|swift|swiftui|cocoapods|testflight|ipa|simulator|macos)\b|苹果|app\s*store|iOS\s*模拟器|打包\s*iOS/i.test(
      lower,
    ),
    needsAndroid: /\b(android|adb|gradle|apk|kotlin|emulator|targetsdk)\b|安卓|测试机|推送/i.test(
      lower,
    ),
    needsGpu: /\b(gpu|cuda|ollama|pytorch|vllm|rtx)\b|显卡|本地模型/i.test(lower),
    needsPlaywright: /\b(playwright|e2e|端到端|浏览器测试)\b/i.test(lower),
    needsDocker: /\b(docker|compose|container|容器)\b/i.test(lower),
  };
}

/**
 * Select the optimal ONLINE Worker device node based on OS, tools, local repos,
 * CLI providers, and settings (`defaultDevice`, `xcodeDevice`, `androidDevice`).
 * Offline and sleeping nodes are strictly skipped.
 */
export function selectWorkerDevice(
  snapshot: WorkspaceSnapshot,
  requirements: DeviceRoutingRequirements,
): DeviceSelectionResult {
  const skippedOfflineDevices = snapshot.devices
    .filter((d) => d.status !== 'online')
    .map((d) => d.id);

  const onlineDevices = snapshot.devices.filter((d) => d.status === 'online');

  if (onlineDevices.length === 0) {
    return {
      device: null,
      deviceId: snapshot.settings.defaultDevice || 'local',
      online: false,
      reason: '当前没有在线的执行设备，任务将暂挂等待节点上线',
      candidates: [],
      skippedOfflineDevices,
    };
  }

  const implicit = detectImplicitTaskCapabilities(requirements.prompt);
  const repo = requirements.project?.repo ?? null;

  const scored: DeviceCandidateScore[] = onlineDevices.map((device) => {
    let score = 0;
    const reasons: string[] = [];
    const toolsLower = new Set(device.tools.map((t) => t.toLowerCase()));
    const capsLower = device.capabilities.join(' ').toLowerCase();

    // 1. Explicit device preference
    if (requirements.preferredDeviceId && device.id === requirements.preferredDeviceId) {
      score += 80;
      reasons.push('指定设备');
    }

    // 2. Explicit OS requirement
    if (requirements.requiredOs) {
      if (device.os === requirements.requiredOs) {
        score += 90;
        reasons.push(`匹配系统 ${device.os}`);
      } else {
        score -= 100;
      }
    }

    // 3. Explicit tool requirements
    if (requirements.requiredTools && requirements.requiredTools.length > 0) {
      for (const reqTool of requirements.requiredTools) {
        const key = reqTool.toLowerCase();
        if (toolsLower.has(key) || capsLower.includes(key)) {
          score += 45;
          reasons.push(`具备 ${reqTool}`);
        } else {
          score -= 35;
        }
      }
    }

    // 4. iOS / Xcode routing -> macOS / xcodeDevice
    if (implicit.needsXcode) {
      if (device.os === 'macos' || toolsLower.has('xcode') || toolsLower.has('ios-sim')) {
        score += 100;
        reasons.push('支持 Xcode / iOS 构建');
      } else {
        score -= 80;
      }
      if (device.id === snapshot.settings.xcodeDevice) {
        score += 40;
        reasons.push('设置指定的 Xcode 设备');
      }
    }

    // 5. Android / adb routing -> androidDevice / adb-capable node
    if (implicit.needsAndroid) {
      if (toolsLower.has('adb') || toolsLower.has('android-studio')) {
        score += 90;
        reasons.push('具备 Android / adb 环境');
      }
      if (device.id === snapshot.settings.androidDevice) {
        score += 40;
        reasons.push('设置指定的 Android 设备');
      }
    }

    // 6. GPU / Playwright / Docker hints
    if (implicit.needsGpu && (capsLower.includes('gpu') || toolsLower.has('ollama'))) {
      score += 75;
      reasons.push('具备 GPU / 本地推理能力');
    }
    if (implicit.needsPlaywright && toolsLower.has('playwright')) {
      score += 35;
      reasons.push('具备 Playwright');
    }
    if (implicit.needsDocker && toolsLower.has('docker')) {
      score += 25;
      reasons.push('具备 Docker');
    }

    // 7. Local repo match
    if (repo && device.repos.includes(repo)) {
      score += 30;
      reasons.push(`本地已有仓库 ${repo}`);
    }

    // 8. CLI provider match
    if (requirements.cliProvider && device.cliProviders.includes(requirements.cliProvider)) {
      score += 25;
      reasons.push(`已安装 ${requirements.cliProvider} CLI`);
    }

    // 9. Default device preference when no specialized OS/platform overrides it
    if (
      !implicit.needsXcode &&
      !implicit.needsAndroid &&
      !requirements.requiredOs &&
      device.id === snapshot.settings.defaultDevice
    ) {
      score += 35;
      reasons.push('默认执行设备');
    }

    // 10. Slight preference for lower CPU load as tie-breaker
    score += Math.max(0, (100 - device.cpu) * 0.05);

    return {
      deviceId: device.id,
      deviceName: device.name,
      score: Math.round(score * 100) / 100,
      reasons,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const winnerScore = scored[0];
  const winnerDevice = onlineDevices.find((d) => d.id === winnerScore.deviceId) ?? onlineDevices[0];

  const reasonText =
    winnerScore.reasons.length > 0
      ? `选中 ${winnerDevice.name}（${winnerScore.reasons.join('、')}）`
      : `选中在线节点 ${winnerDevice.name}`;

  return {
    device: winnerDevice,
    deviceId: winnerDevice.id,
    online: true,
    reason: reasonText,
    candidates: scored,
    skippedOfflineDevices,
  };
}

const NO_AUTHENTICATED_CLI_REASON =
  '尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录';

const ALL_MODELS_HIDDEN_REASON =
  '当前可用模型已被隐藏，请前往「设置 → Coding Agent」恢复显示';

const NO_BENCHMARKS_REASON = '尚未拉取评测数据，先使用已登录 CLI 的可用模型';

const EFFORT_ORDER: readonly ReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

function isModelCliProvider(provider: string): provider is CliProviderKind {
  return (
    provider === 'claude' ||
    provider === 'codex' ||
    provider === 'antigravity' ||
    provider === 'acp'
  );
}

/**
 * Filter out models whose `id` is in `settings.hiddenModels` or whose resolved
 * `cliProvider` is in `settings.hiddenAgents`.
 */
export function filterVisibleModels(
  models: ModelDefinition[],
  snapshot: WorkspaceSnapshot,
): ModelDefinition[] {
  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);
  if (hiddenAgents.size === 0 && hiddenModels.size === 0) {
    return models;
  }
  return models.filter((m) => {
    if (hiddenModels.has(m.id)) return false;
    const provider = resolveProviderForModel(m.id, snapshot.models);
    if (hiddenAgents.has(provider)) return false;
    return true;
  });
}

/**
 * Resolve reasoning effort from desired preference (`rule.effort ?? settings.mainEffort ?? 'high'`),
 * clamping cleanly to `supportedEfforts` if the target model specifies supported levels.
 */
export function resolveModelEffort(
  desired: ReasoningEffort | undefined,
  supportedEfforts?: ReasoningEffort[],
): ReasoningEffort {
  const target: ReasoningEffort = desired ?? 'high';
  if (!supportedEfforts || supportedEfforts.length === 0) {
    return target;
  }
  if (supportedEfforts.includes(target)) {
    return target;
  }
  const targetIdx = EFFORT_ORDER.indexOf(target);
  const validWithIdx = supportedEfforts
    .map((eff) => ({ eff, idx: EFFORT_ORDER.indexOf(eff) }))
    .filter((x) => x.idx >= 0)
    .sort((a, b) => a.idx - b.idx);

  if (validWithIdx.length === 0) {
    return supportedEfforts[0];
  }
  // Prefer clamping downward to highest supported <= target; otherwise pick lowest supported > target
  let below: { eff: ReasoningEffort; idx: number } | undefined;
  for (const item of validWithIdx) {
    if (item.idx <= targetIdx) {
      below = item;
    }
  }
  return below ? below.eff : validWithIdx[0].eff;
}

/**
 * Resolve authenticated CLI providers across online devices (and snapshot-level `cliAccounts`).
 *
 * When `cliAccounts` metadata is present on online devices or the snapshot, ONLY providers with
 * `authenticated === true` are included (installed-but-unauthenticated CLIs are strictly excluded).
 * Falls back to `device.cliProviders` only when no `cliAccounts` metadata is present.
 */
export function resolveOnlineAuthenticatedCliProviders(snapshot: WorkspaceSnapshot): {
  providers: CliProviderKind[];
  hasExplicitAuthInfo: boolean;
} {
  const onlineDevices = snapshot.devices.filter((d) => d.status === 'online');
  const devicesWithAccounts = onlineDevices.filter(
    (d) => Array.isArray(d.cliAccounts) && d.cliAccounts.length > 0,
  );

  if (devicesWithAccounts.length > 0) {
    const authProviders = new Set<CliProviderKind>();
    for (const device of devicesWithAccounts) {
      for (const acc of device.cliAccounts ?? []) {
        if (acc.authenticated === true && isModelCliProvider(acc.provider)) {
          authProviders.add(acc.provider);
        }
      }
    }
    return {
      providers: Array.from(authProviders),
      hasExplicitAuthInfo: true,
    };
  }

  if (Array.isArray(snapshot.cliAccounts) && snapshot.cliAccounts.length > 0) {
    const authProviders = new Set<CliProviderKind>();
    for (const acc of snapshot.cliAccounts) {
      if (acc.authenticated === true && isModelCliProvider(acc.provider)) {
        authProviders.add(acc.provider);
      }
    }
    return {
      providers: Array.from(authProviders),
      hasExplicitAuthInfo: true,
    };
  }

  const providers = new Set<CliProviderKind>();
  for (const device of onlineDevices) {
    for (const provider of device.cliProviders) {
      providers.add(provider);
    }
  }
  return {
    providers: Array.from(providers),
    hasExplicitAuthInfo: false,
  };
}

/**
 * Collect the unique set of available (authenticated when `cliAccounts` is present)
 * CLI providers on currently online Worker devices.
 */
export function getOnlineInstalledCliProviders(
  snapshot: WorkspaceSnapshot,
): CliProviderKind[] {
  return resolveOnlineAuthenticatedCliProviders(snapshot).providers;
}

/**
 * Deterministic model selection using `@dynamic/model-gateway`'s `rankModelsForRule`,
 * honoring `strongest` vs `balanced` strategy, manual overrides, online Worker
 * authenticated native CLI availability, and honest empty-catalog / empty-benchmark fallbacks.
 */
export function selectModelForTask(input: ModelSelectionInput): ModelSelectionResult {
  const { snapshot, ruleId, manualOverrideModelId } = input;
  const baseRule =
    snapshot.routingRules[ruleId] ??
    snapshot.routingRules.backend ??
    Object.values(snapshot.routingRules)[0];

  if (!baseRule) {
    throw new Error(`No routing rule found for "${ruleId}"`);
  }

  const rawRule: RoutingRule =
    manualOverrideModelId && manualOverrideModelId !== 'auto'
      ? { ...baseRule, manualModel: manualOverrideModelId }
      : baseRule;

  // 1. Honest empty-models guard: never crash or invent phantom models when no CLI is logged in
  if (snapshot.models.length === 0) {
    return {
      ruleId: rawRule.id,
      ruleName: rawRule.name,
      modelId: '',
      modelName: '',
      cliProvider: undefined,
      effort: undefined,
      strategy: rawRule.strategy,
      isManualOverride: false,
      filteredByInstalledClis: false,
      installedCliProviders: [],
      ranking: null,
      reason: NO_AUTHENTICATED_CLI_REASON,
      rationale: NO_AUTHENTICATED_CLI_REASON,
    };
  }

  // 2. Visibility filtering (`hiddenAgents` & `hiddenModels`)
  const visibleModels = filterVisibleModels(snapshot.models, snapshot);
  if (visibleModels.length === 0) {
    return {
      ruleId: rawRule.id,
      ruleName: rawRule.name,
      modelId: '',
      modelName: '',
      cliProvider: undefined,
      effort: undefined,
      strategy: rawRule.strategy,
      isManualOverride: false,
      filteredByInstalledClis: false,
      installedCliProviders: [],
      ranking: null,
      reason: ALL_MODELS_HIDDEN_REASON,
      rationale: ALL_MODELS_HIDDEN_REASON,
    };
  }

  // If a manual model override points to a hidden model/agent, skip it and fall back to auto
  const manualIsHidden =
    rawRule.manualModel !== 'auto' &&
    !visibleModels.some((m) => m.id === rawRule.manualModel);
  const effectiveRule: RoutingRule = manualIsHidden
    ? { ...rawRule, manualModel: 'auto' }
    : rawRule;

  const isAuto = !effectiveRule.manualModel || effectiveRule.manualModel === 'auto';
  const desiredEffort: ReasoningEffort =
    effectiveRule.effort ?? snapshot.settings.mainEffort ?? 'high';

  // 3. Filter candidate models to authenticated native CLIs on online Workers
  let candidateModels = visibleModels;
  let filteredByInstalledClis = false;
  let installedCliProviders: CliProviderKind[] = [];

  if (isAuto) {
    const authInfo = resolveOnlineAuthenticatedCliProviders(snapshot);
    const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
    installedCliProviders = authInfo.providers.filter((p) => !hiddenAgents.has(p));

    if (authInfo.hasExplicitAuthInfo && authInfo.providers.length === 0) {
      return {
        ruleId: effectiveRule.id,
        ruleName: effectiveRule.name,
        modelId: '',
        modelName: '',
        cliProvider: undefined,
        effort: undefined,
        strategy: effectiveRule.strategy,
        isManualOverride: false,
        filteredByInstalledClis: true,
        installedCliProviders: [],
        ranking: null,
        reason: NO_AUTHENTICATED_CLI_REASON,
        rationale: NO_AUTHENTICATED_CLI_REASON,
      };
    }

    if (installedCliProviders.length > 0) {
      const allowedSet = new Set<CliProviderKind>(installedCliProviders);
      const matchingModels = visibleModels.filter((m) =>
        allowedSet.has(resolveProviderForModel(m.id, snapshot.models)),
      );
      if (matchingModels.length > 0) {
        candidateModels = matchingModels;
        filteredByInstalledClis = true;
      }
    }
  }

  // 4. Deterministic benchmark ranking over eligible visible + authenticated models
  const ranking = rankModelsForRule({
    rule: effectiveRule,
    models: candidateModels,
    benchmarks: snapshot.benchmarks,
    prices: snapshot.modelPrices,
  });

  // 5. No candidate has a score that counts for this work: use mainModel (if valid & visible) or the
  // first available model. Ranking all-zero scores would just pick the cheapest one.
  if (ranking.best.compositeScore <= 0) {
    const manualModelDef = !isAuto
      ? visibleModels.find((m) => m.id === effectiveRule.manualModel)
      : undefined;
    const preferredMain = snapshot.settings.mainModel
      ? candidateModels.find((m) => m.id === snapshot.settings.mainModel)
      : undefined;
    const picked = manualModelDef ?? preferredMain ?? candidateModels[0];
    const modelId = picked?.id ?? effectiveRule.manualModel;
    const modelName = picked?.name ?? modelId;
    const cliProvider = modelId ? resolveProviderForModel(modelId, snapshot.models) : undefined;
    const effort = resolveModelEffort(desiredEffort, picked?.supportedEfforts);
    const rationale = !isAuto
      ? `${effectiveRule.name}：按指定使用 ${modelName}`
      : NO_BENCHMARKS_REASON;

    return {
      ruleId: effectiveRule.id,
      ruleName: effectiveRule.name,
      modelId,
      modelName,
      cliProvider,
      effort,
      strategy: effectiveRule.strategy,
      isManualOverride: !isAuto,
      filteredByInstalledClis,
      installedCliProviders,
      ranking: null,
      reason: rationale,
      rationale,
    };
  }

  const modelId = ranking.selectedModelId;
  const modelDef = snapshot.models.find((m) => m.id === modelId);
  const modelName = modelDef?.name ?? modelId;
  const cliProvider = resolveProviderForModel(modelId, snapshot.models);
  const effort = resolveModelEffort(desiredEffort, modelDef?.supportedEfforts);

  const strategyLabel = effectiveRule.strategy === 'strongest' ? '要最强' : '兼顾成本';
  const cliNote =
    filteredByInstalledClis && installedCliProviders.length > 0
      ? ` · 已结合本机已登录的 ${installedCliProviders.join(' / ')} CLI 按评测择优`
      : '';
  const rationale = ranking.isManualOverride
    ? `${effectiveRule.name}：按指定使用 ${modelName}（${ranking.reason}）`
    : `${effectiveRule.name}（${strategyLabel}）：选 ${modelName}，${ranking.reason}${cliNote}`;

  return {
    ruleId: effectiveRule.id,
    ruleName: effectiveRule.name,
    modelId,
    modelName,
    cliProvider,
    effort,
    strategy: effectiveRule.strategy,
    isManualOverride: ranking.isManualOverride,
    filteredByInstalledClis,
    installedCliProviders,
    ranking,
    reason: rationale,
    rationale,
  };
}

const DEFAULT_GUIDE_PRESETS: Record<
  string,
  { strategy: RoutingStrategy; weights: Record<string, number>; typicalTokensK: [number, number] }
> = {
  backend: { strategy: 'strongest', weights: DEFAULT_ROUTING_WEIGHTS.backend, typicalTokensK: [200, 30] },
  front: { strategy: 'strongest', weights: DEFAULT_ROUTING_WEIGHTS.front, typicalTokensK: [100, 30] },
  debug: { strategy: 'strongest', weights: DEFAULT_ROUTING_WEIGHTS.debug, typicalTokensK: [200, 10] },
  vision: { strategy: 'strongest', weights: DEFAULT_ROUTING_WEIGHTS.vision, typicalTokensK: [50, 10] },
  research: { strategy: 'balanced', weights: DEFAULT_ROUTING_WEIGHTS.research, typicalTokensK: [1000, 30] },
};

/**
 * Rebalance routing rule weights & strategy ("让主 Bot 重写") strictly according to
 * the workspace's Orchestration Guide (`snapshot.orchestrationGuide`) and optional user guidance.
 */
export function rewriteRoutingRuleFromGuide(input: GuideRewriteInput): GuideRewriteResult {
  const { snapshot, ruleId, instruction } = input;
  const currentRule = snapshot.routingRules[ruleId];
  if (!currentRule) {
    throw new Error(`Routing rule "${ruleId}" does not exist`);
  }

  const visibleModels = filterVisibleModels(snapshot.models, snapshot);
  const hasModels = visibleModels.length > 0;
  const prevRanking = hasModels
    ? rankModelsForRule({
        rule: currentRule,
        models: visibleModels,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      })
    : null;

  const guideText = snapshot.orchestrationGuide.content;
  const preset = DEFAULT_GUIDE_PRESETS[ruleId];

  // Parse tolerance percentage from guide or instruction (e.g. "不超过 10%" / "15%")
  const instrPctMatch = instruction ? /(\d{1,2})\s*%/.exec(instruction) : null;
  const guidePctMatch = /不超过\s*(\d{1,2})\s*%/.exec(guideText);
  let tolerancePct = currentRule.tolerancePct;
  if (instrPctMatch) {
    tolerancePct = Math.max(1, Math.min(50, Number.parseInt(instrPctMatch[1], 10)));
  } else if (guidePctMatch) {
    tolerancePct = Math.max(1, Math.min(50, Number.parseInt(guidePctMatch[1], 10)));
  }

  // Determine strategy from guide & optional instruction
  let strategy: RoutingStrategy = preset?.strategy ?? currentRule.strategy;
  if (instruction) {
    if (/兼顾成本|省钱|便宜|帕累托|balanced|cheaper/i.test(instruction)) {
      strategy = 'balanced';
    } else if (/要最强|不看价格|只看能力|strongest|best/i.test(instruction)) {
      strategy = 'strongest';
    }
  }

  // Start from guide baseline weights so "重写" cleans up drifted manual edits
  let weights: Record<string, number> = preset
    ? { ...preset.weights }
    : { ...currentRule.weights };

  // Apply instruction-guided rebalancing while guaranteeing sum === 100
  if (instruction) {
    if (/终端|命令|terminal|cli/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'livebench-agent', Math.min(70, (weights['livebench-agent'] ?? 20) + 20));
    }
    if (/代码|仓库|swe|修\s*bug/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'lcb', Math.min(85, (weights.lcb ?? 40) + 15));
    }
    if (/界面|网页|前端|webdev/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'livebench-design', Math.min(85, (weights['livebench-design'] ?? 50) + 15));
    }
    if (/截图|视觉|ui\s*定位|screenspot/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'arena-vision', Math.min(100, (weights['arena-vision'] ?? 30) + 20));
    }
    if (/长文档|长上下文|mrcr/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'arena-long', Math.min(60, (weights['arena-long'] ?? 30) + 20));
    }
    if (/事实|准确|少幻觉|simpleqa/i.test(instruction)) {
      weights = rebalanceWeights(weights, 'arena-fact', Math.min(60, (weights['arena-fact'] ?? 25) + 20));
    }
  }

  // Ensure exact 100% weight normalization
  const keys = Object.keys(weights);
  const sum = keys.reduce((acc, k) => acc + weights[k], 0);
  if (keys.length > 0 && sum !== 100) {
    weights = rebalanceWeights(weights, keys[0], weights[keys[0]]);
  }

  const nextRule: RoutingRule = {
    ...currentRule,
    strategy,
    tolerancePct,
    weights,
    typicalTokensK: preset?.typicalTokensK ?? currentRule.typicalTokensK,
  };

  const nextRanking = hasModels
    ? rankModelsForRule({
        rule: nextRule,
        models: visibleModels,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      })
    : null;

  const previousModelId = prevRanking?.selectedModelId ?? '';
  const newModelId = nextRanking?.selectedModelId ?? '';
  const changedModel = previousModelId !== newModelId;
  const weightsDesc = Object.entries(nextRule.weights)
    .map(([k, v]) => `${k} ${v}%`)
    .join(' / ');

  const summary = !nextRanking
    ? `已按编排指南重写「${nextRule.name}」权重（${weightsDesc}），登录原生 CLI 后自动按权重排名`
    : changedModel
      ? `已按编排指南重写「${nextRule.name}」权重（${weightsDesc}），推荐模型由 ${previousModelId} 切换为 ${newModelId}`
      : `已按编排指南重写「${nextRule.name}」权重（${weightsDesc}），推荐模型保持为 ${newModelId}`;

  return {
    rule: nextRule,
    ranking: nextRanking,
    summary,
    changedModel,
    previousModelId,
    newModelId,
  };
}

/**
 * Build a full execution plan (model selection + device routing + steps + DispatchBrief)
 * for a newly classified work demand.
 */
export function buildExecutionPlan(params: {
  snapshot: WorkspaceSnapshot;
  taskId: string;
  prompt: string;
  workCategory: WorkCategory;
  project?: Project | null;
  manualModelId?: string;
  preferredDeviceId?: string;
}): ExecutionPlan {
  const { snapshot, taskId, prompt, workCategory, project, manualModelId, preferredDeviceId } =
    params;

  const model = selectModelForTask({
    snapshot,
    ruleId: workCategory,
    manualOverrideModelId: manualModelId,
  });

  const device = selectWorkerDevice(snapshot, {
    prompt,
    project,
    cliProvider: model.cliProvider,
    preferredDeviceId,
  });

  const stepsByCategory: Record<WorkCategory, string[]> = {
    front: ['读取项目设计规范与相关组件', '生成界面改动与原型确认', '编写代码并运行测试'],
    backend: ['定位现有接口与调用方', '实现核心逻辑改动', '补充并运行自动化测试'],
    debug: ['查看相关日志与近期变更', '定位根因并实施修复', '回归验证并确认无副作用'],
    vision: ['解析设计稿或截图元素', '对照项目规范输出差异与建议', '按确认方案落实改动'],
    research: ['检索权威资料与官方文档', '结构化整理结论并附来源', '输出报告到项目目录'],
  };

  const steps: PlanStep[] = stepsByCategory[workCategory].map((text, idx) => ({
    text,
    status: idx === 0 ? 'run' : 'todo',
  }));

  const summary: string[] = [
    `目标：${prompt.trim()}`,
    project
      ? `项目：${project.name}${project.repo ? `（${project.repo}）` : ''}`
      : '项目：待确认（可在分派卡片一键改归属）',
    `模型：${model.modelName}（${model.rationale}）`,
    `设备：${device.reason}`,
  ];

  const brief: DispatchBrief = {
    taskId,
    quote: prompt.trim(),
    reason: model.rationale,
    summary,
  };

  return {
    workCategory,
    model,
    device,
    steps,
    brief,
  };
}
