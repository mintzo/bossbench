import React from 'react';
import type { ProviderId, RecoveryAction, Task } from '../../../contracts/src/index';
import { latestUpdate, needsRecovery, providerNames } from '../model';
import { attentionType, recoveryOptions, shortIssue, recoveryIssue, taskRecovery } from '../recovery';
import { relativeTime } from '../operations';
import { AttentionBadge } from './AttentionBadge';
import { RecoveryActions } from './RecoveryActions';
import { AgentIcon } from './AgentIcon';
import { QuestionActions } from './QuestionActions';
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
  const intervention = task.intervention;
  const question = intervention?.kind === 'question' ? intervention : undefined;
  const permission = intervention?.kind === 'permission';
  const recovery = !question && !permission && needsRecovery(task) ? taskRecovery(task) : undefined;
  const tone = attentionType(task);
  const at = intervention?.createdAt || task.updatedAt;
  const provider = providerNames[providerId];
  const actions = recovery && intervention?.kind === 'recovery' && ['blocked', 'failed', 'interrupted'].includes(task.execution)
    ? recoveryOptions(task, recovery) : [];
  const prompt = recovery ? shortIssue(recoveryIssue(recovery)) : intervention?.prompt || latestUpdate(task);

  return <div className="attention-decision" data-tone={tone}>
    <div className="attention-brief">
      <div className="attention-meta">
        <AttentionBadge type={tone}/>
        <span className="attention-agent"><AgentIcon provider={providerId}/>{provider}</span>
        <time className="attention-time" dateTime={at} title={new Date(at).toLocaleString()}>{relativeTime(at, now)}</time>
        {menu}
      </div>
      <button type="button" className="card-title" onClick={onOpen}>{task.title}</button>
      <div className="attention-prompt">
        <Icon name={tone === 'decision' ? 'chat' : 'alert'} size={16}/>
        <div><p>{prompt}</p></div>
      </div>
      <button type="button" className="attention-link details-link" onClick={onOpen}>View task details<Icon name="external" size={14}/></button>
    </div>
    <div className="attention-response">
      {question && <QuestionActions key={question.id} intervention={question} provider={provider} busy={busy} onAnswer={onAnswer}/>}
      {actions.length > 0 && <RecoveryActions options={actions} busy={busy} openInput
        onChoose={option => option.requiresAnswer ? onOpen() : void onRecover(option.action)}/>}
      {!question && !actions.length && <button type="button" className="attention-option" onClick={onOpen}>
        <span className="attention-option-copy"><strong>{permission ? 'Review permission request' : 'Review recovery options'}</strong></span><Icon name="arrow" size={17}/>
      </button>}
    </div>
  </div>;
}
