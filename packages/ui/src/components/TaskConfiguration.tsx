import React, { useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, Task } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { AgentFields, agentConfigurationIssue } from './AgentFields';

const label = (value: AgentConfig) => [providerNames[value.provider], value.model || 'Provider default model', value.effort].filter(Boolean).join(' · ');
export function TaskConfiguration({ task, project, providers, busy, onSave }: { task: Task; project: ProjectView; providers: ProviderStatus[]; busy: boolean; onSave: (configuration?: AgentConfig) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [inherit, setInherit] = useState(task.configurationMode === 'inherit');
  const [configuration, setConfiguration] = useState(task.configuration);
  const active = task.runs.findLast(run => run.status === 'running');
  return <section className="detail-section task-configuration"><div className="section-heading"><h2>Task agent</h2>{!editing && <button className="text-button" disabled={task.execution === 'running' || busy} onClick={() => { setInherit(task.configurationMode === 'inherit'); setConfiguration(task.configuration); setEditing(true); }}>Change agent</button>}</div>
    <p className="config-value">{label(task.configurationMode === 'inherit' ? project.defaults : task.configuration)}</p><p className="field-note">{task.configurationMode === 'inherit' ? 'Inherits project defaults' : 'Overrides project defaults'}{task.execution === 'running' ? ' · wait for this attempt to settle before changing the task agent' : ''}</p>
    {active && <div className="active-configuration"><strong>Active run</strong><p>{label(active.actualConfiguration || active.configuration)}</p><small>This run keeps its launched configuration.</small></div>}
    {editing && <div className="configuration-editor"><label className="checkbox-label"><input type="checkbox" checked={inherit} onChange={event => setInherit(event.target.checked)}/> Use project defaults</label>{!inherit && <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/>}<div className="scheduling-actions"><button className="secondary-button small" onClick={() => setEditing(false)}>Cancel</button><button className="primary-button small" disabled={busy || (!inherit && !!agentConfigurationIssue(providers, configuration))} onClick={async () => { if (await onSave(inherit ? undefined : configuration)) setEditing(false); }}>Save task agent</button></div></div>}
  </section>;
}
