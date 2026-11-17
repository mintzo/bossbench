import React from 'react';
import type { CheckResult, Task } from '../../../contracts/src/index';
import { Icon } from './primitives';

function BriefText({ text }: { text: string }) {
  return <>{text.split(/(`[^`\n]+`)/).map((part, index) =>
    part.startsWith('`') && part.endsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part)}</>;
}

function originalRequirements(description: string): string[] {
  const lines = description.split(/\r?\n/);
  const items: string[] = [];
  let inCodeBlock = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) inCodeBlock = !inCodeBlock;
    const item = !inCodeBlock && line.match(/^(?:[-*+]\s+|\d+[.)]\s+)(\S.*)$/);
    if (item) items.push(item[1]);
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += `\n${line}`;
  }
  return items;
}

function stepHeading(step: string) {
  const firstLine = step.trim().split('\n')[0].replace(/^(?:[-*#]+|\d+[.)])\s+/, '');
  const firstSentence = firstLine.split(/[.!?]\s/)[0];
  if (firstSentence.length <= 100) return firstSentence;
  return `${firstSentence.slice(0, 100).replace(/\s+\S*$/, '').trimEnd()}…`;
}

export function TaskBrief({ task, checks, onReview }: { task: Task; checks: CheckResult[]; onReview: () => void }) {
  const requirements = originalRequirements(task.description);
  return <div className="task-brief">
    <section className="brief-section" aria-label="Requirements">
      <div className="brief-heading"><h2>Requirements</h2>{requirements.length > 0 && <span>{requirements.length} requested {requirements.length === 1 ? 'item' : 'items'}</span>}</div>
      {requirements.length > 0 ? <>
        <ul className="brief-requirements">{requirements.map((requirement, index) => <li key={index}><span className="brief-checkbox" aria-hidden="true"/><p><BriefText text={requirement}/></p></li>)}</ul>
        <details className="brief-original"><summary>Read the original request</summary><p><BriefText text={task.description}/></p></details>
      </> : <p><BriefText text={task.description}/></p>}
    </section>
    {task.plan && <>
      <section className="brief-section" aria-label="Implementation plan">
        <div className="brief-heading"><h2>Implementation plan</h2><span>{task.plan.steps.length} {task.plan.steps.length === 1 ? 'step' : 'steps'}</span></div>
        <p><BriefText text={task.plan.summary}/></p>
        <ol className="brief-stepper">{task.plan.steps.map((step, index) => <li key={index}>
          <span className="brief-step-index" aria-hidden="true">{index + 1}</span>
          <details><summary><span><BriefText text={stepHeading(step) || `Step ${index + 1}`}/></span><Icon name="chevron" size={14}/></summary><p><BriefText text={step}/></p></details>
        </li>)}</ol>
      </section>
      {task.plan.acceptanceCriteria.length > 0 && <section className="brief-section" aria-label="Success criteria">
        <div className="brief-heading"><h2>Success criteria</h2><span>{task.plan.acceptanceCriteria.length} {task.plan.acceptanceCriteria.length === 1 ? 'criterion' : 'criteria'}</span></div>
        <ul className="brief-criteria">{task.plan.acceptanceCriteria.map((criterion, index) => {
          const check = checks.find(check => check.command.trim() === criterion.trim());
          return <li key={index}><p><BriefText text={criterion}/></p>{check && <button type="button" className={`brief-check ${check.status}`} onClick={onReview}>{check.status === 'passed' ? 'Passed' : check.status === 'failed' ? 'Failed' : 'Pending'}<Icon name="chevron" size={12}/></button>}</li>;
        })}</ul>
        {checks.length > 0 && <button type="button" className="text-button brief-verification" onClick={onReview}>View verification in Review <Icon name="arrow" size={14}/></button>}
      </section>}
    </>}
  </div>;
}
