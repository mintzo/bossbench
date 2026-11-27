import React, { useId } from 'react';
import type { RecoveryOption } from '../recovery';
import { Icon } from './primitives';

interface Props {
  options: RecoveryOption[];
  busy: boolean;
  awaitingAnswer?: boolean;
  onChoose: (option: RecoveryOption) => void;
  openInput?: boolean;
}

export function RecoveryActions({ options, busy, awaitingAnswer, onChoose, openInput }: Props) {
  const id = useId();
  return <div className="recovery-actions" role="group" aria-label="Recovery actions">
    {options.map((option, index) => {
      const label = openInput && option.requiresAnswer ? 'Provide requested input' : option.label;
      const description = openInput && option.requiresAnswer ? 'Open the request and answer the agent’s question.' : option.description;
      return <div className="recovery-action" key={option.action}>
        {index < 2 && <h3 className="attention-action-heading">{index === 0 ? 'Recommended' : 'Other options'}</h3>}
        <button type="button" className={index === 0 ? 'primary-button' : 'secondary-button'}
          aria-describedby={id + option.action} disabled={busy || (option.requiresAnswer && awaitingAnswer)} onClick={() => onChoose(option)}>
          {label}<Icon name={openInput && option.requiresAnswer ? 'chevron' : 'arrow'} size={15}/>
        </button>
        <p id={id + option.action}>{description}</p>
      </div>;
    })}
  </div>;
}
