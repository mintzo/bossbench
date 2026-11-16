import React, { useEffect, useState } from 'react';
import type { Artifact } from '../../../contracts/src/index';

export const inlineArtifact = (type: string) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm'].includes(type);
export const artifactName = (artifact: Artifact) => artifact.path.split('/').at(-1)?.replace(`${artifact.sha256}-`, '') || 'Result file';

export function ResultArtifact({ projectId, taskId, resultId, artifact, label, caption, onOpen, onSave }: {
  projectId: string; taskId: string; resultId: string; artifact: Artifact; label: string; caption?: string;
  onOpen: () => void; onSave: () => void;
}) {
  const [source, setSource] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setSource(undefined); setError(false);
    const read = window.bossbench?.readArtifact;
    if (!read) { setError(true); return; }
    void read(projectId, taskId, resultId, artifact.path).then(content => {
      if (cancelled) return;
      if (content.mediaType !== artifact.mediaType || !inlineArtifact(content.mediaType)) { setError(true); return; }
      setSource(`data:${content.mediaType};base64,${content.base64}`);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [projectId, taskId, resultId, artifact.path, artifact.mediaType]);
  return <figure className="result-visual">
    <div className="result-visual-media">
      {error ? <p role="status">Inline preview unavailable. Open the retained file or save a copy to inspect it.</p> : source ? artifact.mediaType.startsWith('video/')
        ? <video controls preload="metadata" src={source} aria-label={label} onError={() => setError(true)}/>
        : <button className="result-image-button" onClick={onOpen} aria-label={`Enlarge ${label}`}><img src={source} alt={label} onError={() => setError(true)}/></button>
        : <p role="status">Loading {label}…</p>}
    </div>
    <figcaption><div><strong>{label}</strong>{caption && <p>{caption}</p>}<small>Captured for this revision</small></div><div className="result-file-actions"><button className="text-button" onClick={onOpen}>Open</button><button className="text-button" onClick={onSave}>Save a copy</button></div></figcaption>
  </figure>;
}
