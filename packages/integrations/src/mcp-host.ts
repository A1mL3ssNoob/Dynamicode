import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { z } from 'zod';

export const McpServerConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  connectTimeoutMs: z.number().int().positive().optional(),
  requestTimeoutMs: z.number().int().positive().optional(),
  shutdownTimeoutMs: z.number().int().positive().optional(),
});
export type McpServerConfig = z.input<typeof McpServerConfigSchema>;
export type NormalizedMcpServerConfig = z.output<typeof McpServerConfigSchema>;

export const McpToolSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export type McpTool = z.infer<typeof McpToolSchema>;

export const McpResourceSchema = z
  .object({
    uri: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    mimeType: z.string().optional(),
  })
  .passthrough();
export type McpResource = z.infer<typeof McpResourceSchema>;

export const McpContentItemSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
  })
  .passthrough();

export const McpToolCallResultSchema = z
  .object({
    content: z.array(McpContentItemSchema).default([]),
    isError: z.boolean().optional(),
  })
  .passthrough();
export type McpToolCallResult = z.infer<typeof McpToolCallResultSchema>;

export const McpInitializeResultSchema = z
  .object({
    protocolVersion: z.string(),
    capabilities: z.record(z.string(), z.unknown()).default({}),
    serverInfo: z
      .object({
        name: z.string(),
        version: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
export type McpInitializeResult = z.infer<typeof McpInitializeResultSchema>;

export type McpServerConnectionState =
  | 'registered'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface McpScope {
  projectId?: string;
  taskId?: string;
}

export interface McpServerStatus {
  id: string;
  name: string;
  state: McpServerConnectionState;
  protocolVersion?: string;
  serverInfo?: { name: string; version?: string };
  capabilities?: Record<string, unknown>;
  tools: McpTool[];
  attachedProjects: string[];
  attachedTasks: string[];
  lastError?: string;
}

export interface McpRequestOptions {
  timeoutMs?: number;
}

export interface McpClientHostOptions {
  clientName?: string;
  clientVersion?: string;
  protocolVersion?: string;
  defaultConnectTimeoutMs?: number;
  defaultRequestTimeoutMs?: number;
  defaultShutdownTimeoutMs?: number;
}

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponseMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
  method?: string;
  params?: unknown;
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ServerRecord {
  config: NormalizedMcpServerConfig;
  state: McpServerConnectionState;
  process?: ChildProcessWithoutNullStreams;
  nextRpcId: number;
  pending: Map<number, PendingRequest>;
  stdoutBuffer: Buffer;
  stderrTail: string;
  protocolVersion?: string;
  serverInfo?: { name: string; version?: string };
  capabilities?: Record<string, unknown>;
  tools: McpTool[];
  attachedProjects: Set<string>;
  attachedTasks: Set<string>;
  lastError?: string;
}

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 1_500;
const MAX_STDERR_TAIL_CHARS = 4_000;

/**
 * L2 Standard MCP Client Host (JSON-RPC 2.0 over stdio).
 *
 * Supports connecting to stdio MCP servers, performing `initialize`, `tools/list`,
 * `tools/call`, `resources/list`, scoped per-project/per-task dynamic attachment,
 * and cross-platform clean shutdown with request timeouts.
 */
export class McpClientHost {
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly protocolVersion: string;
  private readonly defaultConnectTimeoutMs: number;
  private readonly defaultRequestTimeoutMs: number;
  private readonly defaultShutdownTimeoutMs: number;
  private readonly servers = new Map<string, ServerRecord>();

  constructor(options: McpClientHostOptions = {}) {
    this.clientName = options.clientName ?? 'dynamic-ade';
    this.clientVersion = options.clientVersion ?? '0.1.0';
    this.protocolVersion = options.protocolVersion ?? DEFAULT_PROTOCOL_VERSION;
    this.defaultRequestTimeoutMs = options.defaultRequestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.defaultConnectTimeoutMs =
      options.defaultConnectTimeoutMs ?? Math.max(this.defaultRequestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    this.defaultShutdownTimeoutMs =
      options.defaultShutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  }

  hasServer(serverId: string): boolean {
    return this.servers.has(serverId);
  }

  registerServer(config: McpServerConfig): McpServerStatus {
    const normalized = McpServerConfigSchema.parse(config);
    const existing = this.servers.get(normalized.id);
    if (existing && existing.state === 'connected') {
      throw new Error(`MCP server "${normalized.id}" is already connected; disconnect first.`);
    }

    const record: ServerRecord = {
      config: normalized,
      state: 'registered',
      nextRpcId: 1,
      pending: new Map(),
      stdoutBuffer: Buffer.alloc(0),
      stderrTail: '',
      tools: [],
      attachedProjects: existing?.attachedProjects ?? new Set(),
      attachedTasks: existing?.attachedTasks ?? new Set(),
    };
    this.servers.set(normalized.id, record);
    return this.toStatus(record);
  }

  async unregisterServer(serverId: string): Promise<boolean> {
    const record = this.servers.get(serverId);
    if (!record) return false;
    if (record.process) {
      await this.disconnect(serverId);
    }
    return this.servers.delete(serverId);
  }

  attachToScope(serverId: string, scope: McpScope): void {
    const record = this.requireRecord(serverId);
    if (scope.projectId) record.attachedProjects.add(scope.projectId);
    if (scope.taskId) record.attachedTasks.add(scope.taskId);
  }

  detachFromScope(serverId: string, scope: McpScope): void {
    const record = this.requireRecord(serverId);
    if (scope.projectId) record.attachedProjects.delete(scope.projectId);
    if (scope.taskId) record.attachedTasks.delete(scope.taskId);
  }

  listServersForScope(scope: McpScope): McpServerStatus[] {
    const matched: McpServerStatus[] = [];
    for (const record of this.servers.values()) {
      const matchesProject = scope.projectId ? record.attachedProjects.has(scope.projectId) : false;
      const matchesTask = scope.taskId ? record.attachedTasks.has(scope.taskId) : false;
      if (matchesProject || matchesTask) {
        matched.push(this.toStatus(record));
      }
    }
    return matched;
  }

  listServers(): McpServerStatus[] {
    return Array.from(this.servers.values(), (r) => this.toStatus(r));
  }

  getServerStatus(serverId: string): McpServerStatus | undefined {
    const record = this.servers.get(serverId);
    return record ? this.toStatus(record) : undefined;
  }

  /**
   * Register (if needed) and connect a stdio MCP server, completing the JSON-RPC `initialize` handshake.
   */
  async connectServer(
    config: McpServerConfig,
    options?: McpRequestOptions,
  ): Promise<McpInitializeResult> {
    this.registerServer(config);
    return this.connect(config.id, options);
  }

  async connect(
    serverId: string,
    options?: McpRequestOptions,
  ): Promise<McpInitializeResult> {
    const record = this.requireRecord(serverId);
    if (record.state === 'connected' && record.process) {
      return {
        protocolVersion: record.protocolVersion ?? this.protocolVersion,
        capabilities: record.capabilities ?? {},
        ...(record.serverInfo ? { serverInfo: record.serverInfo } : {}),
      };
    }

    record.state = 'connecting';
    record.lastError = undefined;
    record.stdoutBuffer = Buffer.alloc(0);
    record.stderrTail = '';

    const child = spawn(record.config.command, record.config.args, {
      cwd: record.config.cwd,
      env: record.config.env ? { ...process.env, ...record.config.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    record.process = child;

    child.stdout.on('data', (chunk: Buffer) => {
      this.handleStdoutData(record, chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      record.stderrTail = (record.stderrTail + chunk.toString('utf8')).slice(
        -MAX_STDERR_TAIL_CHARS,
      );
    });

    child.on('error', (err) => {
      record.lastError = err.message;
      record.state = 'error';
      this.rejectAllPending(record, new Error(`MCP server "${serverId}" spawn error: ${err.message}`));
    });

    child.on('close', (code, signal) => {
      const wasConnected = record.state === 'connected' || record.state === 'connecting';
      if (record.process === child) {
        record.process = undefined;
      }
      if (wasConnected && record.state !== 'disconnected') {
        const detail = record.stderrTail.trim() ? ` (${record.stderrTail.trim()})` : '';
        const msg = `MCP server "${serverId}" exited unexpectedly (code=${String(code)}, signal=${String(signal)})${detail}`;
        record.lastError = msg;
        record.state = 'disconnected';
        this.rejectAllPending(record, new Error(msg));
      }
    });

    try {
      const connectTimeoutMs =
        options?.timeoutMs ?? record.config.connectTimeoutMs ?? this.defaultConnectTimeoutMs;
      const rawInit = await this.sendRequest(
        record,
        'initialize',
        {
          protocolVersion: this.protocolVersion,
          capabilities: {},
          clientInfo: {
            name: this.clientName,
            version: this.clientVersion,
          },
        },
        connectTimeoutMs,
      );
      const initResult = McpInitializeResultSchema.parse(rawInit);

      record.protocolVersion = initResult.protocolVersion;
      record.capabilities = initResult.capabilities;
      record.serverInfo = initResult.serverInfo;
      record.state = 'connected';

      this.sendNotification(record, 'notifications/initialized', {});
      return initResult;
    } catch (err) {
      record.lastError = err instanceof Error ? err.message : String(err);
      record.state = 'error';
      await this.disconnect(serverId);
      throw err;
    }
  }

  async listTools(serverId: string, options?: McpRequestOptions): Promise<McpTool[]> {
    const record = this.requireConnected(serverId);
    const raw = await this.sendRequest(record, 'tools/list', {}, options?.timeoutMs);
    const parsed = z.object({ tools: z.array(McpToolSchema).default([]) }).parse(raw);
    record.tools = parsed.tools;
    return parsed.tools;
  }

  async callTool(
    serverId: string,
    name: string,
    args: Record<string, unknown> = {},
    options?: McpRequestOptions,
  ): Promise<McpToolCallResult> {
    const record = this.requireConnected(serverId);
    const raw = await this.sendRequest(
      record,
      'tools/call',
      {
        name,
        arguments: args,
      },
      options?.timeoutMs,
    );
    return McpToolCallResultSchema.parse(raw);
  }

  async listResources(serverId: string, options?: McpRequestOptions): Promise<McpResource[]> {
    const record = this.requireConnected(serverId);
    const raw = await this.sendRequest(record, 'resources/list', {}, options?.timeoutMs);
    const parsed = z.object({ resources: z.array(McpResourceSchema).default([]) }).parse(raw);
    return parsed.resources;
  }

  async disconnect(serverId: string): Promise<void> {
    const record = this.servers.get(serverId);
    if (!record) return;

    const child = record.process;
    record.state = 'disconnected';
    record.process = undefined;
    this.rejectAllPending(record, new Error(`MCP server "${serverId}" disconnected`));

    if (!child) return;

    const shutdownTimeoutMs = record.config.shutdownTimeoutMs ?? this.defaultShutdownTimeoutMs;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };

      if (child.exitCode !== null || child.killed) {
        done();
        return;
      }

      child.once('close', done);
      child.once('error', done);

      try {
        child.stdin.end();
      } catch {
        // Ignore broken pipe during shutdown.
      }

      const killTimer = setTimeout(() => {
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill();
          } catch {
            // Ignore kill errors if process already exited.
          }
        }
        done();
      }, shutdownTimeoutMs);
    });
  }

  async disconnectAll(): Promise<void> {
    const ids = Array.from(this.servers.keys());
    await Promise.all(ids.map((id) => this.disconnect(id)));
  }

  private requireRecord(serverId: string): ServerRecord {
    const record = this.servers.get(serverId);
    if (!record) {
      throw new Error(`MCP server "${serverId}" is not registered.`);
    }
    return record;
  }

  private requireConnected(serverId: string): ServerRecord {
    const record = this.requireRecord(serverId);
    if (record.state !== 'connected' || !record.process) {
      throw new Error(`MCP server "${serverId}" is not connected (state=${record.state}).`);
    }
    return record;
  }

  private sendNotification(
    record: ServerRecord,
    method: string,
    params?: Record<string, unknown>,
  ): void {
    const child = record.process;
    if (!child || !child.stdin.writable) return;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
    child.stdin.write(`${payload}\n`, 'utf8');
  }

  private sendRequest(
    record: ServerRecord,
    method: string,
    params?: Record<string, unknown>,
    timeoutMsOverride?: number,
  ): Promise<unknown> {
    const child = record.process;
    if (!child || !child.stdin.writable) {
      return Promise.reject(new Error(`MCP server "${record.config.id}" stdin is not writable.`));
    }

    const id = record.nextRpcId++;
    const timeoutMs =
      timeoutMsOverride ?? record.config.requestTimeoutMs ?? this.defaultRequestTimeoutMs;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        record.pending.delete(id);
        reject(
          new Error(
            `MCP request "${method}" to "${record.config.id}" timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);

      record.pending.set(id, { method, resolve, reject, timer });

      const message = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });

      child.stdin.write(`${message}\n`, 'utf8', (err) => {
        if (err) {
          const pending = record.pending.get(id);
          if (pending) {
            clearTimeout(pending.timer);
            record.pending.delete(id);
            reject(err);
          }
        }
      });
    });
  }

  private handleStdoutData(record: ServerRecord, chunk: Buffer): void {
    record.stdoutBuffer = Buffer.concat([record.stdoutBuffer, chunk]);

    while (record.stdoutBuffer.length > 0) {
      // Support Content-Length framing if a server emits LSP-style headers.
      const prefix = record.stdoutBuffer.subarray(0, 16).toString('ascii');
      if (prefix.startsWith('Content-Length:')) {
        const headerEnd = record.stdoutBuffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerStr = record.stdoutBuffer.subarray(0, headerEnd).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
        if (!match) {
          record.stdoutBuffer = record.stdoutBuffer.subarray(headerEnd + 4);
          continue;
        }
        const bodyLen = Number.parseInt(match[1], 10);
        const totalLen = headerEnd + 4 + bodyLen;
        if (record.stdoutBuffer.length < totalLen) return;
        const body = record.stdoutBuffer.subarray(headerEnd + 4, totalLen).toString('utf8');
        record.stdoutBuffer = record.stdoutBuffer.subarray(totalLen);
        this.processIncomingJson(record, body);
        continue;
      }

      // Standard MCP stdio transport: newline-delimited JSON-RPC 2.0 messages.
      const newlineIdx = record.stdoutBuffer.indexOf(0x0a); // '\n'
      if (newlineIdx === -1) return;

      const line = record.stdoutBuffer.subarray(0, newlineIdx).toString('utf8').trim();
      record.stdoutBuffer = record.stdoutBuffer.subarray(newlineIdx + 1);
      if (!line) continue;

      this.processIncomingJson(record, line);
    }
  }

  private processIncomingJson(record: ServerRecord, raw: string): void {
    let msg: JsonRpcResponseMessage;
    try {
      msg = JSON.parse(raw) as JsonRpcResponseMessage;
    } catch {
      return;
    }

    if (typeof msg.id !== 'number') {
      // Server-initiated notification or malformed message without numeric id.
      return;
    }

    const pending = record.pending.get(msg.id);
    if (!pending) return;

    clearTimeout(pending.timer);
    record.pending.delete(msg.id);

    if (msg.error) {
      pending.reject(
        new Error(
          `MCP error (${msg.error.code}) on "${pending.method}": ${msg.error.message}`,
        ),
      );
      return;
    }

    pending.resolve(msg.result);
  }

  private rejectAllPending(record: ServerRecord, err: Error): void {
    for (const [id, pending] of record.pending.entries()) {
      clearTimeout(pending.timer);
      record.pending.delete(id);
      pending.reject(err);
    }
  }

  private toStatus(record: ServerRecord): McpServerStatus {
    return {
      id: record.config.id,
      name: record.config.name,
      state: record.state,
      ...(record.protocolVersion ? { protocolVersion: record.protocolVersion } : {}),
      ...(record.serverInfo ? { serverInfo: record.serverInfo } : {}),
      ...(record.capabilities ? { capabilities: record.capabilities } : {}),
      tools: [...record.tools],
      attachedProjects: Array.from(record.attachedProjects),
      attachedTasks: Array.from(record.attachedTasks),
      ...(record.lastError ? { lastError: record.lastError } : {}),
    };
  }
}
