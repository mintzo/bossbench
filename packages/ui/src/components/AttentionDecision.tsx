import React, { useId } from 'react';
import type { ProviderId, RecoveryAction, Task } from '../../../contracts/src/index';
import { latestUpdate, needsRecovery, providerNames } from '../model';
import { recoveryActionLabels, recoveryIssue, taskRecovery } from '../recovery';
import { relativeTime } from '../operations';
import { AgentIcon } from './AgentIcon';
import { isCheckoutQuestion, QuestionActions } from './QuestionActions';
import { Icon } from './primitives';

interface Props {
  task: Task;
  providerId: ProviderId;
  now: number;
  busy: boolean;
  menu?: React.ReactNode;
  onOpen: () => void;
  onAnswer: (answer: string) => Promise<boolean>;
  onRecover: (action: RecoveryAction) => Promise<boolean>;
}

export function AttentionDecision({ task, providerId, now, busy, menu, onOpen, onAnswer, onRecover }: Props) {
  const actionId = useId();
  const intervention = task.intervention;
  const question = intervention?.kind === 'question' ? intervention : undefined;
  const checkout = isCheckoutQuestion(question);
  const permission = intervention?.kind === 'permission';
  const recovery = !question && !permission && needsRecovery(task) ? taskRecovery(task) : undefined;
  const tone = checkout || recovery ? 'recovery' : permission ? 'permission' : 'decision';
  const status = tone === 'recovery' ? 'Recovery required' : permission ? 'Permission needed' : 'Decision needed';
  const at = intervention?.createdAt || task.updatedAt;
  const provider = providerNames[providerId];
  const actions = recovery && intervention?.kind === 'recovery' && ['blocked', 'failed', 'interrupted'].includes(task.execution)
    ? recovery.actions.filter(action => action !== 'extend-timeout' || recovery.nextTimeoutMs) : [];
  const prompt = checkout
    ? 'Commit your local edits first if the task should include them.'
    : recovery ? recoveryIssue(recovery) : intervention?.prompt || latestUpdate(task);

  return <div className="attention-decision" data-tone={tone}>
    <div className="attention-brief">
      <div className="attention-meta">
        <span className="attention-badge"><Icon name={tone === 'decision' ? 'chat' : tone === 'permission' ? 'alert' : 'retry'} size={14}/>{status}</span>
        <span className="attention-agent"><AgentIcon provider={providerId}/>{provider}</span>
        <time className="attention-time" dateTime={at} title={new Date(at).toLocaleString()}>{relativeTime(at, now)}</time>
        {menu}
      </div>
      <button type="button" className="card-title" onClick={onOpen}>{task.title}</button>
      <div className="attention-prompt">
        <Icon name={tone === 'decision' ? 'chat' : 'alert'} size={16}/>
        <div>{checkout && <strong>Uncommitted changes detected</strong>}<p>{prompt}</p></div>
      </div>
      <button type="button" className="attention-link details-link" onClick={onOpen}>View task details<Icon name="external" size={14}/></button>
    </div>
    <div className="attention-response">
      {question && <QuestionActions key={question.id} intervention={question} provider={provider} busy={busy} onAnswer={onAnswer}/>}
      {actions.length > 0 && <div className="attention-options" role="group" aria-label="Recovery actions">
        {actions.map((action, index) => {
          const needsDetails = action === 'repair' && recovery?.guidance?.resolution === 'user';
          const label = action === 'extend-timeout' ? `Allow ${recovery!.nextTimeoutMs! / 60_000} minutes and continue` : recoveryActionLabels[action];
          const detail = action === 'repair' ? needsDetails ? recovery?.guidance?.userRequest : 'Ask the agent to fix the issue and rerun checks.'
            : action === 'resume' ? 'Recheck the saved work after you make a fix.' : 'Retry the timed-out command with more time.';
          return <button type="button" className={`attention-option${index === 0 ? ' primary-option' : ''}`} key={action}
            aria-label={label} aria-describedby={`${actionId}-${action}`} disabled={busy} onClick={needsDetails ? onOpen : () => void onRecover(action)}>
            <span className="attention-option-copy"><strong>{label}</strong><small id={`${actionId}-${action}`}>{detail}</small></span>
            {needsDetails && <span className="attention-option-hint">Needs details</span>}
            <Icon name={needsDetails ? 'chevron' : 'arrow'} size={17}/>
          </button>;
        })}
      </div>}
      {!question && !actions.length && <button type="button" className="attention-option" onClick={onOpen}>
        <span className="attention-option-copy"><strong>{permission ? 'Review permission request' : 'Review recovery options'}</strong></span><Icon name="arrow" size={17}/>
      </button>}
    </div>
  </div>;
}
