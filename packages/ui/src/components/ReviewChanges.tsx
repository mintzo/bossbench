import React, { lazy, Suspense, useEffect, useState } from 'react';
import type { RevisionFiles } from '../../../contracts/src/index';
import type { ArtifactScope } from './ResultArtifact';

const ReviewDiff = lazy(() => import('./ReviewDiff'));

function FilePatch({ scope, path }: { scope: ArtifactScope; path: string }) {
  const [result, setResult] = useState<{ patch: string; truncated: boolean }>();
  const [failed, setFailed] = useState(false);
  const { projectId, taskId, resultId } = scope;
  useEffect(() => {
    let live = true;
    window.bossbench?.resultDiff?.(projectId, taskId, resultId, path)
      .then(value => { if (live) setResult(value); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [projectId, taskId, resultId, path]);
  if (!result) return <p role="status">{failed ? 'This patch could not be displayed. Reopen the diff to retry.' : 'Loading diff…'}</p>;
  return <><Suspense fallback={<p role="status">Loading diff…</p>}><ReviewDiff path={path} patch={result.patch}/></Suspense>
    {result.truncated && <p>Showing the first 64,000 characters.</p>}</>;
}

export function ReviewChanges({ scope, active, onDiscuss, onReference, onFileCount }: {
  scope: ArtifactScope; active: boolean; onFileCount?: (count: {resultId:string; count:number; truncated:boolean}) => void; onDiscuss?: (path: string) => void; onReference?: (text: string) => void;
}) {
  const [files, setFiles] = useState<RevisionFiles>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string>();
  const { projectId, taskId, resultId } = scope;
  const api = typeof window === 'undefined' ? undefined : window.bossbench;
  useEffect(() => {
    if (!active || !api?.resultFiles) return;
    let live = true;
    setFailed(false);
    api.resultFiles(projectId, taskId, resultId).then(value => {
      if (live) { setFiles(value); onFileCount?.({resultId, count:value.paths.length, truncated:value.truncated}); }
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [active, api, projectId, taskId, resultId, retry, onFileCount]);
  if (!api?.resultFiles) return null;
  return <details className="studio-disclosure changed-files">
    <summary>Changes delivered <span>{files ? `${files.paths.length}${files.truncated ? '+' : ''} ${files.paths.length === 1 ? 'file' : 'files'}` : ''}</span></summary>
    {failed ? <p>Changed files unavailable. <button className="text-button" onClick={() => setRetry(retry + 1)}>Retry</button></p> : !files ? <p>Loading changed files…</p> :
      <ul>{files.paths.map(path => <li key={path}><code>{path}</code><div className="inspection-tools">
        {api.resultDiff && <button className="text-button" aria-expanded={selected === path} onClick={() => setSelected(selected === path ? undefined : path)}>{selected === path ? 'Hide diff' : 'View diff'}</button>}
        {onDiscuss && <button className="text-button" onClick={() => onDiscuss(path)}>Discuss with Boss</button>}
        {onReference && <button className="text-button" onClick={() => onReference('Changed file: ' + path)}>Reference in feedback</button>}
      </div>{selected === path && <FilePatch key={path} scope={scope} path={path}/>}</li>)}</ul>}
    {files && !files.paths.length && <p>No application file changes.</p>}
    {files?.commit && <details className="commit-preview"><summary>View commit <code>{files.commit.id.slice(0, 8)}</code></summary>
      <strong>{files.commit.subject}</strong><p>{files.commit.author} · {new Date(files.commit.date).toLocaleString()}</p><code>{files.commit.id}</code>
    </details>}
    {files?.truncated && <p>Showing the first 200 changed files.</p>}
  </details>;
}
