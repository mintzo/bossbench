export type ProviderId = 'fake' | 'codex' | 'claude';
export interface AgentConfig { provider: ProviderId; model?: string; effort?: string }
export interface CommandSpec { command: string; args: string[] }
export interface ProjectRecipe { prepare?: CommandSpec[]; check: CommandSpec[]; preview?: CommandSpec }
export interface ProviderStatus { id: ProviderId; installed: boolean; ready: boolean; version?: string; message?: string; models?: { id: string; name: string; efforts: string[] }[] }
export interface Usage { inputTokens?: number; outputTokens?: number; totalTokens?: number; cost?: number; status: 'measured' | 'partial' | 'unavailable'; model?: string }
export interface AgentEvent { type: 'progress' | 'tool' | 'usage'; text?: string; usage?: Usage }
export type RunRole = 'boss' | 'worker' | 'reviewer' | 'integrator';
export interface AgentRunRequest {
  id: string; role: RunRole; cwd: string; prompt: string; config: AgentConfig;
  context?: Record<string, unknown>; outputSchema?: Record<string, unknown>;
  /** Assigned by the runtime, never accepted from task text or the renderer. */
  env?: Record<string, string>; writableRoots?: string[];
  signal?: AbortSignal; onEvent?: (event: AgentEvent) => void;
}
export interface AgentRunResponse { text: string; structured?: unknown; usage?: Usage; sessionId?: string }
export interface AgentAdapter { id: ProviderId; detect(): Promise<ProviderStatus>; run(request: AgentRunRequest): Promise<AgentRunResponse> }
export type Stage = 'backlog' | 'planning' | 'ready' | 'execution' | 'validation' | 'results' | 'applying' | 'complete' | 'cancelled';
export type Execution = 'idle' | 'queued' | 'running' | 'waiting' | 'blocked' | 'interrupted' | 'failed';
export interface Intervention { id: string; kind: 'question' | 'recovery' | 'permission'; prompt: string; choices: string[]; createdAt: string }
export interface BossPlan { title: string; summary: string; acceptanceCriteria: string[]; steps: string[]; question?: { prompt: string; choices: string[] } }
export interface CheckResult { command: string; status: 'passed' | 'failed' | 'not-run'; output: string; exitCode?: number }
export interface Artifact { path: string; sha256: string; mediaType: string; size: number }
export interface ResultManifest {
  id: string; taskId: string; ticketId: string; runId: string; sourceCommit: string; baseCommit: string;
  summary: string; writtenResult: string; checks: CheckResult[]; artifacts: Artifact[];
  createdAt: string; preview?: { url?: string; status: 'ready' | 'stopped' | 'failed' | 'starting'; message?: string };
}
export interface RunRecord { id: string; role: RunRole; status: 'running' | 'complete' | 'failed' | 'interrupted'; configuration: AgentConfig; startedAt: string; finishedAt?: string; summary?: string; usage?: Usage; sessionId?: string }
export interface IntegrationOperation {
  id: string; resultId: string; sourceCommit: string; expectedBase: string; candidateCommit?: string;
  appliedCommit?: string; workerRunId?: string; epoch: number; status: 'queued' | 'preparing' | 'applying' | 'applied' | 'failed';
  error?: string; checks: CheckResult[]; requestedAt: string;
}
export interface HistoryEntry { id: string; at: string; message: string }
export interface SchedulingSettings { globalLimit: number; projectLimit: number; providerLimits: Partial<Record<ProviderId, number>> }
export interface SchedulingStatus { globalLimit: number; providerLimits: Partial<Record<ProviderId, number>>; activeJobs: number; queuedJobs: number }
export interface Task {
  id: string; ticketId: string; title: string; description: string; revision: number; createdAt: string; updatedAt: string;
  configuration: AgentConfig; stage: Stage; execution: Execution;
  evidence: 'pending' | 'preparing' | 'ready' | 'failed' | 'superseded';
  decision: 'none' | 'approved' | 'changes-requested' | 'completion-requested';
  attention: 'none' | 'question' | 'result-ready' | 'recovery';
  integration: 'none' | 'queued' | 'preparing' | 'applying' | 'applied' | 'failed';
  plan?: BossPlan; intervention?: Intervention; answers: { question: string; answer: string }[];
  runs: RunRecord[]; result?: ResultManifest; operation?: IntegrationOperation; history: HistoryEntry[];
  feedback?: string; acceptedResultId?: string;
  /** Task IDs identify the one accountable ticket in each outcome for M2. */
  dependsOn?: string[]; resources?: string[]; waitingReason?: string;
}
export interface ProjectRecord { schemaVersion: 1; id: string; name: string; primaryBranch: string; defaults: AgentConfig; recipe: ProjectRecipe; tasks: Task[]; revision: number; commandIds: string[]; createdAt: string; scheduling?: { concurrency: number } }
export interface ProjectView extends ProjectRecord { repositoryPath: string; dirty: boolean }
export interface Snapshot { projects: ProjectView[]; providers: ProviderStatus[]; updatedAt: string; scheduling?: SchedulingStatus }
export type AppCommand =
  | { type: 'connectProject'; commandId: string; path: string; provider: ProviderId; name?: string; recipe?: ProjectRecipe }
  | { type: 'createSample'; commandId: string; provider: ProviderId }
  | { type: 'createTask'; commandId: string; projectId: string; description: string; start: boolean; configuration?: AgentConfig; dependsOn?: string[]; resources?: string[] }
  | { type: 'startTask' | 'retryTask' | 'cancelTask'; commandId: string; projectId: string; taskId: string }
  | { type: 'answer'; commandId: string; projectId: string; taskId: string; interventionId: string; answer: string }
  | { type: 'complete' | 'approve'; commandId: string; projectId: string; taskId: string; resultId: string }
  | { type: 'requestChanges'; commandId: string; projectId: string; taskId: string; feedback: string }
  | { type: 'updateDefaults'; commandId: string; projectId: string; configuration: AgentConfig }
  | { type: 'updateTaskScheduling'; commandId: string; projectId: string; taskId: string; dependsOn: string[]; resources: string[] }
  | { type: 'updateScheduling'; commandId: string; projectId: string; projectLimit: number; globalLimit: number; providerLimits: Partial<Record<ProviderId, number>> };
export interface BossbenchAPI {
  snapshot(): Promise<Snapshot>;
  command(command: AppCommand): Promise<Snapshot>;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
  chooseDirectory(): Promise<string | null>;
  openPreview(projectId: string, taskId: string): Promise<void>;
}
export const PLAN_SCHEMA = { type: 'object', additionalProperties: false, required: ['title', 'summary', 'acceptanceCriteria', 'steps', 'question'], properties: {
  title: { type: 'string' }, summary: { type: 'string' }, acceptanceCriteria: { type: 'array', items: { type: 'string' } }, steps: { type: 'array', items: { type: 'string' } },
  question: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['prompt', 'choices'], properties: { prompt: { type: 'string' }, choices: { type: 'array', items: { type: 'string' } } } }] }
} };
