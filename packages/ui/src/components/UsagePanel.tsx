import React from 'react';
import type { ProviderAllowance, ProviderStatus, RunRecord, Task } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { duration, summarizeRuns, summarizeTiming, taskWallTime } from '../usage';
import { Icon } from './primitives';

const date = (value?: string) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Not reported';
const money = (value: number, currency: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 4 }).format(value); } catch { return `${value.toFixed(4)} ${currency}`; } };

export function UsagePanel({ runs, task, family, title = 'Usage', incompleteReason }: { runs: RunRecord[]; task?: Task; family?: Task[]; title?: string; incompleteReason?: string }) {
  const summary = summarizeRuns(runs);
  const timing = task ? summarizeTiming(task,family) : undefined;
  return <section className="detail-section usage-panel"><h2>{title}{incompleteReason ? ' · partial' : ''}</h2>{incompleteReason && <p className="field-error" role="alert">{incompleteReason} Shown totals include only recoverable run records.</p>}<div className="usage-grid"><div><span>Tokens</span><strong>{summary.totalTokens === undefined ? 'Unavailable' : summary.totalTokens.toLocaleString()}</strong><small>{summary.tokenStatus === 'partial' || incompleteReason ? 'Partial · known subtotal' : summary.tokenStatus === 'unavailable' ? 'Not reported by the provider' : 'Provider measured'}</small></div>
    <div><span>Cost</span>{summary.costs.length ? summary.costs.map(cost => <React.Fragment key={cost.currency}><strong>{money(cost.value, cost.currency)}</strong><small>{cost.estimated ? 'Estimate' : 'Provider reported'}{cost.partial || incompleteReason ? ' · partial subtotal' : ''}</small></React.Fragment>) : <><strong>Unavailable</strong><small>No cost reported</small></>}</div>
    {task && <div><span>Task wall time</span><strong>{duration(taskWallTime(task))}</strong><small>Includes waiting time</small></div>}
    <div><span>Agent time</span><strong>{duration(summary.agentMilliseconds)}</strong><small>Sum of {summary.runCount} distinct runs</small></div>
  </div>{timing && <><h3>Where the time went</h3><div className="usage-grid">
    <div><span>Time to first result</span><strong>{timing.firstResultMs === undefined ? 'Not ready yet' : duration(timing.firstResultMs)}</strong><small>From creation, including waits; stops at first ready result</small></div>
    <div><span>Queue / dependency wait</span><strong>{timing.available ? duration(timing.waitingMs) : 'Unavailable'}</strong><small>May overlap work on delegated tickets</small></div>
    <div><span>Blocked time</span><strong>{timing.available ? duration(timing.blockedMs) : 'Unavailable'}</strong><small>Includes blocked tickets; overlapping waits count once</small></div>
    <div><span>Awaiting your review</span><strong>{timing.available ? duration(timing.reviewMs) : 'Unavailable'}</strong></div>
    {(['boss','worker','reviewer','integrator'] as const).map(role=>{const value=summarizeRuns(runs.filter(run=>run.role===role));return <div key={role}><span>{{boss:'Planning',worker:'Implementation / repairs',reviewer:'Agent review',integrator:'Assembly / integration'}[role]}</span><strong>{duration(value.agentMilliseconds)}</strong><small>{value.runCount} runs</small></div>;})}
    <div><span>Runtime setup</span><strong>{timing.available ? duration(timing.setupMs) : 'Unavailable'}</strong></div>
    <div><span>Runtime checks</span><strong>{timing.available ? duration(timing.checkMs+timing.previewMs) : 'Unavailable'}</strong></div>
  </div>{timing.partial && <p className="field-note">Stage and command timing is partial for older or interrupted work. Earlier durations were not recorded.</p>}
  {!!timing.commands.length && <details className="technical-details"><summary>Command timings ({timing.commands.length})</summary>{timing.commands.map(command=><p key={command.id}><code>{command.command}</code> · {command.status} · {duration((command.finishedAt?Date.parse(command.finishedAt):command.status==='running'?Date.now():Date.parse(command.startedAt))-Date.parse(command.startedAt))}</p>)}</details>}</>}
  <p className="field-note">Parallel runs overlap in wall time. Agent time includes commands run inside agents; runtime command time is separate.</p></section>;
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
