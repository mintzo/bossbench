import type { ProjectView, RunRecord, Task } from '../../contracts/src/index';
import { isTicketComplete } from './model';

export function projectRuns(project: ProjectView): RunRecord[] {
  return distinctRuns([...project.tasks.flatMap(task => task.runs), ...(project.archivedRuns || []), ...(project.conversation?.runs || [])]);
}

export function distinctRuns(runs: RunRecord[]): RunRecord[] {
  return [...new Map(runs.map(run => [run.id, run])).values()];
}

export function elapsedMilliseconds(record: Pick<RunRecord, 'startedAt' | 'finishedAt' | 'status'>, at = Date.now()): number {
  const start = Date.parse(record.startedAt);
  const end = record.finishedAt ? Date.parse(record.finishedAt) : record.status === 'running' ? at : start;
  return Math.max(0, end - start);
}

type TimedRecord = Pick<RunRecord, 'startedAt' | 'finishedAt' | 'status'>;

export function measuredMilliseconds(record: TimedRecord, at: number): number | undefined {
  if (!record.finishedAt && record.status !== 'running') return undefined;
  const value = elapsedMilliseconds(record, at);
  return Number.isFinite(value) ? value : undefined;
}

export function recordedDuration(records: TimedRecord[], at: number) {
  let milliseconds = 0;
  let measured = 0;
  for (const record of records) {
    const value = measuredMilliseconds(record, at);
    if (value === undefined) continue;
    milliseconds += value;
    measured++;
  }
  return { milliseconds, known: !records.length || measured > 0, partial: measured < records.length };
}

export interface UsageSummary {
  runCount: number; totalTokens?: number; tokenStatus: 'measured' | 'partial' | 'unavailable';
  costs: { currency: string; value: number; estimated: boolean; partial: boolean }[];
  agentMilliseconds: number;
}
export function summarizeRuns(input: RunRecord[], at = Date.now()): UsageSummary {
  const runs = distinctRuns(input);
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
    agentMilliseconds: recordedDuration(runs, at).milliseconds,
  };
}
function observationEnd(task: Task, at: number) {
  const terminal = task.stage === 'complete' || task.stage === 'cancelled';
  if (!terminal && !isTicketComplete(task)) return at;
  const last = task.timing?.transitions.at(-1);
  if (last?.state === 'finished') return Date.parse(last.at);
  return Date.parse(terminal ? task.updatedAt : task.result?.createdAt ?? task.updatedAt);
}

export function taskWallTime(task: Task, at = Date.now()): number {
  return Math.max(0, observationEnd(task, at) - Date.parse(task.createdAt));
}

export function summarizeTiming(task: Task, family: Task[] = [task], at = Date.now()) {
  const firstResult = [...(task.resultHistory ?? []), ...(task.result ? [task.result] : [])]
    .reduce((first, result) => Math.min(first, Date.parse(result.createdAt)), Infinity);
  const intervals = (item: Task, state: string): [number, number][] => (item.timing?.transitions ?? []).flatMap((entry, index, entries) =>
    entry.state === state ? [[Date.parse(entry.at), entries[index + 1] ? Date.parse(entries[index + 1]!.at) : observationEnd(item, at)]] : []);
  // A blocked child can also block its parent. Count overlapping waits once.
  const union = (input: [number, number][]) => {
    let total = 0, end = 0;
    for (const [start, finish] of input.sort((a,b)=>a[0]-b[0])) {
      total += Math.max(0,finish-Math.max(start,end)); end = Math.max(end,finish);
    }
    return total;
  };
  const commands = [...new Map(family.flatMap(item=>item.timing?.commands ?? []).map(command=>[command.id,command])).values()];
  const commandTime = (category: 'setup' | 'check' | 'preview') => commands.filter(command=>command.category===category)
    .reduce((sum,command)=>sum+elapsedMilliseconds(command, at),0);
  return {
    firstResultMs: Number.isFinite(firstResult) ? Math.max(0,firstResult-Date.parse(task.createdAt)) : undefined,
    available: !!task.timing,
    partial: family.some(item=>!item.timing || item.timing.partial),
    blockedMs: union(family.flatMap(item=>intervals(item,'blocked'))),
    reviewMs: union(intervals(task,'review')),
    waitingMs: union(intervals(task,'waiting')),
    setupMs: commandTime('setup'), checkMs: commandTime('check'), previewMs: commandTime('preview'), commands,
  };
}
export function duration(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  if (!Number.isFinite(seconds)) return 'Unavailable';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
