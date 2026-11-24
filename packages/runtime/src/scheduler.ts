import type { ProviderId, Task } from '../../contracts/src/index.js';

export interface ScheduledJob {
  key: string;
  projectId: string;
  taskId: string;
  kind?: 'task' | 'chat';
  provider: ProviderId;
  integration: boolean;
  /** Canonical repository path. Only integration jobs hold this mutex. */
  repository: string;
  resources: string[];
}
export interface SchedulerLimits { globalLimit: number; providerLimits: Partial<Record<ProviderId, number>> }
export interface SchedulingWait { kind: 'dependency' | 'capacity' | 'resource' | 'repository' | 'previous'; reason: string }
type ActiveJob = Omit<ScheduledJob, 'provider'> & { provider?: ProviderId };

/** Deterministic admission control for jobs and their provider slots. */
export class FairScheduler {
  private readonly pending = new Map<string, ScheduledJob>();
  private readonly active = new Map<string, ActiveJob>();
  private readonly providerWaits = new Map<string, { provider: ProviderId; settle: (granted: boolean) => void }>();
  private readonly projectLimits = new Map<string, number>();
  private lastProject?: string;
  private limits: SchedulerLimits = { globalLimit: 4, providerLimits: {} };

  constructor(private readonly onProviderReleased?: () => void) {}

  configure(limits: SchedulerLimits): void {
    assertLimit(limits.globalLimit);
    for (const limit of Object.values(limits.providerLimits)) assertLimit(limit!);
    this.limits = { globalLimit: limits.globalLimit, providerLimits: { ...limits.providerLimits } };
    this.admitWaitingProviders();
  }
  setProjectLimit(projectId: string, limit: number): void { assertLimit(limit); this.projectLimits.set(projectId, limit); }
  enqueue(job: ScheduledJob): void { this.pending.set(job.key, { ...job, resources: [...new Set(job.resources)].sort() }); }
  /** Unknown previous processes retain capacity and resource ownership until reconciled. */
  hold(job: ScheduledJob): void { this.active.set(job.key, { ...job, resources: [...job.resources] }); }
  changeProvider(key: string, provider: ProviderId): void {
    const current = this.active.get(key);
    if (!current || current.provider === provider) return;
    if (!this.providerAvailable(provider)) throw new Error('The newly selected provider has no available slot. Retry after its current work settles.');
    this.active.set(key, { ...current, provider });
    this.admitWaitingProviders();
    this.onProviderReleased?.();
  }
  waitForProvider(key: string, provider: ProviderId, signal: AbortSignal): Promise<void> | undefined {
    signal.throwIfAborted();
    const current = this.active.get(key);
    if (!current || current.provider === provider) return;
    if (this.providerAvailable(provider)) {
      this.changeProvider(key, provider);
      return;
    }

    // A task keeps its project slot and resource locks while waiting. Release its
    // previous provider slot so two tasks can switch in opposite directions.
    this.active.set(key, { ...current, provider: undefined });
    return new Promise((resolve, reject) => {
      const abort = () => settle(false);
      const settle = (granted: boolean) => {
        this.providerWaits.delete(key);
        signal.removeEventListener('abort', abort);
        if (granted) resolve();
        else reject(signal.reason ?? new Error('Provider slot wait ended.'));
      };
      this.providerWaits.set(key, { provider, settle });
      signal.addEventListener('abort', abort, { once: true });
      this.admitWaitingProviders();
      this.onProviderReleased?.();
    });
  }
  private providerAvailable(provider: ProviderId): boolean {
    const limit = this.limits.providerLimits[provider];
    return limit === undefined || [...this.active.values()].filter(job => job.provider === provider).length < limit;
  }
  private admitWaitingProviders(): void {
    for (const [key, { provider, settle }] of this.providerWaits) {
      if (!this.providerAvailable(provider)) continue;
      const job = this.active.get(key)!;
      this.active.set(key, { ...job, provider });
      settle(true);
    }
  }
  remove(key: string): void { this.pending.delete(key); }
  finish(key: string): void {
    this.providerWaits.get(key)?.settle(false);
    this.active.delete(key);
    this.admitWaitingProviders();
  }
  isActive(key: string): boolean { return this.active.has(key); }
  isQueued(key: string): boolean { return this.pending.has(key); }
  queued(): ScheduledJob[] { return [...this.pending.values()].map(job => ({ ...job, resources: [...job.resources] })); }
  status(): SchedulerLimits & { activeJobs: number; queuedJobs: number } { return { ...this.limits, providerLimits: { ...this.limits.providerLimits }, activeJobs: this.active.size, queuedJobs: this.pending.size }; }

  waiting(job: ScheduledJob, dependency?: string): SchedulingWait | undefined {
    if (dependency) return { kind: 'dependency', reason: dependency };
    if (this.active.has(job.key)) return { kind: 'previous', reason: 'Waiting for the previous run to finish stopping.' };
    const active = [...this.active.values()];
    if (job.integration && active.some(other => other.integration && other.repository === job.repository)) return { kind: 'repository', reason: 'Waiting for another integration in this repository.' };
    const held = new Set(active.flatMap(other => other.resources));
    const resource = job.resources.find(key => held.has(key));
    if (resource) return { kind: 'resource', reason: `Waiting for shared resource: ${resource}.` };
    if (active.length >= this.limits.globalLimit) return { kind: 'capacity', reason: 'Queued for a global agent slot.' };
    if (active.filter(other => other.projectId === job.projectId).length >= (this.projectLimits.get(job.projectId) ?? 2)) return { kind: 'capacity', reason: 'Queued for a project agent slot.' };
    if (!this.providerAvailable(job.provider)) return { kind: 'capacity', reason: `Queued for a ${job.provider} agent slot.` };
    return undefined;
  }

  /** Round-robin projects; within each, the oldest eligible intent starts first. */
  take(dependencies: ReadonlyMap<string, string> = new Map()): ScheduledJob | undefined {
    const queued = [...this.pending.values()];
    const projects = [...new Set(queued.map(job => job.projectId))];
    const last = this.lastProject ? projects.indexOf(this.lastProject) : -1;
    const order = last < 0 ? projects : [...projects.slice(last + 1), ...projects.slice(0, last + 1)];
    for (const project of order) {
      const job = queued.find(candidate => candidate.projectId === project && !this.waiting(candidate, dependencies.get(candidate.key)));
      if (!job) continue;
      this.pending.delete(job.key); this.active.set(job.key, job); this.lastProject = project;
      return { ...job, resources: [...job.resources] };
    }
    return undefined;
  }
}

export function assertLimit(limit: number): void { if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('Concurrency limits must be integers between 1 and 32.'); }
export function validateDependencyChange(tasks: Pick<Task, 'id' | 'dependsOn'>[], taskId: string, dependsOn: string[]): void {
  if (new Set(dependsOn).size !== dependsOn.length) throw new Error('Dependencies must be unique.');
  const graph = new Map(tasks.map(task => [task.id, task.id === taskId ? dependsOn : task.dependsOn ?? []]));
  graph.set(taskId, dependsOn);
  for (const dependency of dependsOn) {
    if (dependency === taskId) throw new Error('A task cannot depend on itself.');
    if (!tasks.some(task => task.id === dependency)) throw new Error('Dependencies must be existing tasks in this project.');
  }
  const visiting = new Set<string>(); const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error('The dependency graph must not contain a cycle.');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) visit(dependency);
    visiting.delete(id); visited.add(id);
  };
  for (const id of graph.keys()) visit(id);
}
