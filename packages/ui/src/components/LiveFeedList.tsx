import React from 'react';
import { relativeTime, type FeedEvent } from '../operations';
import { motionTiming, reducedMotionQuery } from '../motion';
import { Icon } from './primitives';
import { roleName, UsageRoleAvatar } from './UsageRole';
import type { OpenProjectTask } from './Operations';

const eventKey = (event: FeedEvent) => `${event.project.id}/${event.task.id}/${event.id}`;
const eventVersion = (event: FeedEvent) => JSON.stringify([eventKey(event), event.label, event.tone, event.category, event.detail]);

interface Props {
  events: FeedEvent[];
  filter?: string;
  workspace: boolean;
  connected: boolean;
  now: number;
  onOpen: OpenProjectTask;
}

type RowPositions = Map<string, { top: number; opacity: number }>;

export class LiveFeedList extends React.Component<Props, Record<string, never>, RowPositions | null> {
  private list = React.createRef<HTMLOListElement>();
  private preference?: MediaQueryList;

  componentDidMount() {
    this.preference = window.matchMedia(reducedMotionQuery);
    this.preference.addEventListener('change', this.cancelMotion);
  }

  componentWillUnmount() {
    this.preference?.removeEventListener('change', this.cancelMotion);
    this.cancelMotion();
  }

  private cancelMotion = () => {
    for (const animation of this.list.current?.getAnimations({ subtree: true }) ?? []) {
      if (animation.id.startsWith('feed-row-')) animation.cancel();
    }
  };

  getSnapshotBeforeUpdate(previous: Props): RowPositions | null {
    const list = this.list.current;
    if (!list || list.scrollTop > 0 || this.preference?.matches || !previous.connected || !this.props.connected || previous.filter !== this.props.filter) return null;
    const old = previous.events;
    const next = this.props.events;
    if (old.length === next.length && old.every((event, index) => eventVersion(event) === eventVersion(next[index]!))) return null;
    // Measure the displayed positions, including any transition already in progress.
    return new Map([...list.children].map(row => [(row as HTMLElement).dataset.eventKey!, {
      top: row.getBoundingClientRect().top,
      opacity: Number(getComputedStyle(row).opacity),
    }]));
  }

  componentDidUpdate(previous: Props, _state: unknown, positions: RowPositions | null) {
    const list = this.list.current;
    if (!list) return;
    if (previous.filter !== this.props.filter) {
      this.cancelMotion();
      list.scrollTop = 0;
    }
    if (previous.connected && !this.props.connected) this.cancelMotion();
    if (!positions) return;
    this.cancelMotion();
    const old = new Map(previous.events.map(event => [eventKey(event), eventVersion(event)]));
    const timing = { ...motionTiming(list, 'feed'), fill: 'backwards' } as const;
    const rows = [...list.children].map((row, index) => {
      const top = row.getBoundingClientRect().top;
      const event = this.props.events[index]!;
      const position = positions.get(eventKey(event));
      return {
        row,
        position,
        changed: old.get(eventKey(event)) !== eventVersion(event),
        shift: position ? position.top - top : 0,
      };
    });
    for (const { row, position, changed, shift } of rows) {
      if (!position) {
        // Let the existing rows make room before the new event becomes visible.
        row.animate([
          { transform: 'translateY(-10px)', opacity: 0 },
          { transform: 'translateY(-8px)', opacity: 0, offset: .22 },
          { transform: 'translateY(0)', opacity: 1 },
        ], timing).id = 'feed-row-enter';
        continue;
      }
      if (Math.abs(shift) >= 1 || position.opacity < 1) {
        row.animate([
          { transform: `translateY(${shift}px)`, opacity: position.opacity },
          { transform: 'translateY(0)', opacity: 1 },
        ], timing).id = 'feed-row-shift';
      }
      if (changed) {
        row.querySelector('.feed-copy')!.animate([
          { transform: 'translateY(4px)', opacity: .5 },
          { transform: 'translateY(0)', opacity: 1 },
        ], timing).id = 'feed-row-update';
      }
    }
  }

  render() {
    const { events, now, onOpen, workspace } = this.props;
    return <ol ref={this.list} className="feed-list" aria-label="Events, newest first" hidden={!events.length}>
      {events.map((event, index) => {
        const previous = events[index - 1];
        const groupStart = previous?.project.id !== event.project.id || previous.task.id !== event.task.id;
        const context = workspace ? `${event.project.name} · ${event.task.title}` : event.task.title;
        const recent = index === 0 && now - Date.parse(event.at) < 15_000;
        return <li key={eventKey(event)} data-event-key={eventKey(event)} data-group-start={groupStart}>
          {groupStart && <span className="feed-group-title" title={context}>{context}</span>}
          <button type="button" className="feed-event" data-recent={recent} onClick={() => onOpen(event.project.id, event.task.id, true)}>
            {event.role && event.category !== 'errors'
              ? <span className="feed-event-role" title={roleName(event.role)}><UsageRoleAvatar role={event.role} size={26}/><span className="sr-only">{roleName(event.role)}</span></span>
              : <span className="feed-event-mark" data-tone={event.tone}><Icon name={event.icon} size={15}/></span>}
            <span className="feed-copy">
              <strong>{event.label}</strong><span className="sr-only">{context}</span>
              {event.detail && <code title={event.detail}>{event.detail}</code>}
            </span>
            <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>{relativeTime(event.at, now)}</time>
          </button>
        </li>;
      })}
    </ol>;
  }
}
