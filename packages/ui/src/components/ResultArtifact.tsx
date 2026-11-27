import React, { useEffect, useRef, useState } from 'react';
import type { Artifact } from '../../../contracts/src/index';
import type { CaptureDetails } from '../../../contracts/src/presentation';
import { Icon } from './primitives';

const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];
export const inlineArtifact = (type: string) => imageTypes.includes(type) || ['video/mp4', 'video/webm'].includes(type);
export const artifactName = (artifact: Artifact) => artifact.path.split('/').at(-1)?.replace(`${artifact.sha256}-`, '') || 'Result file';

export interface ReviewMedia {
  artifact: Artifact;
  label: string;
  caption?: string;
  capture?: CaptureDetails | null;
}
export interface ArtifactScope { projectId: string; taskId: string; resultId: string }
export interface ArtifactActions {
  onOpen: (path: string) => void;
  onSave: (path: string) => void;
  onReference?: (reference: string) => void;
  onDiscuss?: (path: string) => void;
}
function device(item: ReviewMedia) {
  return item.capture?.device ?? item.label.toLowerCase().match(/\b(desktop|tablet|mobile)\b/)?.[1];
}

function mediaProvenance({ artifact, label, caption }: ReviewMedia) {
  const description = `${label} ${caption ?? ''}`;
  if (/\bsynthetic\b/i.test(description)) return 'Synthetic preview';
  if (/\b(?:fixture|sample|demo|mock|test) (?:data|account|presentation)\b/i.test(description)) return 'Fixture data';
  if (/\b(?:captured from|screen ?capture|screenshot|screen recording)\b/i.test(description)) return 'Captured';
  return artifact.mediaType.startsWith('video/') ? 'Retained video' : 'Retained image';
}

async function loadMedia({ projectId, taskId, resultId }: ArtifactScope, artifact: Artifact) {
  const read = window.bossbench?.readArtifact;
  if (!read) return null;
  try {
    const content = await read(projectId, taskId, resultId, artifact.path);
    return content.mediaType === artifact.mediaType && inlineArtifact(content.mediaType) ? `data:${content.mediaType};base64,${content.base64}` : null;
  } catch { return null; }
}

interface Baseline { media: ReviewMedia; resultId: string; label: string }
type GalleryMedia = ReviewMedia & { baseline?: Baseline };
interface PreviousEvidence { resultId: string; label: string; media: ReviewMedia[] }

// Older handoffs sometimes used explicit "before" / "after" filenames.
function labelledPair(item: ReviewMedia) {
  for (const text of [artifactName(item.artifact), item.label]) {
    const tokens = text.toLowerCase().replace(/\.[a-z0-9]+$/, '').split(/[^a-z0-9]+/).filter(Boolean);
    const versions = tokens.filter(token => token === 'before' || token === 'after');
    if (versions.length === 1 && tokens.length > 1) return {version:versions[0], view:tokens.filter(token => token !== versions[0]).join(' ')};
  }
}
function matchingView(a: ReviewMedia, b: ReviewMedia) {
  if (!a.artifact.mediaType.startsWith('image/') || !b.artifact.mediaType.startsWith('image/')) return false;
  if (a.capture && b.capture) return a.capture.view === b.capture.view && a.capture.width === b.capture.width && a.capture.device === b.capture.device;
  return a.label === b.label && artifactName(a.artifact) === artifactName(b.artifact);
}

function comparisonBaseline(selected: ReviewMedia, media: ReviewMedia[], resultId: string, previous?: PreviousEvidence): Baseline | undefined {
  if (!selected.artifact.mediaType.startsWith('image/')) return;
  const pair = selected.capture ?? labelledPair(selected);
  if (pair?.version === 'after') {
    const matches = media.filter(item => {
      if (!item.artifact.mediaType.startsWith('image/')) return false;
      if (selected.capture || item.capture) return item.capture?.version === 'before' && matchingView(item, selected);
      const earlier = labelledPair(item);
      return earlier?.version === 'before' && earlier.view === pair.view && device(item) === device(selected);
    });
    if (matches.length === 1) return { media: matches[0], resultId, label: 'Before changes' };
  }
  const prior = previous?.media.find(item => item.capture?.version !== 'before' && matchingView(item, selected));
  if (prior && previous) return { media: prior, resultId: previous.resultId, label: previous.label };
}

export function orderReviewMedia(media: ReviewMedia[], resultId: string, previous?: PreviousEvidence): GalleryMedia[] {
  return media.map(item => ({ ...item, baseline: comparisonBaseline(item, media, resultId, previous) }))
    .sort((a, b) => Number(!!b.baseline) - Number(!!a.baseline));
}

function Comparison({ baseline, scope, source, label, onError }: {
  baseline: Baseline; scope: ArtifactScope; source: string; label: string; onError: () => void;
}) {
  const [before, setBefore] = useState<string | null>();
  const [split, setSplit] = useState(50);
  const { projectId, taskId } = scope;
  const { media, resultId } = baseline;
  useEffect(() => {
    let live = true;
    void loadMedia({projectId, taskId, resultId}, media.artifact).then(value => { if (live) setBefore(value); });
    return () => { live = false; };
  }, [projectId, taskId, resultId, media.artifact]);
  if (!before) return <div className="image-compare">
    <img src={source} alt={label} onError={onError}/>
    <p role="status">{before === null ? 'Baseline image unavailable.' : 'Loading baseline…'}</p>
  </div>;
  return <div className="image-compare">
    <div className="compare-images" onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const rect = event.currentTarget.getBoundingClientRect();
      setSplit(Math.round(100 * (event.clientX - rect.left) / rect.width));
    }} onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const rect = event.currentTarget.getBoundingClientRect();
      setSplit(Math.max(0, Math.min(100, Math.round(100 * (event.clientX - rect.left) / rect.width))));
    }}>
      <img src={source} alt={label} draggable={false} onError={onError}/>
      <img src={before} draggable={false} alt={baseline.label} onError={() => setBefore(null)} style={{clipPath: `inset(0 ${100 - split}% 0 0)`}}/>
      <i style={{left: split + '%'}}/>
    </div>
    <label><span>{baseline.label}</span><input type="range" aria-label="Before and after comparison" min="0" max="100" value={split} onChange={event => setSplit(Number(event.target.value))}/><span>Selected capture</span></label>
  </div>;
}

function ResultArtifact({ media, source, actions, scope }: {
  media: GalleryMedia; source?: string | null; actions: ArtifactActions; scope: ArtifactScope;
}) {
  const { artifact, label, caption, capture, baseline } = media;
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<'view' | 'annotate' | 'compare'>(baseline ? 'compare' : 'view');
  const [pin, setPin] = useState<number>();
  const video = artifact.mediaType.startsWith('video/');
  const imageReady = !video && !!source && !failed;
  const ref = `Evidence: ${label} (${artifactName(artifact)})`;
  return <figure className="result-visual">
    <div className="result-visual-media">
      {source === null || failed ? <p role="status">Inline preview unavailable. Open the retained file or save a copy to inspect it.</p>
        : !source ? <p role="status">Loading {label}…</p>
        : video ? <video controls preload="metadata" src={source} aria-label={label} onError={() => setFailed(true)}/>
        : mode === 'compare' && baseline ? <Comparison key={`${baseline.resultId}/${baseline.media.artifact.path}`} baseline={baseline} source={source} scope={scope} label={label} onError={() => setFailed(true)}/>
        : <div className="capture-surface">
          <button className="result-image-button" data-annotating={mode === 'annotate'} aria-label={mode === 'annotate' ? 'Place feedback pin on ' + label : 'Enlarge ' + label}
            onClick={event => {
              if (mode !== 'annotate') { actions.onOpen(artifact.path); return; }
              const rect = event.currentTarget.getBoundingClientRect();
              const percent = (position: number, size: number) => Math.round(100 * Math.min(1, Math.max(0, position / size)));
              const x = event.detail ? percent(event.clientX - rect.left, rect.width) : 50;
              const y = event.detail ? percent(event.clientY - rect.top, rect.height) : 50;
              setMode('view');
              actions.onReference?.(`${ref} · pin at ${x}% from left, ${y}% from top`);
            }}>
            <img src={source} alt={label} decoding="async" onError={() => setFailed(true)}/>
          </button>
          {mode === 'view' && capture?.annotations.map((note, index) => <button key={index} type="button" className="annotation-pin" style={{left: note.x + '%', top: note.y + '%'}}
            title={note.note} aria-label={`Agent note ${index + 1}: ${note.note}`} aria-pressed={pin === index} onClick={() => setPin(pin === index ? undefined : index)}>{index + 1}</button>)}
        </div>}
    </div>
    <figcaption>
      {imageReady && (baseline || actions.onReference) && <div className="inspection-tools">
        {baseline && <button className="secondary-button small" aria-pressed={mode === 'compare'} onClick={() => setMode(mode === 'compare' ? 'view' : 'compare')}><Icon name="compare" size={14}/> Compare</button>}
        {actions.onReference && <button className="secondary-button small" aria-pressed={mode === 'annotate'} onClick={() => setMode(mode === 'annotate' ? 'view' : 'annotate')}><Icon name="pin" size={14}/> Pin feedback</button>}
      </div>}
      {mode === 'annotate' && imageReady && <p role="status">Select a point on the image, then describe the change.</p>}
      <div><strong>{label}</strong><span className="review-provenance">{mediaProvenance(media)}</span>
        {capture && <small>{capture.width}px · {capture.version === 'before' ? 'Before changes' : 'After changes'}</small>}
        {caption && <p>{caption}</p>}
        {pin !== undefined && mode === 'view' && <p className="agent-callout"><b>Agent note {pin + 1}</b> {capture?.annotations[pin]?.note}</p>}
      </div>
      <div className="inspection-tools">
        <button className="secondary-button small" onClick={() => actions.onOpen(artifact.path)}><Icon name="expand" size={14}/> Inspect</button>
        {actions.onDiscuss && <button className="text-button" onClick={() => actions.onDiscuss?.(artifact.path)}><Icon name="chat" size={14}/>Discuss with Boss</button>}
      </div>
      <details className="media-file-menu"><summary>File actions</summary><div className="result-file-actions">
        <button className="text-button" onClick={() => actions.onOpen(artifact.path)}>Open</button>
        <button className="text-button" onClick={() => actions.onSave(artifact.path)}>Save a copy</button>
        {actions.onReference && <button className="text-button" onClick={() => actions.onReference?.(ref)}>Reference in feedback</button>}
      </div></details>
    </figcaption>
  </figure>;
}

export function EvidenceGallery({ scope, media, selectedPath, onSelect, actions, active = true }: {
  scope: ArtifactScope; media: GalleryMedia[]; selectedPath?: string; onSelect?: (path: string) => void;
  actions: ArtifactActions; active?: boolean;
}) {
  const [sources, setSources] = useState<Record<string, string | null>>({});
  const reads = useRef(new Map<string, Promise<string | null>>());
  const [filter, setFilter] = useState('all');
  const selectedItem = media.find(item => item.artifact.path === selectedPath);
  const activeFilter = filter !== 'all' && selectedItem && device(selectedItem) !== filter ? 'all' : filter;
  const visible = activeFilter === 'all' ? media : media.filter(item => device(item) === activeFilter);
  const selected = visible.find(item => item.artifact.path === selectedPath) ?? visible[0];
  const activePath = selected?.artifact.path;
  const { projectId, taskId, resultId } = scope;
  useEffect(() => {
    if (!active) return;
    let subscribed = true;
    for (const item of media) {
      if (item.artifact.mediaType.startsWith('video/') && item.artifact.path !== activePath) continue;
      const path = item.artifact.path;
      let request = reads.current.get(path);
      if (!request) {
        request = loadMedia({ projectId, taskId, resultId }, item.artifact);
        reads.current.set(path, request);
      }
      void request.then(value => {
        if (subscribed) setSources(previous => previous[path] === value ? previous : { ...previous, [path]: value });
      });
    }
    return () => { subscribed = false; };
  }, [projectId, taskId, resultId, media, activePath, active]);
  if (!selected) return null;
  const index = visible.indexOf(selected);
  const step = (delta: number) => onSelect?.(visible[(index + delta + visible.length) % visible.length].artifact.path);
  return <div className="review-evidence-gallery" tabIndex={0} aria-label="Evidence inspector" onKeyDown={event => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || !onSelect || visible.length < 2) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); step(event.key === 'ArrowLeft' ? -1 : 1); }
  }}>
    <div className="gallery-toolbar">
      <strong><Icon name="grid" size={15}/> Visual evidence</strong>
      <div>
        {onSelect && media.some(item => device(item)) && <select aria-label="Filter captures by device" value={activeFilter} onChange={event => {
          const next = event.target.value;
          setFilter(next);
          const first = media.find(item => next === 'all' || device(item) === next);
          if (first && next !== 'all') onSelect(first.artifact.path);
        }}><option value="all">All devices</option>{['desktop','tablet','mobile'].filter(type => media.some(item => device(item) === type)).map(type => <option key={type} value={type}>{type[0].toUpperCase() + type.slice(1)}</option>)}</select>}
        {visible.length > 1 && <button className="icon-button previous-capture" aria-label="Previous capture" onClick={() => step(-1)}><Icon name="chevron" size={13}/></button>}
        <span>{index + 1} / {visible.length}</span>
        {visible.length > 1 && <button className="icon-button" aria-label="Next capture" onClick={() => step(1)}><Icon name="chevron" size={13}/></button>}
      </div>
    </div>
    <ResultArtifact key={activePath} media={selected} source={sources[selected.artifact.path]} actions={actions} scope={scope}/>
    {visible.length > 1 && <div className="review-thumbnails" aria-label="Choose visual evidence" role="group">
      {visible.map(item => <button key={item.artifact.path} type="button" aria-pressed={item === selected} onClick={() => onSelect?.(item.artifact.path)}>
        <span className="review-thumbnail">{sources[item.artifact.path] && item.artifact.mediaType.startsWith('image/') ? <img src={sources[item.artifact.path]!} alt="" loading="lazy"/> : <Icon name="play" size={16}/>}</span>
        <span>{item.label}</span>
      </button>)}
    </div>}
  </div>;
}
