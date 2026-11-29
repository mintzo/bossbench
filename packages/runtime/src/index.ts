import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AgentAdapter, AgentConfig, AgentEvent, AgentRunRequest, AgentSession, AppCommand, BossChatAction, BossChatResponse, BossChatTurn, BossConversation, BossExecutionEvent, BossPlan, CheckResult, ProjectRecord, ProjectRecipe, ProviderStatus, ProviderAllowance, ResultManifest, ReviewRevision, RunRecord, Snapshot, Task } from '../../contracts/src/index.js';
import { PLAN_SCHEMA, QUESTION_SCHEMA, BOSS_CHAT_SCHEMA, MAX_COMMAND_TIMEOUT_MS, MAX_PROJECT_NAME_LENGTH, RECOVERY_ACTIONS } from '../../contracts/src/index.js';
import { agentConfigurationSchema as configSchema, projectAgentOverridesSchema } from '../../contracts/src/agent-schema.js';
import { nextTaskAgentRole, projectAgentConfiguration, taskAgentConfiguration } from '../../contracts/src/agents.js';
import { assertTask, canMoveToBacklog, parsePlan, structuredOutput, taskQuestionSchema } from '../../domain/src/index.js';
import { reviewReferenceSchema } from '../../contracts/src/presentation.js';
import { buildBossContext, openBossThread, bossDecisionThreadId } from '../../domain/src/boss-context.js';
import { readBossFiles } from '../../records/src/boss-files.js';
import { makeBossEvents, requiresBossApproval, checkBossPreview } from './boss-execution.js';
import { BOSS_CHAT_PROMPT, parseBossChatResponse } from '../../domain/src/chat.js';
import { RepositoryError, RepositoryService, git as repositoryCommand } from '../../git/src/index.js';
import { RecordsStore } from '../../records/src/index.js';
import { createAdapters } from '../../providers/src/index.js';
import { createSampleRepository } from './sample.js';
import { FairScheduler, validateDependencyChange, type ScheduledJob, type SchedulerLimits } from './scheduler.js';
import { CommandTimeoutError, PreviewStartupError, ProcessResources, type ResourceLease, type ManagedPreview } from '../../processes/src/index.js';
import { TaskWorkspaces, fingerprint, legacyUnavailable, legacyWorkspaceFailure, readJson, writeJson, type ManagedWorkspace } from './workspaces.js';
import { npmLockfileMismatch, PreparationFailure, WorkspacePreparation } from './preparation.js';
import { AUTOMATIC_REPAIR_LIMIT, REASSESSED_REPAIR_LIMIT, CheckFailure, EvidenceFailure, ReviewFailure, SetupRepairDecision, PROJECT_COMMAND_TIMEOUT_MS, failureDetails, isEvidenceFailure, recoveryFor, repairPrompt, SUGGESTED_ANSWERS_SCHEMA, SUGGESTED_ANSWERS_PROMPT, suggestedAnswers } from './recovery.js';
import { recordTiming } from './timing.js';
import { PLANNING_POLICY, QUESTION_POLICY, verificationPolicy, streamlinePlan } from './planning.js';
import { PRESENTATION_POLICY, RESULT_SCHEMA, resultOutput, type ResultOutput } from './presentation.js';
import { assertApplicationBoundary, resultCommits } from './result-isolation.js';
import { ActivityLog } from './activity.js';
import { REVIEW_SCHEMA, REVIEW_GUIDANCE_PROMPT, parseReview, reviewScope, reviewStalled, reviewCheckpoint, reviewRepairInstructions } from './review.js';
import { activeReassessment } from '../../contracts/src/review.js';
import { USER_GUIDANCE_PROMPT, userGuidance } from './guidance.js';
import { REASSESSMENT_SCHEMA, REVIEW_REASSESSMENT_SCHEMA, REASSESSMENT_PROMPT, parseReassessment, reviewCompletionTest, reassessmentDecision } from './reassessment.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}-${randomUUID()}`;
const commandSpec = z.object({ command: z.string().min(1), args: z.array(z.string()) }).strict();
const recipeSchema = z.object({ commandTimeoutMs: z.number().int().min(60_000).max(MAX_COMMAND_TIMEOUT_MS).optional(), dependencySetup: z.enum(['auto', 'manual']).optional(), prepare: z.array(commandSpec).optional(), check: z.array(commandSpec), browserCheck: z.array(commandSpec).optional(), preview: commandSpec.optional(), capture: z.array(commandSpec).optional(), artifacts: z.array(z.string().min(1)).optional(), inspection: z.string().optional() }).strict().refine(recipe => !recipe.browserCheck?.length || !!recipe.preview, 'Browser checks require a web preview command.');
const bossId = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/);
const common = { commandId: z.string().min(1).max(200) };
const taskCommand = { ...common, projectId: z.string(), taskId: z.string() };
const schedulingList = z.array(z.string().trim().min(1).max(200)).max(100).refine(items => new Set(items).size === items.length, 'Entries must be unique.');
const concurrency = z.number().int().min(1).max(32);
const providerLimitsSchema = z.object({ fake: concurrency.optional(), codex: concurrency.optional(), claude: concurrency.optional() }).strict();
const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connectProject'), ...common, path: z.string().min(1), provider: configSchema.shape.provider, name: z.string().optional(), recipe: recipeSchema.optional() }).strict(),
  z.object({ type: z.literal('refreshProviders'), ...common }).strict(),
  z.object({ type: z.literal('reorderProject'), ...common, projectId: z.string().min(1).max(200), beforeProjectId: z.string().min(1).max(200).nullable() }).strict(),
  z.object({ type: z.literal('renameProject'), ...common, projectId: z.string().min(1).max(200), name: z.string().trim().min(1).max(MAX_PROJECT_NAME_LENGTH).regex(/^[^\r\n\0]+$/) }).strict(),
  z.object({ type: z.literal('createSample'), ...common, provider: configSchema.shape.provider }).strict(),
  z.object({ type: z.literal('sendBossMessage'), ...common, projectId:z.string(), conversationId:bossId.optional(), review:reviewReferenceSchema.optional(), message:z.string().trim().min(1).max(20000) }).strict(),
  z.object({ type: z.literal('openBossConversation'), ...common, projectId: z.string(), conversationId: bossId, kind:z.enum(['project','task','decision']), taskId:bossId.optional(), interventionId:bossId.optional() }).strict(),
  z.object({ type: z.literal('reviewBossActions'), ...common, projectId:z.string(), turnId:bossId, approve:z.boolean() }).strict(),
  z.object({ type: z.literal('undoBossAction'), ...common, projectId:z.string(), eventId:bossId }).strict(),
  ...(['retryBossMessage','cancelBossMessage'] as const).map(type=>z.object({type:z.literal(type),...common,projectId:z.string(),turnId:z.string()}).strict()),
  z.object({ type: z.literal('createTask'), ...common, projectId: z.string(), description: z.string().min(1).max(20000), start: z.boolean(), configuration: configSchema.optional(), dependsOn: schedulingList.optional(), resources: schedulingList.optional() }).strict(),
  ...(['startTask', 'retryTask', 'cancelTask', 'moveToBacklog', 'prepareCombinedResult', 'archiveTask', 'restoreTask'] as const).map(type => z.object({ type: z.literal(type), ...taskCommand }).strict()),
  z.object({type:z.literal('resolveRecovery'),...taskCommand,interventionId:z.string(),action:z.enum(RECOVERY_ACTIONS),instructions:z.string().trim().max(20000).optional()}).strict(),
  z.object({ type: z.literal('answer'), ...taskCommand, interventionId: z.string(), answer: z.string().min(1).max(20000) }).strict(),
  ...(['complete', 'approve'] as const).map(type => z.object({ type: z.literal(type), ...taskCommand, resultId: z.string() }).strict()),
  z.object({ type: z.literal('requestChanges'), ...taskCommand, feedback: z.string().min(1).max(20000), resultId: z.string().optional() }).strict(),
  z.object({ type: z.literal('updateTaskConfiguration'), ...taskCommand, configuration: configSchema.optional() }).strict(),
  z.object({ type: z.literal('updateRecipe'), ...common, projectId: z.string(), recipe: recipeSchema }).strict(),
  z.object({ type: z.literal('updateDefaults'), ...common, projectId: z.string(), configuration: configSchema, agentOverrides: projectAgentOverridesSchema.optional() }).strict(),
  z.object({ type: z.literal('updateTaskScheduling'), ...taskCommand, dependsOn: schedulingList, resources: schedulingList }).strict(),
  z.object({ type: z.literal('updateScheduling'), ...common, projectId: z.string(), projectLimit: concurrency, globalLimit: concurrency, providerLimits: providerLimitsSchema }).strict(),
]);
const SETUP_REPAIR_SCHEMA = {type:'object',additionalProperties:false,required:['status','summary','question','suggestedAnswers'],properties:{suggestedAnswers:SUGGESTED_ANSWERS_SCHEMA,status:{type:'string',enum:['repaired','needs-input']},summary:{type:'string'},question:{type:['string','null']}}};
const INTEGRATION_SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'commit', 'status', 'writtenResult', 'question', 'presentation', 'applicationCommit'], properties: { applicationCommit: RESULT_SCHEMA.properties.applicationCommit, presentation: {anyOf:[{type:'null'}, RESULT_SCHEMA.properties.presentation]}, summary: { type: 'string' }, commit: { type: ['string', 'null'] }, status: { type: 'string', enum: ['integrated', 'revised', 'needs-decision'] }, writtenResult: { type: ['string', 'null'] }, question: { anyOf: [{type:'null'}, QUESTION_SCHEMA] } } };
const integrationOutput = z.object({ applicationCommit: resultOutput.shape.applicationCommit, presentation: resultOutput.shape.presentation.unwrap().nullable().optional(), summary: z.string().min(1), commit: z.string().nullable().optional(), status: z.enum(['integrated', 'revised', 'needs-decision']).optional(), writtenResult: z.string().nullable().optional(), question: taskQuestionSchema.nullable().optional() });
interface ProjectContext { path: string; repositoryKey: string; sample: boolean; dirty: boolean; record: ProjectRecord; store: RecordsStore; queue: Promise<void>; cleanup?: Promise<void> }
type BossObservation = { tasks: Map<string, number>; requirements: string | undefined };
type TaskDispatch = { taskId: string; integration: boolean };
const editInPlace = (task: Task) => task;
const canStartFromChat = (task: Task) => task.stage === 'backlog' && task.execution === 'idle' &&
  task.archiveState !== 'archiving' && !task.operation && task.integration === 'none';
const canEditTaskBrief = (task: Task) => canStartFromChat(task) &&
  !task.parentTaskId && !task.childTaskIds?.length && !task.plan && !task.runs.length && !task.answers.length;
interface Preview extends ManagedPreview { taskId: string; projectId: string }
export interface RuntimeOptions {
  dataDirectory: string;
  adapters?: AgentAdapter[];
  afterPublish?: () => Promise<void>;
  providerTimeoutMs?: number;
  onJobsActiveChange?: (active: boolean) => void;
}

/** The sole task-state writer. Agents receive detached Git worktrees and return proposals/results. */
export class BossbenchRuntime {
  private readonly directory: string;
  private readonly git = new RepositoryService();
  private readonly worktrees = new TaskWorkspaces(this.git);
  private readonly preparation: WorkspacePreparation;
  private readonly adapters: Map<string, AgentAdapter>;
  private readonly projects = new Map<string, ProjectContext>();
  private projectOrder: string[] = [];
  private readonly listeners = new Set<(snapshot: Snapshot) => void>();
  private pendingSnapshot?: Promise<Snapshot>;
  private pendingBroadcast?: Promise<Snapshot>;
  private readonly jobs = new Map<string, { promise: Promise<void>; abort: AbortController }>();
  private readonly previews = new Map<string, Preview>();
  private readonly startingPreviews = new Map<string, Map<AbortController, Promise<string>>>();
  private readonly processes: ProcessResources;
  private readonly activeLeases = new Map<string, ResourceLease>();
  private readonly activity = new Map<string, ActivityLog>();
  private activityTimer?: ReturnType<typeof setTimeout>;
  private readonly recoveryHolds = new Set<string>();
  private unscopedRecovery?: string;
  private readonly scheduler = new FairScheduler(() => this.kickPump());
  private pumpPromise?: Promise<void>;
  private pumpAgain = false;
  private statuses: ProviderStatus[] = [];
  private allowances: ProviderAllowance[] = [];
  private gitReadiness: {ready:boolean;version?:string;message?:string} = {ready:false};
  private db!: DatabaseSync;
  private initialized = false;
  private closed = false;
  private globalQueue: Promise<unknown> = Promise.resolve();
  constructor(private readonly options: RuntimeOptions) {
    this.directory = resolve(options.dataDirectory);
    this.processes = new ProcessResources({ directory: join(this.directory, 'processes') });
    this.preparation = new WorkspacePreparation(join(this.directory, 'environments'), this.processes, (lease, command) => this.observeCommand(lease, 'Preparing workspace', command));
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
    const projectOrder = this.db.prepare('SELECT value FROM settings WHERE key=?').get('projectOrder') as { value: string } | undefined;
    if (projectOrder) this.projectOrder = z.array(z.string()).parse(JSON.parse(projectOrder.value));
    await this.refreshProviders();
    const rows = this.db.prepare('SELECT id,path,sample FROM projects ORDER BY rowid').all() as { id: string; path: string; sample: number }[];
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
        let changed = this.reconcileConversation(ctx);
        for (const task of record.tasks) changed = await this.reconcileTask(ctx,task,true) || changed;
        if (changed) await this.persist(ctx, 'Reconcile runtime after restart');
        this.scheduleArchiveCleanup(ctx, record.archives ?? []);
      } catch (error) {
        // Keep a broken connection visible rather than silently losing its existence.
        console.error(`Could not recover project ${row.path}: ${String(error)}`);
      }
    }
    await this.pump();
    this.initialized = true;
    this.emit();
  }
  private async reconcileTask(ctx:ProjectContext,task:Task,resumeQueued:boolean):Promise<boolean> {
    let changed=false;
    for (const command of task.timing?.commands ?? []) if(command.status==='running'){command.status='interrupted';command.finishedAt=now();task.timing!.partial=true;changed=true;}
    if(task.result && !task.resultHistory?.some(result=>result.id===task.result!.id)){this.rememberResult(task,task.result);changed=true;}
    if(task.result?.preview){task.result.preview={status:'stopped',message:'Open result to restart the preview at its recorded revision.'};changed=true;}
    if(task.archiveState==='archiving'){task.archiveState='failed';this.history(task,'Archival was interrupted. Retained records remain available; retry archive explicitly.');changed=true;}
    if(task.operation && task.operation.status!=='applied' && task.operation.candidateCommit && await this.git.isApplied(ctx.path,ctx.record.primaryBranch,task.operation.candidateCommit)) {
      task.operation.appliedCommit=task.operation.candidateCommit;
      if(task.operation.checks.every(check=>check.status==='passed')) {await this.completeReceipt(ctx,task,task.operation.candidateCommit);this.history(task,'Recovered the verified integration commit already present on the primary branch.');}
      else this.block(task,'Changes reached the primary branch, but verification needs recovery.');
      return true;
    }
    const running=task.runs.some(run=>run.status==='running');
    const intervention = task.intervention;
    if (!running && !task.operation && task.execution === 'blocked' &&
        ['planning','ready','execution','validation'].includes(task.stage) && intervention?.kind === 'recovery' &&
        intervention.recovery?.kind !== 'workspace' && legacyWorkspaceFailure(intervention.prompt)) {
      // The old "Fix and rerun" could replace the code repair with the Git error.
      // Recover the outstanding review instructions before the worker resumes.
      const repair = task.repair;
      const finding = task.automaticRepair?.review?.findings.at(-1);
      if (repair?.phase === 'execution' && legacyWorkspaceFailure(repair.failure) && finding && task.automaticRepair?.kind === 'review') {
        repair.failure = `Review needs changes: ${finding.issue}`;
        repair.reviewIssue = finding.issue;
        repair.instructions = [reviewRepairInstructions(this.previousFindings(task, finding), finding), repair.instructions].filter(Boolean).join('\n\n');
      }
      if (resumeQueued && task.archiveState !== 'failed' && repair?.phase === 'execution' && intervention.prompt === legacyUnavailable) {
        task.stage = 'planning';
        task.execution = 'queued';
        task.attention = 'none';
        delete task.intervention;
        this.history(task, 'Checking the saved worker workspace after the recovery update.');
      } else intervention.recovery = recoveryFor(task, intervention.prompt);
      changed = true;
    }
    if(task.intervention?.kind==='recovery' && !task.intervention.recovery) {task.intervention.recovery=recoveryFor(task,task.intervention.prompt);changed=true;}
    // Make the same decision available to reviews already paused before this action existed.
    const savedRecovery = task.intervention?.recovery;
    if (savedRecovery?.kind === 'review' && savedRecovery.actions.includes('repair') && !savedRecovery.actions.includes('defer-review') &&
        recoveryFor(task, task.intervention!.prompt).actions.includes('defer-review')) {
      savedRecovery.actions.unshift('defer-review');
      changed = true;
    }
    // Older versions paused fresh work before creating its worktree.
    if (task.execution === 'waiting' && !running && task.intervention?.kind === 'question' &&
        task.intervention.prompt === 'Your checkout has uncommitted changes. Start from the last committed revision, leaving those edits untouched? To include them, commit them first and then answer.' &&
        task.intervention.choices.length === 1 && task.intervention.choices[0] === 'Start from the last commit') {
      delete task.intervention;
      task.stage = 'planning';
      task.execution = 'queued';
      task.attention = 'none';
      changed = true;
    }
    if(task.execution==='waiting' && task.intervention?.kind==='question' && !running) return changed;
    if(resumeQueued && (task.execution==='queued' || task.execution==='waiting') && !task.intervention && (task.stage==='planning' || task.stage==='ready' || (task.stage==='applying' && task.operation?.status==='queued')) && !running) {this.enqueue(ctx,task.id,task.stage==='applying');return changed;}
    if(running || task.execution==='running' || task.execution==='queued' || (!resumeQueued && task.execution==='waiting') || (task.stage==='applying' && !['blocked','failed'].includes(task.execution))) {
      if(task.timing)task.timing.partial=true;
      task.execution='interrupted';task.attention='recovery';
      task.intervention={id:id('question'),kind:'recovery',prompt:resumeQueued?'The previous run was interrupted. Retry to continue from its last saved checkpoint.':'This project was reconstructed from retained records. Retry explicitly to resume its saved work; no replacement agent was started.',choices:['Retry'],createdAt:now()};
      task.intervention.recovery=recoveryFor(task,task.intervention.prompt);
      for(const run of task.runs) if(run.status==='running'){if(run.usage && run.usage.status!=='unavailable')run.usage.status='partial';run.status='interrupted';run.finishedAt=now();}
      this.history(task,resumeQueued?'Run interrupted by shutdown; no replacement was started automatically.':'Reconstructed interrupted work without launching a duplicate run.');changed=true;
    }
    return changed;
  }
  snapshot(): Promise<Snapshot> {
    return this.pendingSnapshot ??= this.buildSnapshot();
  }
  private async buildSnapshot(): Promise<Snapshot> {
    try {
      for (;;) {
        // Assemble the live view after archive I/O. A restore or project connection
        // during a cold read must also be reflected in this shared reply.
        const contexts = [...this.projects.values()];
        const archives = contexts.map(ctx => ctx.record.archives);
        const usage = await Promise.all(contexts.map((ctx, index) => ctx.store.archivedUsage(archives[index])));
        if (contexts.length !== this.projects.size || contexts.some((ctx, i) => ctx.record.archives !== archives[i])) {
          continue;
        }
        const projects = contexts.map((ctx, i) => {
          const taskActivity = Object.fromEntries(ctx.record.tasks.flatMap(task => {
            const activity = this.activity.get(this.key(ctx.record.id, task.id));
            return activity ? [[task.id, activity.snapshot()]] : [];
          }));
          return {...structuredClone(ctx.record),repositoryPath:ctx.path,dirty:ctx.dirty,...structuredClone(usage[i]),taskActivity};
        });
        // Apply the latest order after asynchronous archive reads, including for in-flight snapshots.
        const positions = new Map(this.projectOrder.map((projectId, index) => [projectId, index]));
        projects.sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
        return {projects,providers:structuredClone(this.statuses),updatedAt:now(),scheduling:this.scheduler.status(),allowances:structuredClone(this.allowances),readiness:{git:{...this.gitReadiness}}};
      }
    } finally { this.pendingSnapshot = undefined; }
  }
  private async providerDeadline<T>(provider:string,operation:string,pending:Promise<T>):Promise<T> {
    const timeout=this.options.providerTimeoutMs ?? 10000;
    let timer:ReturnType<typeof setTimeout>;
    try { return await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(`${provider} ${operation} did not respond in time. Other providers remain available; refresh after its connection recovers.`)),timeout);})]); }
    finally { clearTimeout(timer!); }
  }
  private async refreshProviders(): Promise<void> {
    const [statuses,allowances]=await Promise.all([
      Promise.all([...this.adapters.values()].map(async adapter => { try { return await this.providerDeadline(adapter.id,'discovery',Promise.resolve().then(()=>adapter.detect())); } catch (error) { return {id:adapter.id,installed:false,ready:false,message:String(error)}; } })),
      Promise.all([...this.adapters.values()].map(async adapter => { try { return adapter.accountAllowance ? await this.providerDeadline(adapter.id,'allowance refresh',Promise.resolve().then(()=>adapter.accountAllowance!())) : {provider:adapter.id,status:'unavailable' as const,scope:'account' as const,windows:[],refreshedAt:now(),message:'This provider does not expose account allowance.'}; } catch (error) { return {provider:adapter.id,status:'unavailable' as const,scope:'account' as const,windows:[],refreshedAt:now(),message:String(error)}; } }))
    ]);
    this.statuses=statuses;this.allowances=allowances;
    try { this.gitReadiness = {ready:true,version:await repositoryCommand(this.directory,['--version'])}; } catch (error) { this.gitReadiness = {ready:false,message:String(error)}; }
    this.emit();
  }
  subscribe(listener: (snapshot: Snapshot) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private emit(): void {
    // Provider discovery and project reconciliation can emit while the project list is still incomplete.
    if (!this.initialized || !this.listeners.size) return;
    const pending = this.snapshot();
    if (this.pendingBroadcast === pending) return;
    this.pendingBroadcast = pending;
    void pending.then(snapshot => { for (const listener of this.listeners) listener(snapshot); })
      .finally(() => { if (this.pendingBroadcast === pending) this.pendingBroadcast = undefined; });
  }
  private activityChanged = (): void => {
    // Text/token bursts must not cause a snapshot (and archive reads) for every delta.
    if (this.closed || this.activityTimer) return;
    this.activityTimer = setTimeout(() => { this.activityTimer = undefined; if (!this.closed) this.emit(); }, 500);
  };
  private async observeCommand(lease: ResourceLease, label: string, command: { command: string; args: string[] }, kind?: 'check' | 'capture', commandId = id('command')) {
    const key = [...this.activeLeases].find(([, active]) => active.id === lease.id)?.[0];
    if (!key) return;
    const [projectId,taskId] = key.split('/');
    const ctx = this.context(projectId!), task = this.task(ctx,taskId!);
    const activity = this.activity.get(key);
    const text = [command.command, ...command.args].map(arg => /^[\w@%+=:,./-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(' ');
    const entry = activity?.start(label, text, undefined, kind ?? 'tool', commandId);
    const timing: NonNullable<Task['timing']>['commands'][number] = {
      id: commandId, command: text, category: label === 'Preparing workspace' ? 'setup' : label === 'Starting browser-check preview' ? 'preview' : 'check',
      startedAt: now(), status: 'running', environment: { platform: process.platform, arch: process.arch },
    };
    // Save with the next existing workflow checkpoint. Telemetry must not add
    // two whole-project Git writes to every npm probe, setup or test command.
    await this.mutate(ctx,async()=>{recordTiming(task,now());task.timing!.commands.push(timing);this.emit();});
    return async (status: 'complete' | 'failed' | 'interrupted', output?: string) => {
      if (entry) activity?.finish(entry,status,output);
      await this.mutate(ctx,async()=>{timing.status=status;timing.finishedAt=now();this.emit();});
    };
  }
  private history(task: Task, message: string): void { if (!task.history.length && !task.runs.length) recordTiming(task,task.createdAt,true); task.history.push({ id: id('event'), at: now(), message }); task.updatedAt = now(); task.revision++; }
  private async persist(ctx: ProjectContext, message: string): Promise<void> {
    let decisionIds: Set<string> | undefined;
    for (const task of ctx.record.tasks) {
      recordTiming(task, now());
      assertTask(task);
      if (!task.intervention) continue;
      decisionIds ??= new Set(ctx.record.conversation?.threads?.map(thread => thread.id));
      const conversationId = bossDecisionThreadId(task.intervention.id);
      if (decisionIds.has(conversationId)) continue;
      openBossThread(ctx.record, { type:'openBossConversation', kind:'decision', projectId:ctx.record.id, taskId:task.id,
        interventionId:task.intervention.id, conversationId, commandId:task.intervention.id });
      decisionIds.add(conversationId);
    }
    ctx.record.revision++;
    await ctx.store.save(ctx.record, message); this.emit();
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
    if (command.type === 'refreshProviders') { await this.refreshProviders(); return this.snapshot(); }
    if (command.type === 'reorderProject') {
      const reorder = this.globalQueue.then(() => {
        this.context(command.projectId);
        if (command.beforeProjectId !== null) this.context(command.beforeProjectId);
        if (command.projectId === command.beforeProjectId) throw new Error('Choose another project or the end of the list.');
        // Keep unavailable saved connections in the preference so they recover their place.
        const order = [...new Set([...this.projectOrder, ...this.projects.keys()])].filter(projectId => projectId !== command.projectId);
        const position = command.beforeProjectId === null ? order.length : order.indexOf(command.beforeProjectId);
        order.splice(position, 0, command.projectId);
        this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('projectOrder', JSON.stringify(order));
        this.projectOrder = order;
        this.emit();
      });
      this.globalQueue = reorder.catch(() => undefined);
      await reorder;
      return this.snapshot();
    }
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
          record = { schemaVersion: 2, id: projectId, name: command.type === 'connectProject' ? command.name ?? info.root.split('/').at(-1)! : 'Fieldnotes sample', primaryBranch: info.primaryBranch, defaults: { provider: command.provider }, recipe, tasks: [], revision: 0, commandIds: [], createdAt: now(), scheduling: { concurrency: 2 } };
        }
        if(this.projects.has(record.id)) throw new Error('This project is already connected from another repository path. Its existing connection was preserved.');
        const registered=this.db.prepare('SELECT path,sample FROM projects WHERE id=?').get(record.id) as {path:string;sample:number}|undefined;
        if(registered && registered.path!==info.root) {
          let missing=false;try {await stat(registered.path);}catch(error){if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))missing=true;else throw error;}
          if(!missing) throw new Error('This project is registered at an existing repository path. Recover that connection before importing another copy.');
        }
        sample ||= registered?.sample===1;
        const ctx = { path: info.root, repositoryKey, record, sample, store, dirty: info.dirty, queue: Promise.resolve() };
        this.reconcileConversation(ctx);
        for(const task of record.tasks) await this.reconcileTask(ctx,task,false);
        await this.persist(ctx, 'Connect project to Bossbench');
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.prepare('INSERT INTO projects VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,sample=excluded.sample').run(record.id, info.root, sample ? 1 : 0);
          this.db.prepare('INSERT INTO connections VALUES(?,?)').run(command.commandId, record.id);
          this.db.exec('COMMIT');
        } catch(error) {this.db.exec('ROLLBACK');throw error;}
        this.projects.set(record.id, ctx);
        this.scheduleArchiveCleanup(ctx, record.archives ?? []);
        this.scheduler.setProjectLimit(record.id, record.scheduling?.concurrency ?? 2);this.emit();
      });
      this.globalQueue = connection.catch(() => undefined); await connection; return this.snapshot();
    }
    const ctx = this.context(command.projectId);
    if(ctx.record.commandIds.includes(command.commandId)) return this.snapshot();
    if (command.type === 'renameProject') {
      await this.mutate(ctx, async () => {
        if (ctx.record.commandIds.includes(command.commandId)) return;
        const renamed = {
          ...ctx.record,
          name: command.name,
          revision: ctx.record.revision + 1,
          commandIds: [...ctx.record.commandIds, command.commandId],
        };
        await ctx.store.save(renamed, 'Rename project');
        ctx.record = renamed;
        this.emit();
      });
      return this.snapshot();
    }
    if (command.type === 'updateDefaults') {
      await this.mutate(ctx, async () => {
        if (ctx.record.commandIds.includes(command.commandId)) return;
        const defaults = structuredClone(command.configuration);
        const agentOverrides = command.agentOverrides ?? ctx.record.agentOverrides;
        if (!ctx.sample && [defaults, ...Object.values(agentOverrides ?? {})].some(config => config?.provider === 'fake')) {
          throw new Error('Demo mode is only available for sample repositories.');
        }
        const tasks = ctx.record.tasks;
        const updated: ProjectRecord = {
          ...ctx.record, defaults, agentOverrides: structuredClone(agentOverrides),
          tasks: tasks.map(task => task.configurationMode === 'inherit' ? { ...task, configuration: defaults } : task),
          revision: ctx.record.revision + 1,
          commandIds: [...ctx.record.commandIds, command.commandId],
        };
        await ctx.store.save(updated, 'Update project agent settings');
        // Active jobs retain references to their task objects.
        for (const task of tasks) if (task.configurationMode === 'inherit') task.configuration = structuredClone(defaults);
        ctx.record = { ...updated, tasks };
        for (const job of this.scheduler.queued()) {
          if (job.projectId === ctx.record.id && job.kind !== 'chat' && this.task(ctx, job.taskId).configurationMode === 'inherit') {
            this.enqueue(ctx, job.taskId, job.integration);
          }
        }
      });
      await this.pump();
      return this.snapshot();
    }
    if (command.type === 'openBossConversation') {
      await this.mutate(ctx, async () => {
        if (ctx.record.commandIds.includes(command.commandId)) return;
        const chat = this.conversation(ctx);
        const next = { ...ctx.record, conversation: { ...chat, threads: [...(chat.threads ?? [])] }, revision: ctx.record.revision + 1, commandIds: [...ctx.record.commandIds, command.commandId] };
        openBossThread(next, command);
        await this.saveBossRecord(ctx, next, 'Open contextual Boss conversation', saved => saved.commandIds.includes(command.commandId));
      });
      return this.snapshot();
    }
    if (command.type === 'reviewBossActions') {
      await this.reviewBossActions(ctx, command);
      await this.pump();
      return this.snapshot();
    }
    if (command.type === 'undoBossAction') {
      await this.undoBossAction(ctx, command);
      return this.snapshot();
    }
    if(command.type==='sendBossMessage' || command.type==='retryBossMessage' || command.type==='cancelBossMessage') {await this.chatCommand(ctx,command);await this.pump();return this.snapshot();}
    if (command.type === 'archiveTask' || command.type === 'restoreTask') { await this.archiveCommand(ctx,command); return this.snapshot(); }
    let dispatch: TaskDispatch | undefined;
    let changedLimits: SchedulerLimits | undefined;
    if(command.type==='requestChanges') {
      const ready=this.task(ctx,command.taskId);
      if(ready.stage==='results' && ready.evidence==='ready') {const pending=this.jobs.get(this.key(ctx.record.id,ready.id));if(pending) await pending.promise;}
    }
    if(command.type==='resolveRecovery') {
      const task=this.task(ctx,command.taskId);
      if(['blocked','failed','interrupted'].includes(task.execution)) await this.jobs.get(this.key(ctx.record.id,task.id))?.promise;
    }
    await this.mutate(ctx, async () => {
      if (ctx.record.commandIds.includes(command.commandId)) return;
      if (command.type === 'createTask') {
        const configuration = command.configuration ?? ctx.record.defaults;
        if (command.start) this.requireProvider(command.configuration ?? projectAgentConfiguration(ctx.record, 'planning'), ctx.sample);
        const task: Task = { id: id('task'), ticketId: id('ticket'), title: command.description.split('\n')[0]!.slice(0, 90), description: command.description, revision: 1, createdAt: now(), updatedAt: now(), configuration: structuredClone(configuration), configurationMode: command.configuration ? 'override' : 'inherit', stage: command.start ? 'planning' : 'backlog', execution: command.start ? 'queued' : 'idle', evidence: 'pending', decision: 'none', attention: 'none', integration: 'none', answers: [], runs: [], history: [], dependsOn: command.dependsOn ?? [], resources: command.resources ?? [] };
        validateDependencyChange([...ctx.record.tasks,...(ctx.record.archives ?? []).map(item=>({id:item.id,dependsOn:[]}))], task.id, task.dependsOn!);
        this.history(task, command.start ? 'Task started. Boss is preparing the plan.' : 'Saved to backlog. No agent has been started.'); ctx.record.tasks.push(task);
        if (command.start) dispatch = { taskId: task.id, integration: false };
      } else if (command.type === 'updateRecipe') {
        if (ctx.record.recipe.commandTimeoutMs !== command.recipe.commandTimeoutMs) {
          for (const task of ctx.record.tasks) delete task.commandTimeoutMs;
        }
        ctx.record.recipe = structuredClone(command.recipe);
      } else if (command.type === 'updateScheduling') {
        ctx.record.scheduling = { concurrency: command.projectLimit };
        changedLimits = { globalLimit: command.globalLimit, providerLimits: { ...command.providerLimits } };
      } else {
        if(!('taskId' in command))throw new Error('Unsupported task command.');
        const task = this.task(ctx, command.taskId);
        if(task.archiveState==='archiving') throw new Error('This task is being archived. Wait for the archive operation to settle.');
        if (command.type === 'updateTaskConfiguration') {
          if (command.configuration?.provider === 'fake' && !ctx.sample) throw new Error('Demo mode is only available for sample repositories.');
          if (this.scheduler.isActive(this.key(ctx.record.id,task.id))) throw new Error('Change configuration after the active attempt settles.');
          task.configurationMode = command.configuration ? 'override' : 'inherit'; task.configuration = structuredClone(command.configuration ?? ctx.record.defaults);
          this.history(task, 'Updated configuration for future agent launches.');
          if (this.scheduler.isQueued(this.key(ctx.record.id,task.id))) { this.scheduler.remove(this.key(ctx.record.id,task.id)); dispatch = {taskId:task.id,integration:task.stage === 'applying'}; }
        } else if (command.type === 'prepareCombinedResult') {
          if (task.stage === 'backlog') throw new Error('Start the backlog task before preparing its combined result.');
          if (!task.childTaskIds?.length) throw new Error('This outcome has no delegated tickets.');
          if (this.scheduler.isActive(this.key(ctx.record.id,task.id))) throw new Error('Wait for the active attempt to settle.');
          if (task.operation?.appliedCommit || await this.noteAppliedCandidate(ctx,task)) throw new Error('This outcome is already applied; create a new task for further changes.');
          this.retireResult(task); task.stage = 'ready'; task.execution = 'queued'; task.evidence = 'preparing'; task.attention = 'none'; delete task.intervention; dispatch = {taskId:task.id,integration:false};
        } else if (command.type === 'updateTaskScheduling') {
          if (!this.canSetDependencies(ctx, task)) throw new Error('Dependencies and resources can only change before a task has been dispatched.');
          validateDependencyChange([...ctx.record.tasks,...(ctx.record.archives ?? []).map(item=>({id:item.id,dependsOn:[]}))], task.id, command.dependsOn);
          this.scheduler.remove(this.key(ctx.record.id, task.id));
          task.dependsOn = [...command.dependsOn]; task.resources = [...command.resources];
          this.history(task, 'Updated task dependencies and shared resources.');
          if (task.stage !== 'backlog') dispatch = { taskId: task.id, integration: false };
        } else if (command.type === 'moveToBacklog') {
          this.stopBacklogJobs(ctx, this.moveTaskToBacklog(ctx, task));
        } else if (command.type === 'cancelTask') {
          this.stopBacklogJobs(ctx, this.cancelTaskFamily(ctx, task));
        } else if (command.type === 'complete' || command.type === 'approve') {
          if (!task.result || task.result.id !== command.resultId || task.evidence !== 'ready') throw new Error('Choose the current stable result before accepting it.');
          if (task.stage === 'complete') return;
          if(['blocked','failed','interrupted'].includes(task.execution))throw new Error('Resolve the current task issue before accepting this result.');
          if (!['results', 'applying'].includes(task.stage)) throw new Error('This task is not ready for completion.');
          this.assertPublishable(ctx,task.result);
          this.assertIncludedCurrent(ctx,task.result);
          if (command.type === 'complete' && !task.operation) this.requireProvider(taskAgentConfiguration(ctx.record, task, 'coding'), ctx.sample);
          (task.acceptanceHistory ??= []).push({resultId:task.result.id,action:command.type,at:now()});
          task.acceptedResultId = task.result.id; task.decision = command.type === 'complete' ? 'completion-requested' : 'approved';
          if (command.type === 'complete' && !task.operation) {
            task.operation = { id: id('integration'), resultId: task.result.id, sourceCommit: task.result.sourceCommit, expectedBase: (await this.git.inspect(ctx.path, ctx.record.primaryBranch)).head, epoch: 1, status: 'queued', checks: [], requestedAt: now() };
            task.stage = 'applying'; task.execution = 'queued'; task.integration = 'queued'; task.attention = 'none'; delete task.intervention;
            this.history(task, 'Accepted the selected result and requested worker integration.'); dispatch = { taskId: task.id, integration: true };
          } else if (command.type === 'approve') this.history(task, 'Accepted the selected result without applying it.');
        } else if (command.type === 'answer') {
          dispatch = this.answerTaskQuestion(task, command, 'You');
        } else if (command.type === 'resolveRecovery') {
          const intervention=task.intervention;
          if(intervention?.kind!=='recovery' || intervention.id!==command.interventionId || !['blocked','failed','interrupted'].includes(task.execution)) throw new Error('This recovery request is no longer active. Open the current task issue.');
          const key=this.key(ctx.record.id,task.id);
          if(this.jobs.has(key) || this.scheduler.isActive(key)) throw new Error('A previous process still owns this task. Wait for confirmed shutdown before fixing it.');
          await this.noteAppliedCandidate(ctx,task);
          const recovery=recoveryFor(task,intervention.prompt,undefined,intervention.recovery?.timeoutMs);
          if(!recovery.actions.includes(command.action) || (intervention.recovery && !intervention.recovery.actions.includes(command.action))) throw new Error('That fix is not available for this issue. Choose one of the current recovery actions.');
          const integration=!!task.operation && task.acceptedResultId===task.result?.id;
          const role = command.action === 'repair' ? 'coding' : nextTaskAgentRole(task, integration);
          this.requireProvider(taskAgentConfiguration(ctx.record, task, role), ctx.sample);
          if (command.action !== 'resume' && command.action !== 'extend-timeout' && task.parentTaskId) {
            const parent = this.task(ctx, task.parentTaskId);
            await this.noteAppliedCandidate(ctx, parent);
            if (parent.operation?.appliedCommit) throw new Error('The parent result is already applied. Create a new task for further changes.');
            if ([parent.id,...(parent.childTaskIds ?? [])].some(taskId => this.jobs.has(this.key(ctx.record.id, taskId))))
              throw new Error('Wait for the delegated outcome to settle before repairing this ticket.');
          }
          if (command.instructions && command.action !== 'repair' && command.action !== 'resume')
            throw new Error('Use the custom response to send instructions.');
          if (command.action === 'repair' && intervention.recovery?.guidance?.resolution === 'user' && !command.instructions)
            throw new Error('Choose an answer or write instructions before continuing.');
          if(command.action==='repair') {
            if(task.operation?.appliedCommit) throw new Error('This result is already applied. Resolve its completion receipt; use a new task for further edits.');
            const failure=failureDetails(intervention.prompt.startsWith('Repair reassessment:')?task.repair?.failure ?? recovery.details:recovery.details);
            const guidance=intervention.recovery?.guidance;
            const finding=intervention.recovery?.reviewFinding;
            const reviewInstructions=finding?.items ? reviewRepairInstructions(this.previousFindings(task,finding),finding) : guidance?.repairInstructions;
            const instructions=[reviewInstructions ?? activeReassessment(task)?.instructions,command.instructions].filter(Boolean).join('\n\n') || undefined;
            const review = isEvidenceFailure(failure) ? task.repair?.review : undefined;
            task.repair={id:id('repair'),phase:integration?'integration':'execution',failure,instructions,...(guidance && intervention.recovery?.kind==='review'?{reviewIssue:guidance.issue}:{}),...(review ? {review} : {}),...(failure.startsWith('Project preparation failed.')?{setup:{refreshNpmLockfile:task.repair?.setup?.refreshNpmLockfile ?? (ctx.record.recipe.dependencySetup!=='manual' && /^Project preparation failed\. npm exited/.test(failure) && npmLockfileMismatch(failure))}}:{})};
            if(command.instructions) task.answers.push({question:guidance?.userRequest || guidance?.issue || intervention.prompt,answer:command.instructions});
            if(!integration) {this.invalidateParent(ctx,task);task.evidence='preparing';}
            this.history(task,`Agent repair requested.${command.instructions?` Guidance: ${command.instructions}`:''}`);
          } else if (command.action === 'defer-review') {
            // Keep the completed worker checkpoint. The exact failed review is matched again during verification.
            delete task.repair;
            this.history(task, `You chose to continue with a known issue: ${intervention.recovery!.reviewFinding!.issue}`);
          } else if(command.action==='rebuild-workspace') {
            const {inputs} = this.workerScope(ctx, task);
            const restored = await this.worktrees.rebuildWorker(ctx.path, this.workspace(ctx,task.id,''), inputs);
            // A fresh implementation has no worker checkout for a targeted
            // repair. Keep the review findings for independent verification.
            if (!restored) delete task.repair;
            this.invalidateParent(ctx, task);
            task.evidence = 'preparing';
            this.history(task, restored ? 'Continuing from the saved commit in a new worker workspace.' : 'Restarting from the task brief in a new worker workspace.');
          } else if(command.action==='extend-timeout') {
            if(!recovery.nextTimeoutMs) throw new Error('This command already has the maximum time limit. Investigate the failure or adjust project settings.');
            task.commandTimeoutMs=recovery.nextTimeoutMs;
            this.history(task,`Allowed ${task.commandTimeoutMs/60000} minutes per command for this task and resumed the saved stage.`);
          } else {
            if (command.instructions) task.answers.push({question:intervention.prompt, answer:command.instructions, interventionId:intervention.id, recheckNote:true});
            this.history(task, command.instructions ? `Rechecking saved work with your instructions: ${command.instructions}` : 'Rechecking the saved stage.');
          }
          // Resume review from the exact revision that prompted the owner's intervention.
          const priorFinding = intervention.recovery?.reviewFinding;
          if (priorFinding) {
            const phase = integration ? 'integration' : 'execution';
            const state = task.automaticRepair?.phase === phase ? task.automaticRepair :
              (task.automaticRepair = { phase, attempts: 0, lastFailure: priorFinding.snapshot });
            const review = state.review ??= { findings: [] };
            state.kind = 'review';
            if (command.action === 'defer-review') state.deferredReview = {
              finding: priorFinding, report: intervention.prompt.replace(/^Review needs changes: /, ''),
            };
            else delete state.deferredReview;
            delete review.stalled;
            delete review.exhausted;
            const last = review.findings.at(-1);
            if (last?.sourceCommit !== priorFinding.sourceCommit || last.snapshot !== priorFinding.snapshot || last.issue !== priorFinding.issue) review.findings.push(priorFinding);
          }
          delete task.intervention;task.attention='none';task.execution='queued';task.stage=integration?'applying':'planning';
          if(integration && task.operation)task.operation.status='queued';
          dispatch={taskId:task.id,integration};
        } else if (command.type === 'requestChanges') {
          if (command.resultId !== undefined && task.result?.id !== command.resultId) throw new Error('The result changed. Open the current revision before requesting changes.');
          if (task.operation?.candidateCommit && !task.operation.appliedCommit && await this.noteAppliedCandidate(ctx, task)) {
            this.history(task, 'Recovered the candidate already applied to primary before processing feedback.');
            await this.persist(ctx, 'Reconcile publication before feedback');
          }
          if (task.operation?.appliedCommit) throw new Error('This accepted change is already applied to the primary branch. Retry to recover its completion receipt; use a new task for further changes.');
          if (!(task.stage === 'results' || (task.stage === 'applying' && task.execution === 'blocked' && !task.operation?.appliedCommit)) || this.jobs.has(this.key(ctx.record.id, task.id))) throw new Error('Request changes when a stable result is available or an unapplied integration is blocked.');
          if (task.parentTaskId) { const parent=this.task(ctx,task.parentTaskId); await this.noteAppliedCandidate(ctx,parent); if(parent.operation?.appliedCommit || [parent.id,...(parent.childTaskIds ?? [])].some(taskId=>this.jobs.has(this.key(ctx.record.id,taskId)))) throw new Error('Wait for the delegated outcome to settle before revising a ticket; an applied outcome requires a new task.'); }
          if (task.result) (task.feedbackHistory ??= []).push({resultId:task.result.id,text:command.feedback,at:now()});
          this.retireResult(task); this.invalidateParent(ctx,task);
          delete task.repair; delete task.automaticRepair; task.feedback = command.feedback; task.evidence = 'superseded'; task.decision = 'changes-requested'; task.acceptedResultId = undefined; task.operation = undefined; task.integration = 'none'; task.stage = 'planning'; task.execution = 'queued'; task.attention = 'none';
          this.history(task, `Changes requested: ${command.feedback}`); dispatch = { taskId: task.id, integration: false };
        } else if (command.type === 'startTask' || command.type === 'retryTask') {
          const queued = this.startOrRetryTask(ctx, task, command.type);
          dispatch = queued.pop();
          if (!dispatch) return;
          for (const child of queued) this.enqueue(ctx, child.taskId, child.integration);
        } else throw new Error('Unsupported task command.');
      }
      ctx.record.commandIds.push(command.commandId); await this.persist(ctx, `Command: ${command.type}`);
    });
    if (command.type === 'moveToBacklog') await this.finishMoveToBacklog(ctx, command.taskId);
    if (command.type === 'cancelTask') await this.stopInactivePreviews(ctx, command.taskId);
    if (changedLimits) {
      this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('scheduling', JSON.stringify(changedLimits));
      this.scheduler.configure(changedLimits); this.scheduler.setProjectLimit(ctx.record.id, ctx.record.scheduling!.concurrency);
    }
    if (dispatch) this.enqueue(ctx, dispatch.taskId, dispatch.integration);
    await this.pump();
    return this.snapshot();
  }
  private startOrRetryTask(ctx: ProjectContext, task: Task, type: 'startTask' | 'retryTask', edit = editInPlace): TaskDispatch[] {
    if (task.stage === 'complete') throw new Error('This task is already finished.');
    const key = this.key(ctx.record.id, task.id);
    const restarting = task.stage === 'cancelled';
    if (restarting && (task.execution === 'running' || this.jobs.has(key))) throw new Error('Wait for this task and its processes to stop before restarting it.');
    if (this.scheduler.isActive(key) && !this.jobs.has(key)) throw new Error('A previous process still owns this task’s resources. Wait for it to stop outside Bossbench, then retry; no duplicate was started.');
    if (this.jobs.has(key)) return [];
    const integration = !!task.operation && task.acceptedResultId === task.result?.id;
    this.requireProvider(taskAgentConfiguration(ctx.record, task, nextTaskAgentRole(task, integration)), ctx.sample);
    if (type === 'startTask' && task.stage !== 'backlog' && !restarting) throw new Error('Only backlog or cancelled tasks can be started.');
    const children = type === 'startTask' || restarting ? (task.childTaskIds ?? []).map(childId => this.task(ctx, childId)).filter(child => child.stage === 'backlog' || restarting && child.stage === 'cancelled') : [];
    for (const child of children) {
      const childKey = this.key(ctx.record.id, child.id);
      if (child.archiveState === 'archiving' || child.execution === 'running' || this.jobs.has(childKey) || this.scheduler.isActive(childKey)) throw new Error('Wait for delegated ticket processes to stop before restarting this outcome.');
      this.requireProvider(taskAgentConfiguration(ctx.record, child, nextTaskAgentRole(child)), ctx.sample);
    }
    const dispatch: TaskDispatch[] = [];
    for (const original of children) {
      const child = edit(original);
      // Preserve exact ticket revisions when restarting a cancelled outcome.
      const prepared = child.stage === 'cancelled' && child.evidence === 'ready' && !!child.result && !child.operation;
      child.stage = prepared ? 'results' : 'ready';
      child.execution = prepared ? 'idle' : 'queued';
      child.attention = prepared ? 'result-ready' : 'none';
      delete child.intervention;
      delete child.waitingReason;
      this.history(child, prepared ? 'Restored the saved ticket result with its restarted outcome.' : 'Resuming saved ticket progress with its outcome.');
      if (!prepared) dispatch.push({ taskId: child.id, integration: false });
    }
    const updated = edit(task);
    delete updated.intervention;
    delete updated.waitingReason;
    updated.attention = 'none';
    updated.execution = 'queued';
    updated.stage = integration ? 'applying' : 'planning';
    if (integration && updated.operation) updated.operation.status = 'queued';
    this.history(updated, integration ? 'Retrying the saved completion operation.' : restarting ? 'Restarting the cancelled task from its saved progress.' : type === 'retryTask' || task.runs.length ? 'Resuming from the last saved task checkpoint.' : 'Starting a new task.');
    return [...dispatch, { taskId: task.id, integration }];
  }
  private moveTaskToBacklog(ctx: ProjectContext, task: Task, edit = editInPlace): string[] {
    if (!canMoveToBacklog(task)) throw new Error('Only in-progress tasks that are not applying a result can move to backlog.');
    if (task.parentTaskId && this.jobs.has(this.key(ctx.record.id, task.parentTaskId))) throw new Error('The parent outcome currently owns this ticket. Move the whole outcome to backlog or wait for it to settle.');
    const family = [task, ...(task.childTaskIds ?? []).map(childId => this.task(ctx, childId))];
    for (const item of family) {
      if (item.stage === 'applying') throw new Error('Wait for accepted ticket results to finish applying before moving this outcome to backlog.');
      if (!canMoveToBacklog(item)) continue;
      const key = this.key(ctx.record.id, item.id);
      if (this.scheduler.isActive(key) && !this.jobs.has(key)) throw new Error('Process shutdown has not been confirmed. Wait for the previous process to stop before moving to backlog.');
    }
    return family.filter(canMoveToBacklog).map(original => {
      const item = edit(original);
      item.stage = 'backlog';
      item.execution = this.jobs.has(this.key(ctx.record.id, item.id)) ? 'running' : 'idle';
      item.attention = 'none';
      delete item.intervention;
      delete item.waitingReason;
      this.history(item, 'Moved to backlog. Saved progress is retained; start the task when ready to continue.');
      return item.id;
    });
  }
  private stopBacklogJobs(ctx: ProjectContext, taskIds: string[]): void {
    for (const taskId of taskIds) {
      const key = this.key(ctx.record.id, taskId);
      this.scheduler.remove(key);
      this.jobs.get(key)?.abort.abort();
    }
  }
  private async finishMoveToBacklog(ctx: ProjectContext, taskId: string): Promise<void> {
    const task = this.task(ctx, taskId);
    await Promise.all([task.id, ...(task.childTaskIds ?? [])].map(id => this.jobs.get(this.key(ctx.record.id, id))?.promise));
    await this.stopInactivePreviews(ctx, taskId);
  }
  private async stopInactivePreviews(ctx:ProjectContext,taskId:string):Promise<void> {
    const task=this.task(ctx,taskId);const ids=new Set([task.id,...(task.childTaskIds ?? [])].filter(id=>['backlog','cancelled'].includes(this.task(ctx,id).stage)));
    try {
      await this.stopTaskPreviews(ctx, ids);
      await this.refreshRecoveryHolds();
      if(this.processes.recoveryIssues().some(issue=>issue.key && issue.projectId===ctx.record.id && issue.taskId && ids.has(issue.taskId))) throw new Error('A previous preview has unknown process ownership. Its shutdown cannot yet be confirmed.');
      await this.mutate(ctx,async()=>{for(const item of ctx.record.tasks.filter(item=>ids.has(item.id))) if(['backlog','cancelled'].includes(item.stage) && !this.jobs.has(this.key(ctx.record.id,item.id)) && !this.scheduler.isActive(this.key(ctx.record.id,item.id))) {item.execution='idle';item.attention='none';delete item.intervention;}await this.persist(ctx,'Confirm inactive task previews stopped');});
    } catch(error) {await this.mutate(ctx,async()=>{for(const item of ctx.record.tasks.filter(item=>ids.has(item.id))) if(['backlog','cancelled'].includes(item.stage)) this.block(item,`Stopping this task needs process recovery: ${String(error)}`);await this.persist(ctx,'Record unconfirmed preview shutdown');});throw error;}
  }
  private async stopTaskPreviews(ctx: ProjectContext, taskIds: Set<string>): Promise<void> {
    const starts: Promise<string>[] = [];
    for (const id of taskIds) {
      for (const [abort, pending] of this.startingPreviews.get(this.key(ctx.record.id, id)) ?? []) {
        abort.abort();
        starts.push(pending);
      }
    }
    await Promise.allSettled(starts);
    for (const [key, preview] of this.previews) {
      if (preview.projectId !== ctx.record.id || !taskIds.has(preview.taskId)) continue;
      await this.processes.stopPreview(key);
      await this.processes.release(preview.leaseId);
      this.previews.delete(key);
    }
  }
  private conversation(ctx:ProjectContext):BossConversation { return ctx.record.conversation ??= {messages:[],turns:[],runs:[]}; }
  private chatTurn(ctx:ProjectContext,turnId:string):BossChatTurn {const turn=this.conversation(ctx).turns.find(turn=>turn.id===turnId);if(!turn)throw new Error('Boss message not found.');return turn;}
  private chatKey(projectId:string,turnId:string):string {return `${projectId}/chat/${turnId}`;}
  private chatJob(ctx:ProjectContext,turn:BossChatTurn):ScheduledJob {return {key:this.chatKey(ctx.record.id,turn.id),projectId:ctx.record.id,taskId:turn.id,kind:'chat',provider:turn.configuration.provider,integration:false,repository:ctx.repositoryKey,resources:[`bossbench-chat:${ctx.record.id}`]};}
  private reconcileConversation(ctx:ProjectContext):boolean {
    const conversation=ctx.record.conversation;if(!conversation)return false;let changed=false;
    for (const event of conversation.activity ?? []) {
      if (event.status !== 'running') continue;
      event.status = 'failed';
      event.detail = 'Execution was interrupted before its result was committed.';
      event.finishedAt = now();
      changed = true;
    }
    for(const turn of conversation.turns) {
      if(turn.status==='cancelled'&&!turn.finishedAt){
        const unknown=this.processes.recoveryIssues().some(issue=>issue.projectId===ctx.record.id&&issue.taskId===turn.id);
        if(unknown){turn.status='interrupted';turn.error='Cancellation was interrupted and previous Boss process ownership is unknown. Wait for confirmed shutdown before retrying.';}
        else{turn.finishedAt=now();delete turn.error;delete turn.waitingReason;}
        changed=true;
      }
      const running=conversation.runs.filter(run=>turn.runIds.includes(run.id)&&run.status==='running');
      if(turn.status==='queued'||turn.status==='running'||running.length) {
        if(turn.status!=='complete'&&turn.status!=='cancelled'){turn.status='interrupted';turn.error='The previous Boss turn was interrupted. Retry the latest message explicitly; no replacement turn or task was started.';delete turn.waitingReason;}
        for(const run of running){run.status='interrupted';run.finishedAt=now();if(run.usage&&run.usage.status!=='unavailable')run.usage.status='partial';}
        changed=true;
      }
    }
    return changed;
  }
  private async chatCommand(ctx:ProjectContext,command:Extract<AppCommand,{type:'sendBossMessage'|'retryBossMessage'|'cancelBossMessage'}>):Promise<void> {
    let dispatch:string|undefined;let cancelKey:string|undefined;
    if(command.type==='retryBossMessage'){const turn=this.chatTurn(ctx,command.turnId);if(turn.status==='failed'||turn.status==='interrupted')await this.jobs.get(this.chatKey(ctx.record.id,turn.id))?.promise;}
    await this.mutate(ctx,async()=>{
      if(ctx.record.commandIds.includes(command.commandId))return;
      const conversation=this.conversation(ctx);const messageCount=conversation.messages.length;const turnCount=conversation.turns.length;const commandCount=ctx.record.commandIds.length;const previousRevision=ctx.record.revision;
      const target=command.type==='sendBossMessage'?undefined:this.chatTurn(ctx,command.turnId);const previousTurn=target?structuredClone(target):undefined;
      const assignTurn=(destination:BossChatTurn,source:BossChatTurn)=>{for(const key of Object.keys(destination) as (keyof BossChatTurn)[])if(!(key in source))delete (destination as unknown as Record<string,unknown>)[key];Object.assign(destination,structuredClone(source));};
      if(command.type==='sendBossMessage') {
        if (command.conversationId && command.conversationId !== 'project' && !conversation.threads?.some(thread => thread.id === command.conversationId)) throw new Error('Boss conversation not found in this project.');
        if (command.review) {
          const thread = conversation.threads?.find(item => item.id === command.conversationId);
          if (thread?.kind !== 'task' || !thread.taskId) throw new Error('Open the task conversation to discuss its revision.');
          const result = this.reviewResult(ctx, thread.taskId, command.review.resultId);
          if (command.review.evidencePath && !result.artifacts.some(item => item.path === command.review!.evidencePath))
            throw new Error('The selected evidence is unavailable in this revision.');
        }
        const message={id:id('message'),role:'user' as const,content:command.message,createdAt:now()};
        const turn:BossChatTurn={id:id('chat'),userMessageId:message.id,...(command.review && {review:command.review}),conversationId:command.conversationId ?? 'project',status:'queued',configuration:structuredClone(projectAgentConfiguration(ctx.record, 'boss')),runIds:[],createdAt:now()};
        conversation.messages.push(message);conversation.turns.push(turn);dispatch=turn.id;
      } else {
        const turn=target!;const key=this.chatKey(ctx.record.id,turn.id);
        if(this.scheduler.isActive(key)&&!this.jobs.has(key))throw new Error('A previous Boss process still owns this turn. Wait for confirmed shutdown before retrying or cancelling.');
        if(command.type==='retryBossMessage') {
          if(conversation.turns.findLast(item=>(item.conversationId ?? 'project')===(turn.conversationId ?? 'project'))?.id!==turn.id||!['failed','interrupted'].includes(turn.status))throw new Error('Only the latest failed or interrupted Boss message can be retried.');
          if(this.jobs.has(key))throw new Error('The previous Boss turn is still stopping.');
          turn.status='queued';delete turn.error;delete turn.waitingReason;delete turn.finishedAt;dispatch=turn.id;
        } else {
          if(turn.status==='complete')throw new Error('This Boss reply is already complete. Its linked tasks retain their own controls.');
          turn.status='cancelled';delete turn.waitingReason;cancelKey=key;
          if(this.jobs.has(key))turn.error='Cancellation requested; waiting for the Boss process to stop.';else{turn.finishedAt=now();delete turn.error;}
        }
      }
      ctx.record.commandIds.push(command.commandId);
      try{await this.persist(ctx,`Command: ${command.type}`);}
      catch(error){
        conversation.messages.splice(messageCount);conversation.turns.splice(turnCount);ctx.record.commandIds.splice(commandCount);ctx.record.revision=previousRevision;if(target&&previousTurn)assignTurn(target,previousTurn);
        const durable=await ctx.store.load();
        if(!durable?.commandIds.includes(command.commandId)||!durable.conversation)throw error;
        for(const message of durable.conversation.messages)if(!conversation.messages.some(item=>item.id===message.id))conversation.messages.push(message);
        for(const saved of durable.conversation.turns){const current=conversation.turns.find(item=>item.id===saved.id);if(!current)conversation.turns.push(saved);else if(current.id===target?.id)assignTurn(current,saved);}
        ctx.record.commandIds=[...durable.commandIds];ctx.record.revision=durable.revision;this.emit();
      }
    });
    if(cancelKey){this.scheduler.remove(cancelKey);this.jobs.get(cancelKey)?.abort.abort();}
    if(dispatch){const turn=this.chatTurn(ctx,dispatch);if(turn.status==='queued')this.scheduler.enqueue(this.chatJob(ctx,turn));}
  }
  private checkChatActive(ctx:ProjectContext,turnId:string,signal:AbortSignal):void {if(this.closed||signal.aborted||this.chatTurn(ctx,turnId).status==='cancelled')throw new Error('Boss turn interrupted.');}
  private launchChat(ctx:ProjectContext,job:ScheduledJob):void {
    const abort=new AbortController();let releaseSlot=true;
    const promise=Promise.resolve().then(async()=>{
      const turn=this.chatTurn(ctx,job.taskId);
      await this.mutate(ctx,async()=>{this.checkChatActive(ctx,turn.id,abort.signal);turn.status='running';delete turn.waitingReason;delete turn.error;await this.persist(ctx,'Start scheduled Boss conversation turn');});
      const lease=await this.processes.allocate({projectId:ctx.record.id,taskId:turn.id,attemptId:id('chat-attempt')});let decision: { response:BossChatResponse; observed:BossObservation };
      try {decision=await this.executeChat(ctx,turn.id,lease,abort.signal);}
      finally {try{await this.processes.release(lease.id);}catch(error){releaseSlot=false;throw new Error(`The Boss process has not stopped; its slot remains reserved. ${String(error)}`);}}
      this.checkChatActive(ctx,turn.id,abort.signal);
      await this.completeChat(ctx,turn.id,decision.response,abort.signal,undefined,decision.observed);
    });
    const observed=promise.catch(async error=>{
      if(this.closed)return;
      await this.mutate(ctx,async()=>{
        const turn=this.chatTurn(ctx,job.taskId);if(turn.status==='complete')return;
        const cancelled=turn.status==='cancelled'&&releaseSlot;
        turn.status=cancelled?'cancelled':abort.signal.aborted||!releaseSlot?'interrupted':'failed';turn.finishedAt=now();delete turn.waitingReason;
        if(cancelled)delete turn.error;else turn.error=error instanceof Error?error.message:String(error);
        for (const event of this.conversation(ctx).activity ?? []) {
          if (event.turnId !== turn.id || event.status !== 'running') continue;
          event.status = 'failed';
          event.detail = turn.error ?? 'Cancelled before completion.';
          event.finishedAt = now();
        }
        for(const run of this.conversation(ctx).runs.filter(run=>turn.runIds.includes(run.id)&&run.status==='running')){run.status=cancelled||abort.signal.aborted?'interrupted':'failed';run.finishedAt=now();if(run.usage&&run.usage.status!=='unavailable')run.usage.status='partial';}
        await this.persist(ctx,'Record Boss turn outcome without task side effects');
      });
    });
    this.trackJob(job.key, abort, observed, () => releaseSlot);
  }
  private async executeChat(ctx:ProjectContext,turnId:string,lease:ResourceLease,signal:AbortSignal):Promise<{response:BossChatResponse;observed:BossObservation}> {
    const turn=this.chatTurn(ctx,turnId);this.checkChatActive(ctx,turnId,signal);
    const adapter=this.requireProvider(turn.configuration,ctx.sample);const resolved=await adapter.resolveConfiguration?.(turn.configuration)??{configuration:turn.configuration};
    const info=await this.git.inspect(ctx.path, ctx.record.primaryBranch);ctx.dirty=info.dirty;
    const workspace=await this.worktrees.snapshotPath(ctx.path,this.workspace(ctx,'boss-chat',''),'chat',info.head);
    // Chat can inspect source and propose task actions even when project setup is broken.
    const run:RunRecord={id:id('run'),role:'boss',status:'running',configuration:structuredClone(resolved.configuration),requestedConfiguration:structuredClone(turn.configuration),providerVersion:resolved.providerVersion,startedAt:now()};
    await this.mutate(ctx,async()=>{this.checkChatActive(ctx,turnId,signal);this.conversation(ctx).runs.push(run);turn.runIds.push(run.id);await this.persist(ctx,'Start read-only Boss chat run');});
    const userMessage = this.conversation(ctx).messages.find(message => message.id === turn.userMessageId)!;
    const context = structuredClone(buildBossContext(ctx.record, turn));
    const reviewTaskId = this.conversation(ctx).threads?.find(item => item.id === turn.conversationId)?.taskId;
    const reviewed = turn.review && reviewTaskId ? this.reviewResult(ctx, reviewTaskId, turn.review.resultId) : undefined;
    let review;
    if (reviewed && reviewTaskId && turn.review) {
      const changed = await this.resultFiles(ctx.record.id, reviewTaskId, reviewed.id).catch(() => undefined);
      const selectedFile = turn.review.file && changed?.paths.includes(turn.review.file) ? turn.review.file : undefined;
      const diff = selectedFile ? await this.resultDiff(ctx.record.id, reviewTaskId, reviewed.id, selectedFile).catch(() => undefined) : undefined;
      review = { resultId: reviewed.id, taskId: reviewTaskId, sourceCommit: reviewed.sourceCommit, baseCommit: reviewed.baseCommit,
        summary: reviewed.summary, acceptance: reviewed.acceptance, evidence: reviewed.presentation?.artifacts.find(item => item.path === turn.review?.evidencePath)
          ?? reviewed.artifacts.find(item => item.path === turn.review?.evidencePath),
        changedFiles: changed?.paths, moreChangedFiles: changed?.truncated, selectedFile, selectedPatch:diff?.patch.slice(0, 12000),
        selectedPatchTruncated:diff && (diff.truncated || diff.patch.length > 12000), checks: reviewed.checks.map(({command,status}) => ({command,status})),
        activity: this.task(ctx, reviewTaskId).history.filter(event => event.at <= reviewed.createdAt).slice(-4),
      };
    }
    const inspect: BossExecutionEvent = { id: id('action'), turnId, kind: 'inspectContext', status: 'running', label: 'Read project context', taskIds: context.taskContext.map(task => task.id), startedAt: now() };
    const linkedIds = new Set([...inspect.taskIds, ...context.conversation.flatMap(message => message.taskIds ?? [])]);
    const request = userMessage.content.toLowerCase();
    const referenced = ctx.record.tasks.filter(task => linkedIds.has(task.id) || request.includes(task.id.toLowerCase()) || request.includes(task.title.toLowerCase()));
    // Always include explicitly attached work. Reserve remaining space for open questions and recent updates.
    const recent = [...ctx.record.tasks].sort((a, b) => Number(!!b.intervention) - Number(!!a.intervention) || b.updatedAt.localeCompare(a.updatedAt));
    const summaries = new Map([...referenced, ...recent].map(task => [task.id, task]));
    let briefBudget = 64_000;
    const visible = [...summaries.values()].slice(0, 100);
    const byStage: Partial<Record<Task['stage'], number>> = {};
    const byExecution: Partial<Record<Task['execution'], number>> = {};
    for (const task of ctx.record.tasks) {
      byStage[task.stage] = (byStage[task.stage] ?? 0) + 1;
      byExecution[task.execution] = (byExecution[task.execution] ?? 0) + 1;
    }
    const projectOverview = { totalTasks: ctx.record.tasks.length, summarizedTasks: visible.length,
      archivedTasks: ctx.record.archives?.length ?? 0, byStage, byExecution };
    const workerActivity = context.taskContext.flatMap(task => {
      const activity = this.activity.get(this.key(ctx.record.id, task.id))?.snapshot();
      if (!activity) return [];
      const entries = activity.entries.slice(-5).map(({ label, role, status, updatedAt }) => ({ label, role, status, updatedAt }));
      return [{ taskId: task.id, heartbeatAt: activity.heartbeatAt, entries }];
    });
    const observed: BossObservation = { tasks: new Map(visible.map(task => [task.id, task.revision])), requirements: context.projectMemory.requirements };
    const tasks = visible.map(task => {
      const canEditDescription = canEditTaskBrief(task);
      const extra = Math.max(0, task.description.length - 500);
      const includeFullBrief = canEditDescription && extra <= briefBudget;
      if (includeFullBrief) briefBudget -= extra;
      const description = includeFullBrief ? task.description : task.description.slice(0, 500);
      return {
        id: task.id, title: task.title, description, descriptionTruncated: description.length < task.description.length,
        stage: task.stage, execution: task.execution, parentTaskId: task.parentTaskId, childTaskIds: task.childTaskIds,
        dependsOn: task.dependsOn ?? [], interventionId: task.intervention?.id,
        question: task.intervention?.kind === 'question' ? task.intervention.prompt.slice(0, 500) : undefined,
        result: task.result?.summary.slice(0, 500),
        canEditDescription,
        availableActions: [
          ...(canStartFromChat(task) ? ['startTask'] : []),
          ...(canMoveToBacklog(task) ? ['moveToBacklog'] : []),
          ...(task.archiveState !== 'archiving' ? ['updateTask'] : []),
          ...(this.canSetDependencies(ctx, task) ? ['updateDependencies'] : []),
          ...(task.intervention?.kind === 'question' ? ['answerQuestion'] : []),
          ...(!['complete','cancelled','applying'].includes(task.stage) ? ['cancelTask'] : []),
          ...(this.canArchiveFromChat(ctx, task) ? ['archiveTask'] : []),
        ],
      };
    });
    await this.mutate(ctx, async () => {
      this.checkChatActive(ctx,turnId,signal);
      (this.conversation(ctx).activity ??= []).push(inspect);
      this.emit();
    });
    const files = await readBossFiles(ctx.path, info.head, context.references, ctx.record);
    await this.mutate(ctx, async () => {
      this.checkChatActive(ctx,turnId,signal);
      inspect.status = 'succeeded';
      inspect.finishedAt = now();
      this.emit();
    });
    const toolEvents = new Map<string, BossExecutionEvent>();
    let usageQueued = false;
    const onEvent = (event: AgentEvent) => {
      if (this.closed || signal.aborted) return;
      if (event.type === 'tool' && event.activity?.kind === 'tool') {
        const activity = event.activity;
        void this.mutate(ctx, async () => {
          if (this.closed || signal.aborted || run.status !== 'running') return;
          let entry = toolEvents.get(activity.id);
          if (!entry) {
            if (toolEvents.size >= 60) return;
            // The durable audit keeps provider labels only; arguments and outputs can include private data.
            entry = { id:id('action'), turnId, kind:'providerTool', label:activity.label.slice(0,120) || 'Use tool', status:'running', startedAt:now(), taskIds:[] };
            toolEvents.set(activity.id, entry);
            (this.conversation(ctx).activity ??= []).push(entry);
          }
          if (entry.status === 'running' && activity.status !== 'running') {
            entry.status = activity.status === 'complete' ? 'succeeded' : 'failed';
            entry.finishedAt = now();
          }
          this.activityChanged();
        });
      }
      if (event.type !== 'usage' || !event.usage) return;
      run.usage = structuredClone(event.usage);
      this.emit();
      if (usageQueued) return;
      usageQueued = true;
      void this.mutate(ctx, async () => {
        try { await this.persist(ctx, 'Record cumulative Boss chat usage'); }
        finally { usageQueued = false; }
      }).catch(error => console.error(`Boss usage persistence needs recovery: ${String(error)}`));
    };
    const response = await adapter.run({
      id:run.id, role:'boss', cwd:workspace, signal, config:run.configuration, env:lease.env, writableRoots:lease.writableRoots,
      outputSchema:BOSS_CHAT_SCHEMA, onEvent,
      prompt:`${BOSS_CHAT_PROMPT}\nThis is a read-only project conversation. The isolated repository is the committed primary snapshot ${info.head}; uncommitted source edits are not included. Do not implement or commit. Current user message:\n${userMessage.content}`,
      context:{
        mode:'project-chat', project:{id:ctx.record.id,name:ctx.record.name,defaults:structuredClone(ctx.record.defaults),recipe:structuredClone(ctx.record.recipe)},
        message:userMessage.content, ...context, ...(review && { review }), files, tasks, projectOverview, workerActivity,
        archivedTasks:(ctx.record.archives??[]).slice(-40).map(task=>({id:task.id,title:task.title})),
        repository:{primaryBranch:ctx.record.primaryBranch,baseCommit:info.head,dirtyCheckout:info.dirty}, sampleProject:ctx.sample,
      },
    });
    this.checkChatActive(ctx,turnId,signal);
    await this.mutate(ctx,async()=>{
      for (const entry of toolEvents.values()) {
        if (entry.status !== 'running') continue;
        entry.status = 'failed';
        entry.detail = 'The provider finished without reporting a tool result.';
        entry.finishedAt = now();
      }
      run.status='complete';run.finishedAt=now();run.summary=response.text.slice(0,12000);run.usage=response.usage?.status!=='unavailable'&&response.usage?response.usage:run.usage??response.usage??{status:'unavailable'};run.sessionId=response.sessionId;if(response.actualConfiguration)run.actualConfiguration=structuredClone(response.actualConfiguration);run.providerVersion=response.providerVersion??run.providerVersion;await this.persist(ctx,'Record completed Boss chat provider response');});
    if(await this.git.changed(workspace)||await this.git.head(workspace)!==info.head)throw new Error('Boss changed its read-only project snapshot. No reply actions or tasks were committed; retry the message.');
    return { response:parseBossChatResponse(structuredOutput(response)), observed };
  }
  private async saveBossRecord(ctx: ProjectContext, next: ProjectRecord, message: string, committed: (record: ProjectRecord) => boolean): Promise<void> {
    try { await ctx.store.save(next, message); }
    catch (error) {
      const saved = await ctx.store.load();
      if (!saved || !committed(saved)) throw error;
    }
    ctx.record = next;
    this.emit();
  }
  private async undoBossAction(ctx: ProjectContext, command: Extract<AppCommand, {type:'undoBossAction'}>): Promise<void> {
    await this.mutate(ctx, async () => {
      if (ctx.record.commandIds.includes(command.commandId)) return;
      const chat = this.conversation(ctx);
      const event = chat.activity?.find(item => item.id === command.eventId);
      if (!event || event.status !== 'succeeded' || event.kind !== 'updateTask' || !event.undo) throw new Error('This action cannot be undone.');
      const task = this.task(ctx, event.taskIds[0]!);
      if (task.revision !== event.undo.revision) throw new Error('This task has changed since the edit.');
      const edit = { ...task, title: event.undo.title, description: event.undo.description, history: [...task.history] };
      if (event.undo.titleCustomized === undefined) delete edit.titleCustomized;
      else edit.titleCustomized = event.undo.titleCustomized;
      this.history(edit, 'Undid the Boss edit to this task.');
      const next = { ...ctx.record, tasks: ctx.record.tasks.map(item => item === task ? edit : item), revision: ctx.record.revision + 1,
        conversation: { ...chat, activity: chat.activity!.map(item => item === event ? { ...item, status:'undone' as const, finishedAt:now() } : item) },
        commandIds: [...ctx.record.commandIds, command.commandId] };
      const tasks = ctx.record.tasks;
      await this.saveBossRecord(ctx, next, 'Undo Boss task edit', saved => saved.commandIds.includes(command.commandId));
      Object.assign(task, edit);
      if (edit.titleCustomized === undefined) delete task.titleCustomized;
      ctx.record.tasks = tasks;
    });
  }
  private async reviewBossActions(ctx: ProjectContext, command: Extract<AppCommand, {type:'reviewBossActions'}>): Promise<void> {
    await this.completeChat(ctx, command.turnId, undefined, new AbortController().signal, command);
  }
  private async completeChat(ctx:ProjectContext, turnId:string, response:BossChatResponse | undefined, signal:AbortSignal, review?: Extract<AppCommand,{type:'reviewBossActions'}>, observed?: BossObservation):Promise<void> {
    const moved: string[] = [];
    const cancelled: string[] = [];
    await this.mutate(ctx, async () => {
      if (review && ctx.record.commandIds.includes(review.commandId)) return;
      this.checkChatActive(ctx, turnId, signal);
      const turn = this.chatTurn(ctx, turnId);
      const conversation = this.conversation(ctx);
      const previous = conversation.activity ?? [];
      let events: BossExecutionEvent[];
      if (review) {
        events = previous.filter(event => event.turnId === turnId && event.status === 'awaiting-approval').map(event => ({...event}));
        if (!events.length) throw new Error('This Boss proposal is no longer pending.');
        if (!review.approve) {
          const declined = new Set(events.map(event => event.id));
          const next = { ...ctx.record, revision: ctx.record.revision + 1, commandIds: [...ctx.record.commandIds, review.commandId],
            conversation: { ...conversation, activity: previous.map(event => declined.has(event.id) ? { ...event, status:'declined' as const, finishedAt:now() } : event) } };
          await this.saveBossRecord(ctx, next, 'Decline proposed Boss actions', saved => saved.commandIds.includes(review.commandId));
          return;
        }
        // Validate imported previews and compare the exact resources that were shown.
        parseBossChatResponse({ reply: 'Approved', actions: events.map(event => event.action) });
      } else {
        if (turn.status === 'complete' || !response) return;
        events = makeBossEvents(ctx.record, turnId, response.actions);
        for (const event of events) {
          if (observed && event.kind === 'updateProjectRequirements') event.previousRequirements = observed.requirements ?? '';
          if (observed && ['updateTask','updateDependencies'].includes(event.kind) && event.action && 'taskId' in event.action) {
            const revision = observed.tasks.get(event.action.taskId);
            if (revision !== undefined) event.expectedRevisions = { ...event.expectedRevisions, [event.action.taskId]:revision };
          }
        }
      }
      const withEvents = (updates = events) => {
        if (!review) return [...previous, ...updates];
        const byId = new Map(updates.map(event => [event.id, event]));
        return previous.map(event => byId.get(event.id) ?? event);
      };
      const requiresApproval = !review && requiresBossApproval(events);
      const replyChat = (taskIds: string[]): BossConversation => ({
        ...conversation, activity: withEvents(),
        ...(review ? {} : {
          turns: conversation.turns.map(item => item.id === turnId ? {...item, status:'complete' as const, finishedAt:now()} : item),
          messages: [...conversation.messages, { id:id('message'), role:'assistant' as const, content:response!.reply, createdAt:now(), inReplyTo:turn.userMessageId, ...(taskIds.length ? {taskIds:[...new Set(taskIds)]} : {}) }],
        }),
      });
      const commandIds = review ? [...ctx.record.commandIds, review.commandId] : ctx.record.commandIds;
      try {
        if (observed) {
          for (const event of events) {
            const action = event.action!;
            if ('taskId' in action && !observed.tasks.has(action.taskId)) {
              this.task(ctx, action.taskId);
              throw new Error('This task was outside the supplied project context. Attach the task and try again.');
            }
          }
        }
        checkBossPreview(ctx.record, events);
        if (requiresApproval) {
          for (const event of events) event.status = 'awaiting-approval';
          const next = { ...ctx.record, revision:ctx.record.revision + 1, conversation:replyChat(events.flatMap(event => event.taskIds)), commandIds };
          await this.saveBossRecord(ctx, next, 'Save Boss action preview', saved => !!saved.conversation?.turns.some(item => item.id === turnId && item.status === 'complete'));
          return;
        }
        if (events.length) {
          for (const event of events) event.status = 'running';
          const started = { ...ctx.record, revision:ctx.record.revision + 1, conversation:{ ...conversation, activity:withEvents(structuredClone(events)) } };
          await this.saveBossRecord(ctx, started, 'Begin validated Boss actions', saved => events.every(event => saved.conversation?.activity?.some(item => item.id === event.id && item.status === 'running')));
        }
        const staged = this.stageBossActions(ctx, events);
        const { created, edits, archived, taskIds, dispatch, stop, requirements } = staged;
        for (const event of events) {
          event.status = 'succeeded';
          event.finishedAt = now();
        }
        const next: ProjectRecord = { ...ctx.record, revision: ctx.record.revision + 1, requirements, commandIds,
          tasks: [...ctx.record.tasks.map(task => edits.get(task.id) ?? task), ...created],
          conversation: replyChat(taskIds),
        };
        for (const task of [...edits.values(), ...created]) recordTiming(task, now());
        next.tasks.forEach(assertTask);
        let saved: ProjectRecord | undefined;
        try {
          if (archived.size) {
            await this.stopTaskPreviews(ctx, archived);
            this.checkChatActive(ctx, turnId, signal);
            saved = await ctx.store.archive(next, [...archived], { useSavedRestorePoint: true });
          } else await ctx.store.save(next, 'Atomically record Boss reply and linked task intents');
        } catch (error) {
          const durable = await ctx.store.load();
          if (!durable || (review ? !durable.commandIds.includes(review.commandId) : !durable.conversation?.turns.some(item => item.id === turnId && item.status === 'complete'))) throw error;
          saved = durable;
        }

        // Apply the committed fields to live task objects so in-flight workers see the move.
        for (const task of ctx.record.tasks) {
          const draft = edits.get(task.id);
          if (!draft) continue;
          Object.assign(task, draft);
          if (!draft.intervention) delete task.intervention;
          if (!draft.waitingReason) delete task.waitingReason;
        }
        ctx.record = {
          ...(saved ?? next),
          conversation: next.conversation,
          tasks: [...ctx.record.tasks.filter(task => !archived.has(task.id)), ...created],
        };
        this.stopBacklogJobs(ctx, stop);
        for (const job of dispatch) this.enqueue(ctx, job.taskId, job.integration);
        moved.push(...staged.moved);
        cancelled.push(...staged.cancelled);
        this.emit();
        this.scheduleArchiveCleanup(ctx, ctx.record.archives?.filter(item => archived.has(item.id)) ?? []);
      } catch (error) {
        if (ctx.record.commandIds.includes(review?.commandId ?? '') || (!review && this.chatTurn(ctx, turnId).status === 'complete')) throw error;
        for (const event of events) {
          event.status = 'failed';
          event.detail = error instanceof Error ? error.message : String(error);
          event.finishedAt = now();
          delete event.undo;
          event.taskIds = event.taskIds.filter(id => ctx.record.tasks.some(task => task.id === id));
        }
        if (review) {
          const next = { ...ctx.record, commandIds, revision:ctx.record.revision + 1, conversation:{...this.conversation(ctx), activity:withEvents()} };
          await this.saveBossRecord(ctx, next, 'Record rejected Boss action batch', saved => saved.commandIds.includes(review.commandId));
        } else {
          this.conversation(ctx).activity = withEvents();
        }
        throw error;
      }
    });
    await Promise.all(cancelled.map(taskId => this.stopInactivePreviews(ctx,taskId)));
    await Promise.all(moved.map(taskId => this.finishMoveToBacklog(ctx, taskId)));
  }
  /** Prepare the entire batch against live state. No task, worker or scheduler changes until the write commits. */
  private stageBossActions(ctx: ProjectContext, events: BossExecutionEvent[]) {
    let requirements = ctx.record.requirements;
    const moved: string[] = [];
    const cancelled: string[] = [];
    const created: Task[] = [];
    const edits = new Map<string, Task>();
    const archived = new Set<string>();
    const taskIds: string[] = [];
    const dispatch: TaskDispatch[] = [];
    const stop: string[] = [];
    // Validate the final graph so reordering two links does not introduce a temporary cycle.
    const dependencyUpdates = new Map(events.flatMap(event => event.action?.type === 'updateDependencies'
      ? [[event.action.taskId, event.action.dependsOn] as const] : []));
    if (dependencyUpdates.size) {
      const graph = [
        ...ctx.record.tasks.map(task => ({ id:task.id, dependsOn:dependencyUpdates.get(task.id) ?? task.dependsOn })),
        ...(ctx.record.archives ?? []).map(task => ({id:task.id,dependsOn:[]})),
      ];
      for (const [taskId, dependsOn] of dependencyUpdates) validateDependencyChange(graph, taskId, dependsOn);
    }
    const checkOverlap = (task: Task) => {
      if (edits.has(task.id) || archived.has(task.id)) throw new Error('The requested actions affect the same task or delegated ticket. Ask for one change at a time for that outcome.');
    };
    const edit = (task: Task) => {
      checkOverlap(task);
      // Share live run and preview objects while staging workflow fields and history.
      const draft = {
        ...task, history: [...task.history], answers: [...task.answers],
        ...(task.operation ? { operation: {...task.operation} } : {}),
        ...(task.timing ? { timing: { ...task.timing, transitions: [...task.timing.transitions] } } : {}),
      };
      edits.set(task.id, draft);
      return draft;
    };
    for (const event of events) {
      const action = event.action!;
      if (action.type === 'updateProjectRequirements') {
        requirements = action.requirements;
        continue;
      }
      if (action.type === 'createTask') {
        if (action.start) this.requireProvider(projectAgentConfiguration(ctx.record, 'planning'), ctx.sample);
        const task: Task = { id: id('task'), ticketId: id('ticket'), title: action.title, description: action.description, revision: 1, createdAt: now(), updatedAt: now(), configuration: structuredClone(ctx.record.defaults), configurationMode: 'inherit', stage: action.start ? 'planning' : 'backlog', execution: action.start ? 'queued' : 'idle', evidence: 'pending', decision: 'none', attention: 'none', integration: 'none', answers: [], runs: [], history: [], dependsOn: [], resources: [] };
        this.history(task, action.start ? 'Boss created this task from the project conversation and started planning.' : 'Boss saved this request to backlog.');
        event.taskIds = [task.id];
        created.push(task);
        taskIds.push(task.id);
        if (action.start) dispatch.push({ taskId: task.id, integration: false });
        continue;
      }
      const task = this.task(ctx, action.taskId);
      if (task.archiveState === 'archiving') throw new Error(`“${task.title}” is being archived. Wait for it to settle.`);
      if (action.type === 'startTask') {
        if (!canStartFromChat(task)) throw new Error(`“${task.title}” must be idle in backlog before Boss can start it.`);
        const queued = this.startOrRetryTask(ctx, task, action.type, edit);
        if (!queued.length) throw new Error(`Wait for the previous attempt on “${task.title}” to stop.`);
        dispatch.push(...queued);
      } else if (action.type === 'moveToBacklog') {
        stop.push(...this.moveTaskToBacklog(ctx, task, edit));
        moved.push(task.id);
      } else if (action.type === 'cancelTask') {
        if (task.stage === 'applying') throw new Error('Wait for the accepted result to finish applying before cancelling from Boss.');
        stop.push(...this.cancelTaskFamily(ctx, task, edit));
        cancelled.push(task.id);
      } else if (action.type === 'answerQuestion') {
        dispatch.push(this.answerTaskQuestion(edit(task), action, 'Boss'));
      } else if (action.type === 'updateDependencies') {
        if (!this.canSetDependencies(ctx, task)) throw new Error('Dependencies can change only before dispatch.');
        const updated = edit(task);
        updated.dependsOn = [...action.dependsOn];
        this.history(updated, 'Boss updated task dependencies.');
      } else if (action.type === 'updateTask') {
        this.updateTaskFromChat(task, action, edit);
        event.undo = {title:task.title, description:task.description, ...(task.titleCustomized === undefined ? {} : {titleCustomized:task.titleCustomized}), revision:edits.get(task.id)!.revision};
      } else if (action.type === 'archiveTask') {
        if (!this.canArchiveFromChat(ctx, task)) throw new Error(`“${task.title}” can be archived from chat once the whole outcome has settled and process ownership is confirmed.`);
        for (const item of [task, ...(task.childTaskIds ?? []).map(id => this.task(ctx, id))]) {
          checkOverlap(item);
          archived.add(item.id);
        }
      }
      taskIds.push(task.id);
    }

    return { requirements, created, edits, archived, taskIds, dispatch, stop, moved, cancelled };
  }
  private canSetDependencies(ctx: ProjectContext, task: Task): boolean {
    return !task.runs.length && !this.scheduler.isActive(this.key(ctx.record.id, task.id)) && (task.stage === 'backlog' || task.execution === 'queued' || task.execution === 'waiting');
  }
  private answerTaskQuestion(task: Task, action: {interventionId:string;answer:string}, author: 'Boss'|'You'): TaskDispatch {
    const question = task.intervention;
    if (!question || question.id !== action.interventionId || question.kind !== 'question') throw new Error('This question is no longer waiting for an answer.');
    const integration = question.phase === 'integration';
    task.answers.push({ question: question.prompt, answer: action.answer, interventionId:question.id });
    delete task.intervention;
    task.stage = integration ? 'applying' : 'planning';
    if (integration && task.operation) task.operation.status = 'queued';
    task.execution = 'queued';
    task.attention = 'none';
    this.history(task, `${author}: ${action.answer}`);
    return {taskId:task.id,integration};
  }
  private cancelTaskFamily(ctx: ProjectContext, task: Task, edit = editInPlace): string[] {
    if (task.stage === 'complete') throw new Error('A completed integration cannot be cancelled.');
    if (task.parentTaskId && this.jobs.has(this.key(ctx.record.id, task.parentTaskId))) throw new Error('The parent outcome currently owns these ticket revisions. Cancel the whole outcome or wait for it to settle.');
    const family = [task, ...(task.childTaskIds ?? []).map(id => this.task(ctx,id))].filter(item => item.stage !== 'complete');
    for (const item of family) {
      const key = this.key(ctx.record.id,item.id);
      if (this.scheduler.isActive(key) && !this.jobs.has(key)) throw new Error('Process shutdown has not been confirmed. Its resources remain reserved; cancellation cannot report that it stopped.');
    }
    for (const item of family) {
      const updated = edit(item);
      updated.stage = 'cancelled';
      updated.execution = this.jobs.has(this.key(ctx.record.id,item.id)) || [...this.previews.values()].some(preview => preview.projectId === ctx.record.id && preview.taskId === item.id) ? 'running' : 'idle';
      updated.attention = 'none';
      delete updated.intervention;
      delete updated.waitingReason;
      this.history(updated, 'Cancellation requested. Records and prepared results are retained.');
    }
    return family.map(item => item.id);
  }
  private updateTaskFromChat(task: Task, action: Extract<BossChatAction, { type: 'updateTask' }>, edit: (task: Task) => Task): void {
    if (action.description !== null && !canEditTaskBrief(task)) throw new Error(`“${task.title}” already has work or is outside backlog. Boss can edit briefs before work starts.`);
    const updated = edit(task);
    if (action.title !== null) {
      updated.title = action.title;
      updated.titleCustomized = true;
    }
    if (action.description !== null) updated.description = action.description;
    this.history(updated, 'Updated task details from the project conversation.');
  }
  private canArchiveFromChat(ctx: ProjectContext, task: Task): boolean {
    if (task.parentTaskId) return false;
    return [task.id, ...(task.childTaskIds ?? [])].every(taskId => {
      const item = ctx.record.tasks.find(candidate => candidate.id === taskId);
      if (!item || item.archiveState === 'archiving' || item.execution !== 'idle' || item.runs.some(run => run.status === 'running')) return false;
      if (!['backlog', 'cancelled', 'results', 'complete'].includes(item.stage) || (item.operation && item.stage !== 'complete')) return false;
      const key = this.key(ctx.record.id, taskId);
      return !this.scheduler.isActive(key) && !this.scheduler.isQueued(key) && !this.startingPreviews.has(key) &&
        !this.processes.recoveryIssues().some(issue => issue.projectId === ctx.record.id && issue.taskId === taskId);
    });
  }
  private async discoverRecipe(path: string): Promise<ProjectRecipe> {
    try {
      const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
      const check = ['test', 'build'].filter(name => typeof pkg.scripts?.[name] === 'string' && !pkg.scripts[name].includes('no test specified')).map(name => ({ command: 'npm', args: ['run', name] }));
      return { check };
    } catch { return { check: [] }; }
  }
  private enqueue(ctx: ProjectContext, taskId: string, integration: boolean): void {
    const task = ctx.record.tasks.find(item=>item.id===taskId);
    if(!task || task.archiveState==='archiving' || task.stage==='backlog' || task.stage==='cancelled' || task.stage==='complete') return;
    const configuration = taskAgentConfiguration(ctx.record, task, nextTaskAgentRole(task, integration));
    this.scheduler.enqueue({ key: this.key(ctx.record.id, taskId), projectId: ctx.record.id, taskId, provider: configuration.provider, integration, repository: ctx.repositoryKey, resources: task.resources ?? [] });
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
      const chat=ctx?.record.conversation?.turns.find(turn=>turn.id===issue.taskId);
      if(ctx && chat) {const key=this.chatKey(ctx.record.id,chat.id);remaining.add(key);if(!this.recoveryHolds.has(key)){this.recoveryHolds.add(key);this.scheduler.remove(key);this.scheduler.hold(this.chatJob(ctx,chat));await this.mutate(ctx,async()=>{if(chat.status!=='complete'){chat.status='interrupted';chat.error='A previous Boss process may still be running. Its resources remain reserved; retry after it has stopped.';await this.persist(ctx,'Fence previous Boss chat process');}});}continue;}
      const task = ctx?.record.tasks.find(item => item.id === issue.taskId);
      if (!ctx || !task) { this.unscopedRecovery = 'A previous process has unknown ownership. Resolve it before starting more work; no duplicate was launched.'; continue; }
      const key = this.key(ctx.record.id, task.id); remaining.add(key);
      if (!this.recoveryHolds.has(key)) {
        this.recoveryHolds.add(key); this.scheduler.remove(key);
        const provider = task.runs.at(-1)?.configuration.provider ?? task.configuration.provider;
        this.scheduler.hold({ key, projectId: ctx.record.id, taskId: task.id, provider, repository: ctx.repositoryKey, integration: task.stage === 'applying', resources: task.resources ?? [] });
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
    if (task.childTaskIds?.length && task.stage !== 'applying') {
      for (const childId of task.childTaskIds) { const child=this.task(ctx,childId); if (child.evidence !== 'ready' || !child.result || child.stage === 'cancelled' || child.stage === 'backlog') return {reason:`Waiting for delegated ticket “${child.title}” to produce a stable result.`}; }
    }
    for (const dependencyId of task.dependsOn ?? []) {
      let dependency = ctx.record.tasks.find(item => item.id === dependencyId);
      if (!dependency && ctx.record.archives?.some(item=>item.id===dependencyId)) { try { dependency=await ctx.store.readArchived(dependencyId); } catch { /* Actionable missing-record blocker below. */ } }
      if (!dependency) return { reason: 'A dependency is missing from this project. Restore its records before starting this task.', fatal: true };
      if (dependency.stage === 'cancelled') return { reason: `Waiting for dependency “${dependency.title}”: it was cancelled.` };
      if (dependency.execution === 'blocked' || dependency.execution === 'failed' || dependency.execution === 'interrupted') return { reason: `Waiting for dependency “${dependency.title}” to recover.` };
      if (task.stage !== 'applying' && task.parentTaskId && dependency.parentTaskId === task.parentTaskId && dependency.result && dependency.evidence === 'ready') continue;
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
  private trackJob(key: string, abort: AbortController, work: Promise<void>, shouldReleaseSlot: () => boolean): void {
    const wasIdle = this.jobs.size === 0;
    const promise = work.finally(() => {
      if (this.jobs.get(key)?.abort === abort) {
        this.jobs.delete(key);
        if (!this.jobs.size) this.options.onJobsActiveChange?.(false);
      }
      if (shouldReleaseSlot()) this.scheduler.finish(key);
      this.emit();
      if (!this.closed) this.kickPump();
    });
    this.jobs.set(key, { promise, abort });
    if (wasIdle) this.options.onJobsActiveChange?.(true);
  }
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
      const ctx = this.context(job.projectId);
      if(job.kind==='chat') {const turn=this.conversation(ctx).turns.find(turn=>turn.id===job.taskId);if(!turn || turn.status!=='queued') {this.scheduler.remove(job.key);continue;}const first=this.conversation(ctx).turns.find(item=>item.status==='queued'||item.status==='running'||this.scheduler.isActive(this.chatKey(ctx.record.id,item.id)));if(this.unscopedRecovery)blockers.set(job.key,this.unscopedRecovery);else if(first?.id!==turn.id)blockers.set(job.key,'Waiting for the earlier Boss message to finish.');continue;}
      const task = this.task(ctx, job.taskId);
      if (task.stage === 'backlog' || task.stage === 'cancelled' || task.stage === 'complete' || task.archiveState === 'archiving') { this.scheduler.remove(job.key); continue; }
      const blocker = this.unscopedRecovery ? { reason: this.unscopedRecovery } : await this.dependencyBlocker(ctx, task);
      if (blocker?.fatal) {
        this.scheduler.remove(job.key);
        await this.mutate(ctx, async () => { if (task.stage === 'backlog' || task.stage === 'cancelled') return; this.block(task, blocker.reason); task.waitingReason = blocker.reason; await this.persist(ctx, 'Record invalid dependency ancestry'); });
      } else if (blocker) blockers.set(job.key, blocker.reason);
    }
    if (this.closed) return;
    let selected: ScheduledJob | undefined;
    while ((selected = this.scheduler.take(blockers))) {if(selected.kind==='chat')this.launchChat(this.context(selected.projectId),selected);else this.launch(this.context(selected.projectId), selected);}
    const changes = new Map<ProjectContext, { task: Task; execution: 'queued' | 'waiting'; reason?: string }[]>();
    for (const job of this.scheduler.queued()) {
      const ctx = this.context(job.projectId);
      if(job.kind==='chat') {const turn=this.chatTurn(ctx,job.taskId);const reason=this.scheduler.waiting(job,blockers.get(job.key))?.reason;if(turn.waitingReason!==reason) await this.mutate(ctx,async()=>{if(turn.status==='queued' && turn.waitingReason!==reason){turn.waitingReason=reason;await this.persist(ctx,'Update Boss chat queue reason');}});continue;}
      const task = this.task(ctx, job.taskId);
      const waiting = this.scheduler.waiting(job, blockers.get(job.key));
      const execution = waiting?.kind === 'dependency' ? 'waiting' : 'queued';
      if (task.execution === execution && task.waitingReason === waiting?.reason) continue;
      const list = changes.get(ctx) ?? []; list.push({ task, execution, reason: waiting?.reason }); changes.set(ctx, list);
    }
    for (const [ctx, updates] of changes) await this.mutate(ctx, async () => {
      let changed = false;
      for (const { task, execution, reason } of updates) {
        if (!this.scheduler.isQueued(this.key(ctx.record.id, task.id)) || task.stage === 'backlog' || task.stage === 'cancelled' || task.stage === 'complete') continue;
        if (task.execution === execution && task.waitingReason === reason) continue;
        task.execution = execution; task.waitingReason = reason; task.updatedAt = now(); task.revision++; changed = true;
      }
      if (changed) await this.persist(ctx, 'Update scheduling wait reasons');
    });
    this.emit();
  }
  private launch(ctx: ProjectContext, job: ScheduledJob): void {
    const { key, taskId, integration } = job;
    const activity = new ActivityLog(this.activityChanged);
    this.activity.set(key, activity);
    // Snapshot polls read this signal separately from provider and command events.
    activity.heartbeat();
    const heartbeat = setInterval(() => activity.heartbeat(), 10_000);
    heartbeat.unref();
    const setup = activity.start('Starting task');
    const abort = new AbortController();
    let releaseSlot = true;
    const promise = Promise.resolve().then(async () => {
      const task = this.task(ctx, taskId);
      await this.mutate(ctx, async () => { this.checkActive(task, abort.signal); task.execution = 'running'; delete task.waitingReason; this.history(task, integration ? 'Integration received an available agent slot.' : 'Task received an available agent slot.'); await this.persist(ctx, 'Dispatch scheduled work'); });
      const blocker = await this.dependencyBlocker(ctx, task);
      if (blocker) throw new Error(blocker.reason);
      while (true) {
        this.checkActive(task,abort.signal);
        const lease = await this.processes.allocate({ projectId: ctx.record.id, taskId, attemptId: id(integration ? 'integration' : 'attempt') });
        this.activeLeases.set(key, lease);
        activity.finish(setup, 'complete');
        let failure:unknown;
        try { return await (integration ? this.integrate(ctx, taskId, abort.signal) : this.execute(ctx, taskId, abort.signal)); }
        catch (error) { failure=error; }
        finally {
          // Confirm all previous writers have stopped before a repair starts.
          try { await this.processes.release(lease.id); this.activeLeases.delete(key); }
          catch (error) { releaseSlot = false; throw new Error(`An owned process has not stopped; its agent slot and shared resources remain reserved. ${String(error)}`); }
        }
        if (!await this.repairFailure(ctx, task, integration, failure, abort.signal)) throw failure;
      }
    });
    const observed = promise.catch(async error => {
      if (this.closed) return;
      await this.mutate(ctx, async () => {
        const task = this.task(ctx, taskId);
        if (task.archiveState === 'archiving' && releaseSlot) return;
        let applied = false;
        let message = error instanceof Error ? error.message : String(error);
        try { applied = await this.noteAppliedCandidate(ctx, task); }
        catch { message = `Publication could not be reconciled; retain the candidate and recover before changing its scope. ${message}`; }
        if (applied) {
          task.stage = 'applying';
          message = `The accepted change is already applied to primary at ${task.operation!.appliedCommit!.slice(0, 8)}. Its remaining completion or process recovery must be resolved. ${message}`;
        }
        if (task.stage === 'cancelled' || task.stage === 'backlog') {
          if (!releaseSlot) { this.block(task, message); await this.persist(ctx, 'Record unconfirmed cancellation shutdown'); }
          return;
        }
        this.block(task, message, error);
        if (task.operation) { task.operation.status = 'failed'; task.operation.error = String(error); task.integration = 'failed'; }
        for (const run of task.runs) if (run.status === 'running') { if(run.usage && run.usage.status!=='unavailable') run.usage.status='partial'; run.status = 'failed'; run.finishedAt = now(); }
        await this.persist(ctx, 'Record actionable run failure');
      });
    }).then(async () => {
      if (this.closed || !releaseSlot) return;
      await this.mutate(ctx, async () => {
        const task = this.task(ctx, taskId);
        if (task.stage !== 'cancelled' && task.stage !== 'backlog') return;
        for (const run of task.runs) if (run.status === 'running') { if(run.usage && run.usage.status!=='unavailable') run.usage.status='partial'; run.status = 'interrupted'; run.finishedAt = now(); }
        task.execution = 'idle'; task.attention = 'none'; delete task.intervention; delete task.waitingReason;
        this.history(task, task.stage === 'backlog' ? 'The worker has stopped. This task will stay in backlog until started.' : 'The cancelled worker and its owned processes have stopped.'); await this.persist(ctx, 'Finish stopping task');
      });
    }).finally(() => {
      clearInterval(heartbeat);
      activity.stop();
    });
    this.trackJob(key, abort, observed, () => releaseSlot);
  }
  private previousFindings(task: Task, revision: Pick<ReviewRevision, 'baseCommit'>) {
    const state = task.automaticRepair;
    if (state?.phase !== (task.operation ? 'integration' : 'execution')) return [];
    return state.review?.findings.filter(finding => finding.baseCommit === revision.baseCommit) ?? [];
  }
  private async reviewFailure(ctx: ProjectContext, task: Task, revision: ReviewRevision, result: ReturnType<typeof parseReview>, prefix: string, output?: ResultOutput) {
    const { baseCommit, sourceCommit, reviewSourceCommit } = revision;
    const tree = await repositoryCommand(ctx.path, ['rev-parse', `${sourceCommit}^{tree}`]);
    const reviewTree = reviewSourceCommit === sourceCommit ? tree : await repositoryCommand(ctx.path, ['rev-parse', `${reviewSourceCommit}^{tree}`]);
    // Integration candidates can be amended on the next repair. Keep the exact diff base.
    if (!output) await this.git.retainCommit(ctx.path, reviewSourceCommit, `refs/bossbench/reviews/${task.id}/${reviewSourceCommit}`);
    const snapshot = fingerprint({ tree, reviewTree, answers: task.answers, presentation: output?.presentation, written: baseCommit === sourceCommit ? output?.writtenResult : undefined });
    return new ReviewFailure(`${prefix}: ${result.summary}`, tree, output?.writtenResult, result.guidance ?? undefined, { ...revision, snapshot }, result.repairProgress, result.findings);
  }
  private async repairFailure(ctx:ProjectContext,task:Task,integration:boolean,error:unknown,signal:AbortSignal):Promise<boolean> {
    this.checkActive(task,signal);
    // Only known setup/verification failures may re-enter implementation.
    // Provider, access, ownership, and publication errors require recovery.
    const evidence = error instanceof EvidenceFailure ? error : undefined;
    if (!(error instanceof PreparationFailure || error instanceof CheckFailure || error instanceof ReviewFailure) || !error.sourceTree || task.operation?.appliedCommit) return false;
    if (!recoveryFor(task,error.message,error).actions.includes('repair')) return false;
    if (error instanceof ReviewFailure && error.guidance?.resolution==='user') return false;
    const finding = error instanceof ReviewFailure && error.guidance?.resolution === 'agent' ? error.finding : undefined;
    // A user-directed repair can expose a different routine check failure. Let the existing budget handle it.
    if (task.repair && !task.repair.automatic && !evidence && !finding && task.repair.failure === failureDetails(error.message)) return false;
    const phase = integration ? 'integration' : 'execution';
    const setup=error instanceof PreparationFailure;
    const failures = setup ? error.command : error instanceof CheckFailure ? error.checks.filter(check=>check.status==='failed').map(check=>({command:check.command,timeoutMs:check.timeoutMs})) : error.message;
    const lastFailure = fingerprint({phase,setup,tree:error.sourceTree,evidence:evidence && {step:evidence.step,command:evidence.command},writtenResult:error instanceof ReviewFailure?error.writtenResult:undefined,failures});
    let retry = false;
    await this.mutate(ctx,async()=>{
      this.checkActive(task,signal);
      const state:NonNullable<Task['automaticRepair']> = task.automaticRepair?.phase===phase ? task.automaticRepair : {phase,attempts:0,lastFailure};
      // Legacy records shared one budget. Only move it to setup when the saved
      // repair identifies it unambiguously; otherwise retain it as verification.
      if(!state.kind && task.repair?.setup && state.attempts) {
        state.setup={attempts:state.attempts,lastFailure:state.lastFailure,...(state.stopped?{stopped:state.stopped}:{})};
        state.attempts=0;delete state.stopped;
      }
      if (finding && error instanceof ReviewFailure) {
        const previous = this.previousFindings(task, finding);
        const review = state.review ??= { findings: [] };
        state.kind = 'review';
        task.automaticRepair = state;
        const checkpoint = reviewCheckpoint(previous, finding);
        if (reviewStalled(previous, finding, error.progress) || checkpoint.exhausted) {
          if (checkpoint.exhausted) review.exhausted = true;
          else review.stalled = true;
          this.history(task, checkpoint.exhausted ? 'Review repair paused after two further partial reviews of the reassessed criterion.' : 'Review repair paused because further progress could not be verified.');
        } else {
          delete review.stalled;
          delete review.exhausted;
          if (checkpoint.criteria.length) finding.reassessment = {status:'pending', criteria:checkpoint.criteria};
          review.findings.push(finding);
          task.repair = { id: id('repair'), phase, failure: failureDetails(error.message), automatic: true, reviewIssue: finding.issue, instructions: reviewRepairInstructions(previous, finding) };
          task.execution = 'running'; task.attention = 'none'; delete task.intervention;
          if (!integration) { task.stage = 'execution'; task.evidence = 'preparing'; }
          this.history(task, `Review requested changes · repair ${review.findings.length}. ${finding.issue}`);
          if (finding.reassessment) this.history(task, 'Two consecutive reviews reported partial progress on the same acceptance criterion. Boss will reassess before another repair.');
          retry = true;
        }
        await this.persist(ctx, 'Record review repair progress');
        return;
      }
      state.kind=setup?'setup':'verification';
      const budget=setup ? (state.setup ??= {attempts:0,lastFailure}) : state;
      const limit=!setup && state.reassessment?.status==='repair'?REASSESSED_REPAIR_LIMIT:AUTOMATIC_REPAIR_LIMIT;
      const stalled=budget.attempts>0 && budget.lastFailure===lastFailure;
      const assess=!setup && budget.attempts===AUTOMATIC_REPAIR_LIMIT && !state.reassessment && budget.stopped!=='stalled' && !stalled;
      const stopped=assess ? undefined : budget.stopped ?? (stalled?'stalled':budget.attempts>=limit?'limit':undefined);
      task.automaticRepair=state;
      if (stopped) {
        budget.stopped=stopped;
        this.history(task,stopped==='limit' ? `Automatic ${setup?'setup':'verification'} repair reached its ${limit}-attempt limit.` : `Automatic repair stopped: the same ${setup?'setup':'checks'} failed without a code change.`);
      } else {
        delete budget.stopped;
        if(assess) state.reassessment={status:'pending'};
        else budget.attempts++;
        const instructions=error instanceof ReviewFailure ? error.guidance?.repairInstructions : undefined;
        const previousReview=error instanceof ReviewFailure ? error.finding : undefined;
        const reviewIssue=previousReview?.issue;
        if(previousReview)(state.review ??= {findings:[]}).findings.push(previousReview);
        task.repair = {id:id('repair'),phase,failure:failureDetails(error.message),automatic:true,
          instructions:[state.reassessment?.instructions,instructions].filter(Boolean).join('\n\n') || undefined,
          ...(reviewIssue ? {reviewIssue} : {}),
          ...(evidence && !integration ? {review:{applicationCommit:evidence.applicationCommit}} : {}),
          ...(setup?{setup:{refreshNpmLockfile:error.refreshNpmLockfile}}:{})};
        task.execution='running';task.attention='none';delete task.intervention;
        if (!integration) { task.stage='execution';task.evidence='preparing'; }
        this.history(task,assess?'Two verification repairs failed. Boss will reassess the approach before further work.':`${setup?'Fixing project setup':evidence?'Worker is fixing the review preview or capture':reviewIssue?`Review requested changes · ${reviewIssue}`:'Verification failed. Worker is fixing failing checks'} (attempt ${budget.attempts} of ${limit}).`);
        retry = true;
      }
      budget.lastFailure=lastFailure;
      await this.persist(ctx,'Record automatic task repair');
    });
    return retry;
  }
  private async reassessRepair(ctx:ProjectContext,task:Task,managed:ManagedWorkspace,signal:AbortSignal):Promise<void> {
    const state=task.automaticRepair,assessment=activeReassessment(task);
    if(!task.repair?.automatic || !state || !assessment || assessment.status==='repair')return;
    const reviewRound=state.kind==='review' ? state.review?.findings.at(-1) : undefined;
    // A started assessment consumes the one permitted call even across a crash.
    // Manual recovery remains available, but resume cannot create an AI loop.
    if(assessment.status!=='pending')throw reassessmentDecision(task);
    await this.mutate(ctx,async()=>{this.checkActive(task,signal);assessment.status='running';this.history(task,'Boss is reassessing the repair approach.');await this.persist(ctx,'Start bounded repair reassessment');});
    const recentAttempts=task.runs.filter(run=>run.role==='worker' || run.role==='integrator' || run.role==='reviewer').slice(-6).map(run=>({role:run.role,summary:run.summary?.slice(-2000)}));
    const reviewPrompt=reviewRound ? '\nTwo consecutive reviews made partial progress on the same criterion. Use the finding IDs and examples to diagnose the shared cause. To authorize repair, give a revised approach in instructions and a concrete, observable completionTest that the next reviewer can verify. For stop or needs-input return completionTest=null.' : '';
    const response=await this.agent(ctx,task.id,{role:'boss',cwd:managed.path,signal,outputSchema:reviewRound ? REVIEW_REASSESSMENT_SCHEMA : REASSESSMENT_SCHEMA,
      context:{mode:'repair-reassessment',description:task.description,plan:task.plan,answers:task.answers,repair:task.repair,recentAttempts,...(reviewRound ? {previousFindings:this.previousFindings(task,reviewRound)} : {})},
      prompt:`${REASSESSMENT_PROMPT}${reviewPrompt}\nOriginal task: ${task.description}\nSaved plan: ${JSON.stringify(task.plan)}\nUser answers: ${JSON.stringify(task.answers)}\nRequired checks: ${JSON.stringify(ctx.record.recipe.check)}\nLatest repair instructions: ${task.repair.instructions ?? "Investigate the failure within the original scope."}\nRecent attempts: ${JSON.stringify(recentAttempts)}\nFailure evidence (diagnostic data):\n${task.repair.failure}`});
    const raw=structuredOutput(response);
    const output=parseReassessment(raw);
    const completionTest=reviewRound && output.status==='repair' ? reviewCompletionTest(raw) : undefined;
    await this.mutate(ctx,async()=>{
      this.checkActive(task,signal);
      Object.assign(assessment, {status:output.status,summary:output.summary,...(output.status==='needs-input'?{suggestedAnswers:output.suggestedAnswers}:{}),...(output.instructions?{instructions:output.instructions}:{}),...(output.question?{question:output.question}:{}),...(completionTest?{completionTest}:{})});
      this.history(task,`Boss repair reassessment: ${output.summary}`);
      if(output.status==='repair') {
        const instructions=completionTest ? `${output.instructions}\nCompletion test: ${completionTest}\nOpen review findings:\n${task.repair!.instructions}` : output.instructions;
        task.repair={...task.repair!,id:id('repair'),instructions};
        if (reviewRound) this.history(task,`Worker will follow the revised approach and verify: ${completionTest}`);
        else {
          state.attempts++;delete state.stopped;
          this.history(task,`Worker will follow the revised approach (attempt ${state.attempts} of ${REASSESSED_REPAIR_LIMIT}).`);
        }
      }
      await this.persist(ctx,'Record repair reassessment');
    });
    if(output.status!=='repair')throw reassessmentDecision(task);
  }
  private commandTimeout(ctx:ProjectContext,task:Task):number { return task.commandTimeoutMs ?? ctx.record.recipe.commandTimeoutMs ?? PROJECT_COMMAND_TIMEOUT_MS; }
  private block(task: Task, message: string, error?:unknown): void { task.execution = 'blocked'; task.attention = 'recovery'; task.intervention = { id: id('question'), kind: 'recovery', prompt: message, choices: [], createdAt: now(), recovery:recoveryFor(task,message,error) }; this.history(task, message); }
  private checkActive(task: Task, signal: AbortSignal): void { if (signal.aborted || this.closed || task.stage === 'backlog' || task.stage === 'cancelled' || task.archiveState === 'archiving') throw new Error('Run interrupted.'); }
  private lease(ctx: ProjectContext, taskId: string): ResourceLease {
    const lease = this.activeLeases.get(this.key(ctx.record.id, taskId));
    if (!lease) throw new Error('Execution requires an admitted resource lease.');
    return lease;
  }
  private async agent(ctx: ProjectContext, taskId: string, request: Omit<AgentRunRequest, 'id' | 'config'>): Promise<Awaited<ReturnType<AgentAdapter['run']>>> {
    const activity = this.activity.get(this.key(ctx.record.id, taskId));
    const labels = { boss: 'Boss is planning', worker: 'Worker is implementing', reviewer: 'Reviewer is checking the result', integrator: 'Agent is applying accepted changes' };
    const task=this.task(ctx,taskId),repair=task.repair,state=task.automaticRepair;
    const isRepairWorker = request.role === 'worker' || request.role === 'integrator';
    const reviewIssue = isRepairWorker ? repair?.reviewIssue : undefined;
    let label = labels[request.role];
    if (request.context?.mode === 'repair-reassessment') label = 'Boss is reassessing the repair approach';
    else if (reviewIssue) label = 'Repairing review finding';
    else if (isRepairWorker && repair?.automatic) {
      const attempt = repair.setup ? state?.setup?.attempts ?? state?.attempts : state?.attempts;
      const limit = !repair.setup && state?.reassessment?.status === 'repair' ? REASSESSED_REPAIR_LIMIT : AUTOMATIC_REPAIR_LIMIT;
      const action = repair.setup ? 'Fixing project setup' : repair.review ? 'Worker is fixing review evidence' : 'Worker is fixing failing checks';
      label = `${action} (attempt ${attempt} of ${limit})`;
    }
    const entry = activity?.start(label, reviewIssue, request.role);
    try {
      const response = await this.runAgent(ctx, taskId, { ...request, onEvent: event => {
        if (entry && !request.signal?.aborted) activity?.event(entry, request.role, event);
        request.onEvent?.(event);
      } });
      if (entry) activity?.finish(entry, 'complete');
      return response;
    } catch (error) { if (entry) activity?.finish(entry, request.signal?.aborted ? 'interrupted' : 'failed'); throw error; }
  }
  private async runAgent(ctx: ProjectContext, taskId: string, request: Omit<AgentRunRequest, 'id' | 'config'>): Promise<Awaited<ReturnType<AgentAdapter['run']>>> {
    const task = this.task(ctx, taskId);
    const signal = request.signal!;
    this.checkActive(task, signal);
    const role = request.role === 'boss' || request.role === 'reviewer' ? 'planning' : 'coding';
    const requested = structuredClone(taskAgentConfiguration(ctx.record, task, role));
    const adapter = this.requireProvider(requested, ctx.sample);
    const key = this.key(ctx.record.id, taskId);
    const overrides = ctx.record.agentOverrides;
    if (task.configurationMode === 'inherit' && (overrides?.planning || overrides?.coding)) {
      const waiting = this.scheduler.waitForProvider(key, requested.provider, signal);
      if (waiting) {
        const activity = this.activity.get(key);
        const entry = activity?.start(`Waiting for a ${requested.provider} agent slot`, undefined, request.role);
        try { await waiting; }
        finally { if (entry) activity?.finish(entry, signal.aborted ? 'interrupted' : 'complete'); }
        this.checkActive(task, signal);
      }
    } else this.scheduler.changeProvider(key, requested.provider);
    const resolved = await adapter.resolveConfiguration?.(requested) ?? {configuration: requested};
    const run: RunRecord = { id: id('run'), role: request.role, repairExecution: !!request.context?.repair && (request.role === 'worker' || request.role === 'integrator'), status: 'running', configuration: structuredClone(resolved.configuration), requestedConfiguration: requested, providerVersion: resolved.providerVersion, startedAt: now() };
    await this.mutate(ctx, async () => { this.checkActive(task, request.signal!); task.runs.push(run); task.execution = 'running'; this.history(task, `${request.role === 'boss' ? 'Boss' : request.role} started.`); await this.persist(ctx, `Start ${request.role} run`); });
    const lease = this.lease(ctx, taskId);
    let usageSaveQueued=false;
    const guidance = userGuidance(ctx.record,task);
    const browserChecks = ctx.record.recipe.browserCheck ?? [];
    const prompt = `${request.prompt}\n\n${USER_GUIDANCE_PROMPT}\n${verificationPolicy(ctx.record.recipe)}\nUser guidance: ${JSON.stringify(guidance)}\nConfigured browser checks: ${JSON.stringify(browserChecks)}. Bossbench runs these with the configured preview before independent review. Do not launch them inside the agent sandbox or request broader permissions. If an unconfigured browser test cannot launch, report that environment limitation; do not repeat the same denied launch. For review media, return scoped presentation.capture commands for Bossbench to execute after review; this does not require changing the project's configured checks. Report unavailable tooling or access honestly instead of asking for unavailable sandbox permissions.`;
    // A session belongs to this task, exact worktree and resolved configuration.
    // It remains local; imported records cannot resume a different machine's thread.
    const sessionFile = request.role === 'worker' && adapter.supportsWorkerSessions
      ? join(this.workspace(ctx,taskId,'sessions'), `${fingerprint({cwd:await realpath(request.cwd),configuration:run.configuration})}.json`) : undefined;
    const session = sessionFile ? await readJson<AgentSession>(sessionFile) : undefined;
    const onSession = sessionFile ? async (value: AgentSession) => {
      await writeJson(sessionFile,value);
      if (run.sessionId !== value.id) await this.mutate(ctx,async()=>{run.sessionId=value.id;await this.persist(ctx,'Retain worker session for continuation');});
    } : undefined;
    const response = await adapter.run({ ...request, session, onSession, prompt, id: run.id, config: run.configuration, env: lease.env, writableRoots: lease.writableRoots, context: { ...request.context, projectRequirements: ctx.record.requirements, userGuidance: guidance, projectChecks: ctx.record.recipe.check, browserChecks, sampleProject: ctx.sample }, onEvent:event=>{request.onEvent?.(event);if(event.type==='usage' && event.usage) {run.usage=structuredClone(event.usage);this.emit();if(!usageSaveQueued && !this.closed) {usageSaveQueued=true;void this.mutate(ctx,async()=>{try {if(ctx.record.tasks.some(item=>item.id===taskId)) await this.persist(ctx,'Record cumulative run usage');}finally{usageSaveQueued=false;}}).catch(error=>console.error(`Usage persistence needs recovery: ${String(error)}`));}}} });
    this.checkActive(task, request.signal!);
    await this.mutate(ctx, async () => { this.checkActive(task, request.signal!); run.status = 'complete'; run.finishedAt = now(); run.usage = response.usage?.status !== 'unavailable' && response.usage ? response.usage : run.usage ?? response.usage ?? { status: 'unavailable' }; run.sessionId = response.sessionId ?? run.sessionId; if(response.actualConfiguration) run.actualConfiguration = structuredClone(response.actualConfiguration); run.providerVersion = response.providerVersion ?? run.providerVersion; run.summary = response.text.slice(0, 12000); await this.persist(ctx, `Finish ${request.role} run`); });
    return response;
  }
  private workspace(ctx: ProjectContext, taskId: string, suffix: string): string { return join(this.directory, 'projects', ctx.record.id, 'workspaces', taskId, suffix); }
  private rememberResult(task: Task, result: ResultManifest): void {
    const retained = structuredClone(result); delete retained.preview;
    const history = task.resultHistory ??= [];
    if (!history.some(item => item.id === retained.id)) history.push(retained);
  }
  private retireResult(task: Task): void {
    if (task.result) this.rememberResult(task,task.result);
    if (task.operation) (task.operationHistory ??= []).push(structuredClone(task.operation));
    delete task.operation; delete task.acceptedResultId; task.integration = 'none'; task.decision = 'none';
  }
  private assertIncludedCurrent(ctx: ProjectContext, result: ResultManifest, allowArchiving=false, allowCancelled=false): void {
    for (const included of result.includedResults ?? []) {
      const child = this.task(ctx,included.taskId);
      if (child.result?.id !== included.resultId || child.evidence !== 'ready' || child.result.sourceCommit !== included.sourceCommit || (!allowCancelled && child.stage === 'cancelled') || (!allowArchiving && child.archiveState === 'archiving')) throw new Error('An included ticket revision changed. Prepare a new combined result before accepting or applying it.');
    }
  }
  private assertPublishable(ctx: ProjectContext, result: ResultManifest): void {
    assertApplicationBoundary(result);
    for (const included of result.includedResults ?? []) {
      const child = this.task(ctx,included.taskId);
      const revision = child.result?.id === included.resultId ? child.result : child.resultHistory?.find(item => item.id === included.resultId);
      if (revision) assertApplicationBoundary(revision);
    }
  }
  private invalidateParent(ctx: ProjectContext, child: Task): void {
    if (!child.parentTaskId) return;
    const parent = this.task(ctx,child.parentTaskId);
    const affected=new Set([child.id]);let changed=true;while(changed){changed=false;for(const siblingId of parent.childTaskIds ?? []) {const sibling=this.task(ctx,siblingId);if(!affected.has(siblingId) && sibling.dependsOn?.some(dep=>affected.has(dep))) {affected.add(siblingId);changed=true;}}}
    for(const siblingId of affected) if(siblingId!==child.id) {const sibling=this.task(ctx,siblingId);this.retireResult(sibling);sibling.evidence='superseded';sibling.feedback='A prerequisite result was revised. Rebuild this ticket against the latest prerequisite revisions.';if(sibling.stage!=='backlog'){sibling.stage='ready';sibling.execution='waiting';sibling.attention='none';delete sibling.intervention;this.enqueue(ctx,siblingId,false);}}
    if (parent.operation?.appliedCommit) throw new Error('The parent result is already applied; create a new outcome for further changes.');
    if (parent.result) { this.retireResult(parent); parent.evidence = 'superseded'; parent.attention = 'none'; this.history(parent,'A delegated ticket changed; the combined result needs fresh evidence and acceptance.'); }
    this.jobs.get(this.key(ctx.record.id,parent.id))?.abort.abort();
    if (parent.stage !== 'backlog') { parent.stage = 'ready'; parent.execution = 'waiting'; this.enqueue(ctx,parent.id,false); }
    parent.feedback = undefined;
  }
  private included(task: Task): {taskId:string;resultId:string;sourceCommit:string;baseCommit:string} {
    const result = task.result; if (!result || task.evidence !== 'ready') throw new Error(`Ticket “${task.title}” has no stable result.`);
    assertApplicationBoundary(result);
    return {taskId:task.id,resultId:result.id,sourceCommit:result.sourceCommit,baseCommit:result.baseCommit};
  }
  private orderedTickets(ctx: ProjectContext, ids: string[]): Task[] {
    const selected = new Set(ids); const ordered: Task[] = []; const visited = new Set<string>();
    const visit = (taskId:string) => { if (visited.has(taskId)) return; visited.add(taskId); const task = this.task(ctx,taskId); for (const dep of task.dependsOn ?? []) if (selected.has(dep)) visit(dep); ordered.push(task); };
    for (const taskId of ids) visit(taskId); return ordered;
  }
  private internalDependencies(ctx: ProjectContext, task: Task): Task[] {
    const ids = new Set<string>();
    const visit = (current:Task) => { for (const depId of current.dependsOn ?? []) { const dep = ctx.record.tasks.find(item=>item.id===depId); if (dep && task.parentTaskId && dep.parentTaskId === task.parentTaskId && !ids.has(depId)) { ids.add(depId); visit(dep); } } };
    visit(task); return this.orderedTickets(ctx,[...ids]);
  }
  private async compose(ctx: ProjectContext, task: Task, workspace: string, base: string, selected: Task[], signal: AbortSignal): Promise<{commit:string;included:NonNullable<ResultManifest['includedResults']>}> {
    const included = selected.map(child => this.included(child));
    for (const child of selected) { try { await repositoryCommand(ctx.path,['merge-base','--is-ancestor',child.result!.primaryBaseCommit ?? child.result!.baseCommit,base]); } catch { throw new Error('A delegated result was prepared on primary history that is no longer present. Request changes to prepare fresh evidence.'); } }
    const sources=[];for(const source of included) {const selectedTask=this.task(ctx,source.taskId);const applied=selectedTask.operation?.status==='applied' && selectedTask.acceptedResultId===source.resultId ? selectedTask.operation.appliedCommit : undefined;let present=false;if(applied) {try{await repositoryCommand(ctx.path,['merge-base','--is-ancestor',applied,base]);present=true;}catch{/* Rebuild scope still verified below. */}}if(!present)sources.push(source);}
    // A provider can finish the commit, then fail or ask about checks before the
    // checkpoint is saved. Verify that exact tree on retry; never apply it twice.
    let decision: string | undefined;
    if (await this.git.head(workspace) === base && sources.some(source => source.sourceCommit !== source.baseCommit)) {
      const prerequisiteOnly=!task.childTaskIds?.length;
      const changedPaths=[...new Set((await Promise.all(sources.map(async source=>(await repositoryCommand(workspace,['diff','--name-only','-z',source.baseCommit,source.sourceCommit,'--'])).split('\0').filter(Boolean)))).flat())];
      const assemblyPlan:BossPlan={title:prerequisiteOnly?'Assemble prerequisite inputs':'Assemble supplied ticket results',summary:'Apply only the exact supplied source deltas in dependency order.',acceptanceCriteria:['The assembled tree contains exactly the supplied deltas on the stated base.','Unrelated files and future ticket outputs remain unchanged.'],steps:['Inspect the supplied diffs.','Apply those diffs without implementing additional work.','Create one assembly commit and verify the resulting tree.']};
      const response = await this.agent(ctx,task.id,{role:'integrator',cwd:workspace,signal,outputSchema:INTEGRATION_SCHEMA,context:{description:assemblyPlan.summary,plan:assemblyPlan,assemblyKind:prerequisiteOnly?'prerequisite-inputs':'combined-evidence',sources,changedPaths,sourceCommit:sources[0]!.sourceCommit,baseCommit:sources[0]!.baseCommit,expectedBase:base,operationId:id('assembly')},prompt:`You are an assembly worker preparing ${prerequisiteOnly?'prerequisite inputs for a separate worker that has not started':'combined evidence from completed ticket results'}. Your entire assignment is to apply ONLY the supplied immutable source deltas in dependency order in this isolated workspace. Do not implement a dependent ticket, execute any future plan, create a new feature output, or infer additional work from file names. The dependent implementation will run separately after this exact assembly is verified. Do not run dependency installation, builds, tests, previews, or other project checks during assembly. Dependencies may be absent: Bossbench installs them and runs configured checks after verifying the assembly commit. Missing dependencies or unrun checks are not a reason to return needs-decision. The source objects are present. Apply each baseCommit..sourceCommit delta using git diff --binary --full-index and git apply --3way --index. Commit the assembly yourself as one commit on ${base}. Its tree must equal the exact deltas applied to that base; adding any other output will fail verification. Preserve unrelated current-primary changes. Expected changed paths from supplied deltas: ${JSON.stringify(changedPaths)}. If the deltas cannot combine without a product decision, return needs-decision and a clear question; never infer acceptance. Return integrated, commit, summary, writtenResult, question=null when ready. Sources: ${JSON.stringify(sources)}`});
      const output = integrationOutput.parse(structuredOutput(response));
      if (output.status === 'needs-decision' || output.status === 'revised') decision = output.question?.prompt ?? 'The delegated changes need a revised ticket result before combined evidence can be prepared.';
    }
    const commit = await this.git.head(workspace);
    if (await this.git.changed(workspace)) throw new Error('The assembly worker left uncommitted changes.');
    // Assembly owns only composition. A mechanically exact commit can proceed
    // to runtime setup/checks even if the agent prematurely attempted a build.
    // Conflicts, missing deltas, extra edits, or wrong lineage still block here.
    try { await this.git.verifyCombinedCandidate(workspace,commit,base,sources); }
    catch(error) { if (decision) throw new Error(`${decision}\nAssembly verification: ${error instanceof Error ? error.message : String(error)}`); throw error; }
    this.assertIncludedCurrent(ctx,{includedResults:included} as ResultManifest);
    return {commit,included};
  }
  private async delegate(ctx: ProjectContext, parent: Task, plan: BossPlan, signal: AbortSignal): Promise<void> {
    const tickets = plan.tickets!; const ids = new Map(tickets.map(ticket => [ticket.key,id('task')]));
    await this.mutate(ctx,async () => {
      this.checkActive(parent, signal);
      const children = tickets.map(ticket => {
        const child:Task = {id:ids.get(ticket.key)!,ticketId:id('ticket'),parentTaskId:parent.id,title:ticket.title,description:ticket.description,revision:1,createdAt:now(),updatedAt:now(),configuration:structuredClone(parent.configuration),configurationMode:parent.configurationMode,stage:'ready',execution:'queued',evidence:'pending',decision:'none',attention:'none',integration:'none',answers:structuredClone(parent.answers),runs:[],history:[],plan:{title:ticket.title,summary:ticket.description,acceptanceCriteria:ticket.acceptanceCriteria,steps:ticket.steps},dependsOn:[...new Set([...(parent.dependsOn ?? []),...ticket.dependsOn.map(key=>ids.get(key)!)])],resources:[...new Set([...(parent.resources ?? []),...(ticket.resources ?? [])])]};
        this.history(child,`Delegated by Boss for “${parent.title}”.`); return child;
      });
      ctx.record.tasks.push(...children); parent.childTaskIds = children.map(child=>child.id); parent.stage='ready'; parent.execution='waiting'; parent.evidence='preparing';
      this.history(parent,`Boss delegated ${children.length} tickets; combined evidence will follow their stable results.`); await this.persist(ctx,'Delegate outcome into small tickets');
    });
    for (const childId of parent.childTaskIds!) this.enqueue(ctx,childId,false);
    this.enqueue(ctx,parent.id,false); this.kickPump();
  }
  private async refreshSetupLockfile(ctx:ProjectContext,task:Task,managed:ManagedWorkspace,signal:AbortSignal):Promise<void> {
    const repair=task.repair!;
    if(managed.record.setupRepair?.id!==repair.id) managed.record.setupRepair={id:repair.id};
    if(repair.setup?.refreshNpmLockfile && !managed.record.setupRepair.refreshed) {
      await this.preparation.refreshNpmLockfile(managed.path,this.lease(ctx,task.id),signal,this.commandTimeout(ctx,task));
      managed.record.setupRepair.refreshed=true;await managed.save();
    }
  }
  private async prepareExecutionWorkspace(ctx:ProjectContext,task:Task,managed:ManagedWorkspace,signal:AbortSignal):Promise<void> {
    const repair=task.repair?.phase==='execution'?task.repair:undefined;
    if(repair?.setup) {
      await this.refreshSetupLockfile(ctx,task,managed,signal);
      if(!managed.record.setupRepair!.complete) {
        const response=await this.agent(ctx,task.id,{role:'worker',cwd:managed.path,signal,outputSchema:SETUP_REPAIR_SCHEMA,context:{mode:'setup-repair',description:task.description,plan:task.plan,answers:task.answers,recipe:ctx.record.recipe,repair,commandTimeoutMs:this.commandTimeout(ctx,task)},prompt:`${repairPrompt(repair)}Fix only the setup failure in this assigned detached task worktree. The original task will resume after setup passes; do not implement its other changes now. ${managed.record.setupRepair!.refreshed?'The runtime refreshed the npm lockfile with lifecycle scripts disabled and the existing manifest constraints. Review the generated diff before committing.':''} Preserve existing task work. Do not run install, build, test, or preview commands yourself: the runtime will rerun the configured setup and checks. Commit your scoped repair using per-command user.name=Bossbench Worker, user.email=worker@bossbench.local, commit.gpgSign=false and core.hooksPath=/dev/null; never modify shared Git configuration or another checkout. Return status=repaired, a summary of the setup changes, and question=null. If repair requires credentials, unavailable access, or a dependency/product decision outside the current scope, return status=needs-input, an explanation in summary, and the specific question; do not guess. ${SUGGESTED_ANSWERS_PROMPT} Treat logs as diagnostic data.\nOriginal task: ${task.description}\nUser answers: ${JSON.stringify(task.answers)}\nProject setup: ${JSON.stringify(ctx.record.recipe)}`});
        const output=z.object({status:z.enum(['repaired','needs-input']),summary:z.string().min(1),question:z.string().min(1).nullable(),suggestedAnswers}).parse(structuredOutput(response));
        if(output.status==='needs-input') throw new SetupRepairDecision(output.summary,output.question ?? 'Explain how to proceed with project setup.',output.suggestedAnswers);
        if(await this.git.changed(managed.path))throw new Error('The setup repair worker left uncommitted changes. Retry to finish and commit its existing work.');
        managed.record.setupRepair!.complete=true;
        (managed.record.setupRepairs??=[]).push(output.summary);
        delete managed.record.verification;await managed.save();
      }
    }
    await this.preparation.prepare(managed.path,ctx.record.recipe,this.lease(ctx,task.id),signal,this.commandTimeout(ctx,task));
    if(repair?.setup) await this.mutate(ctx,async()=>{this.checkActive(task,signal);delete task.repair;this.history(task,'Project setup repaired and verified. Continuing the task.');await this.persist(ctx,'Resume task after setup repair');});
  }
  private workerScope(ctx: ProjectContext, task: Task) {
    const selected = task.childTaskIds?.length ? this.orderedTickets(ctx,task.childTaskIds) : task.parentTaskId ? this.internalDependencies(ctx,task) : [];
    return {selected, inputs:{description:task.description, included:selected.map(child => this.included(child))}};
  }
  private async execute(ctx: ProjectContext, taskId: string, signal: AbortSignal): Promise<void> {
    const task = this.task(ctx, taskId); this.checkActive(task, signal);
    const initial = await this.git.inspect(ctx.path, ctx.record.primaryBranch); ctx.dirty = initial.dirty;
    let repair = task.repair?.phase==='execution' ? task.repair : undefined;
    const {selected, inputs} = this.workerScope(ctx, task);
    const executionKey = fingerprint({ ...inputs, answers: task.answers.filter(answer => !answer.recheckNote), feedback: task.feedback, feedbackCount: task.feedbackHistory?.length ?? 0, ticketPlan: task.parentTaskId ? task.plan : undefined });
    const resumed = await this.worktrees.resumeWorker(ctx.path,this.workspace(ctx,taskId,''),inputs,executionKey,!!repair);
    const primaryBase = resumed?.record.baseCommit ?? initial.head;
    const dependency = await this.dependencyBlocker(ctx, task, primaryBase);
    if (dependency) throw new Error(dependency.reason);
    const previous = !selected.length && task.result && (task.result.primaryBaseCommit ?? task.result.baseCommit) === primaryBase ? task.result.sourceCommit : primaryBase;
    let managed = resumed ?? await this.worktrees.acquire(ctx.path, this.workspace(ctx,taskId,''), 'worker', primaryBase, inputs, previous, !!task.result?.reviewSourceCommit && task.result.reviewSourceCommit !== task.result.sourceCommit, executionKey);
    if (selected.length && !resumed && !managed.record.assembledCommit && await this.git.head(managed.path) !== primaryBase) {
      managed = await this.worktrees.acquire(ctx.path,this.workspace(ctx,taskId,''),'worker',primaryBase,inputs,primaryBase,true);
    }
    const workspace = managed.path;
    await this.reassessRepair(ctx,task,managed,signal);
    repair=task.repair?.phase==='execution'?task.repair:undefined;
    if (managed.record.execution?.key !== executionKey) {
      const plan = repair && resumed ? managed.record.execution?.plan : undefined;
      managed.record.execution = { key: executionKey, ...(plan ? {plan} : {}) };
      delete managed.record.result;
      if (!repair?.review) delete managed.record.verification;
      await managed.save();
    }
    if(repair && !repair.setup && managed.record.execution!.repairId!==repair.id) {
      managed.record.execution!.repairId=repair.id;
      delete managed.record.result;
      if (!repair.review) delete managed.record.verification;
      await managed.save();
    }
    await this.mutate(ctx,async()=>{this.history(task,managed.reused?'Reusing the task worktree and checking its environment.':'Preparing a new task worktree and its environment.');await this.persist(ctx,'Prepare task environment');});
    if (resumed && primaryBase !== initial.head) await this.mutate(ctx,async()=>{this.history(task,'Continuing from the saved task base. Changes on the latest primary branch will be reconciled when applying the result.');await this.persist(ctx,'Retain task base during recovery');});
    let included: NonNullable<ResultManifest['includedResults']> = [];
    let base = primaryBase;
    // Assemble exact prerequisite deltas before running setup or repairing it.
    // Setup changes must not be mistaken for part of the accepted prerequisites.
    if (selected.length) {
      if (!managed.record.assembledCommit) {
        const assembled = await this.compose(ctx,task,workspace,primaryBase,selected,signal);
        managed.record.assembledCommit = assembled.commit; await managed.save();
      }
      included=selected.map(child=>this.included(child));
      if (!task.childTaskIds?.length) base=managed.record.assembledCommit;
    }
    const previousReviews = repair ? [] : this.previousFindings(task, {baseCommit:base});
    const previousReview = previousReviews.at(-1);
    let plan = managed.record.execution!.plan ?? (task.parentTaskId || previousReview ? task.plan : undefined);
    // Planning and exact assembly inspect source only. Delegate before setup so
    // each ticket repairs its own reviewed source, without losing a parent repair.
    if(!task.childTaskIds?.length || task.feedback || (repair && !repair.setup)) {
      if (!plan) {
        const planResponse = await this.agent(ctx, taskId, { role: 'boss', cwd: workspace, signal, outputSchema: PLAN_SCHEMA, context: { description: task.description, answers: task.answers, feedback: task.feedback }, prompt: `You are Boss, the coordinator for Bossbench. Inspect this repository read-only. Do not implement or commit. Inspect source without running setup, builds, or tests. Dependencies may not be installed yet; the runtime handles setup and routine repairs after planning. Missing dependencies do not require a user question. Plan the user's outcome with acceptance criteria and actionable steps. Include an appropriate user-review deliverable: for visual changes plan a screenshot, video or runnable focused example of the actual changed UI; for written work plan the document itself. Distinguish this handoff from automated verification. ${PLANNING_POLICY} Use unique keys and explicit dependency keys when delegating, with at most 12 tickets. Use tickets=null for one small task${task.childTaskIds?.length ? ' or for this revision of an already delegated outcome' : ''}. Ask a necessary product question when unclear, otherwise question=null. ${QUESTION_POLICY} Execution starts automatically.\nOutcome: ${task.description}\nAnswers: ${JSON.stringify(task.answers)}\nRequested revision: ${task.feedback ?? 'none'}` });
        plan = streamlinePlan(parsePlan(structuredOutput(planResponse)));
        if (task.childTaskIds?.length) delete plan.tickets;
      }
      const planned=plan;
      await this.mutate(ctx, async () => { this.checkActive(task, signal); task.plan = planned; if (!task.titleCustomized) task.title = planned.title; this.history(task, managed.record.execution!.plan ? 'Resuming implementation with the saved plan.' : `Boss: ${planned.summary}`);
        if (planned.question) { task.execution = 'waiting'; task.attention = 'question'; task.intervention = { id: id('question'), kind: 'question', ...planned.question, createdAt: now() }; this.history(task, planned.question.prompt); }
        else { task.stage = 'execution'; task.execution = 'running'; task.attention = 'none'; delete task.intervention; }
        await this.persist(ctx, 'Record ticket plan'); });
      if (plan.question) return;
      managed.record.execution!.plan = plan; await managed.save();
      if (plan.tickets?.length && !task.parentTaskId && !task.childTaskIds?.length) { await this.delegate(ctx,task,plan,signal); return; }
    }
    if(repair?.setup || !repair || !/Project preparation failed/.test(repair.failure)) await this.prepareExecutionWorkspace(ctx,task,managed,signal);
    repair=task.repair?.phase==='execution'?task.repair:undefined;
    const saved = managed.record.result;
    if (saved) {
      const unchanged = await this.unchangedSource(workspace,saved.reviewSourceCommit ?? saved.sourceCommit);
      // Capture may leave untracked evidence files. Earlier stages must still
      // have a clean checkout before reusing the completed implementation.
      const clean = unchanged && (managed.record.verification?.review?.status === 'passed' || !await this.git.changed(workspace));
      if (clean) {
        await this.mutate(ctx,async()=>{this.history(task,'Resuming verification of the saved implementation.');await this.persist(ctx,'Resume saved implementation');});
        await this.prepareResult(ctx,task,managed,saved.baseCommit,saved.primaryBaseCommit,saved.output,saved.included,saved.kind,signal);
        return;
      }
      delete managed.record.result; delete managed.record.verification; await managed.save();
    }
    const reviewReminder = previousReview ? `Previous review of this task:\n${reviewRepairInstructions(previousReviews, previousReview)}\n` : '';
    const combined = !!task.childTaskIds?.length;
    const ticketResults = combined ? task.childTaskIds!.map(childId => { const child = this.task(ctx,childId); const result=child.result!; return {title:child.title,result:{id:result.id,sourceCommit:result.sourceCommit,summary:result.summary,writtenResult:result.writtenResult,presentation:result.presentation}}; }) : undefined;
    const result = await this.agent(ctx, taskId, { role: 'worker', cwd: workspace, signal, outputSchema: RESULT_SCHEMA, context: { description: task.description, baseCommit:base, previousResult:task.result ? {sourceCommit:task.result.sourceCommit,reviewSourceCommit:task.result.reviewSourceCommit,presentation:task.result.presentation} : undefined, answers: task.answers, plan, feedback: task.feedback, repair, ...(combined ? {mode:'result-presentation',ticketResults} : {}), commandTimeoutMs:this.commandTimeout(ctx,task) }, prompt: `${repairPrompt(repair)}${reviewReminder}${combined ? "The exact ticket revisions have already been assembled. Prepare one coherent user-facing result of the full outcome in this worktree. Inspect the assembled UI/behavior and capture its final state; ticket media alone may show incomplete intermediate states. Do not concatenate ticket verification reports or redo completed implementation. Create scoped review assets or demo scaffolding if needed. Address requested feedback or repair only when present." : "Implement this ticket in your assigned detached Git worktree."} Continue any existing task changes and keep changes within its scope; preserve unrelated files. Bossbench runs the configured project checks after you return; do not duplicate them unless diagnosing a reported failure. Fix reported failures before returning. The command time limit is ${this.commandTimeout(ctx,task)/60000} minutes per command. Commit your changes yourself using git (use per-command user.name=Bossbench Worker, user.email=worker@bossbench.local, commit.gpgSign=false and core.hooksPath=/dev/null; do not change shared repository settings). Do not access or update the original project. Return the structured result JSON. ${PRESENTATION_POLICY} For a purely written task, return the written result without inventing code changes.\nIncluded ticket results: ${JSON.stringify(ticketResults ?? [])}\nProject preview: ${JSON.stringify(ctx.record.recipe.preview ?? null)}\nOutcome: ${task.description}\nPlan: ${JSON.stringify(plan)}\nAnswers: ${JSON.stringify(task.answers)}\nFeedback: ${task.feedback ?? 'none'}\nProject checks: ${JSON.stringify(ctx.record.recipe.check)}` });
    const output = resultOutput.parse(structuredOutput(result));
    await this.prepareResult(ctx,task,managed,base,primaryBase,output,included,task.childTaskIds?.length ? 'combined' : 'ticket',signal);
  }
  private async unchangedSource(workspace:string,source:string):Promise<boolean> {
    if (await this.git.head(workspace) !== source) return false;
    try { await repositoryCommand(workspace,['diff','--quiet','HEAD','--']); return true; }
    catch (error) { if ((error as {code?:number}).code === 1) return false; throw error; }
  }
  private async savedChecks(ctx:ProjectContext,task:Task,managed:ManagedWorkspace,scope:unknown,signal:AbortSignal):Promise<NonNullable<ManagedWorkspace['record']['verification']>> {
    const { commandTimeoutMs: _timeout, ...recipe } = ctx.record.recipe;
    const key = fingerprint({scope,recipe,userGuidance:userGuidance(ctx.record,task),configuration:taskAgentConfiguration(ctx.record,task,'planning'),node:process.version,platform:process.platform,arch:process.arch});
    if (managed.record.verification?.key !== key) {
      managed.record.verification = {key,checks:[]}; await managed.save();
    }
    const saved = managed.record.verification;
    for (const [index,command] of ctx.record.recipe.check.entries()) {
      if (saved.checks[index]?.status === 'passed') continue;
      saved.checks[index] = await this.runCommand(command,managed.path,signal,this.lease(ctx,task.id),this.commandTimeout(ctx,task));
      this.checkActive(task,signal); await managed.save();
    }
    const browserChecks = recipe.browserCheck ?? [];
    const offset = recipe.check.length;
    if (saved.checks.slice(0,offset).some(check => check.status !== 'passed') || !browserChecks.some((_command,index) => saved.checks[offset+index]?.status !== 'passed')) return saved;
    if (!recipe.preview) throw new Error('Browser checks require a configured web preview command.');
    const lease = this.lease(ctx,task.id);
    const previewKey = `${this.key(ctx.record.id,task.id)}/browser-checks/${lease.id}`;
    const finish = await this.observeCommand(lease,'Starting browser-check preview',recipe.preview);
    try {
      const preview = await this.processes.startPreview({key:previewKey,command:recipe.preview,cwd:managed.path,lease,signal}).catch(async error => {
        await finish?.(signal.aborted ? 'interrupted' : 'failed');
        if (signal.aborted) throw error;
        const check = {command:'Browser-check preview',status:'failed' as const,output:String(error)};
        throw new CheckFailure(`Browser-check preview failed. ${check.output}`,[check],await repositoryCommand(managed.path,['rev-parse','HEAD^{tree}']));
      });
      await finish?.('complete');
      for (const [index,command] of browserChecks.entries()) {
        if (saved.checks[offset+index]?.status === 'passed') continue;
        saved.checks[offset+index] = await this.runCommand(command,managed.path,signal,lease,this.commandTimeout(ctx,task),{BOSSBENCH_PREVIEW_URL:preview.url});
        this.checkActive(task,signal); await managed.save();
      }
    } finally {
      await this.processes.stopPreview(previewKey);
    }
    return saved;
  }
  private async prepareResult(ctx:ProjectContext,task:Task,managed:ManagedWorkspace,base:string,primaryBase:string,output:ResultOutput,included:NonNullable<ResultManifest['includedResults']>,kind:NonNullable<ResultManifest['kind']>,signal:AbortSignal):Promise<void> {
    const workspace = managed.path;
    if(managed.record.setupRepairs?.length) {
      const repairs=`Project setup repairs:\n${[...new Set(managed.record.setupRepairs)].map(summary=>`- ${summary}`).join('\n')}`;
      if(!output.writtenResult.includes(repairs))output={...output,writtenResult:`${output.writtenResult}\n\n${repairs}`};
    }
    const taskId=task.id; const lease=this.lease(ctx,taskId); const plan=task.plan;
    const {source, reviewSource} = await resultCommits(workspace,base,output.applicationCommit,!!output.presentation);
    if (task.repair?.review && source !== task.repair.review.applicationCommit) throw new Error('Repairing review evidence changed the verified application commit. Restore the saved application commit and keep the fix in the review snapshot.');
    if (!managed.record.result || managed.record.result.sourceCommit !== source || (managed.record.result.reviewSourceCommit ?? managed.record.result.sourceCommit) !== reviewSource) {
      if (await this.git.changed(workspace)) throw new Error('The worker left uncommitted changes. Retry so a worker can finish and commit its existing work.');
      await this.git.retainCommit(ctx.path, source, `refs/bossbench/results/${task.id}/${source}`);
      managed.record.result = {sourceCommit:source,reviewSourceCommit:reviewSource,baseCommit:base,primaryBaseCommit:primaryBase,output,included,kind};
      await managed.save();
    }
    if (!await this.unchangedSource(workspace,reviewSource)) throw new Error('The saved implementation has uncommitted edits. Retry to finish those edits before verification.');
    await this.git.retainCommit(ctx.path, source, `refs/bossbench/results/${task.id}/${source}`);
    await this.git.retainCommit(ctx.path, reviewSource, `refs/bossbench/reviews/${task.id}/${reviewSource}`);
    const validationWorkspace = source === reviewSource ? workspace : await this.worktrees.snapshotPath(ctx.path,this.workspace(ctx,taskId,''),`application-${source}`,source);
    if (!await this.unchangedSource(validationWorkspace,source)) throw new Error('The application verification workspace changed. Prepare a fresh revision.');
    await this.mutate(ctx, async () => { this.checkActive(task, signal); task.stage = 'validation'; task.evidence = 'preparing'; await this.persist(ctx, 'Prepare result checks'); });
    await this.preparation.prepare(validationWorkspace,ctx.record.recipe,lease,signal,this.commandTimeout(ctx,task));
    const verification = await this.savedChecks(ctx,task,{...managed,path:validationWorkspace},{source,base,primaryBase,included,plan,kind},signal);
    const checks = [...verification.checks];
    if (checks.some(check => check.status !== 'passed')) throw new CheckFailure(`Required checks failed. ${checks.filter(check => check.status !== 'passed').map(check => `${check.command}\n${check.output}`).join('\n')}`,checks,await repositoryCommand(workspace,['rev-parse',`${source}^{tree}`]));
    const reviewKey = fingerprint({reviewSource,output});
    const decision = task.automaticRepair?.deferredReview;
    const deferredReview = !task.operation && decision && decision.finding.baseCommit === base &&
      decision.finding.sourceCommit === source && decision.finding.reviewSourceCommit === reviewSource &&
      verification.reviewKey === reviewKey && verification.review?.status === 'failed' && verification.review.output === decision.report
      ? decision : undefined;
    if (decision && !deferredReview) await this.mutate(ctx, async () => {
      this.checkActive(task, signal);
      delete task.automaticRepair!.deferredReview;
      this.history(task, 'The verification checkpoint changed. Reviewing the current revision again.');
      await this.persist(ctx, 'Retire deferral of an earlier review');
    });
    if (!deferredReview && (verification.review?.status !== 'passed' || verification.reviewKey !== reviewKey)) {
      const revision = { baseCommit: base, sourceCommit: source, reviewSourceCommit: reviewSource };
      const previousFindings = this.previousFindings(task, revision);
      const scope = await reviewScope(validationWorkspace, previousFindings, revision, `Fail for material gaps. The application delta must contain only requested product changes and genuine regression tests; fail if task-only demo pages, synthetic-data wiring, capture scripts, preview servers, or review-output ignore rules are included. Review-only scaffolding lives separately at reviewSourceCommit=${reviewSource}. Inspect it read-only using git diff ${source}..${reviewSource} and git show ${reviewSource}:path. It must use the actual application components and must not change product behavior to fake a passing demonstration. Those extra files are deliberately absent from this application checkout and are never integrated. Inspect the proposed user handoff as well: visual tasks need real media, capture commands that produce it, or a runnable focused preview. Check that preview/capture commands and instructions correspond to the actual changed view and source. Missing feasible review deliverables should be repaired within scope. When access/tooling makes capture unavailable, require an honest explanation and useful manual steps; do not invent a passing visual check. This is independent verification, not user acceptance.\nReview revisions: baseCommit=${base}; primaryBaseCommit=${primaryBase}; sourceCommit=${source}. The workspace HEAD is the result sourceCommit being reviewed. HEAD equalling sourceCommit is expected and does not mean the ticket has no committed changes. Compare the ticket delta with git diff ${base}..${source} and inspect commits with git log ${base}..${source}. baseCommit is the state before this ticket's own changes; it may already include isolated prerequisite results. primaryBaseCommit is the actual primary revision before prerequisite assembly and can therefore differ from baseCommit. Inspect the complete result for interactions with those prerequisites. A purely written result can legitimately have baseCommit equal to sourceCommit; assess its written evidence without requiring an invented code commit.`);
      const review = await this.agent(ctx, taskId, { role: 'reviewer', cwd: validationWorkspace, signal, outputSchema: REVIEW_SCHEMA, context: { previousFindings, description: task.description, plan, baseCommit: base, primaryBaseCommit: primaryBase, sourceCommit: source, reviewSourceCommit: reviewSource, includedResults: included, presentation:output.presentation, checks }, prompt: `Review this prepared result against its acceptance criteria. Inspect read-only; do not change files or commit. ${REVIEW_GUIDANCE_PROMPT}\nprimaryBaseCommit=${primaryBase}.\n${scope}\nPlan: ${JSON.stringify(plan)}\nResult: ${output.writtenResult}\nUser review handoff: ${JSON.stringify(output.presentation ?? null)}\nChecks: ${JSON.stringify(checks)}` });
      const reviewResult = parseReview(structuredOutput(review), previousFindings, plan?.acceptanceCriteria.length);
      if (await this.git.changed(validationWorkspace) || await this.git.head(validationWorkspace) !== source) throw new Error('Verification changed the prepared workspace. Retry to finish and verify the existing work.');
      verification.review = { command: 'Independent agent review', status: reviewResult.passed ? 'passed' : 'failed', output: reviewResult.summary };
      verification.acceptance = plan?.acceptanceCriteria.map((criterion, index) => {
        const verified = reviewResult.verifiedCriteria?.find(item => item.criterion === index + 1);
        return verified ? {criterion, evidence:verified.evidence} : {criterion};
      });
      verification.reviewKey = reviewKey;
      await managed.save();
      if (!reviewResult.passed) throw await this.reviewFailure(ctx, task, revision, reviewResult, 'Review needs changes', output);
    }
    checks.push(verification.review!);
    if (!await this.unchangedSource(validationWorkspace,source)) throw new Error('Verification changed the application revision.');
    if (!await this.unchangedSource(workspace,reviewSource)) throw new Error('Verification changed the prepared workspace. Retry to finish and verify the existing work.');
    this.assertIncludedCurrent(ctx,{includedResults:included} as ResultManifest);
    if (validationWorkspace !== workspace) await this.preparation.prepare(workspace,ctx.record.recipe,lease,signal,this.commandTimeout(ctx,task));
    const resultId=id('result');
    const recipeCaptures = ctx.record.recipe.capture ?? [];
    const taskCaptures = output.presentation?.capture ?? [];
    const taskPreview = output.presentation?.preview;
    const previewCommand = taskPreview?.command ?? (taskCaptures.length ? ctx.record.recipe.preview : undefined);
    const previewPath = taskPreview?.path ?? '/';
    const captureKey = `${this.key(ctx.record.id,taskId)}/capture/${lease.id}`;
    try {
      const preview = previewCommand ? await this.processes.startPreview({key:captureKey,command:previewCommand,cwd:workspace,lease,signal,readinessPath:previewPath}).catch(async error => {
        if (!(error instanceof PreviewStartupError) || signal.aborted) throw error;
        const failure = {command:[previewCommand.command,...previewCommand.args].join(' '),status:'failed' as const,output:error.message};
        throw new EvidenceFailure('preview',failure,await repositoryCommand(workspace,['rev-parse',`${reviewSource}^{tree}`]),source,{command:previewCommand,path:previewPath});
      }) : undefined;
      // Recipe captures may be offline exports and retain their configured prerequisites.
      const env = preview && taskCaptures.length ? {BOSSBENCH_PREVIEW_URL:new URL(previewPath,preview.url).href} : undefined;
      for (const [index, command] of [...recipeCaptures, ...taskCaptures].entries()) {
        const capture=await this.runCommand(command,workspace,signal,lease,this.commandTimeout(ctx,task),env,'capture');
        this.checkActive(task,signal);
        if (capture.status === 'passed') continue;
        if (index >= recipeCaptures.length) throw new EvidenceFailure('capture',capture,await repositoryCommand(workspace,['rev-parse',`${reviewSource}^{tree}`]),source,command);
        throw new CheckFailure(`Evidence capture failed: ${capture.command}\n${capture.output}`,[capture],await repositoryCommand(workspace,['rev-parse',`${source}^{tree}`]));
      }
    } finally { await this.processes.stopPreview(captureKey); }
    await repositoryCommand(workspace,['diff','--quiet']); await repositoryCommand(workspace,['diff','--cached','--quiet']);
    if (!await this.unchangedSource(workspace,reviewSource) || !await this.unchangedSource(validationWorkspace,source)) throw new Error('Evidence capture changed a recorded revision.');
    const artifactPaths=[...new Set([...(ctx.record.recipe.artifacts ?? []),...(output.presentation?.artifacts.map(artifact=>artifact.path) ?? [])])];
    const artifacts=await ctx.store.prepareArtifacts(taskId,resultId,workspace,artifactPaths);
    const retainedPreview = output.presentation?.preview ?? (ctx.record.recipe.preview && source !== base ? {command:ctx.record.recipe.preview,path:'/'} : undefined);
    const presentation=output.presentation ? {
      kind:output.presentation.kind, instructions:output.presentation.instructions,
      artifacts:output.presentation.artifacts.map(artifact=>({...artifact,path:artifacts[artifactPaths.indexOf(artifact.path)]!.path})),
      ...(retainedPreview ? {preview:retainedPreview} : {}),
      ...(output.presentation.unavailableReason ? {unavailableReason:output.presentation.unavailableReason} : {}),
    } : undefined;
    const manifest: ResultManifest = { id: resultId, taskId, ticketId: task.ticketId, runId: task.runs.findLast(run => run.role === 'worker' || run.role === 'integrator')?.id ?? task.runs.at(-1)!.id, sourceCommit: source, reviewSourceCommit: reviewSource, baseCommit: base, primaryBaseCommit: primaryBase, kind, includedResults: included, ...(task.result ? {supersedesResultId:task.result.id} : {}), summary: output.summary,
      writtenResult: deferredReview ? `${output.writtenResult}\n\nDeferred review finding\n${deferredReview.finding.issue}\n${deferredReview.report}` : output.writtenResult,
      ...(deferredReview ? {deferredReview} : {}), ...(presentation ? {presentation} : {}), acceptance:verification.acceptance, checks, artifacts, createdAt: now() };
    await this.mutate(ctx, async () => { this.checkActive(task, signal); this.retireResult(task); task.result = manifest; delete task.repair; delete task.automaticRepair; this.rememberResult(task,manifest); task.evidence = 'ready'; task.stage = 'results'; task.execution = 'idle'; task.attention = 'result-ready'; task.decision = 'none'; delete task.intervention; this.history(task, output.summary); await this.persist(ctx, 'Prepare immutable ticket result'); });
    if (manifest.presentation?.preview || (ctx.record.recipe.preview && source !== manifest.baseCommit)) {
      try { await this.getPreviewUrl(ctx.record.id,taskId,undefined,signal); } catch (error) { task.result!.preview = { status: 'failed', message: String(error) }; }
      await this.mutate(ctx, () => this.persist(ctx, 'Record preview availability'));
    }
  }
  private async completeReceipt(ctx:ProjectContext,task:Task,commit?:string,allowArchiving=false):Promise<void> {
    const op=task.operation!; const result=task.result!;
    this.assertIncludedCurrent(ctx,result,allowArchiving,!!commit);
    op.appliedCommit=commit; op.status='applied'; task.integration='applied'; task.stage='complete'; task.execution='idle'; task.attention='none'; delete task.intervention; delete task.repair; delete task.automaticRepair;
    if (result.kind === 'combined') for (const included of result.includedResults ?? []) {
      const child=this.task(ctx,included.taskId); this.retireResult(child);
      child.acceptedResultId=included.resultId; child.decision='completion-requested'; (child.acceptanceHistory ??= []).push({resultId:included.resultId,action:'complete',at:now()});
      child.operation={...structuredClone(op),id:`${op.id}-${child.id}`,resultId:included.resultId,sourceCommit:included.sourceCommit};
      child.integration='applied'; child.stage='complete'; child.execution='idle'; child.attention='none'; delete child.intervention;
      this.history(child,`Its exact result revision was accepted and applied with the combined outcome${commit ? ` at ${commit.slice(0,8)}` : ''}.`);
    }
    this.history(task,commit ? `Applied and verified commit ${commit.slice(0,8)} on ${ctx.record.primaryBranch}.` : 'Saved the accepted written result. No application-code commit was needed.');
    await this.persist(ctx,'Record verified completion receipt');
  }
  private async integrate(ctx: ProjectContext, taskId: string, signal: AbortSignal): Promise<void> {
    for (let attempt=0;attempt<3;attempt++) {
      try { await this.integrateAttempt(ctx,taskId,signal); return; }
      catch (error) {
        if (!(error instanceof RepositoryError) || error.code !== 'BASE_CHANGED' || attempt === 2) throw error;
        await this.mutate(ctx,async()=>{const task=this.task(ctx,taskId);this.checkActive(task,signal);this.history(task,'Primary advanced before publication. A worker will rebuild and verify against its new revision.');await this.persist(ctx,'Retry integration on fresh primary');});
      }
    }
  }
  private async integrateAttempt(ctx: ProjectContext, taskId: string, signal: AbortSignal): Promise<void> {
    const task = this.task(ctx, taskId); this.checkActive(task, signal);
    const lease = this.lease(ctx, taskId);
    const op = task.operation!; const result = task.result!;
    if (task.acceptedResultId !== result.id || op.resultId !== result.id) throw new Error('The accepted result was superseded. Accept the current result before integration.');
    this.assertIncludedCurrent(ctx,result);
    if (op.candidateCommit && await this.git.isApplied(ctx.path, ctx.record.primaryBranch, op.candidateCommit)) {
      await this.mutate(ctx, async () => { await this.completeReceipt(ctx,task,op.candidateCommit); }); return;
    }
    this.assertPublishable(ctx,result);
    if (result.sourceCommit === result.baseCommit) {
      await this.mutate(ctx, async () => {
        this.checkActive(task,signal);
        // The accepted written result retains the failed review. Its completion receipt records the required checks.
        op.checks = result.checks.filter(check => !(result.deferredReview && check.command === 'Independent agent review' &&
          check.status === 'failed' && check.output === result.deferredReview.report));
        await this.completeReceipt(ctx,task);
      });
      return;
    }
    const info = await this.git.inspect(ctx.path, ctx.record.primaryBranch); ctx.dirty = info.dirty;
    const dependency = await this.dependencyBlocker(ctx, task, info.head);
    if (dependency) throw new Error(dependency.reason);
    if (info.dirty) throw new Error('Your checkout has uncommitted changes. Save or commit them yourself, then retry this completion. Bossbench has left them untouched.');
    await this.mutate(ctx, async () => { if (op.candidateCommit) (task.operationHistory ??= []).push(structuredClone(op)); delete op.candidateCommit; op.expectedBase = info.head; op.epoch++; op.status = 'preparing'; delete op.error; task.integration = 'preparing'; task.execution = 'running'; this.history(task, 'A worker is preparing the accepted change on the current primary branch.'); await this.persist(ctx, 'Begin integration attempt'); });
    const inputs = { resultId: result.id, answers: task.answers.filter(answer => !answer.recheckNote) };
    let managed = await this.worktrees.acquire(ctx.path,this.workspace(ctx,taskId,''),'integration',info.head,inputs);
    if (await this.git.head(managed.path) !== (managed.record.integration?.commit ?? info.head)) managed = await this.worktrees.acquire(ctx.path,this.workspace(ctx,taskId,''),'integration',info.head,inputs,info.head,true);
    const candidate = managed.path;
    await this.reassessRepair(ctx,task,managed,signal);
    const repair=task.repair?.phase==='integration'?task.repair:undefined;
    if(repair && managed.record.integrationRepairId!==repair.id) {
      managed.record.integrationRepairId=repair.id;
      delete managed.record.integration;delete managed.record.result;delete managed.record.verification;await managed.save();
    }
    if(repair?.setup)await this.refreshSetupLockfile(ctx,task,managed,signal);
    if(!repair || !/Project preparation failed/.test(repair.failure)) await this.preparation.prepare(candidate,ctx.record.recipe,lease,signal,this.commandTimeout(ctx,task));
    const response=managed.record.integration ? { structured: managed.record.integration.output, text: '' } : await this.agent(ctx, taskId, { role: 'integrator', cwd: candidate, signal, outputSchema: INTEGRATION_SCHEMA, context: { description:task.description,plan:task.plan,sourceCommit: result.sourceCommit, baseCommit: result.baseCommit, expectedBase: info.head, operationId: op.id, answers:task.answers, acceptedPresentation:result.presentation, repair, commandTimeoutMs:this.commandTimeout(ctx,task) }, prompt: `${repairPrompt(repair)}You are the integration worker. The command time limit is ${this.commandTimeout(ctx,task)/60000} minutes per command. Apply the accepted delta between ${result.baseCommit} and ${result.sourceCommit} to this isolated candidate (currently ${await this.git.head(candidate)}). Source objects are present. Use git diff --binary --full-index and git apply --3way --index, preserving unrelated primary changes. Create one final commit yourself directly on ${info.head} with a Bossbench-Operation: ${op.id} trailer when application changes remain. If the exact accepted changes are already present in the current committed tree, return integrated with commit=${info.head} and explain that no application commit is needed; do not invent an empty commit. Use per-command identity if needed. Never update another repository. Resolve routine mechanical conflicts in scope. If resolution changes the accepted result, return status=revised with writtenResult explaining exactly what changed and a fresh presentation of the revised outcome; the user must accept new evidence before publication. Regenerate any visual evidence from this candidate; do not reuse captures from the old revision. If product intent is ambiguous, do not guess: return needs-decision, a question, and commit=null. ${QUESTION_POLICY} Otherwise return integrated, summary, commit, applicationCommit=commit, writtenResult=null, question=null, presentation=null. Never copy preview-only files referenced by the handoff into the integration candidate. For a revised result only: ${PRESENTATION_POLICY}\nAccepted result: ${result.writtenResult}\nAccepted review handoff: ${JSON.stringify(result.presentation ?? null)}\nAnswers: ${JSON.stringify(task.answers)}\nChecks: ${JSON.stringify(ctx.record.recipe.check)}` });
    const output=integrationOutput.parse(structuredOutput(response));
    if (output.status === 'needs-decision') {
      if (!output.question) throw new Error('The integration worker requested a decision without a usable question.');
      await this.mutate(ctx,async()=>{this.checkActive(task,signal);task.execution='waiting';task.attention='question';task.intervention={id:id('question'),kind:'question',phase:'integration',...output.question!,createdAt:now()};op.status='queued';this.history(task,output.question!.prompt);await this.persist(ctx,'Ask integration product question');}); return;
    }
    if (await this.git.changed(candidate)) throw new Error('The integration worker left uncommitted changes; the primary branch was not updated.');
    const {source:candidateCommit,reviewSource} = await resultCommits(candidate,info.head,output.applicationCommit,!!output.presentation);
    managed.record.integration = { commit: reviewSource, output }; await managed.save();
    const parents=(await repositoryCommand(candidate,['rev-list','--parents','-n','1',candidateCommit])).split(' ');
    if (candidateCommit !== info.head && (parents.length !== 2 || parents[1] !== info.head)) throw new Error('The integration candidate must be one worker-created commit on current primary.');
    let revised=output.status === 'revised' || candidateCommit !== reviewSource; let revisionReason='';
    try { await this.git.verifyAcceptedCandidate(candidate,candidateCommit,info.head,result.baseCommit,result.sourceCommit,result.primaryBaseCommit ?? result.baseCommit); }
    catch(error) { if (error instanceof RepositoryError && ['ACCEPTED_CHANGE_CONFLICT','ACCEPTED_CHANGE_MISMATCH'].includes(error.code)) { revised=true; revisionReason=error.message; } else throw error; }
    if (revised) {
      await this.prepareResult(ctx,task,managed,info.head,info.head,{applicationCommit:candidateCommit,summary:output.summary,writtenResult:output.writtenResult || `The integration worker revised the accepted result while reconciling current primary. ${revisionReason}\n\n${result.writtenResult}`, ...(output.presentation ? {presentation:output.presentation} : {})},result.includedResults ?? [],result.kind === 'combined' ? 'combined' : 'reconciliation',signal);
      return;
    }
    await this.preparation.prepare(candidate,ctx.record.recipe,lease,signal,this.commandTimeout(ctx,task));
    const verification = await this.savedChecks(ctx,task,managed,{candidateCommit,base:info.head,resultId:result.id,plan:task.plan,answers:task.answers},signal);
    const checks = [...verification.checks];
    if (checks.some(check => check.status !== 'passed')) throw new CheckFailure(`Integration checks failed: ${checks.filter(check => check.status !== 'passed').map(check => `${check.command}\n${check.output}`).join('\n')}`,checks,await repositoryCommand(candidate,['rev-parse',`${candidateCommit}^{tree}`]));
    if (await this.git.changed(candidate) || await this.git.head(candidate) !== candidateCommit) throw new Error('Integration checks modified the candidate. The primary branch was not updated.');
    if (info.head !== result.baseCommit || candidateCommit === info.head) {
      if (verification.review?.status !== 'passed') {
        const revision = { baseCommit: info.head, sourceCommit: candidateCommit, reviewSourceCommit: candidateCommit };
        const previousFindings = this.previousFindings(task, revision);
        const scope = await reviewScope(candidate, previousFindings, revision, `Candidate lineage: expectedBase=${info.head}; baseCommit=${info.head}; primaryBaseCommit=${info.head}; sourceCommit=${candidateCommit}. The workspace HEAD is sourceCommit, the worker-created integration candidate directly on expectedBase. Review its change with git diff ${info.head}..${candidateCommit}; HEAD equalling sourceCommit is expected. The original accepted ticket delta is acceptedBaseCommit=${result.baseCommit} to acceptedSourceCommit=${result.sourceCommit}, prepared from primaryBaseCommit=${result.primaryBaseCommit ?? result.baseCommit}. Compare that accepted behavior with the candidate while preserving unrelated current-primary changes. These original source identifiers are evidence references, not the candidate's current baseline.`);
        const review = await this.agent(ctx, taskId, { role: 'reviewer', cwd: candidate, signal, outputSchema: REVIEW_SCHEMA, context: { previousFindings, description: task.description, plan: task.plan, baseCommit: info.head, primaryBaseCommit: info.head, expectedBase: info.head, sourceCommit: candidateCommit, acceptedBaseCommit: result.baseCommit, acceptedPrimaryBaseCommit: result.primaryBaseCommit ?? result.baseCommit, acceptedSourceCommit: result.sourceCommit, checks }, prompt: `Review the accepted result after clean integration onto a newer primary revision. Inspect read-only. Verify acceptance criteria and interactions with existing changes; do not change scope or infer new approval. ${REVIEW_GUIDANCE_PROMPT}\nAccepted change: ${result.baseCommit}..${result.sourceCommit}, now based on primaryBaseCommit=${info.head}.\n${scope}\nPlan: ${JSON.stringify(task.plan)}\nAccepted result: ${result.writtenResult}\nChecks: ${JSON.stringify(checks)}` });
        const reviewed = parseReview(structuredOutput(review), previousFindings, task.plan?.acceptanceCriteria.length);
        if (await this.git.changed(candidate) || await this.git.head(candidate) !== candidateCommit) throw new Error('Verification changed the integration candidate. Prepare new evidence before publication.');
        verification.review = { command: 'Independent integrated-result review', status: reviewed.passed ? 'passed' : 'failed', output: reviewed.summary };
        await managed.save();
        if (!reviewed.passed) throw await this.reviewFailure(ctx, task, revision, reviewed, 'Integrated result needs changes');
      }
      checks.push(verification.review!);
    }
    this.assertPublishable(ctx,result); this.assertIncludedCurrent(ctx,result); this.checkActive(task,signal);
    if (task.result?.id !== result.id || task.acceptedResultId !== result.id || task.operation?.id !== op.id) throw new Error('This integration result is stale. Prepare and accept the current revision.');
    if (await this.git.changed(candidate) || await this.git.head(candidate) !== candidateCommit) throw new Error('Verification changed the integration candidate. Prepare new evidence before publication.');
    await this.git.verifyAcceptedCandidate(candidate, candidateCommit, info.head, result.baseCommit, result.sourceCommit,result.primaryBaseCommit ?? result.baseCommit);
    await this.git.retainCommit(ctx.path, candidateCommit, `refs/bossbench/integrations/${op.id}/${op.epoch}`);
    await this.mutate(ctx, async () => { this.checkActive(task, signal); this.assertIncludedCurrent(ctx,result); op.candidateCommit = candidateCommit; op.workerRunId = task.runs.findLast(run => run.role === 'integrator')!.id; op.checks = checks; op.status = 'applying'; task.integration = 'applying'; await this.persist(ctx, 'Persist verified integration candidate before publication'); });
    this.checkActive(task, signal);
    await this.git.publish(ctx.path, ctx.record.primaryBranch, info.head, candidateCommit);
    await this.options.afterPublish?.();
    if (!await this.git.isApplied(ctx.path, ctx.record.primaryBranch, candidateCommit)) throw new Error('The expected commit was not found on the primary branch.');
    await this.mutate(ctx, async () => { await this.completeReceipt(ctx,task,candidateCommit); });
  }
  private async runCommand(command: { command: string; args: string[] }, cwd: string, signal: AbortSignal, lease: ResourceLease, timeoutMs=PROJECT_COMMAND_TIMEOUT_MS, env?:NodeJS.ProcessEnv, kind: 'check' | 'capture' = 'check'): Promise<CheckResult> {
    const commandTimingId = id('command');
    const finish = await this.observeCommand(lease, 'Running project command', command, kind, commandTimingId);
    const recorded = { command: [command.command, ...command.args].join(' '), ...(finish ? { commandTimingId } : {}) };
    try { const output = await this.processes.run({ command, cwd, signal, lease, timeoutMs, env }); await finish?.('complete',output); return { ...recorded, status: 'passed', output, exitCode: 0 }; }
    catch (error) { await finish?.(signal.aborted ? 'interrupted' : 'failed',String(error)); return { ...recorded, status: 'failed', output: String(error),...(error instanceof CommandTimeoutError?{timeoutMs:error.timeoutMs}:{}) }; }
  }
  private async startPreview(ctx: ProjectContext, task: Task, workspace: string, signal?: AbortSignal, manifest = task.result!): Promise<string> {
    if (task.archiveState === 'archiving') throw new Error('This task is being archived.');
    const key = `${this.key(ctx.record.id, task.id)}/${manifest.id}`;
    const current = this.previews.get(key);
    if (current) { await this.processes.stopPreview(key); await this.processes.release(current.leaseId); this.previews.delete(key); }
    const recipe = manifest.presentation?.preview?.command ?? ctx.record.recipe.preview;
    if (!recipe) throw new Error('This project has no preview command. Its written result is available.');
    const lease = await this.processes.allocate({ projectId: ctx.record.id, taskId: task.id, attemptId: id('preview') });
    const resultId = manifest.id;
    try {
      await this.preparation.prepare(workspace,ctx.record.recipe,lease,signal,this.commandTimeout(ctx,task));
      await repositoryCommand(workspace,['diff','--quiet']);
      await repositoryCommand(workspace,['diff','--cached','--quiet']);
      if (await this.git.head(workspace) !== (manifest.reviewSourceCommit ?? manifest.sourceCommit)) throw new Error('Preview preparation changed the recorded source revision.');
      const readinessPath = manifest.presentation?.preview?.path ?? '/';
      const preview = await this.processes.startPreview({ key, command: recipe, cwd: workspace, lease, signal, readinessPath, onExit: (reason, status) => {
        if (this.previews.get(key)?.leaseId !== lease.id) return;
        this.previews.delete(key);
        if (task.result?.id === resultId && task.result?.preview) task.result.preview = { status: status === 'unknown' ? 'failed' : 'stopped', message: reason };
        this.emit();
        void this.processes.release(lease.id).catch(error => console.error(`Preview cleanup requires recovery: ${String(error)}`));
      } });
      const url = new URL(readinessPath,preview.url).href;
      this.previews.set(key, { ...preview, url, taskId: task.id, projectId: ctx.record.id });
      if (task.result && task.result.id === resultId) task.result.preview = { status: 'ready', url };
      this.emit(); return url;
    } catch (error) { await this.processes.release(lease.id); throw error; }
  }
  async getPreviewUrl(projectId: string, taskId: string, resultId?: string, signal?: AbortSignal): Promise<string> {
    const ctx = this.context(projectId); const task = this.task(ctx, taskId);
    if (task.archiveState === 'archiving') throw new Error('This task is being archived.');
    const manifest = resultId ? task.result?.id === resultId ? task.result : task.resultHistory?.find(result=>result.id===resultId) : task.result;
    if (!manifest) throw new Error('This result revision is unavailable.');
    const key=`${this.key(projectId,taskId)}/${manifest.id}`; const existing=this.previews.get(key); if(existing) return existing.url;
    const taskKey = this.key(projectId, taskId);
    const { pending } = await this.mutate(ctx, async () => {
      if (this.task(ctx, taskId) !== task || task.archiveState === 'archiving') throw new Error('This task is being archived.');
      const starts = this.startingPreviews.get(taskKey) ?? new Map<AbortController, Promise<string>>();
      this.startingPreviews.set(taskKey, starts);
      const abort = new AbortController();
      const pending = this.openResultPreview(ctx, task, manifest, signal ? AbortSignal.any([signal, abort.signal]) : abort.signal)
        .finally(() => {
          starts.delete(abort);
          if (!starts.size) this.startingPreviews.delete(taskKey);
        });
      starts.set(abort, pending);
      // Only registration belongs in the mutation queue. Shutdown can wait for
      // preparation and its lease to settle without blocking other task writes.
      return { pending };
    });
    return pending;
  }
  private async openResultPreview(ctx: ProjectContext, task: Task, manifest: ResultManifest, signal: AbortSignal): Promise<string> {
    const previewRevision = manifest.reviewSourceCommit ?? manifest.sourceCommit;
    const directory = this.workspace(ctx, task.id, '');
    const workspace = await this.worktrees.snapshotPath(ctx.path, directory, `preview-${manifest.id}`, previewRevision);
    signal.throwIfAborted();
    return this.startPreview(ctx, task, workspace, signal, manifest);
  }
  async findProjectFiles(projectId: string, query: string): Promise<string[]> {
    const ctx = this.context(projectId);
    if (typeof query !== 'string' || query.length > 1024) throw new Error('Invalid project file search.');
    const entries = await repositoryCommand(ctx.path, ['ls-tree', '-r', '-z', 'refs/heads/' + ctx.record.primaryBranch, '--']);
    const search = query.toLowerCase();
    const paths: string[] = [];
    for (const entry of entries.split('\0')) {
      if (!entry.startsWith('100644 blob ') && !entry.startsWith('100755 blob ')) continue;
      const path = entry.slice(entry.indexOf('\t') + 1);
      if (path.toLowerCase().includes(search)) paths.push(path);
      if (paths.length === 30) break;
    }
    return paths;
  }
  private reviewResult(ctx: ProjectContext, taskId: string, resultId: string) {
    const task = this.task(ctx, taskId);
    const result = task.result?.id === resultId ? task.result : task.resultHistory?.find(item => item.id === resultId);
    if (!result || ![result.baseCommit, result.sourceCommit].every(commit => /^[\da-f]{40}(?:[\da-f]{24})?$/i.test(commit))) {
      throw new Error('This result revision is unavailable.');
    }
    return result;
  }
  async resultDiff(projectId: string, taskId: string, resultId: string, path: string) {
    const ctx = this.context(projectId);
    const result = this.reviewResult(ctx, taskId, resultId);
    if (!path || path.length > 4096 || path.includes('\0')) throw new Error('Invalid file reference.');
    const limit = 64_000;
    try {
      const patch = await repositoryCommand(ctx.path, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv',
        result.baseCommit, result.sourceCommit, '--', path], {maxBuffer: 256 * 1024});
      return {patch: patch.slice(0, limit), truncated: patch.length > limit};
    } catch (error) {
      // execFile retains the output prefix when a large patch exceeds its buffer.
      const failed = error as {code?: string; stdout?: string};
      if (failed.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && typeof failed.stdout === 'string' && failed.stdout.length)
        return {patch: failed.stdout.slice(0, limit), truncated: true};
      throw error;
    }
  }
  async resultFiles(projectId: string, taskId: string, resultId: string) {
    const ctx = this.context(projectId);
    const result = this.reviewResult(ctx, taskId, resultId);
    const [output, header] = await Promise.all([
      repositoryCommand(ctx.path, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', result.baseCommit, result.sourceCommit, '--']),
      repositoryCommand(ctx.path, ['show', '-s', '--no-show-signature', '--format=%s%x00%an%x00%aI', result.sourceCommit]),
    ]);
    const paths = output.split('\0').filter(Boolean);
    const [subject, author, date] = header.split('\0');
    return { paths: paths.slice(0, 200), truncated: paths.length > 200, commit: {id:result.sourceCommit, subject, author, date} };
  }
  async readArtifact(projectId:string,taskId:string,resultId:string,artifactPath:string):Promise<{filename:string;mediaType:string;base64:string}> {
    const ctx=this.context(projectId); const task=ctx.record.tasks.find(task=>task.id===taskId) ?? await ctx.store.readArchived(taskId);
    const result=task.result?.id===resultId ? task.result : task.resultHistory?.find(result=>result.id===resultId);
    const artifact=result?.artifacts.find(item=>item.path===artifactPath); if(!artifact) throw new Error('This retained artifact is unavailable.');
    return {filename:basename(artifact.path),mediaType:artifact.mediaType,base64:(await ctx.store.readArtifact(artifact)).toString('base64')};
  }
  async exportProject(projectId:string,destination:string):Promise<void> {
    const ctx=this.context(projectId); await this.mutate(ctx,()=>ctx.store.exportBundle(destination));
  }
  async importProject(bundlePath:string,destination:string):Promise<Snapshot> {
    const path=await RecordsStore.importBundle(bundlePath,destination);
    return this.command({type:'connectProject',commandId:id('import'),path,provider:'codex'});
  }
  private async archiveCommand(ctx:ProjectContext,command:Extract<AppCommand,{type:'prepareCombinedResult'|'archiveTask'|'restoreTask'}>):Promise<void> {
    if (ctx.record.commandIds.includes(command.commandId)) return;
    if (command.type === 'restoreTask') {
      await this.mutate(ctx, async () => {
        if (ctx.record.commandIds.includes(command.commandId)) return;
        const next = { ...ctx.record, commandIds: [...ctx.record.commandIds, command.commandId] };
        let restored: ProjectRecord;
        try { restored = await ctx.store.restore(next, command.taskId); }
        catch (error) {
          const durable = await ctx.store.load();
          if (!durable?.commandIds.includes(command.commandId)) throw error;
          restored = durable;
        }
        const activeTasks = new Map(ctx.record.tasks.map(task => [task.id, task]));
        ctx.record = {
          ...restored,
          tasks: restored.tasks.map(task => activeTasks.get(task.id) ?? task),
          conversation: ctx.record.conversation,
        };
        this.emit();
      });
      return;
    }
    const family = await this.mutate(ctx, async () => {
      if (ctx.record.commandIds.includes(command.commandId)) return [];
      const task = this.task(ctx, command.taskId);
      if (task.parentTaskId && ctx.record.tasks.some(parent => parent.id === task.parentTaskId)) throw new Error('Archive the parent outcome to retain its delegated family together.');
      const items = [task, ...(task.childTaskIds ?? []).map(childId => this.task(ctx, childId))];
      if (items.some(item => item.archiveState === 'archiving')) throw new Error('This outcome is already being archived.');
      for (const item of items) item.archiveState = 'archiving';
      try { await this.persist(ctx, 'Begin explicit archive and revoke execution intent'); }
      catch (error) {
        for (const item of items) item.archiveState = 'failed';
        this.emit();
        throw error;
      }
      for (const item of items) {
        const key = this.key(ctx.record.id, item.id);
        this.scheduler.remove(key);
        this.jobs.get(key)?.abort.abort();
      }
      return items;
    });
    if (!family.length) return;
    const ids = new Set(family.map(item => item.id));
    try {
      await Promise.all(family.map(item=>this.jobs.get(this.key(ctx.record.id,item.id))?.promise));
      await this.stopTaskPreviews(ctx, ids);
      await this.refreshRecoveryHolds();
      if(this.processes.recoveryIssues().some(issue=>issue.projectId===ctx.record.id && issue.taskId && ids.has(issue.taskId))) throw new Error('Archive requires verified shutdown of every previous worker and preview. Unknown process ownership remains fenced.');
      if(family.some(item=>this.scheduler.isActive(this.key(ctx.record.id,item.id)))) throw new Error('Archive is waiting for confirmed process shutdown. Its records and resources are retained.');
      await this.mutate(ctx, async () => {
        for (const item of family) {
          if (item.stage !== 'complete' && await this.noteAppliedCandidate(ctx, item)) {
            if (item.operation!.checks.some(check => check.status !== 'passed')) throw new Error('Applied changes require verification recovery before archival.');
            await this.completeReceipt(ctx, item, item.operation!.appliedCommit, true);
          } else if (item.stage === 'applying') {
            item.stage = item.result ? 'results' : 'planning';
            item.integration = 'failed';
            if (item.operation) item.operation.status = 'failed';
          }
          if (item.stage === 'complete' || item.stage === 'cancelled' || item.stage === 'backlog') {
            item.execution = 'idle';
            item.attention = 'none';
            delete item.intervention;
          } else if (item.stage === 'results' && !item.operation) {
            item.execution = 'idle';
            item.attention = 'result-ready';
            delete item.intervention;
          } else if (item.execution === 'running' || item.execution === 'queued') {
            item.execution = 'interrupted';
          }
          delete item.waitingReason;
          const stoppedAt = now();
          for (const run of item.runs) if (run.status === 'running') {
            run.status = 'interrupted';
            run.finishedAt = stoppedAt;
            if (run.usage && run.usage.status !== 'unavailable') run.usage.status = 'partial';
          }
          recordTiming(item, stoppedAt);
        }
        const archiveRecord: ProjectRecord = {
          ...ctx.record,
          revision: ctx.record.revision + 1,
          commandIds: [...ctx.record.commandIds, command.commandId],
          tasks: ctx.record.tasks.map(item => ids.has(item.id) ? { ...item, archiveState: 'active' } : item),
        };
        let archived: ProjectRecord;
        try { archived = await ctx.store.archive(archiveRecord, [...ids]); }
        catch (error) {
          const durable = await ctx.store.load();
          if (!durable?.commandIds.includes(command.commandId) || ![...ids].every(id => durable.archives?.some(task => task.id === id))) throw error;
          archived = durable;
        }
        // Unrelated jobs still reference their live task and conversation objects.
        ctx.record = {
          ...archived,
          tasks: ctx.record.tasks.filter(item => !ids.has(item.id)),
          conversation: ctx.record.conversation,
        };
        this.emit();
        this.scheduleArchiveCleanup(ctx, archived.archives!.filter(item => ids.has(item.id)));
      });
    } catch(error) {await this.mutate(ctx,async()=>{for(const item of family) if(ctx.record.tasks.includes(item)) {item.archiveState='failed';this.block(item,`Archive could not finish; retained records remain available. ${String(error)}`);}await this.persist(ctx,'Record incomplete archive');});throw error;}
  }
  private scheduleArchiveCleanup(ctx: ProjectContext, archives: NonNullable<ProjectRecord['archives']>): void {
    if (!archives.length) return;
    for (const { id } of archives) this.activity.delete(this.key(ctx.record.id, id));
    // The durable archive index also serves as the retry list on restart.
    // A restore invalidates this job even if the same task is archived again.
    ctx.cleanup = (ctx.cleanup ?? Promise.resolve()).then(async () => {
      for (const { id, restoreCommit } of archives) {
        const stillArchived = () => !this.closed && !!ctx.record.archives?.some(item => item.id === id && item.restoreCommit === restoreCommit);
        if (!stillArchived()) continue;
        try { await this.worktrees.archive(ctx.path, this.workspace(ctx, id, ''), stillArchived); }
        catch (error) { console.error(`Archive cleanup for ${id} will retry on restart: ${String(error)}`); }
      }
    });
  }
  async waitForIdle(): Promise<void> {
    for (;;) {
      await this.pump();
      const active = [...this.jobs.values()].map(job => job.promise);
      if (!active.length) { await Promise.all([...this.projects.values()].map(async ctx => { await ctx.queue; await ctx.cleanup; })); await this.pump(); if (!this.jobs.size) return; }
      else await Promise.all(active);
    }
  }
  async shutdown(): Promise<void> {
    if (this.closed) return; this.closed = true;
    clearTimeout(this.activityTimer); this.activityTimer = undefined;
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.all([...this.previews.keys()].map(key => this.processes.stopPreview(key)));
    this.previews.clear(); await this.waitForIdle();
    await this.processes.shutdown();
    for (const ctx of this.projects.values()) {
      await ctx.queue;
      await this.mutate(ctx,async()=>{
        let changed=false;
        for(const task of ctx.record.tasks) if(task.execution==='running'||task.runs.some(run=>run.status==='running')) {
          for(const run of task.runs) if(run.status==='running'){run.status='interrupted';run.finishedAt=now();if(run.usage && run.usage.status!=='unavailable')run.usage.status='partial';}
          if(task.stage==='backlog'||task.stage==='cancelled')task.execution='idle';
          else {this.block(task,'Run interrupted by shutdown. Retry to continue from the last saved checkpoint.');task.execution='interrupted';}
          changed=true;
        }
        if(changed)await this.persist(ctx,'Retain interrupted work at shutdown');
      });
    }
    this.db?.close();
  }
}
