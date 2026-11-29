import React, { useState } from 'react';
import type { AgentConfig, CheckResult, ModelUsage, ProjectView, RunRecord, Task, TaskTiming } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { distinctRuns, duration, measuredMilliseconds } from '../usage';
import { AgentIcon } from './AgentIcon';
import { RunReport } from './RunReport';
import { Icon } from './primitives';
import { roleName, UsageRoleAvatar } from './UsageRole';
import './usage-workforce.css';

const tokenFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const statusNames = { running: 'Running', complete: 'Completed', interrupted: 'Interrupted', failed: 'Failed' };
const responsibilities = { worker: 'Implementation', boss: 'Planning & orchestration', reviewer: 'Independent review', integrator: 'Integration & delivery' };
const count = (n: number, singular: string) => `${n} ${singular}${n === 1 ? '' : 's'}`;

type CommandTiming = TaskTiming['commands'][number];
type OpenRun = (runId: string) => void;

function dateLabel(value: string) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? timestamp.format(ms) : 'Unavailable';
}

function runDuration(run: RunRecord, at: number) {
  const ms = measuredMilliseconds(run, at);
  return ms === undefined ? '—' : duration(ms);
}

function configLabel(config: AgentConfig) {
  return [providerNames[config.provider], config.model, config.effort].filter(Boolean).join(' · ');
}

function Status({ status }: { status: RunRecord['status'] }) {
  return <span className="uw-status" data-status={status}><i aria-hidden="true"/>{statusNames[status]}</span>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

const tokenFields = [
  ['inputTokens', 'Input'], ['outputTokens', 'Output'], ['cachedInputTokens', 'Cached input'],
  ['cacheWriteInputTokens', 'Cache write'], ['reasoningOutputTokens', 'Reasoning output'], ['totalTokens', 'Total'],
] as const;

function modelMetrics(model: Partial<ModelUsage>) {
  return tokenFields.map(([key, label]) => model[key] === undefined ? null :
    <Field key={key} label={`${label} tokens`}>{model[key].toLocaleString()}</Field>);
}

function formatCost(value: number, currency = 'USD') {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 4 }).format(value); }
  catch { return `${value.toLocaleString()} ${currency}`; }
}

function RunMetadata({ run, onOpenRun }: { run: RunRecord; onOpenRun?: OpenRun }) {
  const usage = run.usage;
  return <div className="uw-metadata">
    {run.summary && <RunReport summary={run.summary}/>}
    <dl className="uw-fields">
      <Field label="Run ID">{run.id}</Field>
      <Field label="Started"><time dateTime={run.startedAt}>{dateLabel(run.startedAt)}</time></Field>
      {run.finishedAt && <Field label="Finished"><time dateTime={run.finishedAt}>{dateLabel(run.finishedAt)}</time></Field>}
      <Field label="Requested configuration">{configLabel(run.requestedConfiguration ?? run.configuration)}</Field>
      <Field label="Launched configuration">{configLabel(run.configuration)}</Field>
      <Field label="Actual configuration">{run.actualConfiguration ? configLabel(run.actualConfiguration) : usage?.model ?? 'Not reported'}</Field>
      {run.providerVersion && <Field label="Provider version">{run.providerVersion}</Field>}
      {run.sessionId && <Field label="Session ID">{run.sessionId}</Field>}
      <Field label="Token measurement">{usage?.status ?? 'unavailable'}</Field>
      {usage && modelMetrics(usage)}
      {usage?.source && <Field label="Measurement source">{usage.source}</Field>}
      {usage?.measuredAt && <Field label="Measured at">{dateLabel(usage.measuredAt)}</Field>}
      {usage?.measurementId && <Field label="Measurement ID">{usage.measurementId}</Field>}
      <Field label={usage?.costKind === 'estimated' ? 'Estimated cost' : 'Cost'}>{usage?.cost === undefined ? 'Not reported' : `${formatCost(usage.cost, usage.currency)} · ${usage.costKind === 'reported' ? 'provider reported' : 'estimate'}`}</Field>
    </dl>
    {usage?.models?.map((model, i) => <div className="uw-model" key={`${model.model}-${i}`}>
      <strong>{model.model}</strong><dl className="uw-fields">{modelMetrics(model)}
        {model.cost !== undefined && <Field label="Cost">{formatCost(model.cost, usage.currency)}</Field>}
      </dl>
    </div>)}
    {onOpenRun && <button className="uw-open-run" type="button" onClick={() => onOpenRun(run.id)}>View run activity <Icon name="arrow" size={14}/></button>}
  </div>;
}

function RunTokens({ run }: { run: RunRecord }) {
  const usage = run.usage;
  if (usage?.totalTokens === undefined) return <span title="Token usage unavailable">—</span>;
  const partial = usage.status !== 'measured';
  return <span title={`${usage.totalTokens.toLocaleString()} tokens${partial ? ' · partial measurement' : ''}`}>
    {tokenFormat.format(usage.totalTokens)}{partial && <small className="uw-partial"> partial</small>}
  </span>;
}

function RunCard({ run, at, subtitle, onOpenRun }: { run: RunRecord; at: number; subtitle: string; onOpenRun?: OpenRun }) {
  const [expanded, setExpanded] = useState(false);
  const config = run.actualConfiguration ?? run.configuration;
  const model = run.actualConfiguration?.model ?? run.usage?.model ?? run.configuration.model;
  return <article className="uw-card">
    <div className="uw-card-heading">
      <UsageRoleAvatar role={run.role} size={32} active={run.status === 'running'}/>
      <div className="uw-card-name"><strong>{roleName(run.role)}</strong><small>{subtitle}</small></div>
      <Status status={run.status}/>
    </div>
    <dl className="uw-metrics">
      <Field label="Execution">{runDuration(run, at)}</Field>
      <Field label="Tokens"><RunTokens run={run}/></Field>
      <Field label="Effort"><span className="uw-effort">{config.effort ?? '—'}</span></Field>
    </dl>
    <div className="uw-provider"><AgentIcon provider={config.provider} size={13}/><span>{[providerNames[config.provider], model].filter(Boolean).join(' · ')}</span></div>
    <details className="uw-card-details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>Run details <Icon name="chevron" size={13}/></summary>{expanded && <RunMetadata run={run} onOpenRun={onOpenRun}/>}</details>
  </article>;
}

function RunTableRow({ run, at, onOpenRun }: { run: RunRecord; at: number; onOpenRun?: OpenRun }) {
  const [expanded, setExpanded] = useState(false);
  const config = run.actualConfiguration ?? run.configuration;
  return <><tr><th scope="row"><button className="uw-table-name" type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-label={`${roleName(run.role)} run details, ${dateLabel(run.startedAt)}`}>
    <Icon name="chevron" size={12}/><UsageRoleAvatar role={run.role} size={22} active={run.status === 'running'}/>{roleName(run.role)}
  </button></th><td><Status status={run.status}/></td><td>{runDuration(run, at)}</td><td><RunTokens run={run}/></td><td className="uw-effort">{config.effort ?? '—'}</td></tr>
    {expanded && <tr><td colSpan={5}><RunMetadata run={run} onOpenRun={onOpenRun}/></td></tr>}
  </>;
}

export function UsageWorkforce({ runs, at, onOpenRun }: { runs: RunRecord[]; at: number; onOpenRun?: OpenRun }) {
  const [view, setView] = useState<'Cards' | 'Table'>('Cards');
  const roles = new Map<RunRecord['role'], number>();
  const entries = distinctRuns(runs).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).map(run => {
    const ordinal = (roles.get(run.role) ?? 0) + 1;
    roles.set(run.role, ordinal);
    const phase = run.repairExecution ? 'Repair' : responsibilities[run.role];
    return { run, subtitle: ordinal === 1 ? phase : `${phase} · Run ${ordinal}` };
  }).reverse();
  return <section className="uw-section" aria-label="Agent workforce">
    <header className="uw-header"><div><h3>Agent workforce</h3><p>{count(entries.length, 'execution')}</p></div>
      {entries.length > 0 && <div className="uw-switch" role="group" aria-label="Workforce view">
        {(['Cards', 'Table'] as const).map(option => <button type="button" key={option} aria-pressed={view === option} onClick={() => setView(option)}>{option}</button>)}
      </div>}
    </header>
    {!entries.length ? <p className="uw-empty">Agent runs will appear here when work starts.</p> : view === 'Cards' ?
      <div className="uw-cards">{entries.map(({ run, subtitle }) => <RunCard key={run.id} run={run} at={at} subtitle={subtitle} onOpenRun={onOpenRun}/>)}</div> :
      <div className="uw-table-scroll" role="region" aria-label="Scrollable run table" tabIndex={0}><table className="uw-table" aria-label="Agent run details">
        <thead><tr>{['Agent', 'Status', 'Execution', 'Tokens', 'Effort'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{entries.map(({ run }) => <RunTableRow key={run.id} run={run} at={at} onOpenRun={onOpenRun}/>)}</tbody>
      </table></div>}
  </section>;
}

function profilerDuration(ms: number) {
  if (ms > 0 && ms < 1000) return `${Math.round(ms)} ms`;
  return duration(ms);
}

function groupInvocations(commands: CommandTiming[], at: number) {
  const groups = new Map<string, { name: string; executions: CommandTiming[]; measured: number; ms: number }>();
  for (const command of commands) {
    const group = groups.get(command.command) ?? { name: command.command, executions: [], measured: 0, ms: 0 };
    const ms = measuredMilliseconds(command, at);
    if (ms !== undefined) { group.ms += ms; group.measured++; }
    group.executions.push(command);
    groups.set(command.command, group);
  }
  return [...groups.values()].sort((a, b) => b.ms - a.ms || b.measured - a.measured || a.name.localeCompare(b.name));
}

function retainedOutputs(family: Task[]) {
  const checks = new Map<string, CheckResult>();
  for (const task of family) {
    const records = [...(task.resultHistory ?? []), ...(task.operationHistory ?? []), task.result, task.operation];
    for (const record of records) for (const check of record?.checks ?? []) {
      if (check.commandTimingId) checks.set(check.commandTimingId, check);
    }
  }
  return checks;
}

function Invocation({ command, at, task, check, output }: { command: CommandTiming; at: number; task?: Task; check?: CheckResult; output?: string }) {
  const [expanded, setExpanded] = useState(false);
  const ms = measuredMilliseconds(command, at);
  const log = check?.output ?? output;
  return <details className="uw-invocation" id={`usage-command-${command.id}`} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary><Icon name="chevron" size={12}/><time dateTime={command.startedAt}>{dateLabel(command.startedAt)}</time><Status status={command.status}/><strong>{ms === undefined ? '—' : profilerDuration(ms)}</strong></summary>
    {expanded && <div className="uw-command-meta">
      <code className="uw-full-command">{command.command}</code>
      <dl className="uw-fields">
        <Field label="Stage">{command.category}</Field>
        <Field label="Environment">{command.environment ? `${command.environment.platform} · ${command.environment.arch}` : 'Not recorded'}</Field>
        {task && <Field label="Task">{task.title}</Field>}
        {command.finishedAt && <Field label="Finished">{dateLabel(command.finishedAt)}</Field>}
        {check?.exitCode !== undefined && <Field label="Exit code">{check.exitCode}</Field>}
        {check?.timeoutMs !== undefined && <Field label="Timeout">{duration(check.timeoutMs)}</Field>}
      </dl>
      <strong className="uw-output-label">{check ? 'Retained check output' : 'Session output'}</strong>
      {log ? <pre tabIndex={0}>{log}</pre> : <p>{log === '' ? 'The command produced no output.' : 'No output recorded for this execution.'}</p>}
    </div>}
  </details>;
}

export function UsageCommandProfiler({ commands, at, family = [], activityByTask }: {
  commands: CommandTiming[]; at: number; family?: Task[]; activityByTask?: ProjectView['taskActivity'];
}) {
  const groups = groupInvocations(commands, at);
  const max = groups[0]?.ms ?? 0;
  const owners = new Map(family.flatMap(task => (task.timing?.commands ?? []).map(command => [command.id, task] as const)));
  const checks = retainedOutputs(family);
  return <section className="uw-section uw-profiler" aria-label="Runtime diagnostics">
    <header className="uw-header"><div><h3>Runtime diagnostics</h3><p>{count(commands.length, 'command execution')} · Tracked separately from agent time</p></div><span className="uw-terminal"><Icon name="terminal" size={17}/></span></header>
    {groups.length ? <div className="uw-groups">{groups.map(group => <details className="uw-group" key={group.name}>
      <summary><Icon name="chevron" size={12}/><div className="uw-command-name"><code>{group.name}</code><small>{count(group.executions.length, 'execution')}{group.executions.length > 1 && group.measured > 0 && ` · ${profilerDuration(group.ms / group.measured)} avg`}</small></div>
        <div className="uw-command-bar" aria-hidden="true"><i style={{width: `${max ? group.ms / max * 100 : 0}%`}}/></div><strong>{group.measured === 0 ? '—' : profilerDuration(group.ms)}{group.measured > 0 && group.measured < group.executions.length && <small> partial</small>}</strong>
      </summary>
      <div className="uw-invocations">{group.executions.map(command => {
        const task = owners.get(command.id);
        const entry = task && activityByTask?.[task.id]?.entries.find(entry => entry.id === command.id && entry.source === 'runtime');
        return <Invocation key={command.id} command={command} at={at} task={task} check={checks.get(command.id)} output={entry?.output}/>;
      })}</div>
    </details>)}</div> : <p className="uw-empty">No runtime command timings recorded.</p>}
  </section>;
}
