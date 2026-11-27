import React, { useMemo, useRef, useState } from 'react';
import type { CheckResult, ProjectView, ResultManifest, Task } from '../../../contracts/src/index';
import { Icon } from './primitives';
import { EvidenceGallery, artifactName, inlineArtifact, type ReviewMedia } from './ResultArtifact';
import './review-workspace.css';

export function resultRevisions(task: Task): ResultManifest[] {
  return [...new Map([...(task.resultHistory || []), ...(task.result ? [task.result] : [])].map(result => [result.id, result])).values()]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

const date = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const bytes = (size: number) => size < 1024 ? `${size} bytes` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
const revisionLabel = (revisions: ResultManifest[], id: string) => {
  const index = revisions.findIndex(revision => revision.id === id);
  return index === -1 ? 'Retained revision' : `Revision ${index + 1}`;
};

interface Props {
  task: Task; project: ProjectView; selected?: ResultManifest; onSelect: (id: string) => void;
  onPreview: (resultId: string) => void; onOpenTask: (id: string, resultId?: string) => void;
  onOpenArtifact: (resultId: string, path: string) => void; onSaveArtifact: (resultId: string, path: string) => void;
  onReference?: (reference: string) => void; onPrepareReview?: () => void; busy?: boolean; active?: boolean;
}

function resultMedia(revision: ResultManifest) {
  return revision.artifacts.map(artifact => {
    const description = revision.presentation?.artifacts.find(entry => entry.path === artifact.path);
    return { artifact, label: description?.label || artifactName(artifact), caption: description?.caption };
  });
}

function ChangedFiles({ projectId, taskId, resultId, onReference }: { projectId: string; taskId: string; resultId: string; onReference?: Props['onReference'] }) {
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
    {files && (files.paths.length ? <ul>{files.paths.map(path => <li key={path}><code>{path}</code>{onReference &&
      <button className="text-button" aria-label={`Reference ${path} in feedback`} onClick={() => onReference(`Changed file: ${path}`)}>Reference</button>}</li>)}</ul> : <p>No file changes in this result.</p>)}
    {files?.truncated && <p>Showing the first 200 changed files.</p>}
  </details>;
}

function FeedbackHistory({ task, revisions }: { task: Task; revisions: ResultManifest[] }) {
  if (!task.feedbackHistory?.length && !task.acceptanceHistory?.length) return null;
  const entries = [
    ...(task.feedbackHistory ?? []).map(entry => ({ ...entry, decision: 'Requested changes' })),
    ...(task.acceptanceHistory ?? []).map(entry => ({ ...entry, text: undefined, decision: entry.action === 'complete' ? 'Approved for application' : 'Approved result' })),
  ].sort((left, right) => right.at.localeCompare(left.at));
  return <details className="review-history">
    <summary>Feedback and decisions <span>{entries.length}</span></summary>
    <ul>
      {entries.map(({ resultId, at, decision, text }, index) => {
        const label = <><strong>{decision}</strong><small>You · {revisionLabel(revisions, resultId)} · <time dateTime={at}>{date(at)}</time></small></>;
        return <li key={`${resultId}/${at}/${index}`}>
          {text ? <details><summary>{label}<span className="review-feedback-excerpt">{text}</span></summary><p>{text}</p></details> : <div>{label}</div>}
        </li>;
      })}
    </ul>
  </details>;
}

function RevisionComparison({ prior, selected, revisions, projectId, taskId, onSelect, onOpenArtifact, onSaveArtifact, active }: {
  prior: ResultManifest; selected: ResultManifest; revisions: ResultManifest[]; projectId: string; taskId: string; active: boolean;
} & Pick<Props, 'onSelect' | 'onOpenArtifact' | 'onSaveArtifact'>) {
  const [open, setOpen] = useState(false);
  const previousLabel = revisionLabel(revisions, prior.id);
  const priorFiles = useMemo(() => resultMedia(prior), [prior]);
  const currentFiles = useMemo(() => resultMedia(selected), [selected]);
  const priorMedia = useMemo(() => priorFiles.filter(({ artifact }) => inlineArtifact(artifact.mediaType)), [priorFiles]);
  const currentMedia = useMemo(() => currentFiles.filter(({ artifact }) => inlineArtifact(artifact.mediaType)), [currentFiles]);
  const firstMatch = currentMedia.find(item => priorMedia.some(previous => previous.label === item.label));
  const [selectedPath, setSelectedPath] = useState(firstMatch?.artifact.path);
  const selectedMedia = currentMedia.find(item => item.artifact.path === selectedPath) ?? currentMedia[0];
  const previous = selectedMedia && priorMedia.find(item => item.label === selectedMedia.label || artifactName(item.artifact) === artifactName(selectedMedia.artifact));
  const earlierMedia = useMemo(() => previous ? [previous] : priorMedia.slice(0, 1), [previous, priorMedia]);
  const artifactSignature = (files: ReviewMedia[]) => files.map(item =>
    JSON.stringify([artifactName(item.artifact), item.artifact.sha256, item.label, item.caption])).sort().join('\n');
  const evidenceChanged = artifactSignature(priorFiles) !== artifactSignature(currentFiles);
  const changes = [
    prior.sourceCommit !== selected.sourceCommit ? 'Application revision changed' : '',
    evidenceChanged ? 'Evidence changed' : '',
  ].filter(Boolean).join(' · ');

  return <details className="review-comparison" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Compare with {previousLabel.toLowerCase()} <span>{changes || 'Outcome and evidence'}</span></summary>
    {open && <div className="review-comparison-grid">
      {[prior, selected].map(revision => {
        const isEarlier = revision.id === prior.id;
        const media = isEarlier ? earlierMedia : currentMedia;
        return <article key={revision.id}>
          <h3>{revisionLabel(revisions, revision.id)}</h3>
          <time dateTime={revision.createdAt}>{date(revision.createdAt)}</time>
          <p>{revision.summary}</p>
          <p className="review-comparison-stat">{revision.artifacts.length} {revision.artifacts.length === 1 ? 'evidence file' : 'evidence files'} · {revision.checks.filter(check => check.status === 'passed').length}/{revision.checks.length} checks passed</p>
          {isEarlier && selectedMedia && !previous && <p className="review-comparison-stat">No matching evidence for {selectedMedia.label}.</p>}
          {media.length > 0 && <EvidenceGallery scope={{ projectId, taskId, resultId: revision.id }} media={media} selectedPath={isEarlier ? undefined : selectedPath} active={active}
            onSelect={isEarlier ? undefined : setSelectedPath} actions={{ onOpen: path => onOpenArtifact(revision.id, path), onSave: path => onSaveArtifact(revision.id, path) }}/>}
          {isEarlier && <button className="text-button" onClick={() => onSelect(revision.id)}>View {previousLabel.toLowerCase()}</button>}
        </article>;
      })}
    </div>}
  </details>;
}

function Verification({ checks, manualPending }: { checks: CheckResult[]; manualPending: boolean }) {
  const passed = checks.filter(check => check.status === 'passed').length;
  return <section className="review-verification" aria-label="Verification">
    <h3>Verification</h3>
    {checks.length > 0
      ? <p className={`review-check-count ${passed === checks.length ? 'passed' : ''}`}><Icon name={passed === checks.length ? 'check' : 'alert'} size={17}/><strong>{passed}/{checks.length}</strong> automated checks passed</p>
      : <p className="review-check-count">No automated checks recorded</p>}
    {manualPending && <p className="review-manual"><Icon name="clock" size={15}/> Manual verification pending</p>}
    {checks.length > 0 && <div className="review-checks">
      {checks.map((check, index) => <details key={index}>
        <summary><Icon name={check.status === 'passed' ? 'check' : check.status === 'failed' ? 'alert' : 'clock'} size={15}/>
          <code>{check.command}</code><span className={check.status}>{check.status.replace('-', ' ')}</span>
          <Icon name="chevron" size={12}/>
        </summary>
        {check.output ? <pre>{check.output}</pre> : <p>No output recorded.</p>}
      </details>)}
    </div>}
  </section>;
}

function ReviewWorkspace({ scope, revision, instructions, manualPending, actions, active }: {
  scope: { projectId: string; taskId: string; resultId: string };
  revision: ResultManifest; instructions: string[]; manualPending: boolean; active: boolean;
  actions: { onOpen: (path: string) => void; onSave: (path: string) => void; onReference?: Props['onReference'] };
}) {
  const [selectedPath, setSelectedPath] = useState<string>();
  const gallery = useRef<HTMLElement>(null);
  const visual = useMemo(() => resultMedia(revision).filter(({ artifact }) => inlineArtifact(artifact.mediaType)), [revision]);
  const { onReference } = actions;
  return <div className={`review-workspace${visual.length ? ' with-evidence' : ''}`}>
    {visual.length > 0 && <section ref={gallery} tabIndex={-1} className="review-gallery" aria-label="Visual evidence">
      <h3>Visual evidence <span>{visual.length}</span></h3>
      <EvidenceGallery scope={scope} media={visual} selectedPath={selectedPath} onSelect={setSelectedPath} actions={actions} active={active}/>
    </section>}
    <div className="review-sidebar">
      {instructions.length > 0 && <section className="inspection-guidance">
        <h3>What to review</h3>
        <ol>{instructions.map((instruction, index) => {
          const referenced = visual.filter(item => [item.label, artifactName(item.artifact)].some(label =>
            label.length > 3 && instruction.toLowerCase().includes(label.toLowerCase())));
          return <li key={index}>
            <span>{instruction}</span>
            {(referenced.length > 0 || onReference) && <div className="review-instruction-actions">
              {referenced.map(item => <button className="text-button" key={item.artifact.path} onClick={() => {
                setSelectedPath(item.artifact.path);
                gallery.current?.focus();
              }}>View {item.label}</button>)}
              {onReference && <button className="text-button" aria-label={`Reference review item ${index + 1} in feedback`} onClick={() => onReference(`Review item ${index + 1}: ${instruction}`)}>Reference</button>}
            </div>}
          </li>;
        })}</ol>
      </section>}
      <Verification checks={revision.checks} manualPending={manualPending}/>
    </div>
  </div>;
}

export function ResultPanel({ task, project, selected, onSelect, onPreview, onOpenTask, onOpenArtifact, onSaveArtifact, onReference, onPrepareReview, busy, active = true }: Props) {
  const revisions = resultRevisions(task);
  if (!selected) return <FeedbackHistory task={task} revisions={revisions}/>;
  const current = selected.id === task.result?.id;
  const presentation = selected.presentation;
  const availablePreview = !!selected.preview || !!presentation?.preview || (!!project.recipe.preview && selected.sourceCommit !== selected.baseCommit);
  const recordedPreview = !current && !selected.preview && availablePreview;
  const media = resultMedia(selected);
  const files = media.filter(({ artifact }) => !inlineArtifact(artifact.mediaType));
  const written = presentation?.kind === 'written' || (!presentation && selected.sourceCommit === selected.baseCommit);
  const instructions = presentation?.instructions.length ? presentation.instructions : project.recipe.inspection ? [project.recipe.inspection] : [];
  const missingVisual = presentation?.kind === 'visual' && !selected.artifacts.some(artifact => inlineArtifact(artifact.mediaType) || artifact.mediaType === 'application/pdf') && !availablePreview;
  const manualPending = missingVisual || (presentation?.kind === 'visual' && !!presentation.unavailableReason) ||
    [presentation?.unavailableReason, ...instructions, selected.writtenResult, ...media.map(item => item.caption)].some(text =>
      text?.split('\n').some(line => /\bmanual (?:visual |browser )?(?:review|verification|testing|check)\b.{0,32}\b(?:pending|still required|still needed|not performed|not run)\b/i.test(line) ||
        /\b(?:pending|requires?|needs?)\b.{0,24}\bmanual (?:visual |browser )?(?:review|verification|testing|check)\b/i.test(line)));
  const accepted = task.acceptanceHistory?.some(acceptance => acceptance.resultId === selected.id) || task.acceptedResultId === selected.id;
  const priorRevisions = revisions.slice(0, revisions.findIndex(revision => revision.id === selected.id));
  const prior = priorRevisions.findLast(revision => task.acceptanceHistory?.some(decision => decision.resultId === revision.id) ||
    task.feedbackHistory?.some(feedback => feedback.resultId === revision.id))
    ?? revisions.find(revision => revision.id === selected.supersedesResultId) ?? priorRevisions.at(-1);
  const resultStatus = current ? { pending: 'Pending', preparing: 'Preparing', ready: 'Ready', failed: 'Verification failed', superseded: 'Superseded' }[task.evidence] : 'Earlier revision';
  const reference = current ? onReference : undefined;

  return <section className="detail-section result-panel">
    <div className="review-revision">
      <div>
        <h2>{current ? 'Current revision' : revisionLabel(revisions, selected.id)}</h2>
        <p><time dateTime={selected.createdAt}>{date(selected.createdAt)}</time><span className={`result-state ${current && task.evidence === 'ready' ? 'green' : 'amber'}`}>{resultStatus}</span></p>
      </div>
      {revisions.length > 1 && <div className="revision-picker">
        <select aria-label="Result revision" value={selected.id} onChange={event => onSelect(event.target.value)}>
          {revisions.map(result => <option key={result.id} value={result.id}>{revisionLabel(revisions, result.id)}{result.id === task.result?.id ? ' · Current' : ''} · {date(result.createdAt)}</option>)}
        </select>
      </div>}
    </div>
    {!current && <div className="revision-notice">You’re viewing retained evidence from an earlier result. {task.parentTaskId ? 'Ticket results are reviewed with the full task.' : 'Acceptance actions apply only to the current result.'}</div>}
    {current && task.parentTaskId && task.stage !== 'complete' && <p className="field-note">Boss uses verified ticket results automatically. Review and approve the combined result on the parent task.</p>}

    <div className="result-summary">
      <h3>Outcome</h3>
      <p>{selected.summary}</p>
      {written && <div className="written-result">{selected.writtenResult}</div>}
    </div>
    {availablePreview && <div className="preview-row result-preview">
      <div><Icon name="external" size={19}/><span>Explore the result<small>{recordedPreview ? 'Starts from this recorded revision' : selected.preview?.status === 'ready' ? 'Ready to open' : selected.preview?.message || 'Opens this exact result revision'}</small></span></div>
      <button className="primary-button small" disabled={busy || selected.preview?.status === 'starting'} onClick={() => onPreview(selected.id)}>
        {recordedPreview ? 'Open recorded preview' : selected.preview?.status === 'stopped' ? 'Restart preview' : selected.preview?.status === 'failed' ? 'Retry preview' : selected.preview?.status === 'starting' ? 'Starting preview…' : 'Open preview'} <Icon name="external" size={13}/>
      </button>
    </div>}
    {(presentation?.unavailableReason || missingVisual || (!presentation && !written && !selected.artifacts.length && !availablePreview)) && <div className="result-review-gap">
      <strong>{presentation?.kind === 'visual' ? 'Visual review is still needed' : 'No review preview was saved'}</strong>
      <p>{presentation?.unavailableReason || (presentation ? 'This revision has no screenshot, recording, or runnable preview. Its appearance needs a manual review.' : 'This result contains a work report, but no screenshot, recording, or runnable preview.')}</p>
      {current && onPrepareReview && <><button className="secondary-button small" disabled={busy} onClick={onPrepareReview}>Prepare review</button><p>Creates a new revision with review evidence. The current result stays in history.</p></>}
    </div>}

    {prior && <RevisionComparison key={`${prior.id}/${selected.id}`} prior={prior} selected={selected} revisions={revisions} projectId={project.id} taskId={task.id} onSelect={onSelect} onOpenArtifact={onOpenArtifact} onSaveArtifact={onSaveArtifact} active={active}/>}
    <ReviewWorkspace key={selected.id} scope={{ projectId: project.id, taskId: task.id, resultId: selected.id }} revision={selected}
      instructions={instructions} manualPending={manualPending} active={active}
      actions={{ onOpen: path => onOpenArtifact(selected.id, path), onSave: path => onSaveArtifact(selected.id, path), onReference: reference }}/>

    {files.length > 0 && <div className="artifact-list"><h3>Result files</h3>{files.map(({ artifact, label, caption }) => <div key={artifact.path}>
      <Icon name="folder" size={17}/><span><strong>{label}</strong>{caption && <small>{caption}</small>}<small>{artifact.mediaType} · {bytes(artifact.size)}</small></span>
      <div className="result-file-actions">
        <button className="text-button" onClick={() => onOpenArtifact(selected.id, artifact.path)}>Open</button>
        <button className="text-button" onClick={() => onSaveArtifact(selected.id, artifact.path)}>Save a copy</button>
        {reference && <button className="text-button" onClick={() => reference(`File: ${label} (${artifactName(artifact)})`)}>Reference in feedback</button>}
      </div>
    </div>)}</div>}

    <details className="result-technical">
      <summary>Implementation and verification</summary>
      {!written && <div className="written-result">{selected.writtenResult}</div>}
      <ChangedFiles key={selected.id} projectId={project.id} taskId={task.id} resultId={selected.id} onReference={reference}/>
      {!!selected.includedResults?.length && <div className="included-results"><h3>Included ticket revisions</h3>
        {selected.includedResults.map(included => {
          const ticket = project.tasks.find(candidate => candidate.id === included.taskId);
          return <button key={included.taskId} onClick={() => onOpenTask(included.taskId, included.resultId)}>
            <Icon name="check" size={14}/><span>{ticket?.title || 'Retained ticket'}<small>{ticket?.result?.id === included.resultId ? 'Current ticket result' : 'Recorded ticket revision'}</small></span><Icon name="chevron" size={13}/>
          </button>;
        })}
        <p className="field-note">{task.parentTaskId ? 'These ticket revisions were used to prepare this result.' : 'Approving and applying this result accepts these exact ticket revisions.'}</p>
      </div>}
    </details>
    {accepted && <p className="approved-note"><Icon name="check" size={14}/>{current && task.stage === 'complete' && task.integration === 'applied' ? 'Accepted and applied.' : current && task.decision === 'approved' ? task.parentTaskId ? 'Acceptance recorded. This ticket will be applied with the parent task.' : 'Result approved. Apply it when you’re ready.' : 'Acceptance recorded for this revision.'}</p>}
    <FeedbackHistory task={task} revisions={revisions}/>
  </section>;
}
