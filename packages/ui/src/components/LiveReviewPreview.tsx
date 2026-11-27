import React, { useEffect, useRef, useState } from 'react';
import type { ArtifactScope } from './ResultArtifact';
import { Icon } from './primitives';

function PreviewDialog({ scope, title, onClose, onExternal }: {
  scope: ArtifactScope; title: string; onClose: () => void; onExternal: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const { projectId, taskId, resultId } = scope;
  useEffect(() => {
    const node = dialog.current!;
    const frame = viewport.current!;
    const api = window.bossbench!;
    const token = crypto.randomUUID();
    let live = true;
    node.showModal();
    const bounds = () => {
      const {x, y, width, height} = frame.getBoundingClientRect();
      return {x, y, width, height};
    };
    const failed = (error: unknown) => { if (live) setError(error instanceof Error ? error.message : 'The live preview could not be opened.'); };
    void api.mountPreview!(token, projectId, taskId, resultId, bounds()).catch(failed);
    const resize = () => { void api.resizePreview?.(token, bounds()).catch(failed); };
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    window.addEventListener('resize', resize);
    const unsubscribe = api.onPreviewEscape?.(id => { if (id === token) node.close(); });
    return () => {
      live = false;
      observer.disconnect();
      window.removeEventListener('resize', resize);
      unsubscribe?.();
      void api.unmountPreview?.(token).catch(() => {});
      if (node.open) node.close();
    };
  }, [projectId, taskId, resultId]);
  return <dialog ref={dialog} className="live-review-dialog" aria-label="Live preview" onClose={event => { if (!event.currentTarget.open) onClose(); }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.close(); } event.stopPropagation(); }}>
    <header><div><strong>Live preview</strong><span>{title}</span></div>
      <button className="text-button" onClick={() => { onClose(); onExternal(); }}>Open in window <Icon name="external" size={14}/></button>
      <button className="icon-button" aria-label="Close live preview" onClick={onClose}><Icon name="close"/></button>
    </header>
    <div className="live-preview-viewport" ref={viewport}><p role="status">{error || 'Opening this revision…'}</p></div>
  </dialog>;
}

export function LiveReviewPreview({ scope, label, title, active, disabled, onExternal }: {
  scope: ArtifactScope; label: string; title: string; active: boolean; disabled?: boolean; onExternal: () => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  return <><button className="primary-button studio-preview-button" disabled={disabled}
    onClick={() => window.bossbench?.mountPreview ? setOpen(true) : onExternal()}><Icon name="play" size={14}/>{label}</button>
    {open && active && <PreviewDialog scope={scope} title={title} onClose={() => setOpen(false)} onExternal={onExternal}/>}</>;
}
