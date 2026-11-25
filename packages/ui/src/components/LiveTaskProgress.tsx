import React, { useLayoutEffect, useRef, useState } from 'react';
import { currentAction, phases } from '../operations';
import { motionTiming, useMotionAllowed } from '../motion';
import { Icon, type IconName } from './primitives';

interface ActionLine {
  label: string;
  detail?: string;
  icon: IconName;
}

function ActionLine({ icon, label, detail, motion, onAnimationEnd }: ActionLine & {
  motion?: 'enter' | 'exit';
  onAnimationEnd?: () => void;
}) {
  return <div className="action-line" data-motion={motion} aria-hidden={motion === 'exit' || undefined} onAnimationEnd={onAnimationEnd}>
    <Icon name={icon} size={17}/>
    <span><strong title={label}>{label}</strong>{detail && <small title={detail}>{detail}</small>}</span>
  </div>;
}

function CurrentAction({ action, detail, live, animate }: { action: ReturnType<typeof currentAction>; detail?: string; live: boolean; animate: boolean }) {
  const line = { label: action.label, detail, icon: live ? action.icon : 'alert' as const };
  const signature = JSON.stringify([line.label, line.detail, line.icon]);
  const [display, setDisplay] = useState({ signature, animate, line, outgoing: undefined as ActionLine | undefined });
  if (signature !== display.signature || animate !== display.animate) {
    setDisplay({
      signature, animate, line,
      outgoing: animate && display.animate && signature !== display.signature ? display.line : undefined,
    });
  }
  const outgoing = display.outgoing;
  return <div className="current-action" data-live={live}>
    <div className="operation-action-heading">
      <span>{live ? 'Current action' : 'Last known action'}</span><span className="operation-phase" aria-label={`Current phase ${action.phase}`}>{action.phase}</span>
    </div>
    <div className="operation-action-body">
      <div className="action-stack" aria-live="polite" aria-atomic="true">
        {outgoing && <ActionLine {...outgoing} motion="exit" onAnimationEnd={() => {
          setDisplay(previous => previous.outgoing === outgoing ? { ...previous, outgoing: undefined } : previous);
        }}/>}
        <ActionLine key={signature} {...line} motion={outgoing ? 'enter' : undefined}/>
      </div>
      {live && action.toolRunning && <span className="tool-ring" role="img" aria-label="Tool running"/>}
    </div>
  </div>;
}

function PhaseTracker({ action, animate }: { action: ReturnType<typeof currentAction>; animate: boolean }) {
  const tracker = useRef<HTMLOListElement>(null);
  const previous = useRef({ phase: action.phase, animate });
  useLayoutEffect(() => {
    const changed = previous.current.animate && previous.current.phase !== action.phase;
    previous.current = { phase: action.phase, animate };
    if (!animate || !changed) return;
    const halo = tracker.current?.querySelector<HTMLElement>('[aria-current="step"] .phase-highlight');
    if (!halo) return;
    const animation = halo.animate(
      [{ opacity: 0.7, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.65)' }],
      motionTiming(halo, 'phase'),
    );
    animation.id = 'phase-highlight';
    return () => animation.cancel();
  }, [action.phase, animate]);
  return <ol ref={tracker} className="phase-tracker" aria-label="Execution phases" data-animate={animate}>
    {phases.map((phase, index) => {
      const current = phase === action.phase;
      const done = !current && action.completed.has(phase);
      const linked = (current || done) && phases[index - 1] !== action.phase && action.completed.has(phases[index - 1]);
      return <li key={phase} className={current ? 'current' : done ? 'done' : ''} data-linked={linked} aria-current={current ? 'step' : undefined}>
        <span className="phase-node"><Icon name="check" size={10}/><span className="phase-highlight"/></span>{phase}
      </li>;
    })}
  </ol>;
}

export function LiveTaskProgress({ action, detail, live }: { action: ReturnType<typeof currentAction>; detail?: string; live: boolean }) {
  const motionAllowed = useMotionAllowed();
  const animate = live && motionAllowed;
  return <>
    <CurrentAction action={action} detail={detail} live={live} animate={animate}/>
    <PhaseTracker action={action} animate={animate}/>
  </>;
}
