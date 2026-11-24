import React from 'react';
import type { AgentConfig, ProviderId, ProviderStatus } from '../../../contracts/src/index';
import { providerNames } from '../model';

export function configurationDescription(configuration: AgentConfig, providers: ProviderStatus[]) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model ?? provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  return [providerNames[configuration.provider], model?.name ?? modelId ?? 'Provider default model', configuration.effort ?? model?.defaultEffort].filter(Boolean).join(' · ');
}

export function agentConfigurationIssue(providers: ProviderStatus[], value: AgentConfig): string | undefined {
  const provider = providers.find(item => item.id === value.provider);
  if (!provider?.models?.length) return undefined;
  const model = value.model ? provider.models.find(item => item.id === value.model) : provider.models.find(item => item.id === provider.defaultModel || item.isDefault);
  if (value.model && !model) return 'This model is not in the installed provider’s supported catalog. Choose a supported model or the provider default.';
  if (value.effort && model && !model.efforts.includes(value.effort)) return 'This effort is not supported by the selected model. Choose an available option.';
  return undefined;
}

export function AgentFields({ providers, value, onChange, showModelOptions = true }: { providers: ProviderStatus[]; value: AgentConfig; onChange: (value: AgentConfig) => void; showModelOptions?: boolean }) {
  const provider = providers.find(item => item.id === value.provider);
  const model = value.model ? provider?.models?.find(item => item.id === value.model) : provider?.models?.find(item => item.id === provider.defaultModel || item.isDefault);
  const issue = agentConfigurationIssue(providers, value);
  return <div className="agent-fields">
    <label>Agent<select aria-label="Agent" value={value.provider} onChange={event => onChange({ provider: event.target.value as ProviderId })}>
      {(['codex', 'claude', 'fake'] as ProviderId[]).map(id => <option key={id} value={id}>{providerNames[id]}{!providers.find(item => item.id === id)?.ready ? ' · needs setup' : ''}</option>)}
    </select></label>
    {showModelOptions && !!provider?.models?.length && <label>Model<select aria-label="Model" value={value.model || ''} onChange={event => onChange({ provider: value.provider, ...(event.target.value ? { model: event.target.value } : {}) })}>
      <option value="">Provider default{provider.defaultModel ? ` · ${provider.defaultModel}` : ''}</option>
      {value.model && !provider.models.some(item => item.id === value.model) && <option value={value.model}>{value.model} · unavailable</option>}
      {provider.models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>}
    {showModelOptions && (!!model?.efforts.length || !!value.effort) && <label>Effort<select aria-label="Effort" value={value.effort || ''} onChange={event => onChange({ ...value, effort: event.target.value || undefined })}>
      <option value="">Provider default{model?.defaultEffort ? ` · ${model.defaultEffort}` : ''}</option>
      {value.effort && !model?.efforts.includes(value.effort) && <option value={value.effort}>{value.effort} · not in catalog</option>}
      {model?.efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
    </select></label>}
    {showModelOptions && model && !model.efforts.length && !value.effort && <p className="field-note">This model does not expose an effort setting.</p>}
    {provider?.message && <p className="field-note">{provider.message}</p>}
    {showModelOptions && !provider?.models?.length && value.model && <p className="field-note">Requested model: {value.model}. The model catalog is currently unavailable; this choice is preserved.</p>}
    {issue && <p className="field-error" role="alert">{issue}</p>}
  </div>;
}
