# Dynamicode

Dynamicode 是一个跨平台（Windows / macOS / Linux）的 AI 开发环境（Agentic Development Environment）。你只需要和一个主 Bot 对话，它会按评测与规则为每个需求开启独立线程、调度合适的模型与本地/远程设备，只在真正需要你出手时（合并审批、登录、提供密钥、方案决策）打扰你。

## 目录结构

| 路径 | 职责 |
| --- | --- |
| `packages/protocol` | 强类型 Zod 契约、事件模型、Orchestrator/Worker RPC 协议与默认空工作区种子 |
| `packages/kernel` | 微内核底座：SQLite 事件账本、可重建投影、EventBus 与可热插拔编排宿主 |
| `packages/model-gateway` | 原生 CLI（BYOS）与模型路由、基准评测排名与结构化跨模型交接 |
| `packages/integrations` | 本地 CLI、MCP Client、GitHub/CI 适配器与分级审批闸门（L0/L1/L2） |
| `packages/orchestrators/router-bot-v1` | 主 Bot 路由编排引擎、独立上下文 Diff 审查 Agent 与定时任务解析 |
| `apps/hub` | 控制面守护进程（HTTP API、WebSocket 广播、Worker 调度与静态 SPA 托管） |
| `apps/worker` | 跨平台执行节点守护进程（文件、Git Worktree、命令与 PTY 终端执行） |
| `apps/web` | React + TypeScript 统一 Web / PWA 客户端 |
| `apps/desktop` | Tauri v2 超薄桌面壳（零业务逻辑，支持多平台打包与独立稳定/开发版） |

## 快速开始

环境要求：Node.js 24+、pnpm 12+。

```bash
# 安装依赖
pnpm install

# 构建全部工作区包与前端
pnpm build

# 启动本地 Hub + Worker（默认访问 http://127.0.0.1:5173）
pnpm start

# 开发模式（并行监听并热更新）
pnpm dev
```

## 常用校验命令

```bash
pnpm typecheck          # 全仓库 TypeScript 类型检查
pnpm test               # 运行全部单元测试与集成测试
pnpm check:boundaries   # dependency-cruiser 低耦合依赖边界校验
```

## 运行隔离参数

支持同一台机器并排运行稳定版与开发版，数据和端口完全隔离：

- `DYNAMIC_HOME`：数据与 SQLite 目录（默认 `~/.dynamic`，开发版可设为 `~/.dynamic-dev`）
- `DYNAMIC_PORT`：Hub 监听端口（默认 `5173`，开发版可设为 `5174`）
- `DYNAMIC_CHANNEL`：运行通道（`stable` 或 `dev`）
- `DYNAMIC_SEED_MODE`：首次初始化模式（默认 `empty` 空白工作区，可设为 `prototype` 加载演示数据）
