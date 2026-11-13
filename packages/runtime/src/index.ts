import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AgentAdapter, AgentConfig, AgentRunRequest, AppCommand, BossPlan, CheckResult, ProjectRecord, ProjectRecipe, ProviderStatus, RunRecord, Snapshot, Task } from '../../contracts/src/index.js';
import { PLAN_SCHEMA } from '../../contracts/src/index.js';
import { assertTask, parsePlan, structuredOutput } from '../../domain/src/index.js';
import { RepositoryService, git as repositoryCommand } from '../../git/src/index.js';
import { RecordsStore } from '../../records/src/index.js';
import { createAdapters } from '../../providers/src/index.js';
import { createSampleRepository } from './sample.js';
import { FairScheduler, validateDependencyChange, type ScheduledJob, type SchedulerLimits } from './scheduler.js';
import { ProcessResources, type ResourceLease, type ManagedPreview } from '../../processes/src/index.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}-${randomUUID()}`;
const configSchema = z.object({ provider: z.enum(['fake', 'codex', 'claude']), model: z.string().min(1).optional(), effort: z.string().min(1).optional() }).strict();
const commandSpec = z.object({ command: z.string().min(1), args: z.array(z.string()) }).strict();
const recipeSchema = z.object({ prepare: z.array(commandSpec).optional(), check: z.array(commandSpec), preview: commandSpec.optional() }).strict();
const common = { commandId: z.string().min(1).max(200) };
const taskCommand = { ...common, projectId: z.string(), taskId: z.string() };
const schedulingList = z.array(z.string().trim().min(1).max(200)).max(100).refine(items => new Set(items).size === items.length, 'Entries must be unique.');
const concurrency = z.number().int().min(1).max(32);
const providerLimitsSchema = z.object({ fake: concurrency.optional(), codex: concurrency.optional(), claude: concurrency.optional() }).strict();
const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connectProject'), ...common, path: z.string().min(1), provider: configSchema.shape.provider, name: z.string().optional(), recipe: recipeSchema.optional() }).strict(),
  z.object({ type: z.literal('createSample'), ...common, provider: configSchema.shape.provider }).strict(),
  z.object({ type: z.literal('createTask'), ...common, projectId: z.string(), description: z.string().min(1).max(20000), start: z.boolean(), configuration: configSchema.optional(), dependsOn: schedulingList.optional(), resources: schedulingList.optional() }).strict(),
  ...(['startTask', 'retryTask', 'cancelTask'] as const).map(type => z.object({ type: z.literal(type), ...taskCommand }).strict()),
  z.object({ type: z.literal('answer'), ...taskCommand, interventionId: z.string(), answer: z.string().min(1).max(20000) }).strict(),
  ...(['complete', 'approve'] as const).map(type => z.object({ type: z.literal(type), ...taskCommand, resultId: z.string() }).strict()),
  z.object({ type: z.literal('requestChanges'), ...taskCommand, feedback: z.string().min(1).max(20000) }).strict(),
  z.object({ type: z.literal('updateDefaults'), ...common, projectId: z.string(), configuration: configSchema }).strict(),
  z.object({ type: z.literal('updateTaskScheduling'), ...taskCommand, dependsOn: schedulingList, resources: schedulingList }).strict(),
  z.object({ type: z.literal('updateScheduling'), ...common, projectId: z.string(), projectLimit: concurrency, globalLimit: concurrency, providerLimits: providerLimitsSchema }).strict(),
]);
const RESULT_SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'writtenResult'], properties: { summary: { type: 'string' }, writtenResult: { type: 'string' } } };
const REVIEW_SCHEMA = { type: 'object', additionalProperties: false, required: ['passed', 'summary'], properties: { passed: { type: 'boolean' }, summary: { type: 'string' } } };
const INTEGRATION_SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'commit'], properties: { summary: { type: 'string' }, commit: { type: 'string' } } };
interface ProjectContext { path: string; repositoryKey: string; sample: boolean; dirty: boolean; record: ProjectRecord; store: RecordsStore; queue: Promise<void> }
interface Preview extends ManagedPreview { taskId: string; projectId: string }
export interface RuntimeOptions { dataDirectory: string; adapters?: AgentAdapter[]; afterPublish?: () => Promise<void> }

/** The sole task-state writer. Agents receive isolated clones and return proposals/results. */
export class BossbenchRuntime {
  private readonly directory: string;
  private readonly git = new RepositoryService();
  private readonly adapters: Map<string, AgentAdapter>;
  private readonly projects = new Map<string, ProjectContext>();
  private readonly listeners = new Set<(snapshot: Snapshot) => void>();
  private readonly jobs = new Map<string, { promise: Promise<void>; abort: AbortController }>();
  private readonly previews = new Map<string, Preview>();
  private readonly processes: ProcessResources;
  private readonly activeLeases = new Map<string, ResourceLease>();
  private readonly recoveryHolds = new Set<string>();
  private unscopedRecovery?: string;
  private readonly scheduler = new FairScheduler();
  private pumpPromise?: Promise<void>;
  private pumpAgain = false;
  private statuses: ProviderStatus[] = [];
  private db!: DatabaseSync;
  private closed = false;
  private globalQueue: Promise<unknown> = Promise.resolve();
  constructor(private readonly options: RuntimeOptions) {
    this.directory = resolve(options.dataDirectory);
    this.processes = new ProcessResources({ directory: join(this.directory, 'processes') });
    this.adapters = new Map((options.adapters ?? createAdapters()).map(adapter => [adapter.id, adapter]));
  }
  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await this.processes.initialize();
    this.db = new DatabaseSync(join(this.directory, 'runtime.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, sample INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS connections(command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);');
    const settings = this.db.prepare('SELECT value FROM settings WHERE key=?').get('scheduling') as { value: string } | undefined;
    if (settings) {
      const parsed = z.object({ globalLimit: concurrency, providerLimits: providerLimitsSchema }).parse(JSON.parse(settings.value));
      this.scheduler.configure(parsed);
    }
    this.statuses = await Promise.all([...this.adapters.values()].map(async adapter => {
      try { return await adapter.detect(); } catch (error) { return { id: adapter.id, installed: false, ready: false, message: String(error) }; }
    }));
    const rows = this.db.prepare('SELECT id,path,sample FROM projects').all() as { id: string; path: string; sample: number }[];
    for (const row of rows) {
      try {
        const store = new RecordsStore(row.path, join(this.directory, 'projects', row.id, 'records'));
        const record = await store.load();
        if (!record) continue;
        const info = await this.git.inspect(row.path);
        const repositoryKey = await realpath(resolve(info.root, await repositoryCommand(info.root, ['rev-parse', '--git-common-dir'])));
        const ctx: ProjectContext = { path: row.path, repositoryKey, sample: row.sample === 1, dirty: info.dirty, record, store, queue: Promise.resolve() };
        this.projects.set(record.id, ctx);
        this.scheduler.setProjectLimit(record.id, record.scheduling?.concurrency ?? 2);
        let changed = false;
        for (const task of record.tasks) {
          if (task.result?.preview) { task.result.preview = { status: 'stopped', message: 'Open result to restart the preview at its recorded revision.' }; changed = true; }
          if (task.operation && task.operation.status !== 'applied' && task.operation.candidateCommit && await this.git.isApplied(ctx.path, record.primaryBranch, task.operation.candidateCommit)) {
            task.operation.appliedCommit = task.operation.candidateCommit;
            if (task.operation.checks.every(check => check.status === 'passed')) {
              task.operation.status = 'applied'; task.integration = 'applied'; task.stage = 'complete'; task.execution = 'idle'; task.attention = 'none'; delete task.intervention;
              this.history(task, 'Recovered the verified integration commit already present on the primary branch.');
            } else this.block(task, 'Changes reached the primary branch, but verification needs recovery.');
            changed = true;
          } else if ((task.execution === 'queued' || task.execution === 'waiting') && !task.intervention && (task.stage === 'planning' || task.stage === 'ready' || (task.stage === 'applying' && task.operation?.status === 'queued')) && !task.runs.some(run => run.status === 'running')) {
            this.enqueue(ctx, task.id, task.stage === 'applying');
          } else if (task.execution === 'running' || task.execution === 'queued' || task.stage === 'applying') {
            task.execution = 'interrupted'; task.attention = 'recovery';
            task.intervention = { id: id('question'), kind: 'recovery', prompt: 'The previous run was interrupted. Retry to recover from its saved result or start a new isolated attempt.', choices: ['Retry'], createdAt: now() };
            for (const run of task.runs) if (run.status === 'running') { run.status = 'interrupted'; run.finishedAt = now(); }
            this.history(task, 'Run interrupted by shutdown; no replacement was started automatically.'); changed = true;
          }
        }
        if (changed) await this.persist(ctx, 'Reconcile runtime after restart');
      } catch (error) {
        // Keep a broken connection visible rather than silently losing its existence.
        console.error(`Could not recover project ${row.path}: ${String(error)}`);
      }
    }
    await this.pump();
  }
  async snapshot(): Promise<Snapshot> {
    return { projects: [...this.projects.values()].map(ctx => ({ ...structuredClone(ctx.record), repositoryPath: ctx.path, dirty: ctx.dirty })), providers: structuredClone(this.statuses), updatedAt: now(), scheduling: this.scheduler.status() };
  }
  subscribe(listener: (snapshot: Snapshot) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private emit(): void { void this.snapshot().then(snapshot => { for (const listener of this.listeners) listener(snapshot); }); }
  private history(task: Task, message: string): void { task.history.push({ id: id('event'), at: now(), message }); task.updatedAt = now(); task.revision++; }
  private async persist(ctx: ProjectContext, message: string): Promise<void> {
    ctx.record.tasks.forEach(assertTask); ctx.record.revision++;
    const portable = structuredClone(ctx.record);
    for (const task of portable.tasks) if (task.result?.preview) delete task.result.preview.url;
    await ctx.store.save(portable, message); this.emit();
  }
  private async mutate<T>(ctx: ProjectContext, operation: () => Promise<T>): Promise<T> {
    const next = ctx.queue.then(operation, operation);
    ctx.queue = next.then(() => undefined, () => undefined);
    return next;
  }
  private context(projectId: string): ProjectContext { const ctx = this.projects.get(projectId); if (!ctx) throw new Error('Project not found.'); return ctx; }
  private task(ctx: ProjectContext, taskId: string): Task { const task = ctx.record.tasks.find(task => task.id === taskId); if (!task) throw new Error('Task not found.'); return task; }
  private key(projectId: string, taskId: string): string { return `${projectId}/${taskId}`; }
  private requireProvider(configuration: AgentConfig, sample: boolean): AgentAdapter {
    if (configuration.provider === 'fake' && !sample) throw new Error('The deterministic demo agent is restricted to Bossbench sample repositories. Choose Codex for your own project.');
    const adapter = this.adapters.get(configuration.provider);
    const status = this.statuses.find(status => status.id === configuration.provider);
    if (!adapter || !status?.ready) throw new Error(status?.message ?? 'Connect a working agent before starting work.');
    if (configuration.model && status.models?.length) {
      const model = status.models.find(model => model.id === configuration.model);
      if (!model) throw new Error('The selected model is not available from this provider.');
      if (configuration.effort && !model.efforts.includes(configuration.effort)) throw new Error('The selected effort is not supported by this model.');
    }
    return adapter;
  }
  async command(input: AppCommand): Promise<Snapshot> {
    if (this.closed) throw new Error('Bossbench is shutting down.');
    const command = commandSchema.parse(input) as AppCommand;
    await this.refreshRecoveryHolds();
    if (command.type === 'connectProject' || command.type === 'createSample') {
      const connection = this.globalQueue.then(async () => {
        if (this.db.prepare('SELECT project_id FROM connections WHERE command_id=?').get(command.commandId)) return;
        let path: string; let sample = false;
        if (command.type === 'createSample') {
          path = join(this.directory, 'samples', id('fieldnotes'));
          await createSampleRepository(path); sample = true;
        } else path = await realpath(command.path);
        const info = await this.git.inspect(path);
        const repositoryKey = await realpath(resolve(info.root, await repositoryCommand(info.root, ['rev-parse', '--git-common-dir'])));
        const existing = [...this.projects.values()].find(ctx => ctx.repositoryKey === repositoryKey);
        if (existing) { this.db.prepare('INSERT INTO connections VALUES(?,?)').run(command.commandId, existing.record.id); return; }
        const projectId = id('project');
        const store = new RecordsStore(info.root, join(this.directory, 'projects', projectId, 'records'));
        let record = await store.load();
        if (!record) {
          const recipe = command.type === 'connectProject' ? command.recipe ?? await this.discoverRecipe(info.root) : { check: [{ command: 'node', args: ['verify.mjs'] }], preview: { command: 'node', args: ['server.mjs'] } };
          record = { schemaVersion: 1, id: projectId, name: command.type === 'connectProject' ? command.name ?? info.root.split('/').at(-1)! : 'Fieldnotes sample', primaryBranch: info.primaryBranch, defaults: { provider: command.provider }, recipe, tasks: [], revision: 0, commandIds: [], createdAt: now(), scheduling: { concurrency: 2 } };
        }
        const ctx = { path: info.root, repositoryKey, record, sample, store, dirty: info.dirty, queue: Promise.resolve() };
        this.projects.set(record.id, ctx);
        this.scheduler.setProjectLimit(record.id, record.scheduling?.concurrency ?? 2);
        await this.persist(ctx, 'Connect project to Bossbench');
        this.db.prepare('INSERT INTO projects VALUES(?,?,?)').run(record.id, info.root, sample ? 1 : 0);
        this.db.prepare('INSERT INTO connections VALUES(?,?)').run(command.commandId, record.id);
      });
      this.globalQueue = connection.catch(() => undefined); await connection; return this.snapshot();
    }
    const ctx = this.context(command.projectId);
    let dispatch: { taskId: string; integration: boolean } | undefined;
    let changedLimits: SchedulerLimits | undefined;
    await this.mutate(ctx, async () => {
      if (ctx.record.commandIds.includes(command.commandId)) return;
      if (command.type === 'createTask') {
        const configuration = command.configuration ?? ctx.record.defaults;
        if (command.start) this.requireProvider(configuration, ctx.sample);
        const task: Task = { id: id('task'), ticketId: id('ticket'), title: command.description.split('\n')[0]!.slice(0, 90), description: command.description, revision: 1, createdAt: now(), updatedAt: now(), configuration: structuredClone(configuration), stage: command.start ? 'planning' : 'backlog', execution: command.start ? 'queued' : 'idle', evidence: 'pending', decision: 'none', attention: 'none', integration: 'none', answers: [], runs: [], history: [], dependsOn: command.dependsOn ?? [], resources: command.resources ?? [] };
        validateDependencyChange(ctx.record.tasks, task.id, task.dependsOn!);
        this.history(task, command.start ? 'Task started. Boss is preparing the plan.' : 'Saved to backlog. No agent has been started.'); ctx.record.tasks.push(task);
        if (command.start) dispatch = { taskId: task.id, integration: false };
      } else if (command.type === 'updateDefaults') {
        if (command.configuration.provider === 'fake' && !ctx.sample) throw new Error('Demo mode is only available for sample repositories.');
        ctx.record.defaults = structuredClone(command.configuration);
      } else if (command.type === 'updateScheduling') {
        ctx.record.scheduling = { concurrency: command.projectLimit };
        changedLimits = { globalLimit: command.globalLimit, providerLimits: { ...command.providerLimits } };
      } else {
        const task = this.task(ctx, command.taskId);
        if (command.type === 'updateTaskScheduling') {
          if (task.runs.length || this.scheduler.isActive(this.key(ctx.record.id, task.id)) || !(task.stage === 'backlog' || task.execution === 'queued' || task.execution === 'waiting')) throw new Error('Dependencies and resources can only change before a task has been dispatched.');
          validateDependencyChange(ctx.record.tasks, task.id, command.dependsOn);
          this.scheduler.remove(this.key(ctx.record.id, task.id));
          task.dependsOn = [...command.dependsOn]; task.resources = [...command.resources];
          this.history(task, 'Updated task dependencies and shared resources.');
          if (task.stage !== 'backlog') dispatch = { taskId: task.id, integration: false };
        } else if (command.type === 'cancelTask') {
          if (task.stage === 'complete') throw new Error('A completed integration cannot be cancelled.');
          if (this.scheduler.isActive(this.key(ctx.record.id, task.id)) && !this.jobs.has(this.key(ctx.record.id, task.id))) throw new Error('Process shutdown has not been confirmed. Its resources remain reserved; cancellation cannot report that it stopped.');
          this.scheduler.remove(this.key(ctx.record.id, task.id)); delete task.waitingReason;
          this.jobs.get(this.key(ctx.record.id, task.id))?.abort.abort();
          task.stage = 'cancelled'; task.execution = this.jobs.has(this.key(ctx.record.id, task.id)) ? 'running' : 'idle'; task.attention = 'none'; delete task.intervention; this.history(task, 'Cancellation requested. Records and prepared results are retained.');
        } else if (command.type === 'complete' || command.type === 'approve') {
          if (!task.result || task.result.id !== command.resultId || task.evidence !== 'ready') throw new Error('Choose the current stable result before accepting it.');
          if (task.stage === 'complete') return;
          if (!['results', 'applying'].includes(task.stage)) throw new Error('This task is not ready for completion.');
          task.acceptedResultId = task.result.id; task.decision = command.type === 'complete' ? 'completion-requested' : 'approved';
          if (command.type === 'complete' && !task.operation) {
            this.requireProvider(task.configuration, ctx.sample);
            task.operation = { id: id('integration'), resultId: task.result.id, sourceCommit: task.result.sourceCommit, expectedBase: (await this.git.inspect(ctx.path)).head, epoch: 1, status: 'queued', checks: [], requestedAt: now() };
            task.stage = 'applying'; task.execution = 'queued'; task.integration = 'queued'; task.attention = 'none'; delete task.intervention;
            this.history(task, 'Accepted the selected result and requested worker integration.'); dispatch = { taskId: task.id, integration: true };
          } else if (command.type === 'approve') this.history(task, 'Accepted the selected result without applying it.');
        } else if (command.type === 'answer') {
          if (!task.intervention || task.intervention.id !== command.interventionId || task.intervention.kind !== 'question') throw new Error('This question is no longer waiting for an answer.');
          task.answers.push({ question: task.intervention.prompt, answer: command.answer }); delete task.intervention;
          task.stage = 'planning'; task.execution = 'queued'; task.attention = 'none'; this.history(task, `You: ${command.answer}`); dispatch = { taskId: task.id, integration: false };
        } else if (command.type === 'requestChanges') {
          if (task.operation?.candidateCommit && !task.operation.appliedCommit && await this.noteAppliedCandidate(ctx, task)) {
            this.history(task, 'Recovered the candidate already applied to primary before processing feedback.');
            await this.persist(ctx, 'Reconcile publication before feedback');
          }
          if (task.operation?.appliedCommit) throw new Error('This accepted change is already applied to the primary branch. Retry to recover its completion receipt; use a new task for further changes.');
          if (!(task.stage === 'results' || (task.stage === 'applying' && task.execution === 'blocked' && !task.operation?.appliedCommit)) || this.jobs.has(this.key(ctx.record.id, task.id))) throw new Error('Request changes when a stable result is available or an unapplied integration is blocked.');
          task.feedback = command.feedback; task.evidence = 'superseded'; task.decision = 'changes-requested'; task.acceptedResultId = undefined; task.operation = undefined; task.integration = 'none'; task.stage = 'planning'; task.execution = 'queued'; task.attention = 'none';
          this.history(task, `Changes requested: ${command.feedback}`); dispatch = { taskId: task.id, integration: false };
        } else {
          if (task.stage === 'complete' || task.stage === 'cancelled') throw new Error('This task is already finished.');
          if (this.scheduler.isActive(this.key(ctx.record.id, task.id)) && !this.jobs.has(this.key(ctx.record.id, task.id))) throw new Error('A previous process still owns this task’s resources. Wait for it to stop outside Bossbench, then retry; no duplicate was started.');
          if (this.jobs.has(this.key(ctx.record.id, task.id))) return;
          this.requireProvider(task.configuration, ctx.sample);
          if (command.type === 'startTask' && task.stage !== 'backlog') throw new Error('Only backlog tasks can be started.');
          const integration = !!task.operation && task.acceptedResultId === task.result?.id;
          delete task.intervention; task.attention = 'none'; task.execution = 'queued'; task.stage = integration ? 'applying' : 'planning';
          if (integration && task.operation) task.operation.status = 'queued';
          this.history(task, integration ? 'Retrying the saved completion operation.' : 'Starting a new isolated attempt.'); dispatch = { taskId: task.id, integration };
        }
      }
      ctx.record.commandIds.push(command.commandId); await this.persist(ctx, `Command: ${command.type}`);
    });
    if (changedLimits) {
      this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('scheduling', JSON.stringify(changedLimits));
      this.scheduler.configure(changedLimits); this.scheduler.setProjectLimit(ctx.record.id, ctx.record.scheduling!.concurrency);
    }
    if (dispatch) this.enqueue(ctx, dispatch.taskId, dispatch.integration);
    await this.pump();
    return this.snapshot();
  }
  private async discoverRecipe(path: string): Promise<ProjectRecipe> {
    try {
      const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
      const check = ['test', 'build'].filter(name => typeof pkg.scripts?.[name] === 'string' && !pkg.scripts[name].includes('no test specified')).map(name => ({ command: 'npm', args: ['run', name] }));
      return { check };
    } catch { return { check: [] }; }
  }
  private enqueue(ctx: ProjectContext, taskId: string, integration: boolean): void {
    const task = this.task(ctx, taskId);
    this.scheduler.enqueue({ key: this.key(ctx.record.id, taskId), projectId: ctx.record.id, taskId, provider: task.configuration.provider, integration, repository: ctx.repositoryKey, resources: task.resources ?? [] });
  }
  private async refreshRecoveryHolds(): Promise<void> {
    const unresolved = await this.processes.reconcile();
    const remaining = new Set<string>(); this.unscopedRecovery = undefined;
    for (const issue of unresolved) {
      if (issue.key) {
        const ctx = issue.projectId ? this.projects.get(issue.projectId) : undefined;
        const task = ctx?.record.tasks.find(item => item.id === issue.taskId);
        const message = 'A previous preview may still be running; its ownership needs recovery. No duplicate preview was launched.';
        if (ctx && task?.result && (task.result.preview?.status !== 'failed' || task.result.preview.message !== message)) await this.mutate(ctx, async () => {
          if (task.result) task.result.preview = { status: 'failed', message };
          await this.persist(ctx, 'Record unknown previous preview ownership');
        });
        continue; // Preview keys are independently fenced by ProcessResources.
      }
      const ctx = issue.projectId ? this.projects.get(issue.projectId) : undefined;
      const task = ctx?.record.tasks.find(item => item.id === issue.taskId);
      if (!ctx || !task) { this.unscopedRecovery = 'A previous process has unknown ownership. Resolve it before starting more work; no duplicate was launched.'; continue; }
      const key = this.key(ctx.record.id, task.id); remaining.add(key);
      if (!this.recoveryHolds.has(key)) {
        this.recoveryHolds.add(key); this.scheduler.remove(key);
        this.scheduler.hold({ key, projectId: ctx.record.id, taskId: task.id, provider: task.configuration.provider, repository: ctx.repositoryKey, integration: task.stage === 'applying', resources: task.resources ?? [] });
        await this.mutate(ctx, async () => {
          const message = 'A previous process may still be running. Its agent slot and shared resources remain reserved. Stop it outside Bossbench or wait for it to exit, then retry.';
          if (task.stage !== 'complete') task.execution = 'interrupted';
          task.attention = 'recovery'; task.waitingReason = message;
          task.intervention = { id: id('question'), kind: 'recovery', prompt: message, choices: ['Retry after the process stops'], createdAt: now() };
          this.history(task, message); await this.persist(ctx, 'Retain resources for unknown previous process');
        });
      }
    }
    for (const key of this.recoveryHolds) if (!remaining.has(key)) { this.scheduler.finish(key); this.recoveryHolds.delete(key); }
  }
  private async dependencyBlocker(ctx: ProjectContext, task: Task, frozenBase?: string): Promise<{ reason: string; fatal?: boolean } | undefined> {
    for (const dependencyId of task.dependsOn ?? []) {
      const dependency = ctx.record.tasks.find(item => item.id === dependencyId);
      if (!dependency) return { reason: 'A dependency is missing from this project. Restore its records before starting this task.', fatal: true };
      if (dependency.stage === 'cancelled') return { reason: `Waiting for dependency “${dependency.title}”: it was cancelled.` };
      if (dependency.execution === 'blocked' || dependency.execution === 'failed' || dependency.execution === 'interrupted') return { reason: `Waiting for dependency “${dependency.title}” to recover.` };
      if (dependency.stage !== 'complete' || dependency.integration !== 'applied' || dependency.operation?.status !== 'applied' || dependency.acceptedResultId !== dependency.result?.id || dependency.operation.resultId !== dependency.result?.id || dependency.operation.checks.some(check => check.status !== 'passed')) return { reason: `Waiting for dependency “${dependency.title}” to be accepted and applied.` };
      if (!dependency.result) return { reason: `Dependency “${dependency.title}” is missing its verified result.`, fatal: true };
      if (dependency.result.sourceCommit !== dependency.result.baseCommit) {
        const applied = dependency.operation.appliedCommit;
        try {
          let present = false;
          if (applied && frozenBase) { await repositoryCommand(ctx.path, ['merge-base', '--is-ancestor', applied, frozenBase]); present = true; }
          else if (applied) present = await this.git.isApplied(ctx.path, ctx.record.primaryBranch, applied);
          if (!present) return { reason: `Dependency “${dependency.title}” is no longer present on the primary branch. Recover its applied commit before starting this task.`, fatal: true };
        } catch { return { reason: `The applied commit for dependency “${dependency.title}” cannot be verified. Recover it before starting this task.`, fatal: true }; }
      }
    }
    return undefined;
  }
  private async noteAppliedCandidate(ctx: ProjectContext, task: Task): Promise<boolean> {
    const operation = task.operation;
    if (!operation?.candidateCommit) return false;
    if (operation.appliedCommit) return true;
    if (!await this.git.isApplied(ctx.path, ctx.record.primaryBranch, operation.candidateCommit)) return false;
    operation.appliedCommit = operation.candidateCommit;
    return true;
  }
  private kickPump(): void { void this.pump().catch(error => console.error(`Scheduling failed: ${String(error)}`)); }
  private pump(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.pumpAgain = true;
    if (this.pumpPromise) return this.pumpPromise;
    const pending = Promise.resolve().then(async () => {
      while (this.pumpAgain && !this.closed) { this.pumpAgain = false; await this.pumpOnce(); }
    });
    this.pumpPromise = pending;
    const settled = () => { if (this.pumpPromise === pending) this.pumpPromise = undefined; if (this.pumpAgain && !this.closed) this.kickPump(); };
    void pending.then(settled, settled);
    return pending;
  }
  private async pumpOnce(): Promise<void> {
    await this.refreshRecoveryHolds();
    const blockers = new Map<string, string>();
    for (const job of this.scheduler.queued()) {
      const ctx = this.context(job.projectId); const task = this.task(ctx, job.taskId);
      if (task.stage === 'cancelled' || task.stage === 'complete') { this.scheduler.remove(job.key); continue; }
      const blocker = this.unscopedRecovery ? { reason: this.unscopedRecovery } : await this.dependencyBlocker(ctx, task);
      if (blocker?.fatal) {
        this.scheduler.remove(job.key);
        await this.mutate(ctx, async () => { if (task.stage === 'cancelled') return; this.block(task, blocker.reason); task.waitingReason = blocker.reason; await this.persist(ctx, 'Record invalid dependency ancestry'); });
      } else if (blocker) blockers.set(job.key, blocker.reason);
    }
    if (this.closed) return;
    let selected: ScheduledJob | undefined;
    while ((selected = this.scheduler.take(blockers))) this.launch(this.context(selected.projectId), selected);
    const changes = new Map<ProjectContext, { task: Task; execution: 'queued' | 'waiting'; reason?: string }[]>();
    for (const job of this.scheduler.queued()) {
      const ctx = this.context(job.projectId); const task = this.task(ctx, job.taskId);
      const waiting = this.scheduler.waiting(job, blockers.get(job.key));
      const execution = waiting?.kind === 'dependency' ? 'waiting' : 'queued';
      if (task.execution === execution && task.waitingReason === waiting?.reason) continue;
      const list = changes.get(ctx) ?? []; list.push({ task, execution, reason: waiting?.reason }); changes.set(ctx, list);
    }
    for (const [ctx, updates] of changes) await this.mutate(ctx, async () => {
      let changed = false;
      for (const { task, execution, reason } of updates) {
        if (!this.scheduler.isQueued(this.key(ctx.record.id, task.id)) || task.stage === 'cancelled' || task.stage === 'complete') continue;
        if (task.execution === execution && task.waitingReason === reason) continue;
        task.execution = execution; task.waitingReason = reason; task.updatedAt = now(); task.revision++; changed = true;
      }
      if (changed) await this.persist(ctx, 'Update scheduling wait reasons');
    });
    this.emit();
  }
  private launch(ctx: ProjectContext, job: ScheduledJob): void {
    const { key, taskId, integration } = job;
    const abort = new AbortController();
    let releaseSlot = true;
    const promise = Promise.resolve().then(async () => {
      const task = this.task(ctx, taskId);
      await this.mutate(ctx, async () => { this.checkActive(task, abort.signal); task.execution = 'running'; delete task.waitingReason; this.history(task, integration ? 'Integration received an available agent slot.' : 'Task received an available agent slot.'); await this.persist(ctx, 'Dispatch scheduled work'); });
      const blocker = await this.dependencyBlocker(ctx, task);
      if (blocker) throw new Error(blocker.reason);
      const lease = await this.processes.allocate({ projectId: ctx.record.id, taskId, attemptId: id(integration ? 'integration' : 'attempt') });
      this.activeLeases.set(key, lease);
      try { return await (integration ? this.integrate(ctx, taskId, abort.signal) : this.execute(ctx, taskId, abort.signal)); }
      finally {
        try { await this.processes.release(lease.id); this.activeLeases.delete(key); }
        catch (error) { releaseSlot = false; throw new Error(`An owned process has not stopped; its agent slot and shared resources remain reserved. ${String(error)}`); }
      }
    });
    const observed = promise.catch(async error => {
      if (this.closed) return;
      await this.mutate(ctx, async () => {
        const task = this.task(ctx, taskId);
        let applied = false;
        let message = error instanceof Error ? error.message : String(error);
        try { applied = await this.noteAppliedCandidate(ctx, task); }
        catch { message = `Publication could not be reconciled; retain the candidate and recover before changing its scope. ${message}`; }
        if (applied) {
          task.stage = 'applying';
          message = `The accepted change is already applied to primary at ${task.operation!.appliedCommit!.slice(0, 8)}. Its remaining completion or process recovery must be resolved. ${message}`;
        }
        if (task.stage === 'cancelled') {
          if (!releaseSlot) { this.block(task, message); await this.persist(ctx, 'Record unconfirmed cancellation shutdown'); }
          return;
        }
        this.block(task, message);
        if (task.operation) { task.operation.status = 'failed'; task.operation.error = String(error); task.integration = 'failed'; }
        for (const run of task.runs) if (run.status === 'running') { run.status = 'failed'; run.finishedAt = now(); }
        await this.persist(ctx, 'Record actionable run failure');
      });
    }).then(async () => {
      if (this.closed || !releaseSlot) return;
      await this.mutate(ctx, async () => {
        const task = this.task(ctx, taskId);
        if (task.stage !== 'cancelled') return;
        for (const run of task.runs) if (run.status === 'running') { run.status = 'interrupted'; run.finishedAt = now(); }
        task.execution = 'idle'; task.attention = 'none'; delete task.intervention; delete task.waitingReason;
        this.history(task, 'The cancelled worker and its owned processes have stopped.'); await this.persist(ctx, 'Finish cancellation');
      });
    }).finally(() => {
      if (this.jobs.get(key)?.abort === abort) this.jobs.delete(key);
      if (releaseSlot) this.scheduler.finish(key); this.emit(); if (!this.closed) this.kickPump();
    });
    this.jobs.set(key, { promise: observed, abort });
  }
  private block(task: Task, message: string): void { task.execution = 'blocked'; task.attention = 'recovery'; task.intervention = { id: id('question'), kind: 'recovery', prompt: message, choices: ['Retry'], createdAt: now() }; this.history(task, message); }
  private checkActive(task: Task, signal: AbortSignal): void { if (signal.aborted || this.closed || task.stage === 'cancelled') throw new Error('Run interrupted.'); }
  private lease(ctx: ProjectContext, taskId: string): ResourceLease {
    const lease = this.activeLeases.get(this.key(ctx.record.id, taskId));
    if (!lease) throw new Error('Execution requires an admitted resource lease.');
    return lease;
  }
  private async agent(ctx: ProjectContext, taskId: string, request: Omit<AgentRunRequest, 'id' | 'config'>): Promise<Awaited<ReturnType<AgentAdapter['run']>>> {
    const task = this.task(ctx, taskId); this.checkActive(task, request.signal!);
    const adapter = this.requireProvider(task.configuration, ctx.sample);
    const run: RunRecord = { id: id('run'), role: request.role, status: 'running', configuration: structuredClone(task.configuration), startedAt: now() };
    await this.mutate(ctx, async () => { task.runs.push(run); task.execution = 'running'; this.history(task, `${request.role === 'boss' ? 'Boss' : request.role} started.`); await this.persist(ctx, `Start ${request.role} run`); });
    const lease = this.lease(ctx, taskId);
    const response = await adapter.run({ ...request, id: run.id, config: run.configuration, env: lease.env, writableRoots: lease.writableRoots, context: { ...request.context, sampleProject: ctx.sample } });
    this.checkActive(task, request.signal!);
    await this.mutate(ctx, async () => { run.status = 'complete'; run.finishedAt = now(); run.usage = response.usage ?? { status: 'unavailable' }; run.sessionId = response.sessionId; run.summary = response.text.slice(0, 12000); await this.persist(ctx, `Finish ${request.role} run`); });
    return response;
  }
  private workspace(ctx: ProjectContext, taskId: string, suffix: string): string { return join(this.directory, 'projects', ctx.record.id, 'workspaces', taskId, suffix); }
  private async execute(ctx: ProjectContext, taskId: string, signal: AbortSignal): Promise<void> {
    const task = this.task(ctx, taskId); this.checkActive(task, signal);
    const lease = this.lease(ctx, taskId);
    const initial = await this.git.inspect(ctx.path); ctx.dirty = initial.dirty;
    if (initial.dirty && !task.answers.some(answer => answer.question.startsWith('Your checkout'))) {
      await this.mutate(ctx, async () => { task.execution = 'waiting'; task.attention = 'question'; task.intervention = { id: id('question'), kind: 'question', prompt: 'Your checkout has uncommitted changes. Start from the last committed revision, leaving those edits untouched? To include them, commit them first and then answer.', choices: ['Start from the last commit'], createdAt: now() }; this.history(task, task.intervention.prompt); await this.persist(ctx, 'Ask about uncommitted changes'); }); return;
    }
    const base = initial.head;
    const dependency = await this.dependencyBlocker(ctx, task, base);
    if (dependency) throw new Error(dependency.reason);
    const workspace = this.workspace(ctx, taskId, id('attempt'));
    await this.git.createWorkspace(ctx.path, workspace, base);
    if (task.feedback && task.result) await this.git.importCandidate(workspace, ctx.path, task.result.sourceCommit, `refs/bossbench/previous/${task.id}`);
    const planResponse = await this.agent(ctx, taskId, { role: 'boss', cwd: workspace, signal, outputSchema: PLAN_SCHEMA, context: { description: task.description, answers: task.answers, feedback: task.feedback }, prompt: `You are Boss, the coordinator for Bossbench. Plan one small ticket for the user's outcome. Inspect the repository read-only. Do not implement or commit. Ask a necessary product question if scope is unclear; otherwise question=null. Once clear, the harness will automatically delegate. Return the supplied JSON schema, with acceptance criteria and actionable steps.\nOutcome: ${task.description}\nAnswers: ${JSON.stringify(task.answers)}\nRequested revision: ${task.feedback ?? 'none'}` });
    const plan = parsePlan(structuredOutput(planResponse));
    await this.mutate(ctx, async () => { task.plan = plan; task.title = plan.title; this.history(task, `Boss: ${plan.summary}`);
      if (plan.question) { task.execution = 'waiting'; task.attention = 'question'; task.intervention = { id: id('question'), kind: 'question', ...plan.question, createdAt: now() }; this.history(task, plan.question.prompt); }
      else { task.stage = 'execution'; task.execution = 'queued'; task.attention = 'none'; delete task.intervention; }
      await this.persist(ctx, 'Record ticket plan'); });
    if (plan.question) return;
    for (const command of ctx.record.recipe.prepare ?? []) { const result = await this.runCommand(command, workspace, signal, lease); if (result.status !== 'passed') throw new Error(`Project preparation failed: ${result.output}`); }
    const result = await this.agent(ctx, taskId, { role: 'worker', cwd: workspace, signal, outputSchema: RESULT_SCHEMA, context: { description: task.description, answers: task.answers, plan, feedback: task.feedback }, prompt: `Implement this ticket in your assigned isolated repository. Keep changes within its scope; preserve unrelated files. Run relevant checks. Commit your changes yourself using git (use per-command user.name=Bossbench Worker and user.email=worker@bossbench.local if needed; do not change global settings). Do not access or update the original project. Return JSON summary and a useful writtenResult explaining behavior/checks/limitations. For a purely written task, return the written result without inventing code changes.\nOutcome: ${task.description}\nPlan: ${JSON.stringify(plan)}\nAnswers: ${JSON.stringify(task.answers)}\nFeedback: ${task.feedback ?? 'none'}\nProject checks: ${JSON.stringify(ctx.record.recipe.check)}` });
    const output = z.object({ summary: z.string().min(1), writtenResult: z.string().min(1) }).parse(structuredOutput(result));
    if (await this.git.changed(workspace)) throw new Error('The worker left uncommitted changes. Retry so a worker can prepare a stable committed result.');
    const source = await this.git.head(workspace);
    await this.git.importCandidate(ctx.path, workspace, source, `refs/bossbench/results/${task.id}/${source}`);
    await this.mutate(ctx, async () => { task.stage = 'validation'; task.evidence = 'preparing'; await this.persist(ctx, 'Prepare result checks'); });
    const checks: CheckResult[] = [];
    for (const command of ctx.record.recipe.check) checks.push(await this.runCommand(command, workspace, signal, lease));
    if (checks.some(check => check.status !== 'passed')) throw new Error(`Required checks failed. ${checks.filter(check => check.status !== 'passed').map(check => check.output).join('\n')}`);
    const review = await this.agent(ctx, taskId, { role: 'reviewer', cwd: workspace, signal, outputSchema: REVIEW_SCHEMA, context: { description: task.description, plan, sourceCommit: source, checks }, prompt: `Review this ticket's committed result against its acceptance criteria. Inspect read-only; do not change files or commit. Return {passed:boolean,summary:string}; fail for material gaps. This is an independent verification run, not user acceptance.\nPlan: ${JSON.stringify(plan)}\nResult: ${output.writtenResult}\nChecks: ${JSON.stringify(checks)}` });
    const reviewResult = z.object({ passed: z.boolean(), summary: z.string().min(1) }).parse(structuredOutput(review));
    checks.push({ command: 'Independent agent review', status: reviewResult.passed ? 'passed' : 'failed', output: reviewResult.summary });
    if (!reviewResult.passed) throw new Error(`Review needs changes: ${reviewResult.summary}`);
    if (await this.git.changed(workspace) || await this.git.head(workspace) !== source) throw new Error('Verification changed the prepared workspace. A worker must commit and verify a stable result before it is ready.');
    const manifest = { id: id('result'), taskId, ticketId: task.ticketId, runId: task.runs.findLast(run => run.role === 'worker')!.id, sourceCommit: source, baseCommit: base, summary: output.summary, writtenResult: output.writtenResult, checks, artifacts: [], createdAt: now() };
    await this.mutate(ctx, async () => { this.checkActive(task, signal); task.result = manifest; task.evidence = 'ready'; task.stage = 'results'; task.execution = 'idle'; task.attention = 'result-ready'; task.decision = 'none'; delete task.intervention; this.history(task, output.summary); await this.persist(ctx, 'Prepare immutable ticket result'); });
    if (ctx.record.recipe.preview && source !== manifest.baseCommit) {
      try { await this.startPreview(ctx, task, workspace, signal); } catch (error) { task.result!.preview = { status: 'failed', message: String(error) }; }
      await this.mutate(ctx, () => this.persist(ctx, 'Record preview availability'));
    }
  }
  private async integrate(ctx: ProjectContext, taskId: string, signal: AbortSignal): Promise<void> {
    const task = this.task(ctx, taskId); this.checkActive(task, signal);
    const lease = this.lease(ctx, taskId);
    const op = task.operation!; const result = task.result!;
    if (task.acceptedResultId !== result.id || op.resultId !== result.id) throw new Error('The accepted result was superseded. Accept the current result before integration.');
    if (result.sourceCommit === result.baseCommit) {
      await this.mutate(ctx, async () => { op.checks = result.checks; op.status = 'applied'; task.integration = 'applied'; task.stage = 'complete'; task.execution = 'idle'; task.attention = 'none'; delete task.intervention; this.history(task, 'Saved the accepted written result. No application-code commit was needed.'); await this.persist(ctx, 'Complete written result'); }); return;
    }
    if (op.candidateCommit && await this.git.isApplied(ctx.path, ctx.record.primaryBranch, op.candidateCommit)) {
      await this.mutate(ctx, async () => { op.appliedCommit = op.candidateCommit; op.status = 'applied'; task.integration = 'applied'; task.stage = 'complete'; task.execution = 'idle'; task.attention = 'none'; delete task.intervention; this.history(task, 'Recovered the integration already applied to the primary branch.'); await this.persist(ctx, 'Recover applied integration'); }); return;
    }
    const info = await this.git.inspect(ctx.path); ctx.dirty = info.dirty;
    const dependency = await this.dependencyBlocker(ctx, task, info.head);
    if (dependency) throw new Error(dependency.reason);
    if (info.dirty) throw new Error('Your checkout has uncommitted changes. Save or commit them yourself, then retry this completion. Bossbench has left them untouched.');
    await this.mutate(ctx, async () => { op.expectedBase = info.head; op.epoch++; op.status = 'preparing'; delete op.error; task.integration = 'preparing'; task.execution = 'running'; this.history(task, 'A worker is preparing the accepted change on the current primary branch.'); await this.persist(ctx, 'Begin integration attempt'); });
    const candidate = this.workspace(ctx, taskId, id('integration'));
    await this.git.createWorkspace(ctx.path, candidate, info.head);
    const sourceWorkspace = this.workspace(ctx, taskId, id('accepted'));
    await this.git.createWorkspace(ctx.path, sourceWorkspace, result.sourceCommit);
    await this.git.importCandidate(candidate, sourceWorkspace, result.sourceCommit, `refs/bossbench/sources/${task.id}`);
    await this.agent(ctx, taskId, { role: 'integrator', cwd: candidate, signal, outputSchema: INTEGRATION_SCHEMA, context: { sourceCommit: result.sourceCommit, baseCommit: result.baseCommit, expectedBase: info.head, operationId: op.id }, prompt: `You are the integration worker. Apply ONLY the accepted delta between ${result.baseCommit} and ${result.sourceCommit} to this isolated candidate (currently ${info.head}). Those objects are present. Use git diff --binary SOURCE_BASE SOURCE_COMMIT and git apply --index as appropriate, then create the final commit yourself with a Bossbench-Operation: ${op.id} trailer. Use per-command Git identity if needed. Do not alter the accepted behavior or include other changes. If conflict/ambiguity requires editing the accepted result, stop with a clear error; do not invent approval. Do not update another repository. Run required checks. Return JSON {summary,commit}.\nAccepted result: ${result.writtenResult}\nChecks: ${JSON.stringify(ctx.record.recipe.check)}` });
    if (await this.git.changed(candidate)) throw new Error('The integration worker left uncommitted changes; the primary branch was not updated.');
    const candidateCommit = await this.git.head(candidate);
    if (candidateCommit === info.head) throw new Error('The integration worker did not create an integration commit.');
    await this.git.verifyAcceptedCandidate(candidate, candidateCommit, info.head, result.baseCommit, result.sourceCommit);
    const checks: CheckResult[] = [];
    for (const command of ctx.record.recipe.check) checks.push(await this.runCommand(command, candidate, signal, lease));
    if (checks.some(check => check.status !== 'passed')) throw new Error(`Integration checks failed: ${checks.filter(check => check.status !== 'passed').map(check => check.output).join('\n')}`);
    if (await this.git.changed(candidate) || await this.git.head(candidate) !== candidateCommit) throw new Error('Integration checks modified the candidate. The primary branch was not updated.');
    if (info.head !== result.baseCommit) {
      const review = await this.agent(ctx, taskId, { role: 'reviewer', cwd: candidate, signal, outputSchema: REVIEW_SCHEMA, context: { description: task.description, plan: task.plan, sourceCommit: candidateCommit, checks }, prompt: `Review the accepted result after clean integration onto a newer primary revision. Inspect read-only. Verify the task's acceptance criteria and interactions with existing changes; do not change scope or infer a new user approval. Return {passed:boolean,summary:string}.\nPlan: ${JSON.stringify(task.plan)}\nAccepted result: ${result.writtenResult}\nChecks: ${JSON.stringify(checks)}` });
      const reviewed = z.object({ passed: z.boolean(), summary: z.string().min(1) }).parse(structuredOutput(review));
      checks.push({ command: 'Independent integrated-result review', status: reviewed.passed ? 'passed' : 'failed', output: reviewed.summary });
      if (!reviewed.passed) throw new Error(`Integrated result needs changes: ${reviewed.summary}`);
    }
    if (await this.git.changed(candidate) || await this.git.head(candidate) !== candidateCommit) throw new Error('Verification changed the integration candidate. Prepare new evidence before publication.');
    await this.git.verifyAcceptedCandidate(candidate, candidateCommit, info.head, result.baseCommit, result.sourceCommit);
    await this.git.importCandidate(ctx.path, candidate, candidateCommit, `refs/bossbench/integrations/${op.id}/${op.epoch}`);
    await this.mutate(ctx, async () => { this.checkActive(task, signal); op.candidateCommit = candidateCommit; op.workerRunId = task.runs.findLast(run => run.role === 'integrator')!.id; op.checks = checks; op.status = 'applying'; task.integration = 'applying'; await this.persist(ctx, 'Persist verified integration candidate before publication'); });
    this.checkActive(task, signal);
    await this.git.publish(ctx.path, ctx.record.primaryBranch, info.head, candidateCommit);
    await this.options.afterPublish?.();
    if (!await this.git.isApplied(ctx.path, ctx.record.primaryBranch, candidateCommit)) throw new Error('The expected commit was not found on the primary branch.');
    await this.mutate(ctx, async () => { op.appliedCommit = candidateCommit; op.status = 'applied'; task.integration = 'applied'; task.stage = 'complete'; task.execution = 'idle'; task.attention = 'none'; delete task.intervention; this.history(task, `Applied and verified commit ${candidateCommit.slice(0, 8)} on ${ctx.record.primaryBranch}.`); await this.persist(ctx, 'Record verified completion receipt'); });
  }
  private async runCommand(command: { command: string; args: string[] }, cwd: string, signal: AbortSignal, lease: ResourceLease): Promise<CheckResult> {
    try { const output = await this.processes.run({ command, cwd, signal, lease }); return { command: [command.command, ...command.args].join(' '), status: 'passed', output, exitCode: 0 }; }
    catch (error) { return { command: [command.command, ...command.args].join(' '), status: 'failed', output: String(error) }; }
  }
  private async startPreview(ctx: ProjectContext, task: Task, workspace: string, signal?: AbortSignal): Promise<string> {
    const key = this.key(ctx.record.id, task.id);
    const current = this.previews.get(key);
    if (current) { await this.processes.stopPreview(key); await this.processes.release(current.leaseId); this.previews.delete(key); }
    const recipe = ctx.record.recipe.preview;
    if (!recipe) throw new Error('This project has no preview command. Its written result is available.');
    const lease = await this.processes.allocate({ projectId: ctx.record.id, taskId: task.id, attemptId: id('preview') });
    const resultId = task.result?.id;
    try {
      const preview = await this.processes.startPreview({ key, command: recipe, cwd: workspace, lease, signal, onExit: (reason, status) => {
        if (this.previews.get(key)?.leaseId !== lease.id) return;
        this.previews.delete(key);
        if (task.result?.id === resultId && task.result?.preview) task.result.preview = { status: status === 'unknown' ? 'failed' : 'stopped', message: reason };
        this.emit();
        void this.processes.release(lease.id).catch(error => console.error(`Preview cleanup requires recovery: ${String(error)}`));
      } });
      this.previews.set(key, { ...preview, taskId: task.id, projectId: ctx.record.id });
      if (task.result && task.result.id === resultId) task.result.preview = { status: 'ready', url: preview.url };
      this.emit(); return preview.url;
    } catch (error) { await this.processes.release(lease.id); throw error; }
  }
  async getPreviewUrl(projectId: string, taskId: string): Promise<string> {
    const key = this.key(projectId, taskId); const existing = this.previews.get(key); if (existing) return existing.url;
    const ctx = this.context(projectId); const task = this.task(ctx, taskId); if (!task.result) throw new Error('A result is not ready yet.');
    const workspace = this.workspace(ctx, taskId, id('preview'));
    await this.git.createWorkspace(ctx.path, workspace, task.result.sourceCommit);
    return this.startPreview(ctx, task, workspace);
  }
  async waitForIdle(): Promise<void> {
    for (;;) {
      await this.pump();
      const active = [...this.jobs.values()].map(job => job.promise);
      if (!active.length) { await Promise.all([...this.projects.values()].map(ctx => ctx.queue)); await this.pump(); if (!this.jobs.size) return; }
      else await Promise.all(active);
    }
  }
  async shutdown(): Promise<void> {
    if (this.closed) return; this.closed = true;
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.all([...this.previews.keys()].map(key => this.processes.stopPreview(key)));
    this.previews.clear(); await this.waitForIdle();
    await this.processes.shutdown();
    for (const ctx of this.projects.values()) await ctx.queue;
    this.db?.close();
  }
}
