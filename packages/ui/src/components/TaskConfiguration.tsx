import React, { useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, Task } from '../../../contracts/src/index';
import { AgentFields, agentConfigurationIssue } from './AgentFields';
import { AgentBadge } from './AgentBadge';
import { providerNames } from '../model';

function configurationDescription(configuration: AgentConfig, providers: ProviderStatus[]) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model ?? provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  return [providerNames[configuration.provider], model?.name ?? modelId ?? 'Provider default model', configuration.effort ?? model?.defaultEffort].filter(Boolean).join(' · ');
}

export function TaskConfiguration({ task, project, providers, busy, onSave }: { task: Task; project: ProjectView; providers: ProviderStatus[]; busy: boolean; onSave: (configuration?: AgentConfig) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [inherit, setInherit] = useState(task.configurationMode === 'inherit');
  const [configuration, setConfiguration] = useState(task.configuration);
  const active = task.runs.findLast(run => run.status === 'running');
  const assigned = task.configurationMode === 'inherit' ? project.defaults : task.configuration;
  const launched = active?.actualConfiguration ?? active?.configuration;
  return <section className="detail-section task-configuration"><div className="section-heading"><h2>Agent assignment</h2>{!editing && <button className="text-button" disabled={task.execution === 'running' || busy} onClick={() => { setInherit(task.configurationMode === 'inherit'); setConfiguration(task.configuration); setEditing(true); }}>Change agent</button>}</div>
    <div className="config-value"><AgentBadge configuration={assigned} providers={providers} custom={task.configurationMode === 'override'}/><strong>{configurationDescription(assigned, providers)}</strong></div>
    <p className="field-note">{task.configurationMode === 'inherit' ? 'Inherited from project settings' : 'Task override'}{task.execution === 'running' ? ' · Change agent after this run finishes' : ''}</p>
    {launched && <div className="active-configuration"><strong>Active run</strong><div><AgentBadge configuration={launched} providers={providers}/><span>{configurationDescription(launched, [])}</span></div></div>}
    {editing && <div className="configuration-editor"><label className="checkbox-label"><input type="checkbox" checked={inherit} onChange={event => setInherit(event.target.checked)}/> Use project defaults</label>{!inherit && <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/>}<div className="scheduling-actions"><button className="secondary-button small" onClick={() => setEditing(false)}>Cancel</button><button className="primary-button small" disabled={busy || (!inherit && !!agentConfigurationIssue(providers, configuration))} onClick={async () => { if (await onSave(inherit ? undefined : configuration)) setEditing(false); }}>Save task agent</button></div></div>}
  </section>;
}
