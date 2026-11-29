import React, { useId, useMemo } from 'react';
import type { RunRecord, RunRole, TaskTiming } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { runRoles, runStatuses } from '../task-timeline';
import { distinctRuns, duration } from '../usage';
import { traceResult, type TraceResult } from '../trace-result';
import { AgentIcon } from './AgentIcon';
import { Icon, type IconName } from './primitives';
import { roleColor, roleName, UsageRoleAvatar, UsageRoleIcon } from './UsageRole';
import { useAnchoredTooltip } from './useAnchoredTooltip';
import { ReviewVerdict, RunFindings } from './RunReport';
import './usage-timeline.css';

type RuntimeCommand = TaskTiming['commands'][number];
type TraceRecord = RunRecord | RuntimeCommand;
type Lane = RunRole | 'runtime';
const laneOrder: Lane[] = ['boss', 'worker', 'reviewer', 'integrator', 'runtime'];
const ticks = [0, 0.25, 0.5, 0.75, 1];
const traceColor = (lane: Lane) => lane === 'runtime' ? 'var(--palette-muted, #65748a)' : roleColor(lane);

type Interval = { record: TraceRecord; start: number; end: number; timed: boolean; track: number };

function layoutIntervals(records: TraceRecord[], now: number) {
  const lanes = new Map<Lane, { intervals: Interval[]; ends: number[] }>();
  let from = Infinity;
  let to = -Infinity;
  for (const record of records.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) {
    const start = Date.parse(record.startedAt);
    if (!Number.isFinite(start)) continue;
    const finish = record.finishedAt ? Date.parse(record.finishedAt) : record.status === 'running' ? now : NaN;
    const timed = Number.isFinite(finish) && finish >= start;
    const end = timed ? finish : start;
    const lane: Lane = 'role' in record ? record.role : 'runtime';
    const row = lanes.get(lane) ?? { intervals: [], ends: [] };
    // Simultaneous executions of one role occupy separate tracks on the same axis.
    const free = row.ends.findIndex(previous => previous <= start);
    const track = free === -1 ? row.ends.length : free;
    // A start with no measured width is still a selectable point on the trace.
    row.ends[track] = Math.max(start + 1, end);
    row.intervals.push({ record, start, end, timed, track });
    lanes.set(lane, row);
    from = Math.min(from, start);
    to = Math.max(to, end);
  }
  return { lanes, from, to };
}

function tickLabel(ms: number, span: number) {
  if (span > 0 && span < 4_000) return `${(ms / 1000).toFixed(2)}s`;
  const seconds = Math.round(ms / 1000);
  const mins = Math.floor(seconds / 60);
  const pad = (value: number) => String(value).padStart(2, '0');
  return mins >= 60 ? `${Math.floor(mins / 60)}:${pad(mins % 60)}:${pad(seconds % 60)}` : `${mins}:${pad(seconds % 60)}`;
}

function openCommand(record: RuntimeCommand) {
  const execution = document.getElementById(`usage-command-${record.id}`);
  if (!execution) return;
  for (let node: HTMLElement | null = execution; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement) node.open = true;
  }
  execution.querySelector('summary')?.focus({ preventScroll: true });
  execution.scrollIntoView({ block: 'center' });
}

const statusIcons: Record<RunRecord['status'], IconName> = { running: 'play', complete: 'check', failed: 'alert', interrupted: 'stop' };
const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

function TraceMetric({ label, value, icon }: { label: string; value: string; icon: IconName }) {
  return <div><dt><Icon name={icon} size={12}/>{label}</dt><dd>{value}</dd></div>;
}

function TraceDetails({ interval, time, result }: { interval: Interval; time: string; result?: TraceResult }) {
  const { record, start, end, timed } = interval;
  const run = 'role' in record ? record : undefined;
  const command = 'command' in record ? record : undefined;
  const config = run?.actualConfiguration ?? run?.configuration;
  const model = run?.actualConfiguration?.model ?? run?.usage?.model ?? run?.configuration.model;
  const tokens = run?.usage?.totalTokens;
  const range = record.finishedAt && timed ? dateTime.formatRange(start, end) : dateTime.format(start);
  return <div className="trace-detail-card">
    <div className="trace-detail-heading">
      {run ? <UsageRoleAvatar role={run.role} size={34}/> : <i className="trace-runtime-icon"><Icon name="terminal" size={17}/></i>}
      <div className="trace-detail-identity">
        <span>{run ? roleName(run.role) : 'Runtime'}</span>
        <strong>{run ? runRoles[run.role] : command?.command}</strong>
      </div>
      <span className="trace-detail-status" data-status={record.status}><Icon name={statusIcons[record.status]} size={11}/>{runStatuses[record.status]}</span>
    </div>
    {config && <div className="trace-detail-provider">
      <AgentIcon provider={config.provider} size={16}/><strong>{providerNames[config.provider]}</strong>
      <span>{model || 'Provider default model'}</span>
    </div>}
    <dl className="trace-detail-metrics">
      <TraceMetric icon="clock" label="Duration" value={time}/>
      {run && <>
        <TraceMetric icon="grid" label={run.usage?.status === 'partial' ? 'Partial tokens' : 'Tokens'} value={tokens === undefined ? 'Unreported' : tokens.toLocaleString()}/>
        <TraceMetric icon="spark" label="Effort" value={config?.effort === 'xhigh' ? 'XHigh' : config?.effort || 'Unreported'}/>
      </>}
      {command && <TraceMetric icon="terminal" label="Stage" value={command.category}/>}
      {command?.environment && <TraceMetric icon="settings" label="Environment" value={`${command.environment.platform} · ${command.environment.arch}`}/>}
    </dl>
    {result && <div className="trace-detail-result">
      <span className="trace-result-label"><Icon name="chat" size={12}/>Run result</span>
      {result.title && <strong>{result.title}</strong>}
      {result.text && <p>{result.text}</p>}
      {result.passed !== undefined && <ReviewVerdict passed={result.passed}/>}
      {result.facts && result.facts.length > 0 && <ul>{result.facts.map(fact => <li key={fact}>{fact}</li>)}</ul>}
      {!!result.findings?.length && <RunFindings items={result.findings}/>}
      {result.question && <p className="trace-result-question"><Icon name="chat" size={12}/>{result.question}</p>}
    </div>}
    <div className="trace-detail-time"><Icon name="clock" size={12}/><time dateTime={record.startedAt}>{range}{record.status === 'running' && !record.finishedAt && ' – now'}</time></div>
  </div>;
}

function TraceBlock({ interval, from, span, onOpenRun }: {
  interval: Interval; from: number; span: number; onOpenRun?: (id: string) => void;
}) {
  const { record, start, end, timed, track } = interval;
  const summary = 'role' in record ? record.summary : undefined;
  const result = useMemo(() => traceResult(summary), [summary]);
  const interactiveLabel = result?.findings?.length && 'role' in record ? `${roleName(record.role)} run result` : undefined;
  const { triggerProps, tooltip, dismiss } = useAnchoredTooltip(false, interactiveLabel);
  const lane: Lane = 'role' in record ? record.role : 'runtime';
  const label = 'command' in record ? record.command : runRoles[record.role];
  const time = timed ? duration(end - start) : 'Finish unavailable';
  const status = runStatuses[record.status];
  const offset = span ? (start - from) / span * 100 : 0;
  const width = span ? (end - start) / span * 100 : 0;
  const style = {
    top: `${track * 27 + 4}px`, left: `min(${offset}%, calc(100% - 6px))`,
    width: `max(6px, ${width}%)`, '--trace-color': traceColor(lane),
  } as React.CSSProperties;
  const accessibleName = `${label} · ${status} · ${time}`;
  return <>
    <button type="button" {...triggerProps} className="usage-trace-block" data-runtime={lane === 'runtime' || undefined}
      data-active={record.status === 'running' || undefined} style={style} aria-label={accessibleName}
      aria-controls={'command' in record ? `usage-command-${record.id}` : undefined}
      onClick={() => { dismiss(); if ('command' in record) openCommand(record); else onOpenRun?.(record.id); }}>
      <span className="usage-trace-bar-label">{time}</span>
    </button>
    {tooltip(<TraceDetails interval={interval} time={time} result={result}/>, 'usage-trace-tooltip')}
  </>;
}

export function UsageTimeline({ runs, commands = [], now, onOpenRun }: {
  runs: readonly RunRecord[]; commands?: readonly RuntimeCommand[]; now: number; onOpenRun?: (id: string) => void;
}) {
  const heading = useId();
  const uniqueRuns = distinctRuns([...runs]);
  const { lanes, from, to } = layoutIntervals([...uniqueRuns, ...commands], now);
  const span = to - from;
  const dateLabel = (stamp: number) => new Date(stamp).toLocaleTimeString(undefined, {
    hour: 'numeric', minute: '2-digit', second: span < 60_000 ? '2-digit' : undefined,
    month: span >= 86_400_000 ? 'short' : undefined, day: span >= 86_400_000 ? 'numeric' : undefined,
  });
  return <section className="usage-trace" aria-labelledby={heading}>
    <header>
      <div><h3 id={heading}>Execution timeline</h3><p>{lanes.size ? 'Agent runs and runtime commands on a shared clock.' : 'The timeline begins with the first recorded execution.'}</p></div>
      <span className="usage-trace-count">{uniqueRuns.length} {uniqueRuns.length === 1 ? 'run' : 'runs'}</span>
    </header>
    {lanes.size > 0 && <>
      <div className="usage-trace-chart">
        <div className="usage-trace-axis" aria-hidden="true">
          <span>Elapsed</span><div>{(span ? ticks : [0]).map(tick => <time key={tick} style={{ left: `${tick * 100}%` }}>{tickLabel(tick * span, span)}</time>)}</div>
        </div>
        {laneOrder.map(lane => {
          const row = lanes.get(lane);
          if (!row) return null;
          return <div className="usage-trace-row" key={lane} role="group" aria-label={lane === 'runtime' ? 'Runtime commands' : `${roleName(lane)} runs`}>
            <div className="usage-trace-lane"><i style={{ color: traceColor(lane) }}>
              {lane === 'runtime' ? <Icon name="terminal" size={13}/> : <UsageRoleIcon role={lane} size={14}/>}
            </i>{lane === 'runtime' ? 'Runtime' : roleName(lane)}</div>
            <div className="usage-trace-track" style={{ height: `${row.ends.length * 27 + 5}px` }}>
              {row.intervals.map(interval => <TraceBlock key={interval.record.id} interval={interval} from={from} span={span} onOpenRun={onOpenRun}/>)}
            </div>
          </div>;
        })}
      </div>
      <footer><Icon name="clock" size={13}/><span>
        <time dateTime={new Date(from).toISOString()}>{dateLabel(from)}</time> – <time dateTime={new Date(to).toISOString()}>{dateLabel(to)}</time>
      </span><span>{duration(span)} elapsed</span></footer>
    </>}
  </section>;
}
