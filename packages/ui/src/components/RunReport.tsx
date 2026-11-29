import React, { useMemo } from 'react';
import type { ReviewItem } from '../../../contracts/src/review';
import { fields, traceResult } from '../trace-result';
import { Icon, type IconName } from './primitives';
import './run-report.css';

function fieldLabel(key: string) {
  const words = key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function hasValue(value: unknown): boolean {
  if (value && typeof value === 'object') return Object.values(value).some(hasValue);
  return value != null && value !== '';
}

function ReportValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <ul className="run-value-list">{value.filter(hasValue).map((item, index) =>
    <li key={index}><ReportValue value={item}/></li>)}</ul>;
  if (value && typeof value === 'object') return <dl className="run-value-fields">
    {Object.entries(value).filter(([, item]) => hasValue(item)).map(([key, item]) =>
      <div key={key}><dt>{fieldLabel(key)}</dt><dd><ReportValue value={item}/></dd></div>)}
  </dl>;
  return <span className="run-prose">{typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '')}</span>;
}

const statusIcons: Record<ReviewItem['status'], IconName> = { new: 'alert', partial: 'activity', stalled: 'stop', resolved: 'check' };

function Finding({ value }: { value: unknown }) {
  const { issue, example, criterion, id, status, ...rest } = fields(value);
  if (typeof value !== 'object' || !value) return <ReportValue value={value}/>;
  return <>
    <div className="run-finding-meta">
      {typeof status === 'string' && <span className="run-finding-status" data-status={status}>
        {Object.hasOwn(statusIcons, status) && <Icon name={statusIcons[status as ReviewItem['status']]} size={12}/>}
        {fieldLabel(status)}
      </span>}
      {typeof criterion === 'number' && <span>{criterion === 0 ? 'Task-wide' : `Criterion ${criterion}`}</span>}
      {typeof id === 'string' && <code>{id}</code>}
    </div>
    {typeof issue === 'string' && <strong className="run-finding-issue">{issue}</strong>}
    {typeof example === 'string' && <div className="run-finding-example"><b>Example</b><span>{example}</span></div>}
    {hasValue(rest) && <ReportValue value={rest}/>}
    {!hasValue(value) && <span>No finding details recorded.</span>}
  </>;
}

export function RunFindings({ items, initiallyOpen = false }: { items: unknown[]; initiallyOpen?: boolean }) {
  return <details className="run-findings" open={initiallyOpen}>
    <summary><Icon name="list" size={14}/>{items.length} {items.length === 1 ? 'finding' : 'findings'}<Icon name="chevron" size={12}/></summary>
    <ol aria-label="Findings">{items.map((item, index) => <li key={index}><Finding value={item}/></li>)}</ol>
  </details>;
}

export function ReviewVerdict({ passed }: { passed: boolean }) {
  return <span className="run-verdict" data-passed={passed}><Icon name={passed ? 'check' : 'alert'} size={13}/>
    {passed ? 'Review passed' : 'Review failed'}</span>;
}

export function RunReport({ summary }: { summary: string }) {
  const result = useMemo(() => traceResult(summary), [summary]);
  if (!result) return null;
  return <section className="run-report" aria-label="Run result">
    {result.passed !== undefined && <ReviewVerdict passed={result.passed}/>}
    {result.title && <strong>{result.title}</strong>}
    {result.text && <p className="run-prose">{result.text}</p>}
    {result.writtenResult && <div><h4><Icon name="code" size={13}/>Written result</h4><p className="run-prose">{result.writtenResult}</p></div>}
    {result.question && <div><h4><Icon name="chat" size={13}/>Question</h4><p className="run-prose">{result.question}</p></div>}
    {!!result.findings?.length && <RunFindings items={result.findings} initiallyOpen/>}
    {hasValue(result.details) && <details className="run-report-details"><summary>Report details <Icon name="chevron" size={12}/></summary>
      <ReportValue value={result.details}/>
    </details>}
  </section>;
}
