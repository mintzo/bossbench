import React, { useMemo } from 'react';
import type { ProjectView, ProviderAllowance, ProviderStatus, RunRecord, Task } from '../../../contracts/src/index';
import { distinctRuns, duration, elapsedMilliseconds, recordedDuration, summarizeRuns, summarizeTiming, taskWallTime, type UsageSummary } from '../usage';
import { compactNumber, historicalTokens, parallelMilliseconds, taskInsights } from '../task-intelligence';
import { providerNames } from '../model';
import { Icon, type IconName } from './primitives';
import { UsageResources } from './UsageResources';
import { roleName, UsageRoleAvatar } from './UsageRole';
import { UsageTimeline } from './UsageTimeline';
import { UsageCommandProfiler, UsageWorkforce } from './UsageWorkforce';
import './task-usage.css';

const date = (value?: string) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Not reported';
const money = (value: number, currency: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 4 }).format(value); } catch { return `${value.toFixed(4)} ${currency}`; } };

interface UsageProps {
  runs: RunRecord[];
  task?: Task;
  family?: Task[];
  peers?: Task[];
  activityByTask?: ProjectView['taskActivity'];
  now?: number;
  stale?: boolean;
  title?: string;
  incompleteReason?: string;
  onOpenRun?: (runId: string) => void;
  onAnalyze?: () => void;
}

function Cost({ costs, partial = false, dashboard = false }: { costs: UsageSummary['costs']; partial?: boolean; dashboard?: boolean }) {
  if (!costs.length) return <><strong>{dashboard ? '—' : 'Unavailable'}</strong><small>No cost reported</small></>;
  return <>{costs.map(cost => <React.Fragment key={cost.currency}>
    <strong>{money(cost.value, cost.currency)}</strong>
    <small>{cost.estimated ? 'Estimate' : 'Provider reported'}{cost.partial || partial ? ' · partial subtotal' : ''}</small>
  </React.Fragment>)}</>;
}

export function UsagePanel(props: UsageProps) {
  const { task, runs, incompleteReason, title = 'Usage', now = Date.now() } = props;
  if (task) return <TaskIntelligence {...props} task={task} now={now}/>;
  const summary = summarizeRuns(runs, now);
  return <section className="detail-section usage-panel">
    <h2>{title}{incompleteReason ? ' · partial' : ''}</h2>
    {incompleteReason && <p className="field-error" role="alert">{incompleteReason} Shown totals include only recoverable run records.</p>}
    <div className="usage-grid">
      <div><span>Tokens</span><strong>{summary.totalTokens?.toLocaleString() ?? 'Unavailable'}</strong>
        <small>{summary.tokenStatus === 'unavailable' ? 'Not reported by the provider' : summary.tokenStatus === 'partial' || incompleteReason ? 'Partial · known subtotal' : 'Provider measured'}</small></div>
      <div><span>Cost</span><Cost costs={summary.costs} partial={!!incompleteReason}/></div>
      <div className="usage-execution"><span>Agent time</span><strong>{duration(summary.agentMilliseconds)}</strong><small>Across {summary.runCount} {summary.runCount === 1 ? 'run' : 'runs'}</small></div>
    </div>
    <p className="field-note">Parallel runs can overlap in wall time. Agent time includes commands run inside agents. Runtime command time is measured separately.</p>
  </section>;
}

function Metric({ label, icon, children }: { label: string; icon: IconName; children: React.ReactNode }) {
  return <div className="intel-metric"><span><Icon name={icon} size={14}/>{label}</span>{children}</div>;
}

function ActiveRun({ run, at, count, onOpenRun }: { run: RunRecord; at: number; count: number; onOpenRun?: UsageProps['onOpenRun'] }) {
  const config = run.actualConfiguration ?? run.configuration;
  const body = <>
    <UsageRoleAvatar role={run.role} size={32} active/>
    <span><strong>{roleName(run.role)} active{count > 1 && <small> +{count - 1} more</small>}</strong>
      <small>{[providerNames[config.provider], config.effort && (config.effort === 'xhigh' ? 'XHigh' : config.effort) + ' effort', duration(elapsedMilliseconds(run, at)), run.usage?.totalTokens !== undefined && compactNumber.format(run.usage.totalTokens) + ' tokens'].filter(Boolean).join(' · ')}</small></span>
    {onOpenRun && <Icon name="chevron" size={15}/>}
  </>;
  return onOpenRun ? <button type="button" className="intel-active-run" onClick={() => onOpenRun(run.id)} aria-label={'Open active ' + roleName(run.role) + ' in Activity'}>{body}</button>
    : <div className="intel-active-run">{body}</div>;
}

function TaskIntelligence({ task, runs, family = [task], now, title, peers, incompleteReason, activityByTask, onOpenRun, onAnalyze, stale }: UsageProps & { task: Task; now: number }) {
  const unique = distinctRuns(runs);
  const summary = summarizeRuns(unique, now);
  const execution = recordedDuration(unique, now);
  const wall = taskWallTime(task, now);
  const timing = summarizeTiming(task, family, now);
  const baseline = useMemo(() => peers && historicalTokens(task, peers), [task, peers]);
  const insights = taskInsights(unique, family, now, baseline);
  const running = unique.filter(run => run.status === 'running').sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const finished = unique.filter(run => run.status === 'complete').length;
  const failed = unique.filter(run => run.status === 'failed').length;
  const interrupted = unique.filter(run => run.status === 'interrupted').length;
  const status = [finished && finished + ' completed', running.length && running.length + ' active', failed && failed + ' failed', interrupted && interrupted + ' interrupted'].filter(Boolean).join(' · ');
  const live = !stale && (running.length > 0 || timing.commands.some(command => command.status === 'running'));
  const repairs = unique.filter(run => run.repairExecution);
  const repairTime = recordedDuration(repairs, now);
  const olderRuns = unique.some(run => (run.role === 'worker' || run.role === 'integrator') && run.repairExecution === undefined);
  const timed = (value: number) => timing.available ? duration(value) : 'Unavailable';
  const diagnostics: [string, string][] = [
    ['Wall-clock time', duration(wall)], ['Combined agent time', execution.known ? duration(execution.milliseconds) : 'Unavailable'],
    ['Time to first result', timing.firstResultMs !== undefined ? duration(timing.firstResultMs) : 'No result recorded'],
    ['Parallel execution', execution.known ? duration(parallelMilliseconds(unique, now)) : 'Unavailable'],
    ['Waiting for review', timed(timing.reviewMs)], ['Blocked time', timed(timing.blockedMs)],
    ['Queue / dependency wait', timed(timing.waitingMs)],
    ['Repair execution', (!olderRuns || repairs.length > 0) && repairTime.known ? duration(repairTime.milliseconds) + (olderRuns || repairTime.partial ? ' · partial' : '') : 'Unavailable'],
    ['Runtime setup', timed(timing.setupMs)], ['Runtime checks & previews', timed(timing.checkMs + timing.previewMs)],
  ];
  return <section className="task-intelligence" aria-label={title ?? 'Task intelligence'}>
    <header className="intel-hero">
      <div className="intel-hero-heading"><div>
        <div className="intel-signal" data-live={live}><i/>{stale && running.length ? 'Last recorded telemetry' : live ? 'Live telemetry' : unique.length || timing.commands.length ? 'Recorded telemetry' : 'Awaiting telemetry'}</div>
        <h2>{title ?? 'Task intelligence'}</h2>
      </div>
      {running[0] && !stale ? <ActiveRun run={running[0]} count={running.length} at={now} onOpenRun={onOpenRun}/>
        : <div className="intel-wall"><Icon name="clock" size={14}/>Wall time <b>{duration(wall)}</b></div>}
      </div>
      <div className="intel-metrics">
        <Metric label="Agent execution" icon="activity"><strong>{execution.known ? duration(execution.milliseconds) : '—'}</strong><small>{execution.partial ? 'Partial recorded time' : 'Combined agent time'}</small></Metric>
        <Metric label="Token consumption" icon="grid"><strong>{summary.totalTokens === undefined ? '—' : compactNumber.format(summary.totalTokens)}</strong>
          <small>{summary.totalTokens === undefined ? 'No tokens reported' : summary.totalTokens.toLocaleString() + (summary.tokenStatus === 'partial' || incompleteReason ? ' · partial subtotal' : ' measured tokens')}</small></Metric>
        <Metric label="Agent runs" icon="branch"><strong>{summary.runCount.toString().padStart(2, '0')}</strong><small>{status || 'No runs recorded'}</small></Metric>
        <Metric label={summary.costs.some(cost => cost.estimated) ? 'Provider cost' : 'Reported cost'} icon="cost"><Cost costs={summary.costs} dashboard partial={!!incompleteReason}/></Metric>
      </div>
      {running.length > 0 && !stale && <div className="intel-elapsed"><Icon name="clock" size={12}/> Wall-clock time <b>{duration(wall)}</b></div>}
    </header>
    {incompleteReason && <p className="field-error">{incompleteReason} Shown totals include only recoverable run records.</p>}
    {unique.length > 0 ? <UsageResources runs={unique} at={now} partial={!!incompleteReason}/> :
      <div className="intel-empty"><Icon name="activity" size={19}/><div><strong>No agent runs recorded</strong><p>Allocation, run details, and insights appear when the first agent starts.</p></div></div>}
    {(unique.length > 0 || timing.commands.length > 0) && <UsageTimeline runs={unique} now={now} commands={timing.commands} onOpenRun={onOpenRun}/>}
    {unique.length > 0 && <section className="intel-insights"><header><div className="intel-insights-heading"><span className="intel-boss-symbol"><Icon name="spark" size={19}/></span><h3>Boss insights</h3></div>
      {onAnalyze && <button type="button" onClick={onAnalyze}>Analyze with Boss <Icon name="arrow" size={14}/></button>}</header>
      <div className="intel-insight-list">{!insights.length && <p>No execution time or token measurements are available yet.</p>}{insights.map(insight => <article key={insight.title}><strong>{insight.title}</strong><p>{insight.detail}</p></article>)}</div>
    </section>}
    {unique.length > 0 && <UsageWorkforce runs={unique} at={now} onOpenRun={onOpenRun}/>}
    <section className="intel-diagnostics"><h3>Time diagnostics</h3>
      <p>Combined agent time includes tools run inside agents. Parallel execution counts each moment with two or more agents working once.</p>
      <dl>{diagnostics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {(timing.partial || execution.partial) && <small>Historical timing is partial. Some stages or run endpoints were not recorded.</small>}
    </section>
    {(unique.length > 0 || timing.commands.length > 0) && <UsageCommandProfiler commands={timing.commands} at={now} family={family} activityByTask={activityByTask}/>}
  </section>;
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
