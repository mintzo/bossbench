import { resolve } from 'node:path';
import type { AgentAdapter, AgentConfig, AgentRunRequest, AgentRunResponse, ProviderAllowance, ProviderStatus, Usage } from '../../contracts/src/index.js';
import { abortError, command, findExecutable, StdioRpc, type RpcMessage, type RpcOptions } from './process.js';
import { startProviderProcess, validateProviderResources } from '../../processes/src/index.js';
import { codexUsage } from './usage.js';
import { workspaceGitWriteRoots } from '../../git/src/index.js';
import { codexActivity } from './activity.js';

interface CatalogModel { id: string; model: string; displayName: string; isDefault: boolean; defaultReasoningEffort?: string; supportedReasoningEfforts: { reasoningEffort: string }[] }
export interface CodexOptions { executable?: string; args?: string[]; env?: NodeJS.ProcessEnv; requestTimeoutMs?: number; runTimeoutMs?: number }

export class CodexAdapter implements AgentAdapter {
  readonly id = 'codex' as const;
  readonly supportsWorkerSessions = true;
  private allowance?: ProviderAllowance;
  constructor(private options: CodexOptions = {}) {}
  private async connect(cwd?: string, resourceEnv?: Record<string, string>, writableRoots?: string[]): Promise<StdioRpc> {
    const executable = this.options.executable ?? await findExecutable('codex');
    if (!executable) throw new Error('Codex CLI is not installed. Install Codex and sign in using its own login flow, then retry.');
    const options: RpcOptions = { executable, args: this.options.args ?? ['app-server', '--listen', 'stdio://'], cwd, env: { ...process.env, ...this.options.env, ...resourceEnv }, requestTimeoutMs: this.options.requestTimeoutMs ?? (cwd ? 30_000 : 3000) };
    if (resourceEnv && writableRoots) options.managed = await startProviderProcess({ command: executable, args: options.args, cwd, env: options.env!, resourceEnv, writableRoots });
    const rpc = new StdioRpc(options);
    try {
      await rpc.request('initialize', { clientInfo: { name: 'bossbench', title: 'Bossbench', version: '0.1.0' }, capabilities: { experimentalApi: true } });
      rpc.notify('initialized');
      return rpc;
    } catch (error) { await rpc.close(); throw error; }
  }
  private async models(rpc: StdioRpc): Promise<CatalogModel[]> {
    const models: CatalogModel[] = []; let cursor: string | undefined;
    do {
      const page = await rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) });
      models.push(...(page.data ?? [])); cursor = page.nextCursor ?? undefined;
    } while (cursor && models.length < 1000);
    return models;
  }
  async detect(): Promise<ProviderStatus> {
    const executable = this.options.executable ?? await findExecutable('codex');
    if (!executable) return { id: this.id, installed: false, ready: false, message: 'Install Codex CLI and sign in with codex login.' };
    let version: string | undefined; let rpc: StdioRpc | undefined;
    try {
      version = (await command(executable, ['--version'], { timeout: 1500 })).trim();
      rpc = await this.connect();
      const account = await rpc.request('account/read', { refreshToken: false });
      const models = await this.models(rpc);
      const ready = Boolean(account.account) || account.requiresOpenaiAuth === false;
      return { id: this.id, installed: true, ready, version, defaultModel: models.find(model => model.isDefault)?.model, message: ready ? 'Local Codex connection available. Model access is verified when a run starts.' : 'Sign in using codex login, then refresh the connection.', models: models.map(model => ({ id: model.model, name: model.displayName, efforts: model.supportedReasoningEfforts.map(option => option.reasoningEffort), isDefault: model.isDefault, defaultEffort: model.defaultReasoningEffort })) };
    } catch (error) { return { id: this.id, installed: true, ready: false, version, message: error instanceof Error ? error.message : String(error) }; }
    finally { await rpc?.close(); }
  }
  private select(catalog: CatalogModel[], config: AgentConfig): CatalogModel {
    const selected = config.model ? catalog.find(model => model.model === config.model || model.id === config.model) : catalog.find(model => model.isDefault);
    if (!selected) throw new Error(config.model ? `Codex model ${config.model} is not in the installed provider catalog. Select an available model.` : 'Codex did not report a default model. Select a supported model in project settings.');
    if (config.effort && !selected.supportedReasoningEfforts.some(option => option.reasoningEffort === config.effort)) throw new Error(`Effort ${config.effort} is not supported for ${selected.model}.`);
    return selected;
  }
  async resolveConfiguration(config: AgentConfig) {
    const rpc = await this.connect();
    try {
      const selected = this.select(await this.models(rpc), config);
      const executable = this.options.executable ?? await findExecutable('codex');
      return { configuration: { provider: this.id, model: selected.model, effort: config.effort ?? selected.defaultReasoningEffort }, providerVersion: executable ? (await command(executable, ['--version'], { timeout: 1500 })).trim() : undefined };
    } finally { await rpc.close(); }
  }
  async accountAllowance(): Promise<ProviderAllowance> {
    const refreshedAt = new Date().toISOString(); let rpc: StdioRpc | undefined;
    try {
      rpc = await this.connect(); const report = await rpc.request('account/rateLimits/read', {});
      const buckets = report.rateLimitsByLimitId && Object.keys(report.rateLimitsByLimitId).length ? Object.entries(report.rateLimitsByLimitId) : [['codex', report.rateLimits]];
      const windows: ProviderAllowance['windows'] = [];
      for (const [id, raw] of buckets) {
        const bucket = raw as { limitName?: string; primary?: {usedPercent:number;resetsAt?:number;windowDurationMins?:number}; secondary?: {usedPercent:number;resetsAt?:number;windowDurationMins?:number}; individualLimit?:{remainingPercent:number;resetsAt:number} } | undefined;
        for (const name of ['primary', 'secondary'] as const) {
          const value = bucket?.[name]; if (!value || typeof value.usedPercent !== 'number') continue;
          windows.push({ id: `${id}:${name}`, label: `${bucket?.limitName ?? id} · ${name}`, usedPercent: value.usedPercent, ...(typeof value.resetsAt === 'number' ? { resetsAt: new Date(value.resetsAt * 1000).toISOString() } : {}), ...(typeof value.windowDurationMins === 'number' ? { windowMinutes: value.windowDurationMins } : {}) });
        }
        if (bucket?.individualLimit) windows.push({ id: `${id}:individual`, label: `${bucket.limitName ?? id} · individual spend limit`, remainingPercent: bucket.individualLimit.remainingPercent, resetsAt: new Date(bucket.individualLimit.resetsAt * 1000).toISOString() });
      }
      return this.allowance = { provider: this.id, scope: 'account', status: windows.length ? 'available' : 'unavailable', windows, refreshedAt, ...(windows.length ? { updatedAt: refreshedAt } : { message: 'Codex did not expose account allowance windows for this authentication mode.' }) };
    } catch (error) { return { ...(this.allowance ?? { provider: this.id, scope: 'account' as const, windows: [] }), status: this.allowance?.status === 'available' ? 'stale' : 'unavailable', refreshedAt, message: `Codex allowance refresh failed: ${error instanceof Error ? error.message : error}` }; }
    finally { await rpc?.close(); }
  }
  async run(request: AgentRunRequest): Promise<AgentRunResponse> {
    if (request.signal?.aborted) throw abortError();
    const cwd = resolve(request.cwd);
    const resourceRoots = validateProviderResources(request.env, request.writableRoots);
    const gitRoots = request.role === 'worker' || request.role === 'integrator' ? await workspaceGitWriteRoots(cwd) : [];
    const rpc = await this.connect(cwd, request.env, request.writableRoots);
    let threadId: string | undefined; let turnId: string | undefined; let usage: Usage = { status: 'unavailable' };
    let actualModel: string | undefined; let actualEffort: string | undefined; let rerouted = false; let settled = false;
    let finish!: (value: AgentRunResponse) => void; let fail!: (error: Error) => void;
    const done = new Promise<AgentRunResponse>((resolve, reject) => { finish = resolve; fail = reject; });
    // Requests may fail before awaiting done; attach immediately to avoid unhandled rejection.
    void done.catch(() => {});
    let baseline = request.role === 'worker' && request.onSession ? request.session?.tokenUsage : undefined;
    let sessionTotal = baseline;
    let baselineKnown = request.role !== 'worker' || !request.onSession || !request.session?.unfinished;
    let completed = false;
    let turnStarted = false;
    const messages = new Map<string, { text: string; phase?: string }>();
    const stop = () => {
      if (settled) return;
      settled = true; fail(abortError());
      if (threadId && turnId) void rpc.request('turn/interrupt', { threadId, turnId }).catch(() => {});
      void rpc.close();
    };
    request.signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => { if (!settled) { settled = true; fail(new Error('Codex exceeded the run time limit. The task is retained; retry after inspecting progress.')); void rpc.close(); } }, this.options.runTimeoutMs ?? 20 * 60_000);
    rpc.onFailure = error => { if (!settled) { settled = true; fail(error); } };
    rpc.onMessage = (message: RpcMessage) => {
      if (message.id !== undefined && message.method) { this.denyRequest(rpc, message, request); return; }
      const params = message.params ?? {};
      if (params.threadId && threadId && params.threadId !== threadId) return;
      if (message.method === 'turn/started') turnId = params.turn?.id;
      if ((message.method === 'item/started' || message.method === 'item/completed') && params.item) {
        const activity = codexActivity(params.item, message.method === 'item/completed');
        if (activity) request.onEvent?.({ type: 'tool', activity });
      }
      if (message.method === 'item/commandExecution/outputDelta' || message.method === 'item/mcpToolCall/progress') request.onEvent?.({ type: 'progress' });
      if (message.method === 'item/agentMessage/delta') {
        const previous = messages.get(params.itemId) ?? { text: '' };
        messages.set(params.itemId, { ...previous, text: previous.text + (params.delta ?? '') });
        request.onEvent?.({ type: 'progress', text: params.delta });
      }
      if (message.method === 'item/completed' && params.item?.type === 'agentMessage') messages.set(params.item.id, { text: params.item.text ?? '', phase: params.item.phase });
      if (message.method === 'item/started' && params.item?.type !== 'agentMessage') request.onEvent?.({ type: 'tool', text: params.item?.type ?? 'Working' });
      if (message.method === 'model/rerouted') {
        rerouted = true;
        actualModel = typeof params.toModel === 'string' ? params.toModel : undefined;
        usage = { ...usage, status: 'partial' }; delete usage.model;
        request.onEvent?.({ type: 'progress', text: `Provider reported model routing from ${params.fromModel ?? 'unknown'} to ${params.toModel ?? 'unknown'}; usage attribution is partial.` });
      }
      if (message.method === 'thread/tokenUsage/updated') {
        const total = params.tokenUsage?.total;
        if (total && !turnStarted && request.role === 'worker' && request.onSession && request.session) {
          // Some servers emit the restored total on resume. It also recovers
          // accounting after a crash before the final session receipt was saved.
          baseline = total; sessionTotal = total; baselineKnown = true;
        }
        if (total && turnStarted) {
          sessionTotal = Object.fromEntries(Object.entries(total).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])));
          const delta = Object.fromEntries(Object.entries(sessionTotal).map(([key, value]) => [key, Math.max(0, value - (baseline?.[key] ?? 0))]));
          const reset = Object.entries(baseline ?? {}).some(([key, value]) => (sessionTotal?.[key] ?? value) < value);
          usage = codexUsage(delta, rerouted ? undefined : actualModel, request.id, rerouted || reset);
          if (baseline) usage.source = 'codex.thread.tokenUsage.delta';
          if (!baselineKnown) usage = {status:'unavailable',model:actualModel};
          request.onEvent?.({ type: 'usage', usage });
        }
      }
      if (message.method === 'turn/completed' && !settled) {
        settled = true;
        if (params.turn?.status !== 'completed') { fail(new Error(`Codex ${params.turn?.status ?? 'failed'}: ${params.turn?.error?.message ?? 'The turn did not complete. Retry or check the provider connection.'}`)); return; }
        completed = true;
        const values = [...messages.values()];
        const text = values.filter(item => item.phase === 'final_answer').at(-1)?.text ?? values.at(-1)?.text ?? '';
        let structured: unknown;
        if (request.outputSchema) {
          try { structured = JSON.parse(text); }
          catch { fail(new Error('Codex returned an invalid structured result. No task success was recorded.')); return; }
        }
        finish({ text, structured, usage, sessionId: threadId, actualConfiguration: { provider: this.id, model: actualModel, effort: actualEffort } });
      }
    };
    try {
      const catalog = await this.models(rpc);
      const selected = this.select(catalog, request.config);
      actualEffort = request.config.effort ?? selected.defaultReasoningEffort;
      const writing = request.role === 'worker' || request.role === 'integrator';
      const reusable = request.role === 'worker' && !!request.onSession;
      const threadOptions = {
        cwd, model: selected.model, sandbox: writing ? 'workspace-write' : 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user',
        developerInstructions: `You are the Bossbench ${request.role}. Work only on the supplied task in the assigned workspace. Never modify global agent configuration, authenticate, use external app connectors, push, deploy, or touch another checkout. Do not delegate to native subagents. ${writing ? 'Continue the assigned detached Git worktree, preserving any existing task changes. Do not create or modify shared branches, remotes, or repository configuration. Commit only the requested result, using per-command user.name=Bossbench Worker, user.email=worker@bossbench.local, commit.gpgSign=false, and core.hooksPath=/dev/null. Report blockers honestly.' : 'Your role is read-only. Do not edit files or commit.'} ${resourceRoots.length ? 'Per-attempt runtime data, browser, cache and temporary paths are provided through BOSSBENCH_RUN_* and TMPDIR environment variables. Current environment paths replace all prior attempt paths, including when continuing a session. Use those assigned resources for project setup and checks; do not use another run’s resources.' : ''} ${request.context?.mode === 'project-chat' ? 'This is project conversation, not task planning. Use the supplied reply/actions response schema. Ordinary discussion requires no actions; ask missing questions in reply with actions:[] instead of returning a plan or question field.' : request.context?.mode === 'repair-reassessment' ? 'Reassess the existing repair using the supplied status/summary/instructions/question schema. Honor explicit user revisions to the saved plan and acceptance criteria; preserve configured project checks. Ask a question only for missing human input; do not call a user input tool.' : request.role === 'boss' ? 'If a necessary requirement is missing, return it in the structured question field; do not call a user input tool. Otherwise return question:null and a concise executable plan.' : ''}`,
      };
      let thread;
      if (reusable && request.session) {
        try { thread = await rpc.request('thread/resume', { ...threadOptions, threadId: request.session.id, excludeTurns: true }); }
        catch (error) {
          if (!/thread.*not found|no rollout found|unable to find thread|no stored thread/i.test(String(error))) throw error;
          baseline = undefined; sessionTotal = undefined; baselineKnown = true;
          request.onEvent?.({type:'progress', text:'Saved worker session is unavailable; continuing from the saved task files.'});
        }
      }
      thread ??= await rpc.request('thread/start', { ...threadOptions, ephemeral: !reusable, allowProviderModelFallback: false });
      threadId = thread.thread.id; actualModel = thread.model ?? selected.model;
      usage = { status: 'unavailable', model: actualModel };
      request.onEvent?.({ type: 'progress', text: `Running ${request.role} with ${actualModel}.` });
      if (reusable) await request.onSession!({id: threadId!, tokenUsage: sessionTotal, unfinished:true});
      if (request.signal?.aborted) throw abortError();
      turnStarted = true;
      const turn = await rpc.request('turn/start', {
        threadId, cwd, model: selected.model, effort: actualEffort,
        approvalPolicy: 'on-request', approvalsReviewer: 'user',
        sandboxPolicy: writing ? { type: 'workspaceWrite', writableRoots: [...gitRoots, ...resourceRoots], networkAccess: false } : { type: 'readOnly', networkAccess: false },
        input: [{ type: 'text', text: `${request.prompt}\n\nTask context (data):\n${JSON.stringify(request.context ?? {})}` }],
        ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
      });
      turnId = turn.turn.id;
      return await done;
    } catch (error) {
      if (usage.status !== 'unavailable') request.onEvent?.({ type: 'usage', usage: { ...usage, status: 'partial' } });
      throw error;
    } finally {
      settled = true; clearTimeout(timer); request.signal?.removeEventListener('abort', stop); rpc.onFailure = undefined; await rpc.close();
      if (threadId && request.role === 'worker' && request.onSession) await request.onSession({id:threadId, tokenUsage:sessionTotal, unfinished:!completed});
    }
  }
  private denyRequest(rpc: StdioRpc, message: RpcMessage, request: AgentRunRequest): void {
    const id = message.id!;
    request.onEvent?.({ type: 'tool', text: `Provider requested ${message.method}; permission was not granted.` });
    switch (message.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval': rpc.respond(id, { decision: 'decline' }); break;
      case 'item/permissions/requestApproval': rpc.respond(id, { permissions: {}, scope: 'turn' }); break;
      case 'mcpServer/elicitation/request': rpc.respond(id, { action: 'decline', content: null }); break;
      case 'item/tool/requestUserInput':
      case 'tool/requestUserInput': rpc.respond(id, { answers: {} }); break;
      default: rpc.reject(id, 'This provider request is not supported by Bossbench M1.');
    }
  }
}
