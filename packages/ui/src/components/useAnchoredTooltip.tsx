import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function useAnchoredTooltip(beside = false, interactiveLabel?: string) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const hovered = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  const show = () => { clearTimeout(closeTimer.current); setOpen(true); };
  const dismiss = () => { clearTimeout(closeTimer.current); hovered.current = false; focused.current = false; setOpen(false); };
  const hide = () => {
    clearTimeout(closeTimer.current);
    // Allow the pointer to cross the gap into the tooltip without dismissing it.
    closeTimer.current = setTimeout(() => { if (!focused.current && !hovered.current) setOpen(false); }, 100);
  };
  const enter = () => { hovered.current = true; show(); };
  const leave = () => { hovered.current = false; hide(); };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    // Keep interactive content beside its trigger in tab order, above the scrolling drawer.
    if (interactiveLabel) tooltipRef.current?.showPopover();
    const place = () => {
      const button = triggerRef.current?.getBoundingClientRect();
      const tooltip = tooltipRef.current?.getBoundingClientRect();
      if (!button || !tooltip) return;
      const fitsBeside = beside && button.right + tooltip.width + 16 <= window.innerWidth;
      const left = fitsBeside ? button.right + 8 : Math.max(8, Math.min(button.left, window.innerWidth - tooltip.width - 8));
      const gap = interactiveLabel ? 0 : 8;
      const above = button.top - tooltip.height - gap;
      const top = fitsBeside
        ? Math.max(8, Math.min(button.top, window.innerHeight - tooltip.height - 8))
        : above >= 8 ? above : Math.max(8, Math.min(button.bottom + gap, window.innerHeight - tooltip.height - 8));
      setPosition({ left, top });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (tooltipRef.current?.contains(document.activeElement)) triggerRef.current?.focus({ preventScroll: true });
        dismiss();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !tooltipRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) dismiss();
    };
    place();
    const observer = new ResizeObserver(place);
    if (tooltipRef.current) observer.observe(tooltipRef.current);
    if (triggerRef.current) observer.observe(triggerRef.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKeyDown, true);
    if (interactiveLabel) document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, beside, interactiveLabel]);

  const focusProps = {
    onFocus: () => { focused.current = true; show(); },
    onBlur: () => { focused.current = false; hide(); },
  };
  const triggerProps = {
    ref: (element: HTMLElement | null) => { triggerRef.current = element; },
    'aria-describedby': open && !interactiveLabel ? tooltipId : undefined,
    'aria-details': open && interactiveLabel ? tooltipId : undefined,
    onMouseEnter: enter,
    onMouseLeave: leave,
    ...focusProps,
  };
  const tooltip = (children: React.ReactNode, className: string) => {
    if (!open) return null;
    const content = <div id={tooltipId} ref={tooltipRef} role={interactiveLabel ? 'group' : 'tooltip'} aria-label={interactiveLabel}
      popover={interactiveLabel ? 'manual' : undefined} {...(interactiveLabel && focusProps)} className={className} style={position}
      onMouseEnter={enter} onMouseLeave={leave} onClick={event => event.stopPropagation()}>
      {children}
    </div>;
    return interactiveLabel ? content : createPortal(content, document.body);
  };
  return { triggerProps, tooltip, dismiss };
}
