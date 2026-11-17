import type { ActivityEntry, HistoryEntry, RunRecord, Task, TaskActivity } from '../../contracts/src/index';

export const runRoles = {
  boss: 'Planning',
  worker: 'Implementation',
  reviewer: 'Agent review',
  integrator: 'Integration agent',
} as const;

export const runStatuses = {
  running: 'Running',
  complete: 'Finished',
  failed: 'Failed',
  interrupted: 'Stopped',
} as const;

export type TimelineEvent = {
  id: string;
  at: string;
  title: string;
  detail?: string;
  status?: typeof runStatuses[keyof typeof runStatuses] | 'Recovered';
  history?: HistoryEntry;
  session?: ActivityEntry;
  run?: RunRecord;
  highlight?: boolean;
};

export function readableEvent(message: string, fallback: string): { title: string; payload?: string } {
  // Agent and command errors may prefix the original JSON with a short message.
  const json = message.search(/\{\s*(?:"|\})|\[\s*(?:\{|\[|"|\d|\]|true\b|false\b|null\b)/);
  if (json < 0) return { title: message };
  const prefix = message.slice(0, json).trim().replace(/[:\s]+$/, '');
  const payload = message.slice(json);
  let reason = '';
  try {
    const data = JSON.parse(payload);
    const text = data?.message ?? data?.error?.message ?? data?.error;
    if (typeof text === 'string' && !/[\[{]\s*"/.test(text)) reason = text.trim().replace(/\s+/g, ' ').slice(0, 280);
  } catch {
    // Preserve truncated structured output while leaving prose such as array indexes visible.
    if (!/^\{\s*"|^\[\s*[{["]|^\[\s*\d+\s*,/.test(payload)) return { title: message };
  }
  return { title: reason || prefix || fallback, payload: message };
}

const startMessage = /^(boss|worker|reviewer|integrator) started\.$/i;
const problemMessage = /^(?:Error:|\w+Error:|\{|.+ (?:timed out|failed|was interrupted)\b)|^(?:Automatic .+ (?:repair reached|repair stopped)|Verification failed|Two verification repairs failed|Publication could not be reconciled)/i;
const recoveredMessage = /^(?:Project setup repaired and verified|You resolved the issue and continued|Recovered the candidate already applied)/;
const milestoneMessage = /^(?:Task started\.|Saved to backlog\.|Boss(?: created | saved | delegated |: )|Delegated by Boss |Accepted the selected result |Changes requested:|You:|Cancellation requested|Moved to backlog|Applied and verified|Saved the accepted written result|Its exact result revision was accepted and applied)/;
const retryMessage = /^(?:Resuming|Retrying|Restarting|Restarted|Fixing project setup|Verification failed|Worker will follow the revised approach)/i;
const revisionBoundary = /^(?:Changes requested:|Task started\.|Starting a new task\.|Restarting the cancelled task|Moved to backlog|Cancellation requested)/;

const inTimeRange = (at: string, start: string, end: string) =>
  Date.parse(at) >= Date.parse(start) && Date.parse(at) <= Date.parse(end);
const byTime = (a: { at: string }, b: { at: string }) => Date.parse(a.at) - Date.parse(b.at);

export function taskTimeline(task: Task, activity?: TaskActivity): TimelineEvent[] {
  const history = task.history.slice().sort(byTime);
  const runs = task.runs.slice().sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const results = new Map((task.resultHistory ?? []).map(result => [result.id, result]));
  if (task.result) results.set(task.result.id, task.result);
  const summaries = new Set([...results.values()].map(result => result.summary));
  const historyEvents = history.map((entry, index): TimelineEvent => {
    const message = entry.message;
    const milestone = milestoneMessage.test(message) || recoveredMessage.test(message) || summaries.has(message);
    const problem = !milestone && (problemMessage.test(message) || task.intervention?.kind === 'recovery' && task.intervention.prompt === message);
    const nextChange = problem ? history.slice(index + 1).find(next => recoveredMessage.test(next.message) || problemMessage.test(next.message) || revisionBoundary.test(next.message)) : undefined;
    // A recorded Codex run has already looked up and selected its model.
    const catalogAvailable = /^Codex model\/list timed out\b/i.test(message) && runs.some(run =>
      run.configuration.provider === 'codex' && Date.parse(run.startedAt) > Date.parse(entry.at) &&
      (!nextChange || Date.parse(run.startedAt) <= Date.parse(nextChange.at)));
    const recovered = catalogAvailable || problem && recoveredMessage.test(nextChange?.message ?? '');
    const readable = readableEvent(message, 'Recorded event');
    return {
      id: entry.id, at: entry.at, history: entry,
      title: readable.title,
      status: recovered ? 'Recovered' : problem ? 'Failed' : undefined,
      highlight: problem || milestone && !summaries.has(message),
    };
  });

  const runEvents = runs.flatMap((run, index): TimelineEvent[] => {
    const next = runs.slice(index + 1).find(candidate => candidate.role === run.role);
    const recovered = run.status === 'failed' && next?.status === 'complete' && !history.some(entry =>
      inTimeRange(entry.at, run.finishedAt ?? run.startedAt, next.startedAt) && revisionBoundary.test(entry.message));
    return [
      { id: `start-${run.id}`, at: run.startedAt, title: `${runRoles[run.role]} started`, run },
      ...(run.finishedAt ? [{
        id: `end-${run.id}`, at: run.finishedAt, title: `${runRoles[run.role]} ${runStatuses[run.status].toLowerCase()}`,
        status: recovered ? 'Recovered' as const : runStatuses[run.status], run, highlight: true,
      }] : []),
    ];
  });
  const sessionEvents = (activity?.entries ?? []).map((entry): TimelineEvent => ({
    id: entry.id, at: entry.updatedAt, title: readableEvent(entry.label, 'Activity').title,
    detail: entry.detail && readableEvent(entry.detail, 'See the recorded activity payload.').title,
    status: runStatuses[entry.status], session: entry,
    highlight: entry.status === 'failed' || entry.status === 'complete' && entry.kind === 'capture',
  }));
  const resultEvents = [...results.values()].map((result): TimelineEvent => {
    const passed = result.checks.filter(check => check.status === 'passed').length;
    return {
      id: result.id, at: result.createdAt, highlight: true, title: 'Result prepared',
      detail: result.checks.length ? `${passed}/${result.checks.length} verification checks passed` : undefined,
    };
  });
  return [...runEvents, ...historyEvents, ...sessionEvents, ...resultEvents].sort(byTime);
}

export function groupTaskEvents(events: readonly TimelineEvent[]) {
  const groups: { id: string; run?: RunRecord; events: TimelineEvent[] }[] = [];
  let active: RunRecord | undefined;
  for (const event of events) {
    if (event.run && event.id === `start-${event.run.id}`) active = event.run;
    if (active?.finishedAt && Date.parse(event.at) > Date.parse(active.finishedAt)) active = undefined;
    const role = event.session?.role ?? event.history?.message.match(startMessage)?.[1]?.toLowerCase();
    const run = event.run ?? (role && role !== active?.role ? undefined : active);
    const previous = groups.at(-1);
    if (previous && previous.run === run) previous.events.push(event);
    else groups.push({ id: event.id, run, events: [event] });
  }
  return groups;
}

export function implementationRetries(events: readonly TimelineEvent[]) {
  const groups: { starts: TimelineEvent[]; events: TimelineEvent[] }[] = [];
  let lastStart = -1;
  let lastRun: RunRecord | undefined;
  for (const [index, event] of events.entries()) {
    if (event.run?.role !== 'worker' || event.id !== `start-${event.run.id}`) continue;
    const between = lastStart < 0 ? [] : events.slice(lastStart + 1, index);
    const restarted = lastStart >= 0 && !between.some(item => item.history && revisionBoundary.test(item.history.message)) &&
      (lastRun?.status === 'failed' || lastRun?.status === 'interrupted' || between.some(item => item.history && retryMessage.test(item.history.message)));
    if (restarted) {
      const existing = groups.at(-1);
      const prior = events[lastStart]!;
      const group = existing?.starts.at(-1) === prior ? existing : { starts: [prior], events: [prior] };
      if (group !== existing) groups.push(group);
      group.starts.push(event);
      group.events.push(...between.filter(item => item.history && (startMessage.test(item.history.message) || retryMessage.test(item.history.message) || /^Reusing the task worktree/.test(item.history.message))), event);
    }
    lastStart = index;
    lastRun = event.run;
  }
  return groups.map(group => {
    const last = group.starts.at(-1)!;
    // The runtime records the launch message just after the run's start time.
    const originalStart = events.find(event => event.history && /^worker started\.$/i.test(event.history.message) &&
      inTimeRange(event.at, last.at, last.run?.finishedAt ?? event.at));
    return { at: last.at, id: group.starts[0]!.id, count: group.starts.length, events: originalStart ? [...group.events, originalStart] : group.events };
  });
}
