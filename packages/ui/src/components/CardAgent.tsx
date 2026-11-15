import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentConfig, ProviderStatus } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { AgentIcon } from './AgentIcon';
import './card-agent.css';

export function CardAgent({ configuration, providers = [], custom, onOpen }: { configuration: AgentConfig; providers?: ProviderStatus[]; custom: boolean; onOpen: () => void }) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model || provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  const agentName = providerNames[configuration.provider] || configuration.provider;
  const modelName = model?.name || modelId || 'Provider default model';
  const label = `${agentName} · ${modelName}`;
  const detail = [configuration.effort, custom && 'Custom configuration'].filter(Boolean).join(' · ');
  const tooltipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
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
      const button = buttonRef.current?.getBoundingClientRect();
      const tooltip = tooltipRef.current?.getBoundingClientRect();
      if (!button || !tooltip) return;
      const left = Math.max(8, Math.min(button.left, window.innerWidth - tooltip.width - 8));
      const above = button.top - tooltip.height - 8;
      const top = above >= 8 ? above : Math.max(8, Math.min(button.bottom + 8, window.innerHeight - tooltip.height - 8));
      setPosition({ left, top });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, label, detail]);

  return <>
    <button type="button" className="card-agent agent-avatar" ref={buttonRef} aria-label={label} aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={enter} onMouseLeave={leave}
      onFocus={() => { focused.current = true; show(); }} onBlur={() => { focused.current = false; hide(); }}
      onClick={() => { dismiss(); onOpen(); }}>
      <AgentIcon provider={configuration.provider}/>
    </button>
    {open && createPortal(<div id={tooltipId} ref={tooltipRef} role="tooltip" className="card-agent-tooltip" style={position}
      onMouseEnter={enter} onMouseLeave={leave} onClick={event => event.stopPropagation()}>
      <strong>{agentName}</strong><span>{modelName}</span>{detail && <small>{detail}</small>}
    </div>, document.body)}
  </>;
}
