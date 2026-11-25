import React, { useId, useRef, useState } from 'react';
import type { Intervention } from '../../../contracts/src/index';
import { Icon } from './primitives';

export function isCheckoutQuestion(intervention: Intervention | undefined): boolean {
  return intervention?.kind === 'question' && intervention.prompt.startsWith('Your checkout has uncommitted changes.') &&
    intervention.choices.includes('Start from the last commit');
}

interface Props {
  intervention: Intervention;
  provider: string;
  busy: boolean;
  onAnswer: (answer: string) => Promise<boolean>;
}

export function QuestionActions({ intervention, provider, busy, onAnswer }: Props) {
  const options = [...new Set(intervention.choices.filter(choice => choice.trim()))].map(answer => {
    if (answer === 'Start from the last commit' && isCheckoutQuestion(intervention)) {
      return { answer, description: 'Your uncommitted edits stay in the original checkout.', mode: 'direct' as const };
    }
    return intervention.choiceDetails?.find(detail => detail.answer === answer) ?? { answer, description: undefined, mode: 'direct' as const };
  });
  const [draft, setDraft] = useState<{ answer: string; mode: 'details' | 'confirm' | 'custom' }>();
  const [text, setText] = useState('');
  const [sending, setSending] = useState<string>();
  const inputId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const hasFollowUp = options.some(option => option.mode !== 'direct');
  const active = draft && options.find(option => option.answer === draft.answer);
  const answer = [draft?.answer, text.trim()].filter(Boolean).join('\n\n');
  const requiresText = draft?.mode !== 'confirm';

  async function submit(value: string, label: string) {
    setSending(label);
    const accepted = await onAnswer(value);
    setSending(undefined);
    if (accepted) { setDraft(undefined); setText(''); }
  }

  function edit(next: NonNullable<typeof draft>, button: HTMLButtonElement) {
    trigger.current = button;
    setDraft(next);
    setText('');
    requestAnimationFrame(() => document.getElementById(inputId)?.focus());
  }

  function cancel() {
    setDraft(undefined);
    setText('');
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return <div className="question-actions">
    <div hidden={!!draft}>
      {options.length > 1 && <h3 className="attention-action-heading">Quick answers</h3>}
      {options.length > 0 && <div className="attention-options" role="group" aria-label="Answer choices">
        {options.map((option, index) => {
          const descriptionId = option.description ? `${inputId}-${index}` : undefined;
          const hintId = hasFollowUp ? `${inputId}-${index}-hint` : undefined;
          return <button className={`attention-option${options.length === 1 && option.mode === 'direct' ? ' primary-option' : ''}`}
            key={option.answer} type="button" aria-label={option.answer} aria-describedby={[descriptionId, hintId].filter(Boolean).join(' ') || undefined}
            data-sending={sending === option.answer} disabled={busy || !!sending} onClick={event => {
              if (option.mode === 'direct') void submit(option.answer, option.answer);
              else edit({ answer: option.answer, mode: option.mode }, event.currentTarget);
            }}>
            <span className="attention-option-copy"><strong>{sending === option.answer ? 'Sending answer…' : option.answer}</strong>
              {option.description && <small id={descriptionId}>{option.description}</small>}
            </span>
            {hintId && <span className="attention-option-hint" id={hintId}>{option.mode === 'details' ? 'Needs details' : option.mode === 'confirm' ? 'Confirm' : 'One-click answer'}</span>}
            {sending === option.answer ? <span className="small-spinner"/> : <Icon name={option.mode === 'direct' ? 'arrow' : 'chevron'} size={17}/>}
          </button>;
        })}
      </div>}
      <button type="button" className="attention-link" disabled={busy || !!sending} onClick={event => edit({ answer: '', mode: 'custom' }, event.currentTarget)}>
        <Icon name="chat" size={15}/>{isCheckoutQuestion(intervention) ? 'Provide a different answer' : 'Write a custom answer'}
      </button>
    </div>
    {draft && <form className="attention-reply" onSubmit={event => {
      event.preventDefault();
      if (!busy && !sending && answer.length <= 20000 && (!requiresText || text.trim())) void submit(answer, 'reply');
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !busy && !sending) { event.preventDefault(); cancel(); }
    }}>
      {requiresText ? <><label htmlFor={inputId}>{active?.answer || `Your answer to ${provider}`}</label>
        {active?.description && <p id={`${inputId}-help`}>{active.description}</p>}
        <textarea id={inputId} aria-describedby={active?.description ? `${inputId}-help` : undefined} rows={3} value={text}
          maxLength={Math.max(0, 20000 - (draft.answer ? draft.answer.length + 2 : 0))} onChange={event => setText(event.target.value)} disabled={busy || !!sending}/>
      </> : <><strong id={inputId} tabIndex={-1}>Confirm “{draft.answer}”</strong><p>{active?.description}</p></>}
      <div className="attention-reply-actions">
        <button type="button" className="secondary-button" disabled={busy || !!sending} onClick={cancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy || !!sending || (requiresText && !text.trim())}>
          {sending === 'reply' ? 'Sending answer…' : requiresText ? 'Send answer' : 'Confirm and send'}<Icon name="arrow" size={15}/>
        </button>
      </div>
    </form>}
  </div>;
}
