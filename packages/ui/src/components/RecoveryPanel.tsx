import React, { useState } from 'react';
import type { RecoveryAction, Task } from '../../../contracts/src/index';
import { attentionType, recoveryOptions, recoverySummary, repairStopReason, taskRecovery } from '../recovery';
import { AttentionBadge } from './AttentionBadge';
import { RecoveryActions } from './RecoveryActions';
import { Icon } from './primitives';

interface Props {
  task: Task;
  busy: boolean;
  onResolve: (action: RecoveryAction, instructions?: string) => void;
  onActivity: () => void;
}

export function RecoveryPanel({ task, busy, onResolve, onActivity }: Props) {
  const [instructions, setInstructions] = useState('');
  const recovery = taskRecovery(task);
  const { headline, findings, issue, impact, state } = recoverySummary(task, recovery);
  const options = recoveryOptions(task, recovery);
  const type = attentionType(task);
  const requested = recovery.guidance?.userRequest;
  const requiresAnswer = options.some(option => option.requiresAnswer);
  const hasRepair = options.some(option => option.action === 'repair');
  const inactive = task.intervention?.kind === 'recovery' && !['blocked', 'failed', 'interrupted'].includes(task.execution);
  const stop = repairStopReason(task);
  const reviewItems = recovery.reviewFinding?.items?.filter(item => item.status !== 'resolved');
  const input = <label className="recovery-input">
    {requiresAnswer ? requested || 'What should the agent do next?' : 'Instructions for the repair'}
    <textarea rows={2} value={instructions} maxLength={20000} required={requiresAnswer} disabled={busy || inactive}
      placeholder={requiresAnswer ? 'Type your answer…' : 'For example, focus on the review preview first.'}
      onChange={event => setInstructions(event.target.value)}/>
  </label>;

  return <section className="recovery-panel" data-tone={type} aria-label="Fix task issue">
    <div className="recovery-layout">
      <div className="recovery-overview">
        <AttentionBadge type={type}/>
        <h2>What happened</h2>
        {findings.length > 1 ? <ul className="recovery-findings">{findings.map((finding, i) => <li key={i}>{finding}</li>)}</ul>
          : <p className="recovery-headline">{headline}</p>}
        <dl className="recovery-facts">
          <div><dt>Impact</dt><dd>{impact}</dd></div>
          <div><dt>State</dt><dd>{state}</dd></div>
        </dl>
      </div>
      <div className="recovery-next">
        {requiresAnswer ? input : requested && <p className="recovery-request">{requested}</p>}
        <RecoveryActions options={options} busy={busy || inactive} awaitingAnswer={!instructions.trim()}
          onChoose={({ action }) => action === 'repair' ? onResolve(action, instructions.trim() || undefined) : onResolve(action)}/>
        {hasRepair && !requiresAnswer && <details className="recovery-guidance">
          <summary>Add guidance for the agent <span>(optional)</span></summary>{input}
        </details>}
      </div>
    </div>
    <details className="recovery-details">
      <summary>View technical details</summary>
      <div className="recovery-report">
        {!!reviewItems?.length && <div><h3>Blocking review findings</h3><ul>{reviewItems.map(item =>
          <li key={item.id}><strong>{item.id}</strong> · {item.issue}<p>{item.example}</p></li>)}</ul></div>}
        {issue !== recovery.details && <div><h3>Reported issue</h3><p>{issue}</p></div>}
        {recovery.guidance?.repairInstructions && <div><h3>Proposed repair</h3><p>{recovery.guidance.repairInstructions}</p></div>}
        {stop && <div><h3>Why the agent stopped</h3><p>{stop}</p></div>}
        <div><h3>Recorded failure</h3><pre>{recovery.details}</pre></div>
        {hasRepair && <p>Repair guidance goes to the worker and reviewer. Configured project checks still run.</p>}
        <button type="button" className="text-button" onClick={onActivity}>View verification and activity <Icon name="arrow" size={14}/></button>
      </div>
    </details>
  </section>;
}
