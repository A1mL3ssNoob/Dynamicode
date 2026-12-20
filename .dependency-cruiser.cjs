/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies are forbidden across the entire monorepo.',
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: 'protocol-no-workspace-deps',
      severity: 'error',
      comment: 'packages/protocol must not depend on any other workspace package or app.',
      from: {
        path: '^packages/protocol',
      },
      to: {
        path: '^(packages/(?!protocol/)|apps/)',
      },
    },
    {
      name: 'protocol-no-internal-scoped-deps',
      severity: 'error',
      comment: 'packages/protocol must not import other @dynamic/* packages.',
      from: {
        path: '^packages/protocol',
      },
      to: {
        path: 'node_modules/@dynamic/(?!protocol)',
      },
    },
    {
      name: 'web-and-worker-no-orchestrators-or-hub',
      severity: 'error',
      comment: 'apps/web and apps/worker must never depend on packages/orchestrators or apps/hub.',
      from: {
        path: '^apps/(web|worker)',
      },
      to: {
        path: '^(packages/orchestrators|apps/hub)',
      },
    },
    {
      name: 'web-and-worker-no-orchestrator-scoped-deps',
      severity: 'error',
      comment: 'apps/web and apps/worker must not import orchestrator or hub workspace packages.',
      from: {
        path: '^apps/(web|worker)',
      },
      to: {
        path: 'node_modules/@dynamic/(orchestrator|router-bot|hub)',
      },
    },
    {
      name: 'kernel-no-orchestrators-or-apps',
      severity: 'error',
      comment: 'packages/kernel must not depend on packages/orchestrators or apps/*.',
      from: {
        path: '^packages/kernel',
      },
      to: {
        path: '^(packages/orchestrators|apps/)',
      },
    },
    {
      name: 'gateway-and-integrations-no-orchestrators-or-apps',
      severity: 'error',
      comment: 'packages/model-gateway and packages/integrations must not depend on packages/orchestrators or apps/*.',
      from: {
        path: '^packages/(model-gateway|integrations)',
      },
      to: {
        path: '^(packages/orchestrators|apps/)',
      },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    exclude: {
      path: '(dist|build|coverage|\\.vite|Prototype|docs|reports|research_notes)',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.base.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
