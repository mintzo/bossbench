import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentConfig, ProviderStatus } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { AgentIcon } from './AgentIcon';
import './agent-badge.css';

export function AgentBadge({ configuration, providers = [], custom = false, onClick }: { configuration: AgentConfig; providers?: ProviderStatus[]; custom?: boolean; onClick?: () => void }) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model || provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  const agentName = providerNames[configuration.provider] || configuration.provider;
  const modelName = model?.name || modelId || 'Provider default model';
  const label = `${agentName} · ${modelName}`;
  const detail = [configuration.effort, custom && 'Custom configuration'].filter(Boolean).join(' · ');
  const tooltipId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const hovered = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  const show = () => { clearTimeout(closeTimer.current); setOpen(true); };
  const dismiss = () => { clearTimeout(closeTimer.current); hovered.current = false; setOpen(false); };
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
    const place = () => {
      const button = triggerRef.current?.getBoundingClientRect();
      const tooltip = tooltipRef.current?.getBoundingClientRect();
      if (!button || !tooltip) return;
      const fitsBeside = onClick && button.right + tooltip.width + 16 <= window.innerWidth;
      const left = fitsBeside ? button.right + 8 : Math.max(8, Math.min(button.left, window.innerWidth - tooltip.width - 8));
      const above = button.top - tooltip.height - 8;
      const top = fitsBeside
        ? Math.max(8, Math.min(button.top, window.innerHeight - tooltip.height - 8))
        : above >= 8 ? above : Math.max(8, Math.min(button.bottom + 8, window.innerHeight - tooltip.height - 8));
      setPosition({ left, top });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, label, detail, !!onClick]);

  const triggerProps = {
    className: 'agent-badge agent-avatar',
    ref: (element: HTMLElement | null) => { triggerRef.current = element; },
    'aria-label': label,
    'aria-describedby': open ? tooltipId : undefined,
    onMouseEnter: enter,
    onMouseLeave: leave,
    onFocus: () => { focused.current = true; show(); },
    onBlur: () => { focused.current = false; hide(); },
  };
  const icon = <AgentIcon provider={configuration.provider}/>;
  return <>
    {onClick
      ? <button {...triggerProps} type="button" onClick={() => { dismiss(); onClick(); }}>{icon}</button>
      : <span {...triggerProps} role="img" tabIndex={0}>{icon}</span>}
    {open && createPortal(<div id={tooltipId} ref={tooltipRef} role="tooltip" className="agent-tooltip" style={position}
      onMouseEnter={enter} onMouseLeave={leave} onClick={event => event.stopPropagation()}>
      <strong>{agentName}</strong><span>{modelName}</span>{detail && <small>{detail}</small>}
    </div>, document.body)}
  </>;
}
