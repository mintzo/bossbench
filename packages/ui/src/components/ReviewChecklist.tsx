import React, { useState } from 'react';
import type { CheckResult, ResultManifest } from '../../../contracts/src/index';
import { artifactName, type ReviewMedia } from './ResultArtifact';
import { Icon } from './primitives';

export function ReviewChecklist({ scope, criteria, acceptance, checks, instructions, media, onView, editable, onReference }: {
  scope: string; criteria: string[]; acceptance?: ResultManifest['acceptance']; checks: CheckResult[]; instructions: string[]; editable: boolean;
  media: ReviewMedia[]; onView?: (path: string) => void; onReference?: (text: string) => void;
}) {
  const storageKey = 'bossbench.review-checklist.' + scope;
  const [saved, setSaved] = useState<{criteria: string[]; marked: string[]}>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      const strings = (list: unknown): string[] => Array.isArray(list) ? list.filter(item => typeof item === 'string') : [];
      return {criteria:strings(value?.criteria), marked:strings(value?.marked)};
    } catch { return {criteria:[], marked:[]}; }
  });
  const planned = acceptance?.map(item => item.criterion) ?? (criteria.length ? criteria : saved.criteria);
  const items = [...new Set([...planned, ...instructions].map(text => text.trim()).filter(Boolean))];
  const marked = saved.marked;
  const [showAll, setShowAll] = useState(false);
  if (!items.length) return null;
  const rows = items.map(text => ({text, evidence:acceptance?.find(item => item.criterion === text)?.evidence, check: checks.find(check => check.command.trim() === text)}));
  const manual = rows.filter(row => !row.check && !row.evidence);
  const complete = rows.filter(({text, check, evidence}) => check ? check.status === 'passed' : evidence || marked.includes(text)).length;
  function toggle(text: string) {
    const next = marked.includes(text) ? marked.filter(item => item !== text) : [...marked, text];
    const progress = {criteria:items, marked:next};
    setSaved(progress);
    try { localStorage.setItem(storageKey, JSON.stringify(progress)); } catch { /* Keep the session checklist available. */ }
  }
  return <section className="studio-card inspection-guidance" aria-label="Acceptance criteria">
    <div className="studio-card-heading"><Icon name="check" size={16}/><h3>Acceptance criteria</h3><span>{complete}/{rows.length}</span></div>
    <progress value={complete} max={rows.length} aria-label="Acceptance criteria satisfied"/>
    {manual.length > 0 && <p className="checklist-count">{manual.filter(({text}) => marked.includes(text)).length} of {manual.length} manually reviewed</p>}
    <ul className="criteria-rows">{(showAll ? rows : rows.slice(0, 3)).map(({text, check, evidence}) => {
      const fullTitle = text.split(/\n|(?<=[.!?])\s/)[0];
      const title = fullTitle.length <= 140 ? fullTitle : fullTitle.slice(0, 137).replace(/\s+\S*$/, '') + '…';
      const copy = <span><strong>{title}</strong><small>{check ? `Revision check · ${check.status}` : evidence ? 'Verified by reviewer' : marked.includes(text) ? 'Manually reviewed' : 'Requires your judgment'}</small></span>;
      return <li key={text}>{check || evidence ? <div className="criterion-auto"><Icon name={!check || check.status === 'passed' ? 'check' : 'alert'} size={16}/>{copy}</div> :
        <label><input type="checkbox" checked={marked.includes(text)} disabled={!editable} onChange={() => toggle(text)}/>{copy}</label>}
        {evidence && <details><summary>Verification evidence</summary><p>{evidence}</p></details>}
        {title !== text && <details><summary>Full criterion</summary><p>{text}</p></details>}
      </li>;
    })}</ul>
    {rows.length > 3 && <button className="text-button" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer criteria' : `Show all ${rows.length} criteria`}</button>}
    {instructions.length > 0 && <details className="review-steps"><summary>View verification details</summary>
      <ol>{instructions.map((text, index) => <li key={index}>{text}
        {onView && media.filter(item => [item.label, artifactName(item.artifact)].some(name => name.length > 3 && text.toLowerCase().includes(name.toLowerCase()))).map(item =>
          <button className="text-button" key={item.artifact.path} onClick={() => onView(item.artifact.path)}>View {item.label}</button>)}
        {onReference && <button className="text-button" onClick={() => onReference(`Review item ${index + 1}: ${text}`)}>Reference in feedback</button>}</li>)}</ol>
    </details>}
  </section>;
}
