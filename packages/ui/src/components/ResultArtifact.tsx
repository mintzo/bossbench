import React, { useEffect, useRef, useState } from 'react';
import type { Artifact } from '../../../contracts/src/index';
import { Icon } from './primitives';

const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];
export const inlineArtifact = (type: string) => imageTypes.includes(type) || ['video/mp4', 'video/webm'].includes(type);
export const artifactName = (artifact: Artifact) => artifact.path.split('/').at(-1)?.replace(`${artifact.sha256}-`, '') || 'Result file';

export interface ReviewMedia {
  artifact: Artifact;
  label: string;
  caption?: string;
}

interface ArtifactScope { projectId: string; taskId: string; resultId: string }

interface ArtifactActions {
  onOpen: (path: string) => void;
  onSave: (path: string) => void;
  onReference?: (reference: string) => void;
}

function mediaProvenance({ artifact, label, caption }: ReviewMedia) {
  const description = `${label} ${caption ?? ''}`;
  if (/\bsynthetic\b/i.test(description)) return { label: 'Synthetic preview', tone: 'fixture' };
  if (/\b(?:fixture|sample|demo|mock|test) (?:data|account|presentation)\b/i.test(description)) return { label: 'Fixture data', tone: 'fixture' };
  if (/\b(?:captured from|screen ?capture|screenshot|screen recording)\b/i.test(description)) return { label: 'Captured', tone: 'retained' };
  return { label: artifact.mediaType.startsWith('video/') ? 'Retained video' : 'Retained image', tone: 'retained' };
}

function loadMedia({ projectId, taskId, resultId }: ArtifactScope, artifact: Artifact) {
  const read = window.bossbench?.readArtifact;
  if (!read) return Promise.resolve(undefined);
  return read(projectId, taskId, resultId, artifact.path).then(content => {
    if (content.mediaType !== artifact.mediaType || !inlineArtifact(content.mediaType)) return undefined;
    return `data:${content.mediaType};base64,${content.base64}`;
  }).catch(() => undefined);
}

export function ResultArtifact({ media, source, actions }: {
  media: ReviewMedia;
  source?: string | null;
  actions: ArtifactActions;
}) {
  const { artifact, label, caption } = media;
  const [failedDecode, setFailedDecode] = useState(false);
  const video = artifact.mediaType.startsWith('video/');
  const provenance = mediaProvenance(media);
  return <figure className="result-visual">
    <div className="result-visual-media">
      {source === null || failedDecode
        ? <p role="status">Inline preview unavailable. Open the retained file or save a copy to inspect it.</p>
        : !source
          ? <p role="status">Loading {label}…</p>
          : video
            ? <video controls preload="metadata" src={source} aria-label={label} onError={() => setFailedDecode(true)}/>
            : <button className="result-image-button" onClick={() => actions.onOpen(artifact.path)} aria-label={`Enlarge ${label}`}>
              <img src={source} alt={label} decoding="async" onError={() => setFailedDecode(true)}/>
            </button>}
    </div>
    <figcaption>
      <div>
        <strong>{label}</strong> <span className={`review-provenance ${provenance.tone}`}>{provenance.label}</span>
        {caption && <p>{caption}</p>}
      </div>
      <div className="result-file-actions">
        <button className="text-button" onClick={() => actions.onOpen(artifact.path)}>Open</button>
        <button className="text-button" onClick={() => actions.onSave(artifact.path)}>Save a copy</button>
        {actions.onReference && <button className="text-button" onClick={() => actions.onReference?.(`Evidence: ${label} (${artifactName(artifact)})`)}>Reference in feedback</button>}
      </div>
    </figcaption>
  </figure>;
}

export function EvidenceGallery({ scope, media, selectedPath, onSelect, actions, active = true }: {
  scope: ArtifactScope;
  media: ReviewMedia[];
  selectedPath?: string;
  onSelect?: (path: string) => void;
  actions: ArtifactActions;
  active?: boolean;
}) {
  const [sources, setSources] = useState<Record<string, string | null>>({});
  const reads = useRef(new Map<string, Promise<string | undefined>>());
  const selected = media.find(item => item.artifact.path === selectedPath) ?? media[0];
  const activePath = selected?.artifact.path;
  const { projectId, taskId, resultId } = scope;
  useEffect(() => {
    if (!active) return;
    let subscribed = true;
    for (const item of media) {
      // Videos load on selection. Image data is shared by the viewer and its thumbnails.
      if (item.artifact.mediaType.startsWith('video/') && item.artifact.path !== activePath) continue;
      const path = item.artifact.path;
      let request = reads.current.get(path);
      if (!request) {
        request = loadMedia({ projectId, taskId, resultId }, item.artifact);
        reads.current.set(path, request);
      }
      void request.then(source => {
        const value = source ?? null;
        if (subscribed) setSources(previous => previous[path] === value ? previous : { ...previous, [path]: value });
      });
    }
    return () => { subscribed = false; };
  }, [projectId, taskId, resultId, media, activePath, active]);
  if (!selected) return null;
  return <div className="review-evidence-gallery">
    <ResultArtifact key={activePath} media={selected} source={sources[selected.artifact.path]} actions={actions}/>
    {media.length > 1 && <div className="review-thumbnails" aria-label="Choose visual evidence" role="group">
      {media.map(item => {
        const path = item.artifact.path;
        const video = item.artifact.mediaType.startsWith('video/');
        return <button key={path} type="button" aria-pressed={path === activePath} title={item.label} onClick={() => onSelect?.(path)}>
          <span className="review-thumbnail">
            {!video && sources[path] ? <img src={sources[path]} alt="" loading="lazy" decoding="async"/> : <Icon name={video ? 'play' : 'folder'} size={18}/>}
          </span>
          <span>{item.label}</span>
        </button>;
      })}
    </div>}
  </div>;
}
