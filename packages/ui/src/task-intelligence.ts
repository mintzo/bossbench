import type { RunRecord, RunRole, Task } from '../../contracts/src/index';
import { isTicketComplete } from './model';
import { distinctRuns, duration, recordedDuration, summarizeRuns, summarizeTiming, taskWallTime } from './usage';

export const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const roles: Record<RunRole, string> = { boss: 'Boss', worker: 'Worker', reviewer: 'Reviewer', integrator: 'Integrator' };

export function parallelMilliseconds(runs: RunRecord[], at: number): number {
  const changes = new Map<number, number>();
  for (const run of distinctRuns(runs)) {
    const start = Date.parse(run.startedAt);
    const end = run.finishedAt ? Date.parse(run.finishedAt) : run.status === 'running' ? at : start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    changes.set(start, (changes.get(start) ?? 0) + 1);
    changes.set(end, (changes.get(end) ?? 0) - 1);
  }
  let endOfLastInterval = 0, active = 0, parallel = 0;
  for (const [time, change] of [...changes].sort(([a], [b]) => a - b)) {
    if (active >= 2) parallel += time - endOfLastInterval;
    active += change;
    endOfLastInterval = time;
  }
  return parallel;
}

function cohort(task: Task) {
  return task.parentTaskId ? 'ticket' : task.childTaskIds?.length ? 'feature' : 'task';
}

// Compare like scopes with fully measured totals. A feature includes its delegated tickets.
export function historicalTokens(task: Task, peers: Task[]) {
  const byId = new Map(peers.map(item => [item.id, item]));
  const values: number[] = [];
  for (const prior of peers) {
    if (prior.id === task.id || cohort(prior) !== cohort(task) || prior.stage !== 'complete' && !isTicketComplete(prior)
        || Date.parse(prior.updatedAt) > Date.parse(task.createdAt)) continue;
    const children = (prior.childTaskIds ?? []).map(id => byId.get(id));
    if (children.some(child => !child)) continue;
    const summary = summarizeRuns([...prior.runs, ...children.flatMap(child => child!.runs)]);
    if (summary.tokenStatus === 'measured' && summary.totalTokens !== undefined) values.push(summary.totalTokens);
  }
  if (values.length < 3) return;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return { count: values.length, scope: cohort(task), median: (values[middle]! + values[Math.floor((values.length - 1) / 2)]!) / 2 };
}

export interface TaskInsight { title: string; detail: string }
export function taskInsights(runs: RunRecord[], family: Task[], at: number, baseline?: ReturnType<typeof historicalTokens>): TaskInsight[] {
  const unique = distinctRuns(runs);
  if (!unique.length) return [];
  const summary = summarizeRuns(unique, at);
  const insights: TaskInsight[] = [];
  const allocation = (Object.keys(roles) as RunRole[]).map(role => ({ role, ...summarizeRuns(unique.filter(run => run.role === role), at) }));
  const dominant = allocation.filter(group => group.runCount).sort((a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.agentMilliseconds - a.agentMilliseconds)[0]!;
  const shares: string[] = [];
  if (summary.totalTokens) shares.push(percent.format((dominant.totalTokens ?? 0) / summary.totalTokens) + ' of recorded tokens');
  if (summary.agentMilliseconds) shares.push(percent.format(dominant.agentMilliseconds / summary.agentMilliseconds) + ' of recorded agent time');
  if (shares.length) insights.push({ title: roles[dominant.role] + (summary.totalTokens ? ' token allocation' : ' execution time'),
    detail: roles[dominant.role] + ' runs account for ' + shares.join(' and ') + '.' });

  const repairRuns = unique.filter(run => run.repairExecution);
  const afterReview = family.some(item => {
    const reviews = item.runs.filter(run => run.role === 'reviewer' && run.status === 'complete' && run.finishedAt);
    return item.runs.some(run => run.role === 'worker' && reviews.some(review => Date.parse(review.finishedAt!) <= Date.parse(run.startedAt)));
  });
  if (repairRuns.length) {
    const time = recordedDuration(repairRuns, at);
    const count = repairRuns.length + (repairRuns.length === 1 ? ' repair run' : ' repair runs');
    insights.push({ title: 'Recorded repair work', detail: time.known ? count + ' used ' + duration(time.milliseconds)
      + ' of recorded agent time' + (time.partial ? ' (partial timing).' : '.') : count + ' with no recorded duration.' });
  }
  else if (afterReview) insights.push({ title: 'Work continued after review',
    detail: 'A worker started a new run after a reviewer finished on the same ticket. Its Activity history contains the handoff.' });
  if (baseline && baseline.median > 0 && summary.tokenStatus === 'measured' && summary.totalTokens !== undefined) {
    insights.push({ title: 'Compared with earlier work', detail: 'Current usage is ' + percent.format(summary.totalTokens / baseline.median)
      + ' of the ' + compactNumber.format(baseline.median) + '-token median across ' + baseline.count + ' earlier completed ' + baseline.scope + 's in this project.' });
  }
  if (!summary.costs.length && summary.totalTokens !== undefined) insights.push({ title: 'Cost unavailable',
    detail: 'The provider supplied token counts without a monetary cost.' });
  return insights;
}

export function analysisMessage(task: Task, family: Task[], at: number, peers: Task[]) {
  const runs = distinctRuns(family.flatMap(item => item.runs));
  const summary = summarizeRuns(runs, at);
  const timing = summarizeTiming(task, family, at);
  const agentTime = (group: RunRecord[]) => {
    const result = recordedDuration(group, at);
    return result.known ? duration(result.milliseconds) + (result.partial ? ' (partial)' : '') : 'unavailable';
  };
  const lines = [
    'Analyze the telemetry for this task. Explain where time and tokens went, identify supported inefficiencies, and suggest improvements.',
    'Wall-clock time ' + duration(taskWallTime(task, at)) + ' · combined agent time ' + agentTime(runs)
      + ' · concurrent execution ' + duration(parallelMilliseconds(runs, at)) + '.',
    'Total tokens ' + (summary.totalTokens?.toLocaleString() ?? 'unavailable') + ' (' + summary.tokenStatus + ').',
    'Cost ' + (summary.costs.map(cost => cost.value + ' ' + cost.currency + (cost.estimated ? ' estimated' : ' reported') + (cost.partial ? ' (partial)' : '')).join(', ') || 'unavailable') + '.',
  ];
  for (const role of Object.keys(roles) as RunRole[]) {
    const group = runs.filter(run => run.role === role);
    if (!group.length) continue;
    const values = summarizeRuns(group, at);
    lines.push(roles[role] + ' · ' + group.length + ' run(s), ' + group.filter(run => run.status === 'running').length + ' active, ' + agentTime(group)
      + ', ' + (values.totalTokens?.toLocaleString() ?? 'unavailable') + ' tokens (' + values.tokenStatus + ').');
  }
  if (timing.available) lines.push('Queue wait ' + duration(timing.waitingMs) + ' · blocked ' + duration(timing.blockedMs) + ' · review wait ' + duration(timing.reviewMs) + (timing.partial ? ' (partial timing).' : '.'));
  for (const insight of taskInsights(runs, family, at, historicalTokens(task, peers))) lines.push(insight.detail);
  return lines.join('\n');
}
