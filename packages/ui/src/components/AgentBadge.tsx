import React from 'react';
import { useAnchoredTooltip } from './useAnchoredTooltip';
import type { AgentConfig, ProviderStatus, RunRole } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { AgentIcon } from './AgentIcon';
import { roleColor, roleName, UsageRoleIcon } from './UsageRole';
import './agent-badge.css';

export function AgentBadge({ configuration, providers = [], custom = false, role, onClick }: { configuration: AgentConfig; providers?: ProviderStatus[]; custom?: boolean; role?: RunRole; onClick?: () => void }) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model || provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  const agentName = providerNames[configuration.provider] || configuration.provider;
  const modelName = model?.name || modelId || 'Provider default model';
  const identity = role ? `${roleName(role)} · ${agentName}` : agentName;
  const label = `${identity} · ${modelName}`;
  const detail = [configuration.effort, custom && 'Custom configuration'].filter(Boolean).join(' · ');
  const { triggerProps, tooltip, dismiss } = useAnchoredTooltip(!!onClick);
  const badgeProps = { ...triggerProps, className: 'agent-badge agent-avatar', 'aria-label': label, 'data-agent-role': role,
    style: role ? { color: roleColor(role) } : undefined };
  const icon = role ? <UsageRoleIcon role={role}/> : <AgentIcon provider={configuration.provider}/>;
  return <>
    {onClick
      ? <button {...badgeProps} type="button" onClick={() => { dismiss(); onClick(); }}>{icon}</button>
      : <span {...badgeProps} role="img" tabIndex={0}>{icon}</span>}
    {tooltip(<><strong>{identity}</strong><span>{modelName}</span>{detail && <small>{detail}</small>}</>, 'agent-tooltip')}
  </>;
}
