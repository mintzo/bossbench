import React from 'react';
import type { ProviderAllowance, ProviderStatus, RunRecord, Task } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { distinctRuns, duration, elapsedMilliseconds, summarizeRuns, summarizeTiming, taskWallTime } from '../usage';
import { Icon } from './primitives';
import './task-usage.css';

const date = (value?: string) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Not reported';
const money = (value: number, currency: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 4 }).format(value); } catch { return `${value.toFixed(4)} ${currency}`; } };

export function UsagePanel({ runs, task, family, title = 'Usage', incompleteReason }: { runs: RunRecord[]; task?: Task; family?: Task[]; title?: string; incompleteReason?: string }) {
  const at = Date.now();
  const summary = summarizeRuns(runs, at);
  const wallTime = task ? taskWallTime(task, at) : undefined;
  const tokenSource = summary.tokenStatus === 'unavailable' ? 'Not reported by the provider'
    : summary.tokenStatus === 'partial' || incompleteReason ? 'Partial · known subtotal' : 'Provider measured';
  const execution = <div className="usage-execution">
    <span>{task ? 'Agent execution' : 'Agent time'}</span>
    <strong>{duration(summary.agentMilliseconds)}</strong>
    <small>Across {summary.runCount} {summary.runCount === 1 ? 'run' : 'runs'}</small>
  </div>;

  return <section className={`detail-section usage-panel${task ? ' task-usage' : ''}`}>
    <h2>{title}{incompleteReason ? ' · partial' : ''}</h2>
    {incompleteReason && <p className="field-error" role="alert">{incompleteReason} Shown totals include only recoverable run records.</p>}
    <div className={task ? 'task-usage-headline' : 'usage-grid'}>
      {wallTime !== undefined && <>
        <div className="usage-elapsed">
          <span>Total elapsed</span>
          <strong>{duration(wallTime)}</strong>
          <small>Includes waiting and review</small>
        </div>
        {execution}
      </>}
      <div><span>Tokens</span><strong>{summary.totalTokens?.toLocaleString() ?? 'Unavailable'}</strong><small>{tokenSource}</small></div>
      <div><span>Cost</span>{summary.costs.length
        ? summary.costs.map(cost => <React.Fragment key={cost.currency}>
          <strong>{money(cost.value, cost.currency)}</strong>
          <small>{cost.estimated ? 'Estimate' : 'Provider reported'}{cost.partial || incompleteReason ? ' · partial subtotal' : ''}</small>
        </React.Fragment>)
        : <><strong>Unavailable</strong><small>No cost reported</small></>}
      </div>
      {!task && execution}
    </div>
    {task && wallTime !== undefined && <TaskUsageDetails task={task} family={family} runs={runs} at={at} wallTime={wallTime} agentTime={summary.agentMilliseconds}/>}
    <p className={task ? 'task-usage-note' : 'field-note'}>
      {!task && 'Parallel runs can overlap in wall time. '}
      Agent time includes commands run inside agents. Runtime command time is measured separately.
    </p>
  </section>;
}

const stageNames = { boss: 'Planning', worker: 'Implementation / repairs', reviewer: 'Agent review', integrator: 'Assembly / integration' } as const;
const roleNames = { boss: 'Boss', worker: 'Worker', reviewer: 'Reviewer', integrator: 'Integrator' } as const;

function TaskUsageDetails({ task, family, runs, at, wallTime, agentTime }: {
  task: Task; family?: Task[]; runs: RunRecord[]; at: number; wallTime: number; agentTime: number;
}) {
  const timing = summarizeTiming(task, family, at);
  const bars = [
    { label: 'Blocked time', time: timing.available ? timing.blockedMs : undefined, style: 'blocked' },
    { label: 'Awaiting your review', time: timing.available ? timing.reviewMs : undefined, style: 'review' },
    { label: 'Agent execution', time: agentTime, style: 'agent' },
  ];
  const stageTimes = [
    { label: 'Time to first result', value: timing.firstResultMs === undefined ? 'Not ready yet' : duration(timing.firstResultMs), note: 'From task creation to the first ready result' },
    { label: 'Queue / dependency wait', value: timing.available ? duration(timing.waitingMs) : 'Unavailable', note: 'May overlap work on delegated tickets' },
    ...(['boss', 'worker', 'reviewer', 'integrator'] as const).map(role => {
      const usage = summarizeRuns(runs.filter(run => run.role === role), at);
      return { label: stageNames[role], value: duration(usage.agentMilliseconds), note: `${usage.runCount} ${usage.runCount === 1 ? 'run' : 'runs'}` };
    }),
    { label: 'Runtime setup', value: timing.available ? duration(timing.setupMs) : 'Unavailable' },
    { label: 'Runtime checks and previews', value: timing.available ? duration(timing.checkMs + timing.previewMs) : 'Unavailable' },
  ];
  const uniqueRuns = distinctRuns(runs).sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  return <>
    <div className="task-usage-diagnostics">
      <h3>Time diagnostics</h3>
      <p className="task-usage-note">Each bar compares with total elapsed time. Durations can overlap.</p>
      <dl className="task-usage-bars">
        {bars.map(({ label, time, style }) => {
          const share = time !== undefined && wallTime > 0 ? Math.min(100, time / wallTime * 100) : undefined;
          return <div key={label} className={`task-usage-bar ${style}`}>
            <dt>{label}</dt>
            <dd>{time === undefined ? 'Unavailable' : duration(time)}</dd>
            {share !== undefined && <dd className="task-usage-track" aria-hidden="true"><span style={{ width: `${share}%` }}/></dd>}
          </div>;
        })}
      </dl>
      <p className="task-usage-note">Blocked time includes blocked tickets. Overlapping blocked intervals count once.</p>
      {timing.partial && <p className="task-usage-note">Stage and command timing is partial for older or interrupted work. Earlier durations were not recorded.</p>}
    </div>
    <details className="task-usage-disclosure">
      <summary>Stage timing</summary>
      <dl className="task-usage-stage-list">
        {stageTimes.map(({ label, value, note }) => <div key={label}>
          <dt>{label}{note && <small>{note}</small>}</dt><dd>{value}</dd>
        </div>)}
      </dl>
    </details>
    {timing.commands.length > 0 && <details className="task-usage-disclosure">
      <summary>Command timings ({timing.commands.length})</summary>
      <table className="task-usage-table" aria-label="Runtime command timings">
        <thead><tr><th scope="col">Command</th><th scope="col">Status</th><th scope="col">Elapsed</th></tr></thead>
        <tbody>{timing.commands.map(command => <tr key={command.id}>
          <th scope="row"><code>{command.command}</code><small>{command.category}</small></th>
          <td>{command.status}</td>
          <td>{command.finishedAt || command.status === 'running' ? duration(elapsedMilliseconds(command, at)) : 'Unavailable'}</td>
        </tr>)}</tbody>
      </table>
    </details>}
    {uniqueRuns.length > 0 && <details className="task-usage-disclosure">
      <summary>Run usage ({uniqueRuns.length})</summary>
      <div className="task-usage-table-scroll" role="region" aria-label="Per-run usage table" tabIndex={0}>
        <table className="task-usage-table task-usage-run-table" aria-label="Per-run usage">
          <thead><tr><th scope="col">Run</th><th scope="col">Provider</th><th scope="col">Model</th><th scope="col">Effort</th><th scope="col">Elapsed</th><th scope="col">Tokens</th><th scope="col">Cost</th></tr></thead>
          <tbody>{uniqueRuns.map(run => {
            const config = run.actualConfiguration ?? run.configuration;
            const model = run.actualConfiguration?.model ?? run.usage?.model ?? run.configuration.model;
            const usage = run.usage;
            return <tr key={run.id}>
              <th scope="row">{roleNames[run.role]}<small>{run.status} · <time dateTime={run.startedAt}>{date(run.startedAt)}</time></small></th>
              <td>{providerNames[config.provider]}</td>
              <td>{model || 'Unavailable'}</td>
              <td>{config.effort || 'Unavailable'}</td>
              <td>{run.finishedAt || run.status === 'running' ? duration(elapsedMilliseconds(run, at)) : 'Unavailable'}</td>
              <td>{usage?.totalTokens === undefined ? 'Unavailable' : <>{usage.totalTokens.toLocaleString()}<small>{usage.status === 'measured' ? 'Measured' : 'Partial'}</small></>}</td>
              <td>{usage?.cost === undefined ? 'Unavailable' : <>{money(usage.cost, usage.currency || 'USD')}<small>{usage.costKind === 'reported' ? 'Reported' : 'Estimate'}</small></>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </details>}
  </>;
}

export function AccountAllowancePanel({ providers, allowances, busy, onRefresh }: { providers: ProviderStatus[]; allowances?: ProviderAllowance[]; busy?: boolean; onRefresh?: () => void }) {
  return <section className="settings-section account-panel"><div className="section-heading"><h3>Account allowance</h3>{onRefresh && <button className="text-button" disabled={busy} onClick={onRefresh}><Icon name="retry" size={13}/> Refresh</button>}</div><p className="intro-copy">Account-level limits are shared with other projects and applications. They are separate from this project’s consumption.</p>
    {providers.filter(provider => provider.id !== 'fake').map(provider => {
      const allowance = allowances?.find(value => value.provider === provider.id);
      return <div className="allowance-card" key={provider.id}><div className="allowance-heading"><strong>{providerNames[provider.id]}</strong><span className={allowance?.status === 'stale' ? 'stale-label' : ''}>{allowance?.status === 'available' ? 'Account limits' : allowance?.status === 'stale' ? 'Stale' : 'Unavailable from provider'}</span></div>
        {allowance?.windows.map(window => <div className="allowance-window" key={window.id}><div><span>{window.label}</span><strong>{window.remainingPercent !== undefined ? `${window.remainingPercent.toFixed(0)}% remaining` : window.usedPercent !== undefined ? `${window.usedPercent.toFixed(0)}% used` : 'Usage not reported'}</strong></div>{(window.usedPercent !== undefined || window.remainingPercent !== undefined) && <meter min="0" max="100" value={window.usedPercent ?? 100 - window.remainingPercent!} aria-label={`${window.label} usage percentage`}/>}<small>Resets {date(window.resetsAt)}</small></div>)}
        {allowance?.message && <p>{allowance.message}</p>}{allowance?.updatedAt && <small>Last successful update: {date(allowance.updatedAt)}</small>}{allowance?.refreshedAt && <small>Last refresh attempt: {date(allowance.refreshedAt)}</small>}
      </div>;
    })}
  </section>;
}
