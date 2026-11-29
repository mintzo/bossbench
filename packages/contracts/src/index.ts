import type { CaptureDetails, ReviewReference } from './presentation.js';
import type { ReviewItem } from './review.js';

export type ProviderId = 'fake' | 'codex' | 'claude';
export interface AgentConfig { provider: ProviderId; model?: string; effort?: string }
export type ProjectAgentRole = 'boss' | 'planning' | 'coding';
export type ProjectAgentOverrides = Partial<Record<ProjectAgentRole, AgentConfig>>;
export interface CommandSpec { command: string; args: string[] }
export const DEFAULT_COMMAND_TIMEOUT_MS = 30 * 60_000;
export const MAX_COMMAND_TIMEOUT_MS = 2 * 60 * 60_000;
export interface ProjectRecipe { commandTimeoutMs?: number; dependencySetup?: 'auto' | 'manual'; prepare?: CommandSpec[]; check: CommandSpec[]; browserCheck?: CommandSpec[]; preview?: CommandSpec; capture?: CommandSpec[]; artifacts?: string[]; inspection?: string }
export interface ProviderStatus { id: ProviderId; installed: boolean; ready: boolean; version?: string; message?: string; defaultModel?: string; models?: { id: string; name: string; efforts: string[]; isDefault?: boolean; defaultEffort?: string }[] }
export interface ModelUsage { model: string; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; reasoningOutputTokens?: number; totalTokens?: number; cost?: number }
export interface Usage { inputTokens?: number; outputTokens?: number; totalTokens?: number; cost?: number; status: 'measured' | 'partial' | 'unavailable'; model?: string; source?: string; measuredAt?: string; costKind?: 'estimated' | 'reported'; currency?: string; models?: ModelUsage[]; measurementId?: string }
export interface ProviderAllowance { provider: ProviderId; status: 'available' | 'stale' | 'unavailable'; scope: 'account'; windows: { id: string; label: string; usedPercent?: number; remainingPercent?: number; resetsAt?: string; windowMinutes?: number }[]; updatedAt?: string; refreshedAt: string; message?: string }
export interface AgentEvent { type: 'progress' | 'tool' | 'usage'; text?: string; usage?: Usage; activity?: { id: string; label: string; detail?: string; kind?: 'tool'; status: 'running' | 'complete' | 'failed' } }
export interface ActivityEntry { id: string; label: string; detail?: string; kind?: 'tool' | 'check' | 'capture'; output?: string; source: 'agent' | 'runtime'; role?: RunRole; parentId?: string; status: 'running' | 'complete' | 'failed' | 'interrupted'; startedAt: string; updatedAt: string }
/** Transient observations only. Never saved to project records or sent to an agent. */
export interface TaskActivity { entries: ActivityEntry[]; lastEventAt?: string; heartbeatAt?: string }
export type RunRole = 'boss' | 'worker' | 'reviewer' | 'integrator';
/** Machine-local provider state; never copied between workspaces or providers. */
export interface AgentSession { id: string; tokenUsage?: Record<string, number>; unfinished?: boolean }
export interface AgentRunRequest {
  id: string; role: RunRole; cwd: string; prompt: string; config: AgentConfig;
  context?: Record<string, unknown>; outputSchema?: Record<string, unknown>;
  /** Assigned by the runtime, never accepted from task text or the renderer. */
  env?: Record<string, string>; writableRoots?: string[];
  session?: AgentSession; onSession?: (session: AgentSession) => Promise<void>;
  signal?: AbortSignal; onEvent?: (event: AgentEvent) => void;
}
export interface AgentRunResponse { text: string; structured?: unknown; usage?: Usage; sessionId?: string; actualConfiguration?: AgentConfig; providerVersion?: string }
export interface AgentAdapter { id: ProviderId; supportsWorkerSessions?: boolean; detect(): Promise<ProviderStatus>; run(request: AgentRunRequest): Promise<AgentRunResponse>; resolveConfiguration?(config: AgentConfig): Promise<{configuration: AgentConfig; providerVersion?: string}>; accountAllowance?(): Promise<ProviderAllowance> }
export type Stage = 'backlog' | 'planning' | 'ready' | 'execution' | 'validation' | 'results' | 'applying' | 'complete' | 'cancelled';
export type Execution = 'idle' | 'queued' | 'running' | 'waiting' | 'blocked' | 'interrupted' | 'failed';
export const RECOVERY_ACTIONS = ['repair', 'extend-timeout', 'resume', 'rebuild-workspace', 'defer-review'] as const;
export type RecoveryAction = typeof RECOVERY_ACTIONS[number];
export const AUTOMATIC_REPAIR_LIMIT = 2;
export const REASSESSED_REPAIR_LIMIT = 4;
export interface RecoveryGuidance { issue: string; impact?: string; userRequest: string; resolution?: 'agent' | 'user'; repairInstructions?: string; suggestedAnswers?: string[] }
export interface ReviewRevision { baseCommit: string; sourceCommit: string; reviewSourceCommit: string }
export interface ReviewFinding extends ReviewRevision {
  issue: string; instructions: string; snapshot: string;
  items?: ReviewItem[];
  reassessment?: RepairReassessment & { criteria: number[]; completionTest?: string };
}
export interface DeferredReview { finding: ReviewFinding; report: string }
export interface RepairReassessment {
  status: 'pending' | 'running' | 'repair' | 'needs-input' | 'stop';
  summary?: string; instructions?: string; question?: string; suggestedAnswers?: string[];
}
export interface TaskRecovery { kind: 'timeout' | 'checks' | 'review' | 'setup' | 'agent' | 'blocked' | 'workspace'; summary: string; details: string; actions: RecoveryAction[]; timeoutMs?: number; nextTimeoutMs?: number; guidance?: RecoveryGuidance; reviewFinding?: ReviewFinding }
export interface AnswerChoiceDetail { answer: string; description: string; mode: 'direct' | 'details' | 'confirm' }
export interface TaskQuestion { prompt: string; choices: string[]; choiceDetails?: AnswerChoiceDetail[] }
export interface Intervention extends TaskQuestion { id: string; kind: 'question' | 'recovery' | 'permission'; createdAt: string; phase?: 'planning' | 'integration'; recovery?: TaskRecovery }
export interface PlannedTicket { key: string; title: string; description: string; acceptanceCriteria: string[]; steps: string[]; dependsOn: string[]; resources?: string[] }
export interface BossPlan { title: string; summary: string; acceptanceCriteria: string[]; steps: string[]; question?: TaskQuestion; tickets?: PlannedTicket[]; delegationReason?: string }
export interface CheckResult { command: string; status: 'passed' | 'failed' | 'not-run'; output: string; exitCode?: number; timeoutMs?: number; commandTimingId?: string }
export interface Artifact { path: string; sha256: string; mediaType: string; size: number; objectId?: string }
/** A user-facing handoff, separate from implementation and verification notes. */
export interface ResultPresentation {
  kind: 'visual' | 'behavior' | 'written';
  instructions: string[];
  artifacts: { path: string; label: string; caption: string; capture?: CaptureDetails | null }[];
  preview?: { command: CommandSpec; path: string };
  unavailableReason?: string;
}
export interface ResultManifest {
  id: string; taskId: string; ticketId: string; runId: string; sourceCommit: string; baseCommit: string;
  /** Retained preview snapshot. Only sourceCommit is eligible for integration. */
  reviewSourceCommit?: string;
  summary: string; writtenResult: string; deferredReview?: DeferredReview; checks: CheckResult[]; artifacts: Artifact[];
  acceptance?: { criterion: string; evidence?: string }[];
  presentation?: ResultPresentation;
  createdAt: string; preview?: { url?: string; status: 'ready' | 'stopped' | 'failed' | 'starting'; message?: string };
  kind?: 'ticket' | 'combined' | 'reconciliation'; includedResults?: {taskId:string;resultId:string;sourceCommit:string;baseCommit:string}[]; supersedesResultId?: string; primaryBaseCommit?: string;
}
export interface RunRecord { id: string; role: RunRole; repairExecution?: boolean; status: 'running' | 'complete' | 'failed' | 'interrupted'; configuration: AgentConfig; requestedConfiguration?: AgentConfig; actualConfiguration?: AgentConfig; providerVersion?: string; startedAt: string; finishedAt?: string; summary?: string; usage?: Usage; sessionId?: string }
export interface BossChatMessage { id: string; role: 'user' | 'assistant'; content: string; createdAt: string; inReplyTo?: string; taskIds?: string[] }
/** An absent conversationId on an older turn identifies the original project conversation. */
export interface BossChatTurn { review?: ReviewReference; id: string; conversationId?: string; userMessageId: string; status: 'queued' | 'running' | 'complete' | 'failed' | 'interrupted' | 'cancelled'; configuration: AgentConfig; runIds: string[]; createdAt: string; finishedAt?: string; error?: string; waitingReason?: string }
export interface BossThread {
  id: string; kind: 'project' | 'task' | 'decision'; title: string; createdAt: string;
  taskId?: string; interventionId?: string; question?: string;
}
export interface BossConversation { activity?: BossExecutionEvent[]; messages: BossChatMessage[]; turns: BossChatTurn[]; runs: RunRecord[]; threads?: BossThread[] }
export type BossChatAction =
  | { type: 'createTask'; title: string; description: string; start: boolean }
  | { type: 'startTask' | 'moveToBacklog' | 'archiveTask' | 'cancelTask'; taskId: string }
  | { type: 'updateDependencies'; taskId: string; dependsOn: string[] }
  | { type: 'answerQuestion'; taskId: string; interventionId: string; answer: string }
  | { type: 'updateProjectRequirements'; requirements: string }
  | { type: 'updateTask'; taskId: string; title: string | null; description: string | null };
export interface BossExecutionEvent {
  id: string; turnId: string; kind: 'inspectContext' | 'providerTool' | BossChatAction['type'];
  status: 'running' | 'succeeded' | 'failed' | 'awaiting-approval' | 'declined' | 'undone';
  label: string; detail?: string; taskIds: string[]; startedAt: string; finishedAt?: string;
  action?: BossChatAction; expectedRevisions?: Record<string, number>; previousRequirements?: string;
  undo?: { title: string; description: string; titleCustomized?: boolean; revision: number };
}
export interface BossChatResponse { reply: string; actions: BossChatAction[] }
export interface IntegrationOperation {
  id: string; resultId: string; sourceCommit: string; expectedBase: string; candidateCommit?: string;
  appliedCommit?: string; workerRunId?: string; epoch: number; status: 'queued' | 'preparing' | 'applying' | 'applied' | 'failed';
  error?: string; checks: CheckResult[]; requestedAt: string;
}
export interface HistoryEntry { id: string; at: string; message: string }
export type TimingState = 'backlog' | 'working' | 'waiting' | 'blocked' | 'review' | 'finished';
export interface TaskTiming {
  partial?: boolean;
  transitions: { at: string; state: TimingState; stage: Stage }[];
  commands: { id: string; command: string; category: 'setup' | 'check' | 'preview'; startedAt: string; finishedAt?: string; status: 'running' | 'complete' | 'failed' | 'interrupted'; environment?: { platform: string; arch: string } }[];
}
export interface SchedulingSettings { globalLimit: number; projectLimit: number; providerLimits: Partial<Record<ProviderId, number>> }
export interface SchedulingStatus { globalLimit: number; providerLimits: Partial<Record<ProviderId, number>>; activeJobs: number; queuedJobs: number }
export interface Task {
  id: string; ticketId: string; title: string; description: string; revision: number; createdAt: string; updatedAt: string;
  titleCustomized?: boolean;
  configuration: AgentConfig; stage: Stage; execution: Execution;
  evidence: 'pending' | 'preparing' | 'ready' | 'failed' | 'superseded';
  decision: 'none' | 'approved' | 'changes-requested' | 'completion-requested';
  attention: 'none' | 'question' | 'result-ready' | 'recovery';
  integration: 'none' | 'queued' | 'preparing' | 'applying' | 'applied' | 'failed';
  plan?: BossPlan; intervention?: Intervention; answers: { question: string; answer: string; interventionId?: string; recheckNote?: boolean }[];
  runs: RunRecord[]; result?: ResultManifest; operation?: IntegrationOperation; history: HistoryEntry[];
  timing?: TaskTiming;
  feedback?: string; acceptedResultId?: string;
  commandTimeoutMs?: number;
  repair?: { id: string; phase: 'execution' | 'integration'; failure: string; instructions?: string; reviewIssue?: string; automatic?: boolean; setup?: { refreshNpmLockfile: boolean }; review?: { applicationCommit: string } };
  automaticRepair?: {
    /** Verification budget; records without kind used the legacy shared budget. */
    phase: 'execution' | 'integration'; attempts: number; lastFailure: string; stopped?: 'limit' | 'stalled';
    /** Selects the current progress display, without resetting either budget. */
    kind?: 'setup' | 'verification' | 'review';
    deferredReview?: DeferredReview;
    review?: { findings: ReviewFinding[]; stalled?: boolean; exhausted?: boolean };
    setup?: { attempts: number; lastFailure: string; stopped?: 'limit' | 'stalled' };
    reassessment?: RepairReassessment;
  };
  /** Task IDs identify the one accountable ticket in each outcome for M2. */
  dependsOn?: string[]; resources?: string[]; waitingReason?: string;
  parentTaskId?: string; childTaskIds?: string[]; configurationMode?: 'inherit' | 'override'; archiveState?: 'active' | 'archiving' | 'failed';
  resultHistory?: ResultManifest[]; feedbackHistory?: {resultId:string;text:string;at:string}[]; acceptanceHistory?: {resultId:string;action:'approve'|'complete';at:string}[]; operationHistory?: IntegrationOperation[];
}
export interface ArchivedTask { id: string; title: string; archivedAt: string; restoreCommit: string; parentTaskId?: string; answers?: Task['answers'] }
export const MAX_PROJECT_NAME_LENGTH = 200;
export interface ProjectRecord { requirements?: string; schemaVersion: 1 | 2; id: string; name: string; primaryBranch: string; defaults: AgentConfig; agentOverrides?: ProjectAgentOverrides; recipe: ProjectRecipe; tasks: Task[]; archives?: ArchivedTask[]; conversation?: BossConversation; revision: number; commandIds: string[]; createdAt: string; scheduling?: { concurrency: number } }
export interface ProjectView extends ProjectRecord { repositoryPath: string; dirty: boolean; archivedRuns?: RunRecord[]; archivedUsageError?: string; taskActivity?: Record<string, TaskActivity> }
export interface Snapshot { projects: ProjectView[]; providers: ProviderStatus[]; updatedAt: string; scheduling?: SchedulingStatus; allowances?: ProviderAllowance[]; readiness?: {git:{ready:boolean;version?:string;message?:string}} }
export interface ArtifactContent { filename: string; mediaType: string; base64: string }
export type AppCommand =
  | { type: 'connectProject'; commandId: string; path: string; provider: ProviderId; name?: string; recipe?: ProjectRecipe }
  | { type: 'refreshProviders'; commandId: string }
  | { type: 'reorderProject'; commandId: string; projectId: string; beforeProjectId: string | null }
  | { type: 'renameProject'; commandId: string; projectId: string; name: string }
  | { type: 'createSample'; commandId: string; provider: ProviderId }
  | { type: 'createTask'; commandId: string; projectId: string; description: string; start: boolean; configuration?: AgentConfig; dependsOn?: string[]; resources?: string[] }
  | { type: 'openBossConversation'; commandId: string; projectId: string; conversationId: string; kind: BossThread['kind']; taskId?: string; interventionId?: string }
  | { type: 'sendBossMessage'; commandId: string; projectId: string; message: string; conversationId?: string; review?: ReviewReference }
  | { type: 'reviewBossActions'; commandId: string; projectId: string; turnId: string; approve: boolean }
  | { type: 'undoBossAction'; commandId: string; projectId: string; eventId: string }
  | { type: 'retryBossMessage' | 'cancelBossMessage'; commandId: string; projectId: string; turnId: string }
  | { type: 'startTask' | 'retryTask' | 'cancelTask' | 'moveToBacklog'; commandId: string; projectId: string; taskId: string }
  | { type: 'resolveRecovery'; commandId: string; projectId: string; taskId: string; interventionId: string; action: RecoveryAction; instructions?: string }
  | { type: 'answer'; commandId: string; projectId: string; taskId: string; interventionId: string; answer: string }
  | { type: 'complete' | 'approve'; commandId: string; projectId: string; taskId: string; resultId: string }
  | { type: 'requestChanges'; commandId: string; projectId: string; taskId: string; feedback: string; resultId?: string }
  | { type: 'updateDefaults'; commandId: string; projectId: string; configuration: AgentConfig; agentOverrides?: ProjectAgentOverrides }
  | { type: 'updateTaskConfiguration'; commandId: string; projectId: string; taskId: string; configuration?: AgentConfig }
  | { type: 'updateRecipe'; commandId: string; projectId: string; recipe: ProjectRecipe }
  | { type: 'prepareCombinedResult' | 'archiveTask' | 'restoreTask'; commandId: string; projectId: string; taskId: string }
  | { type: 'updateTaskScheduling'; commandId: string; projectId: string; taskId: string; dependsOn: string[]; resources: string[] }
  | { type: 'updateScheduling'; commandId: string; projectId: string; projectLimit: number; globalLimit: number; providerLimits: Partial<Record<ProviderId, number>> };
export interface RevisionFiles {
  paths: string[]; truncated: boolean;
  commit?: { id: string; subject: string; author: string; date: string };
}
export interface PreviewBounds { x: number; y: number; width: number; height: number }
export interface BossbenchAPI {
  availableDownload?(): Promise<{ version: string; url: string } | null>;
  mountPreview?(token: string, projectId: string, taskId: string, resultId: string, bounds: PreviewBounds): Promise<void>;
  resizePreview?(token: string, bounds: PreviewBounds): Promise<void>;
  unmountPreview?(token: string): Promise<void>;
  onPreviewEscape?(listener: (token: string) => void): () => void;
  snapshot(): Promise<Snapshot>;
  command(command: AppCommand): Promise<Snapshot>;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
  findProjectFiles?(projectId: string, query: string): Promise<string[]>;
  resultDiff?(projectId: string, taskId: string, resultId: string, path: string): Promise<{ patch: string; truncated: boolean }>;
  resultFiles?(projectId: string, taskId: string, resultId: string): Promise<RevisionFiles>;
  chooseDirectory(): Promise<string | null>;
  openPreview(projectId: string, taskId: string, resultId?: string): Promise<void>;
  exportProject?(projectId: string): Promise<void>;
  importProject?(): Promise<Snapshot | null>;
  openArtifact?(projectId: string, taskId: string, resultId: string, artifactPath: string): Promise<void>;
  readArtifact?(projectId: string, taskId: string, resultId: string, artifactPath: string): Promise<ArtifactContent>;
  saveArtifact?(projectId: string, taskId: string, resultId: string, artifactPath: string): Promise<void>;
}
export const QUESTION_SCHEMA = { type: 'object', additionalProperties: false, required: ['prompt', 'choices', 'choiceDetails'], properties: {
  prompt: { type: 'string' }, choices: { type: 'array', items: { type: 'string' } },
  choiceDetails: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['answer', 'description', 'mode'], properties: {
    answer: { type: 'string' }, description: { type: 'string' }, mode: { type: 'string', enum: ['direct', 'details', 'confirm'] },
  } } },
} };
export const PLAN_SCHEMA = { type: 'object', additionalProperties: false, required: ['title', 'summary', 'acceptanceCriteria', 'steps', 'question', 'tickets', 'delegationReason'], properties: {
  delegationReason: { type: ['string', 'null'] },
  title: { type: 'string' }, summary: { type: 'string' }, acceptanceCriteria: { type: 'array', items: { type: 'string' } }, steps: { type: 'array', items: { type: 'string' } },
  question: { anyOf: [{ type: 'null' }, QUESTION_SCHEMA] },
  tickets: { anyOf: [{ type:'null' }, { type:'array', maxItems:12, items: {
    type:'object', additionalProperties:false, required:['key','title','description','acceptanceCriteria','steps','dependsOn','resources'], properties: {
      key:{type:'string'}, title:{type:'string'}, description:{type:'string'}, acceptanceCriteria:{type:'array',items:{type:'string'}}, steps:{type:'array',items:{type:'string'}}, dependsOn:{type:'array',items:{type:'string'}}, resources:{type:'array',items:{type:'string'}}
    }
  } }] }
} };
export const BOSS_CHAT_SCHEMA = { type: 'object', additionalProperties: false, required: ['reply', 'actions'], properties: {
  reply: { type: 'string' }, actions: { type: 'array', maxItems: 5, items: { anyOf: [
    { type: 'object', additionalProperties: false, required: ['type', 'title', 'description', 'start'], properties: {
      type: { type: 'string', enum: ['createTask'] }, title: { type: 'string' }, description: { type: 'string' }, start: { type: 'boolean' }
    } },
    { type: 'object', additionalProperties: false, required: ['type', 'taskId'], properties: {
      type: { type: 'string', enum: ['startTask', 'moveToBacklog', 'archiveTask', 'cancelTask'] }, taskId: { type: 'string' }
    } },
    { type: 'object', additionalProperties: false, required: ['type', 'taskId', 'dependsOn'], properties: {
      type: { type: 'string', enum: ['updateDependencies'] }, taskId: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } }
    } },
    { type: 'object', additionalProperties: false, required: ['type', 'taskId', 'interventionId', 'answer'], properties: {
      type: { type: 'string', enum: ['answerQuestion'] }, taskId: { type: 'string' }, interventionId: { type: 'string' }, answer: { type: 'string' }
    } },
    { type: 'object', additionalProperties: false, required: ['type', 'requirements'], properties: {
      type: { type: 'string', enum: ['updateProjectRequirements'] }, requirements: { type: 'string' }
    } },
    { type: 'object', additionalProperties: false, required: ['type', 'taskId', 'title', 'description'], properties: {
      type: { type: 'string', enum: ['updateTask'] }, taskId: { type: 'string' },
      title: { type: ['string', 'null'] }, description: { type: ['string', 'null'] }
    } },
  ] } }
} };
