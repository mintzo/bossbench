import React, { useEffect, useRef } from 'react';

export type IconName = 'grid' | 'chat' | 'plus' | 'arrow' | 'check' | 'folder' | 'settings' | 'activity' | 'close' | 'external' | 'clock' | 'chevron' | 'alert' | 'spark' | 'play' | 'stop' | 'retry' | 'code' | 'branch' | 'flask' | 'terminal' | 'expand' | 'collapse' | 'cost' | 'pin' | 'compare' | 'list';
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    list: <path d="M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11"/>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
    chat: <path d="M20 11.5a8 8 0 0 1-8 8H5l-3 2v-10a9 9 0 0 1 18 0Z"/>,
    plus: <path d="M12 5v14M5 12h14"/>, arrow: <path d="M5 12h14m-5-5 5 5-5 5"/>, check: <path d="m5 12 4 4L19 6"/>,
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z"/>,
    settings: <><path d="m10 3-.8 3-2.6 1L4 6l-2 4 2 2v3l-1 2 3 3 3-1 2 1 1 2 4-1 1-3 2-1 3 1 1-4-2-2v-2l1-3-4-2-2 2-2-1-1-3Z"/><circle cx="12" cy="12" r="3"/></>,
    activity: <path d="M3 12h4l3-8 4 16 3-8h4"/>, close: <path d="m6 6 12 12M18 6 6 18"/>,
    external: <><path d="M13 4h7v7m-9 2 9-9M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/></>,
    cost: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18m-6 5h3"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>, chevron: <path d="m9 5 7 7-7 7"/>,
    alert: <><path d="m12 3 10 18H2Z"/><path d="M12 9v5m0 3v1"/></>,
    spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/></>,
    code: <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>,
    terminal: <path d="m4 6 6 6-6 6m9 0h7"/>,
    branch: <><circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 7.5v9M18 8.5a6 6 0 0 1-6 6H6"/></>,
    flask: <path d="M9 3h6m-5 0v7L5 19a1 1 0 0 0 1 2h12a1 1 0 0 0 1-2l-5-9V3M8 14h8"/>,
    play: <path d="m8 4 12 8-12 8Z"/>, stop: <rect x="5" y="5" width="14" height="14" rx="2"/>,
    retry: <path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/>,
    expand: <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>,
    collapse: <path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>,
    pin: <path d="M12 22s6-7 6-13a6 6 0 1 0-12 0c0 6 6 13 6 13Z M12 9h.01"/>,
    compare: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 3v18M7 9v6"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function Modal({ children, title, heading, onClose, drawer = false, embedded = false, className, headerActions }: {
  children: React.ReactNode; title: string; heading?: React.ReactNode; onClose: () => void; drawer?: boolean; embedded?: boolean; className?: string; headerActions?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const root = ref.current;
    root?.querySelector<HTMLElement>('.modal-heading button[aria-label="Close"]')?.focus();
    const key = (event: KeyboardEvent) => {
      if (embedded && (!(event.target instanceof Node) || !root?.contains(event.target))) return;
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
      if (!embedded && event.key === 'Tab' && root) {
        const focusable = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]')].filter(element => element.getAttribute('tabindex') !== '-1' && element.getClientRects().length > 0);
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, [embedded]);
  return <div className={embedded ? 'workspace-task-view' : `overlay ${drawer ? 'drawer-overlay' : ''}`} onMouseDown={event => { if (!embedded && event.target === event.currentTarget) onClose(); }}>
    <div className={`${drawer ? 'drawer' : 'modal'}${className ? ` ${className}` : ''}`} role={embedded ? 'region' : 'dialog'} aria-modal={embedded ? undefined : true} aria-label={title} ref={ref}>
      <div className="modal-heading"><h2>{heading ?? title}</h2>{headerActions}<button className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>{children}
    </div>
  </div>;
}
