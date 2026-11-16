import React, { useState } from 'react';
import type { ProjectView, ResultManifest, Task } from '../../../contracts/src/index';
import { Icon } from './primitives';

export function resultRevisions(task: Task): ResultManifest[] {
  return [...new Map([...(task.resultHistory || []), ...(task.result ? [task.result] : [])].map(result => [result.id, result])).values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}
const date = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const bytes = (size: number) => size < 1024 ? `${size} bytes` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
interface Props {
  task: Task; project: ProjectView; selected?: ResultManifest; onSelect: (id: string) => void;
  onPreview: (resultId: string) => void; onOpenTask: (id: string, resultId?: string) => void;
  onOpenArtifact: (resultId: string, path: string) => void; onSaveArtifact: (resultId: string, path: string) => void;
}
function ChangedFiles({ projectId, taskId, resultId }: { projectId: string; taskId: string; resultId: string }) {
  const [files, setFiles] = useState<{ paths: string[]; truncated: boolean }>();
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const loadFiles = typeof window === 'undefined' ? undefined : window.bossbench?.resultFiles;
  if (!loadFiles) return null;
  return <details className="changed-files" onToggle={async event => {
    if (!event.currentTarget.open || files || status === 'loading') return;
    setStatus('loading');
    try { setFiles(await loadFiles(projectId, taskId, resultId)); setStatus('idle'); }
    catch { setStatus('error'); }
  }}>
    <summary><Icon name="branch" size={15}/> Changed files{files && ` · ${files.paths.length}${files.truncated ? '+' : ''}`}</summary>
    {status === 'loading' && <p>Loading changed files…</p>}
    {status === 'error' && <p>These Git revisions could not be loaded. Reopen this section to retry.</p>}
    {files && (files.paths.length ? <ul>{files.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul> : <p>No file changes in this result.</p>)}
    {files?.truncated && <p>Showing the first 200 changed files.</p>}
  </details>;
}

export function ResultPanel({ task, project, selected, onSelect, onPreview, onOpenTask, onOpenArtifact, onSaveArtifact }: Props) {
  const revisions = resultRevisions(task);
  if (!selected) return null;
  const current = selected.id === task.result?.id;
  const recordedPreview = !current && !selected.preview && !!project.recipe.preview && selected.sourceCommit !== selected.baseCommit;
  const accepted = task.acceptanceHistory?.some(acceptance => acceptance.resultId === selected.id) || task.acceptedResultId === selected.id;
  const renewedDecision = !task.parentTaskId && current && !accepted && revisions.some(revision => revision.id !== selected.id);
  return <section className="detail-section result-panel"><div className="section-heading"><h2>{selected.kind === 'combined' ? 'Combined result' : 'Your result'}</h2><span className={`result-state ${current && task.evidence === 'ready' ? 'green' : 'amber'}`}>{current ? task.evidence === 'ready' ? 'Ready' : task.evidence : 'Earlier revision'}</span></div>
    {revisions.length > 1 && <label className="revision-picker">Result revision<select aria-label="Result revision" value={selected.id} onChange={event => onSelect(event.target.value)}>{revisions.map((result, index) => <option key={result.id} value={result.id}>{result.id === task.result?.id ? 'Current' : `Revision ${index + 1}`} · {date(result.createdAt)}</option>)}</select></label>}
    {!current && <div className="revision-notice">You’re viewing retained evidence from an earlier result. {task.parentTaskId ? 'Ticket results are reviewed with the full task.' : 'Acceptance actions apply only to the current result.'}</div>}
    {current && task.parentTaskId && task.stage !== 'complete' && <p className="field-note">Boss uses verified ticket results automatically. Review and approve the combined result on the parent task.</p>}
    {!!renewedDecision && <div className="revision-notice">This result changed. {task.acceptanceHistory?.some(decision => decision.resultId !== selected.id) ? 'Your earlier decision is retained in history; the current result needs a new decision.' : 'The current revision needs a new decision.'}</div>}
    <div className="result-summary"><p>{selected.summary}</p><div className="written-result">{selected.writtenResult}</div></div>
    <ChangedFiles key={selected.id} projectId={project.id} taskId={task.id} resultId={selected.id}/>
    {!!selected.includedResults?.length && <div className="included-results"><h3>Included ticket revisions</h3>{selected.includedResults.map(included => { const ticket = project.tasks.find(candidate => candidate.id === included.taskId); return <button key={included.taskId} onClick={() => onOpenTask(included.taskId, included.resultId)}><Icon name="check" size={14}/><span>{ticket?.title || 'Retained ticket'}<small>{ticket?.result?.id === included.resultId ? 'Current ticket result' : 'Recorded ticket revision'}</small></span><Icon name="chevron" size={13}/></button>; })}<p className="field-note">{task.parentTaskId ? 'These ticket revisions were used to prepare this result.' : 'Completing this result accepts exactly these included ticket revisions.'}</p></div>}
    {(selected.preview || recordedPreview) && <div className="preview-row"><div><Icon name="external" size={17}/><span>Web preview<small>{recordedPreview ? 'Starts from this recorded revision' : selected.preview!.status === 'ready' ? 'Ready to open' : selected.preview!.message || selected.preview!.status}</small></span></div><button className="secondary-button small" disabled={selected.preview?.status === 'starting'} onClick={() => onPreview(selected.id)}>{recordedPreview ? 'Open recorded preview' : selected.preview!.status === 'stopped' ? 'Restart preview' : selected.preview!.status === 'failed' ? 'Retry preview' : 'Open preview'} <Icon name="external" size={13}/></button></div>}
    {!!selected.artifacts.length && <div className="artifact-list"><h3>Retained results</h3>{selected.artifacts.map(artifact => <div key={artifact.path}><Icon name="folder" size={17}/><span><strong>{artifact.path.split('/').at(-1)?.replace(new RegExp(`^${artifact.sha256}-`), '')}</strong><small>{artifact.mediaType} · {bytes(artifact.size)}</small></span><button className="text-button" onClick={() => onOpenArtifact(selected.id, artifact.path)}>Open</button><button className="text-button" onClick={() => onSaveArtifact(selected.id, artifact.path)}>Save a copy</button></div>)}</div>}
    {!!selected.checks.length && <div className="checks-list">{selected.checks.map((check, index) => <div key={index}><Icon name={check.status === 'passed' ? 'check' : check.status === 'failed' ? 'alert' : 'clock'} size={15}/><span>{check.command}</span><b className={check.status}>{check.status.replace('-', ' ')}</b></div>)}</div>}
    {accepted && <p className="approved-note"><Icon name="check" size={14}/>{current && task.stage === 'complete' ? 'Accepted and applied.' : current && task.decision === 'approved' ? task.parentTaskId ? 'Acceptance recorded. This ticket will be applied with the parent task.' : 'Accepted. Complete when you’re ready to apply it.' : 'Acceptance recorded for this revision.'}</p>}
    {project.recipe.inspection && <div className="inspection-guidance"><h3>Things to try</h3><p>{project.recipe.inspection}</p><small>Inspection is optional.</small></div>}
  </section>;
}
