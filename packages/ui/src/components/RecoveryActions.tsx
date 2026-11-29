import React, { useId, useState } from 'react';
import type { RecoveryAction, Task, TaskRecovery } from '../../../contracts/src/index';
import { prioritizeFinding, recoveryOptions, repairStopReason } from '../recovery';
import { Icon } from './primitives';

interface Props {
  task: Task;
  recovery: TaskRecovery;
  busy: boolean;
  onResolve: (action: RecoveryAction, instructions?: string) => void;
}

export function RecoveryActions({ task, recovery, busy, onResolve }: Props) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const options = recoveryOptions(task, recovery);
  const customAction = recovery.actions.includes('repair') ? 'repair' : recovery.actions.includes('resume') ? 'resume' : undefined;
  const question = recovery.guidance?.userRequest;
  const reason = !question ? repairStopReason(task) : undefined;
  const needsAnswer = recovery.guidance?.resolution === 'user' && !recovery.guidance.suggestedAnswers?.length;
  const openItems = recovery.reviewFinding?.items?.filter(item => item.status !== 'resolved');
  const customResponse = task.intervention?.kind === 'recovery' && customAction && <details className="recovery-guidance" open={needsAnswer || undefined}>
    <summary>{needsAnswer ? 'Answer this question' : 'Write a different response'}</summary>
    <form className="attention-reply" onSubmit={event => { event.preventDefault(); if (!busy && draft.trim()) onResolve(customAction, draft.trim()); }}>
      <label className="recovery-input">Your instructions
        <textarea rows={2} value={draft} maxLength={20000} required disabled={busy} onChange={event => setDraft(event.target.value)}/>
      </label>
      <button type="submit" className="secondary-button" disabled={busy || !draft.trim()}>
        {customAction === 'resume' ? 'Send and recheck' : 'Send and continue'}
      </button>
    </form>
  </details>;
  return <div className="recovery-actions" role="group" aria-label="Recovery actions">
    {reason && <p className="recovery-request">{reason}</p>}
    {question && <p className="recovery-request">{question}</p>}
    {needsAnswer && customResponse}
    {options.map((option, index) => <div className="recovery-action" key={option.action + (option.instructions ?? '')}>
      <button type="button" className={index === 0 && !needsAnswer ? 'primary-button' : 'secondary-button'}
        aria-describedby={option.description ? id + index : undefined} disabled={busy}
        onClick={() => onResolve(option.action, option.instructions)}>
        {option.label}<Icon name="arrow" size={15}/>
      </button>
      {option.description && <p id={id + index}>{option.description}</p>}
      {option.action === 'defer-review' && !!openItems?.length && <details className="recovery-guidance">
        <summary>{openItems.length} open {openItems.length === 1 ? 'finding' : 'findings'}</summary>
        <ul className="recovery-findings">{openItems.map(item => <li key={item.id}>
          {item.issue}
          {recovery.actions.includes('repair') && <button type="button" className="attention-link" disabled={busy}
            aria-label={`Prioritize finding: ${item.issue}`} onClick={() => onResolve('repair', prioritizeFinding(item))}>Fix this first<Icon name="arrow" size={13}/></button>}
        </li>)}</ul>
      </details>}
    </div>)}
    {!needsAnswer && customResponse}
  </div>;
}
