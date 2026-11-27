import React, { useEffect, useRef } from 'react';
import type { BossNotice } from '../boss-notices';
import { Icon } from './primitives';

interface Props {
  notices: BossNotice[];
  onOpen: (notice: BossNotice) => void;
  onDismiss: (notice: BossNotice) => void;
}

export function BossNotices({ notices, onOpen, onDismiss }: Props) {
  if (!notices.length) return null;
  return <section className="boss-notices" aria-label="Boss notifications">
    <h3>From Boss</h3>
    <ul>{notices.map(notice => <li key={notice.id}>
      <div><strong>{notice.title}</strong>
        <button type="button" className="icon-button" aria-label={'Dismiss notification for ' + notice.title} onClick={() => onDismiss(notice)}><Icon name="close" size={14}/></button></div>
      <p>{notice.detail}</p>
      <button type="button" className="text-button" onClick={() => onOpen(notice)}>{notice.actionLabel}<Icon name="arrow" size={14}/></button>
    </li>)}</ul>
  </section>;
}

export function BossInbox(props: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (details.current?.open && event.target instanceof Node && !details.current.contains(event.target)) details.current.open = false;
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  if (!props.notices.length) return null;
  return <details className="boss-inbox" ref={details} onKeyDown={event => {
    if (event.key === 'Escape' && details.current?.open) {
      details.current.open = false; details.current.querySelector('summary')?.focus();
    }
  }}>
    <summary aria-label={'Boss notifications, ' + props.notices.length} title="Review Boss notifications"><span/>{props.notices.length}</summary>
    <div className="boss-inbox-popover"><BossNotices {...props} onOpen={notice => {
      if (details.current) details.current.open = false;
      props.onOpen(notice);
    }}/></div>
  </details>;
}
