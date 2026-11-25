import React, { useLayoutEffect, useRef } from 'react';
import { motionTiming, useMotionAllowed } from '../motion';

export function AnimatedTaskCard({ children, ...props }: React.ComponentPropsWithoutRef<'article'>) {
  const cardRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const motionAllowed = useMotionAllowed();

  useLayoutEffect(() => {
    const card = cardRef.current;
    const content = contentRef.current;
    if (!motionAllowed || !card || !content) return;

    let size = card.getBoundingClientRect();
    let animation: Animation | undefined;
    // Observe the natural content so animating the outer height cannot trigger the observer.
    const observer = new ResizeObserver(() => {
      const displayedHeight = animation?.playState === 'running' ? card.getBoundingClientRect().height : size.height;
      animation?.cancel();
      const next = card.getBoundingClientRect();
      const sameWidth = Math.abs(next.width - size.width) < .5;
      size = next;
      if (!sameWidth || Math.abs(next.height - displayedHeight) < .5) return;

      animation = card.animate([
        { height: `${displayedHeight}px`, overflow: 'clip' },
        { height: `${next.height}px`, overflow: 'clip' },
      ], { ...motionTiming(card, 'card'), fill: 'backwards' });
      animation.id = 'task-card-resize';
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      animation?.cancel();
    };
  }, [motionAllowed]);

  return <article {...props} ref={cardRef}><div ref={contentRef} className="task-card-content">{children}</div></article>;
}
