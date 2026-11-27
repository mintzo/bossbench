import React, { useId, useState } from 'react';
import type { RunRecord, RunRole } from '../../../contracts/src/index';
import { compactNumber } from '../task-intelligence';
import { distinctRuns, duration, measuredMilliseconds } from '../usage';
import { Icon } from './primitives';
import { roleColor, roleName, UsageRoleIcon } from './UsageRole';
import './usage-resources.css';

type Metric = 'tokens' | 'time';
type Grouping = 'role' | 'run';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const stages: Record<RunRole, string> = { boss: 'Planning', worker: 'Implementation', reviewer: 'Agent review', integrator: 'Integration' };

interface Allocation {
  key: string;
  role: RunRole;
  name: string;
  count: number;
  value?: number;
  partial: boolean;
}

function allocations(runs: RunRecord[], at: number, metric: Metric, grouping: Grouping) {
  const groups = new Map<string, Allocation>();
  runs.forEach((run, index) => {
    const key = grouping === 'role' ? run.role : run.id;
    const value = metric === 'tokens' ? run.usage?.totalTokens : measuredMilliseconds(run, at);
    const name = grouping === 'role' ? roleName(run.role) : `${roleName(run.role)} · Run ${index + 1}`;
    const group = groups.get(key) ?? { key, role: run.role, name, count: 0, partial: false };
    group.count += 1;
    if (value !== undefined) group.value = (group.value ?? 0) + value;
    group.partial ||= value === undefined || (metric === 'tokens' && run.usage?.status !== 'measured');
    groups.set(key, group);
  });
  return [...groups.values()].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
}

function formatValue(value: number | undefined, metric: Metric, exact = false) {
  if (value === undefined) return '—';
  if (metric === 'time') return duration(value);
  return exact ? value.toLocaleString() : compactNumber.format(value);
}

function AllocationDial({ entries, metric, total, current, onHover }: {
  entries: Allocation[]; metric: Metric; total?: number; current?: Allocation; onHover: (key?: string) => void;
}) {
  const positive = entries.filter(entry => (entry.value ?? 0) > 0);
  let offset = 0;
  const value = current ? current.value : total;
  return <div className="allocation-dial" onMouseLeave={() => onHover(undefined)}>
    <svg viewBox="0 0 160 160" aria-hidden="true">
      <circle className="allocation-dial-guides" cx="80" cy="80" r="77" pathLength="120" strokeDasharray=".3 1.7"/>
      <circle className="allocation-dial-track" cx="80" cy="80" r="62"/>
      {positive.map(entry => {
        const share = entry.value! / total! * 100;
        const gap = positive.length === 1 ? 0 : Math.min(1, share / 5);
        const length = share - gap;
        const start = offset + gap / 2;
        offset += share;
        return <circle key={entry.key} className="allocation-dial-segment" cx="80" cy="80" r="62" pathLength="100"
          fill="none" transform="rotate(-90 80 80)" stroke={roleColor(entry.role)} strokeWidth="18"
          strokeDasharray={`${length} ${100 - length}`} strokeDashoffset={-start} opacity={current && current.key !== entry.key ? .28 : 1}
          onMouseEnter={() => onHover(entry.key)}/>;
      })}
    </svg>
    <div className="allocation-dial-center" title={formatValue(value, metric, true)}>
      <strong>{formatValue(value, metric)}</strong>
      <small>{current ? current.name : metric === 'tokens' ? 'Tokens' : 'Agent time'}</small>
    </div>
  </div>;
}

function ResourceExplorer({ runs, at, partial }: { runs: RunRecord[]; at: number; partial: boolean }) {
  const heading = useId();
  const [chosenMetric, setMetric] = useState<Metric>();
  const metric = chosenMetric ?? (runs.some(run => run.usage?.totalTokens !== undefined) ? 'tokens' : 'time');
  const [grouping, setGrouping] = useState<Grouping>('role');
  const [hovered, setHovered] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const entries = allocations(runs, at, metric, grouping);
  const known = entries.filter(entry => entry.value !== undefined);
  const total = known.length ? known.reduce((sum, entry) => sum + entry.value!, 0) : undefined;
  const current = entries.find(entry => entry.key === (hovered ?? selected));
  const partialTotal = partial || entries.some(entry => entry.partial);
  const exactValue = formatValue(current ? current.value : total, metric, true);
  const unit = metric === 'tokens' ? 'tokens' : 'agent execution';
  const caption = total === undefined ? metric === 'tokens' ? 'No tokens reported' : 'No duration recorded'
    : partialTotal ? 'Partial measurements' : metric === 'tokens' ? 'Measured tokens' : 'Combined agent time';
  return <section className="usage-resource-card" aria-labelledby={heading}>
    <div className="usage-resource-heading">
      <h3 id={heading}>Resource explorer</h3>
      <div className="usage-resource-toggle" role="group" aria-label="Resource metric">
        {(['tokens', 'time'] as const).map(choice => <button key={choice} type="button" aria-pressed={metric === choice}
          onClick={() => { setMetric(choice); setHovered(undefined); setSelected(undefined); }}>
          {choice === 'tokens' ? 'Tokens' : 'Execution time'}
        </button>)}
      </div>
    </div>
    {runs.length > 0 ? <>
      <div className="allocation-content">
        <AllocationDial entries={entries} metric={metric} total={total} current={current} onHover={setHovered}/>
        <ul className="allocation-legend" aria-label={grouping === 'role' ? 'Allocation by agent role' : 'Allocation by individual run'}>
          {entries.map(entry => {
            const share = total && entry.value !== undefined ? percent.format(entry.value / total) : '—';
            const value = formatValue(entry.value, metric, true);
            return <li key={entry.key}><button type="button" className="allocation-item" aria-pressed={entry.key === selected}
              title={`${entry.name} · ${value} ${unit}${entry.partial ? ' · partial' : ''}`}
              onMouseEnter={() => setHovered(entry.key)} onMouseLeave={() => setHovered(undefined)}
              onFocus={() => setHovered(entry.key)} onBlur={() => setHovered(undefined)}
              onClick={() => setSelected(entry.key === selected ? undefined : entry.key)}>
              <span className="allocation-dot" style={{ backgroundColor: roleColor(entry.role) }}/>
              <span className="allocation-name"><strong>{entry.name}</strong><small>{entry.value === undefined ? 'Unreported' : formatValue(entry.value, metric)}
                {grouping === 'role' && ` · ${entry.count} ${entry.count === 1 ? 'run' : 'runs'}`}</small></span>
              <b>{share}</b>
            </button></li>;
          })}
        </ul>
      </div>
      <footer className="usage-resource-footer">
        <label className="allocation-group"><select aria-label="Resource grouping" value={grouping}
          onChange={event => { setGrouping(event.target.value as Grouping); setHovered(undefined); setSelected(undefined); }}>
          <option value="role">By agent role</option><option value="run">By individual run</option>
        </select><Icon name="chevron" size={11}/></label>
        <span title={`${exactValue} ${unit}`}>{current && current.value !== undefined ? `${exactValue} ${unit}` : caption}</span>
      </footer>
    </> : <p className="usage-resources-empty">Resource allocation appears when an agent starts.</p>}
  </section>;
}

function ExecutionBreakdown({ runs, at }: { runs: RunRecord[]; at: number }) {
  const heading = useId();
  const seen = new Map<RunRole, number>();
  const rows = runs.map(run => {
    const count = (seen.get(run.role) ?? 0) + 1;
    seen.set(run.role, count);
    const stage = run.repairExecution ? 'Repair' : stages[run.role];
    return { run, time: measuredMilliseconds(run, at), label: count === 1 || run.repairExecution ? stage : `${stage} · ${count}` };
  });
  const total = rows.reduce((sum, row) => sum + (row.time ?? 0), 0);
  return <section className="usage-resource-card" aria-labelledby={heading}>
    <div className="usage-resource-heading"><h3 id={heading}>Execution breakdown</h3>
      <span className="execution-count">{runs.length} {runs.length === 1 ? 'run' : 'runs'}</span>
    </div>
    {runs.length ? <>
      <ol className="execution-bars" aria-label="Share of combined agent time">
        {rows.map(({ run, time, label }) => <li key={run.id}>
          <div className="execution-bar-label"><span className="execution-role-icon" style={{ color: roleColor(run.role) }} title={roleName(run.role)}>
            <UsageRoleIcon role={run.role} size={13}/>
          </span><strong>{label}</strong>{run.status === 'running' && <small>Running</small>}
            <b>{time === undefined ? '—' : duration(time)}</b></div>
          <div className="execution-bar-track" title={time === undefined ? 'Duration unavailable' : `${roleName(run.role)} · ${duration(time)}${total ? ` · ${percent.format(time / total)} of agent time` : ''}`}>
            <span style={{ width: `${total && time ? time / total * 100 : 0}%`, backgroundColor: roleColor(run.role) }}/>
          </div>
        </li>)}
      </ol>
      <footer className="usage-resource-footer"><span>Combined agent time</span><strong>{rows.some(row => row.time !== undefined) ? duration(total) : '—'}</strong></footer>
    </> : <p className="usage-resources-empty">Agent execution times appear here as runs begin.</p>}
  </section>;
}

export function UsageResources({ runs, at, partial = false }: { runs: RunRecord[]; at: number; partial?: boolean }) {
  const ordered = distinctRuns(runs).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return <div className="usage-resources"><div className="usage-resources-grid">
    <ResourceExplorer runs={ordered} at={at} partial={partial}/>
    <ExecutionBreakdown runs={ordered} at={at}/>
  </div></div>;
}
