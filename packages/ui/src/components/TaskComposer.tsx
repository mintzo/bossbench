import React, { useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus } from '../../../contracts/src/index';
import { parseResourceKeys, providerNames } from '../model';
import { TaskSchedulingFields } from '../scheduling';
import { AgentFields, agentConfigurationIssue } from './AgentFields';
import { Icon, Modal } from './primitives';

export function TaskComposer({ title, project, providers, busy, onClose, onSubmit }: { title: string; project: ProjectView; providers: ProviderStatus[]; busy: boolean; onClose: () => void; onSubmit: (description: string, start: boolean, configuration: AgentConfig | undefined, dependsOn: string[], resources: string[]) => Promise<void> }) {
  const [description, setDescription] = useState('');
  const [override, setOverride] = useState(false);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [resources, setResources] = useState('');
  const resourceKeys = parseResourceKeys(resources);
  const validTiming = dependsOn.length <= 100 && resourceKeys.length <= 100 && resourceKeys.every(key => key.length <= 200);
  const [configuration, setConfiguration] = useState(project.defaults);
  const effectiveConfiguration = override ? configuration : project.defaults;
  const configurationIssue = agentConfigurationIssue(providers, effectiveConfiguration);
  const connected = providers.some(provider => provider.id === effectiveConfiguration.provider && provider.ready);
  return <Modal title={title} onClose={onClose}><div className="modal-body"><div className="composer-intro"><div className="boss-avatar"><Icon name="spark" size={22}/></div><div><h3>What would you like to achieve?</h3><p>Share the outcome. Boss will plan the work, ask what matters, and delegate the next steps.</p></div></div><label className="field-label" htmlFor="task-description">Your request</label><textarea id="task-description" autoFocus rows={6} value={description} onChange={event => setDescription(event.target.value)} placeholder="Describe the change you want and what a good result looks like…"/><p className="field-note">Starting a task lets Boss proceed once the plan is clear. Saving to backlog keeps it for later.</p><label className="checkbox-label"><input type="checkbox" checked={override} onChange={event => setOverride(event.target.checked)}/> Choose an agent just for this task</label>{override ? <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/> : <div className="inherited-config"><Icon name="activity" size={15}/>{providerNames[project.defaults.provider]}{project.defaults.model ? ` · ${project.defaults.model}` : ''}<span>Project default</span></div>}{!connected && <p className="field-error">This agent needs setup before execution. Save to backlog, then refresh the connection in Project settings.</p>}<details className="composer-timing"><summary>Timing & shared resources<span>Optional</span></summary><TaskSchedulingFields tasks={project.tasks} dependsOn={dependsOn} resources={resources} onDependencies={setDependsOn} onResources={setResources}/>{!validTiming && <p className="field-error">Use up to 100 prerequisites or resource names, with at most 200 characters per name.</p>}</details></div><div className="modal-footer"><button className="secondary-button" disabled={busy || !description.trim() || !validTiming || !!configurationIssue} onClick={() => void onSubmit(description.trim(), false, override ? configuration : undefined, dependsOn, resourceKeys)}>Save to backlog</button><button className="primary-button" disabled={busy || !description.trim() || !validTiming || !!configurationIssue || !connected} onClick={() => void onSubmit(description.trim(), true, override ? configuration : undefined, dependsOn, resourceKeys)}>Start task <Icon name="arrow" size={16}/></button></div></Modal>;
}
