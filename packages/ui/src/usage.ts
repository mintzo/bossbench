import type { ProjectView, RunRecord, Task } from '../../contracts/src/index';

export function projectRuns(project: ProjectView): RunRecord[] {
  return [...new Map([...project.tasks.flatMap(task => task.runs), ...(project.archivedRuns || []), ...(project.conversation?.runs || [])].map(run => [run.id, run])).values()];
}

export interface UsageSummary {
  runCount: number; totalTokens?: number; tokenStatus: 'measured' | 'partial' | 'unavailable';
  costs: { currency: string; value: number; estimated: boolean; partial: boolean }[];
  agentMilliseconds: number;
}
export function summarizeRuns(input: RunRecord[], at = Date.now()): UsageSummary {
  const runs = [...new Map(input.map(run => [run.id, run])).values()];
  const tokenRuns = runs.filter(run => run.usage?.totalTokens !== undefined);
  const costs = new Map<string, { currency: string; value: number; estimated: boolean; count: number; incomplete: boolean }>();
  for (const run of runs) {
    if (run.usage?.cost === undefined) continue;
    const currency = run.usage.currency || 'USD';
    const aggregate = costs.get(currency) || { currency, value: 0, estimated: false, count: 0, incomplete: false };
    aggregate.value += run.usage.cost; aggregate.count++;
    aggregate.estimated ||= run.usage.costKind !== 'reported'; aggregate.incomplete ||= run.usage.status !== 'measured'; costs.set(currency, aggregate);
  }
  return {
    runCount: runs.length,
    totalTokens: tokenRuns.length ? tokenRuns.reduce((total, run) => total + run.usage!.totalTokens!, 0) : undefined,
    tokenStatus: !tokenRuns.length ? 'unavailable' : tokenRuns.length !== runs.length || tokenRuns.some(run => run.usage!.status !== 'measured') ? 'partial' : 'measured',
    costs: [...costs.values()].map(cost => ({ currency: cost.currency, value: cost.value, estimated: cost.estimated, partial: cost.count !== runs.length || cost.incomplete })),
    agentMilliseconds: runs.reduce((total, run) => total + Math.max(0, (run.finishedAt ? Date.parse(run.finishedAt) : run.status === 'running' ? at : Date.parse(run.startedAt)) - Date.parse(run.startedAt)), 0),
  };
}
export function taskWallTime(task: Task, at = Date.now()): number {
  return Math.max(0, (['complete', 'cancelled'].includes(task.stage) ? Date.parse(task.updatedAt) : at) - Date.parse(task.createdAt));
}
export function duration(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  if (!Number.isFinite(seconds)) return 'Unavailable';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
