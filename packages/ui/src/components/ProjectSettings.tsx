import React, { useState } from 'react';
import type { AgentConfig, ProjectAgentOverrides, ProjectAgentRole, ProjectRecipe, ProjectView, ProviderAllowance, ProviderStatus, SchedulingSettings, SchedulingStatus } from '../../../contracts/src/index';
import { MAX_PROJECT_NAME_LENGTH } from '../../../contracts/src/index';
import { ConcurrencyFields, validScheduling } from '../scheduling';
import { AgentFields, agentConfigurationIssue } from './AgentFields';
import { ProviderConnections } from './ProviderConnections';
import { RecipeEditor, validRecipe } from './RecipeEditor';
import { AccountAllowancePanel, UsagePanel } from './UsagePanel';
import { Icon, Modal } from './primitives';
import { projectRuns } from '../usage';

interface Props {
  project: ProjectView; scheduling?: SchedulingStatus; providers: ProviderStatus[]; allowances?: ProviderAllowance[];
  busy: boolean; onClose: () => void; onRefresh: () => void;
  onRename: (name: string) => Promise<boolean>;
  onSave: (configuration: AgentConfig, agentOverrides: ProjectAgentOverrides, scheduling: SchedulingSettings, recipe: ProjectRecipe) => Promise<void>;
  onExport?: () => void; onImport?: () => void;
}

const agentRoles: { role: ProjectAgentRole; label: string; description: string }[] = [
  { role: 'boss', label: 'Boss', description: 'Project conversations in Talk to Boss.' },
  { role: 'planning', label: 'Planning', description: 'Task plans, delegation, repair reassessment, and independent review.' },
  { role: 'coding', label: 'Coding', description: 'Implementation, repairs, and integration.' },
];

export function ProjectSettings({ project, scheduling, providers, allowances, busy, onClose, onRename, onSave, onRefresh, onExport, onImport }: Props) {
  const [nameDraft, setNameDraft] = useState<string>();
  const [configuration, setConfiguration] = useState(project.defaults);
  const [agentOverrides, setAgentOverrides] = useState<ProjectAgentOverrides>(project.agentOverrides ?? {});
  const [recipe, setRecipe] = useState(project.recipe);
  const [limits, setLimits] = useState<SchedulingSettings>({ projectLimit: project.scheduling?.concurrency ?? 2, globalLimit: scheduling?.globalLimit ?? 4, providerLimits: scheduling?.providerLimits ?? {} });
  const name = (nameDraft ?? project.name).trim();
  const canRename = !busy && name.length > 0 && name.length <= MAX_PROJECT_NAME_LENGTH && name !== project.name;
  const validAgents = [configuration, ...Object.values(agentOverrides)].every(config => !config || !agentConfigurationIssue(providers, config));
  const valid = validScheduling(limits) && validRecipe(recipe) && validAgents;
  const setAgentOverride = (role: ProjectAgentRole, config?: AgentConfig) => setAgentOverrides(previous => {
    const next = { ...previous };
    if (config) next[role] = config;
    else delete next[role];
    return next;
  });
  return <Modal title="Project settings" onClose={onClose}>
    <div className="modal-body">
      <form className="project-name-form" onSubmit={async event => {
        event.preventDefault();
        if (canRename && await onRename(name)) setNameDraft(undefined);
      }}>
        <label><span className="field-label">Project name</span>
          <input value={nameDraft ?? project.name} maxLength={MAX_PROJECT_NAME_LENGTH} disabled={busy} onChange={event => setNameDraft(event.target.value)}/>
        </label>
        <button type="submit" className="secondary-button" disabled={!canRename}>Rename project</button>
      </form>
      <h3>Agents</h3>
      <p className="intro-copy">Set a default and customize agents by role. A task’s own override covers all of its runs. Active runs keep their settings.</p>
      <fieldset className="project-agent-fields">
        <legend>Default agent</legend>
        <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/>
      </fieldset>
      {agentRoles.map(({ role, label, description }) => {
        const override = agentOverrides[role];
        return <fieldset key={role} className="project-agent-fields">
          <legend>{label} agent</legend>
          <p className="field-note">{description}</p>
          <label className="checkbox-label"><input type="checkbox" checked={!override} onChange={event => setAgentOverride(role, event.target.checked ? undefined : { ...configuration })}/> Use default agent</label>
          {override && <AgentFields providers={providers} value={override} onChange={config => setAgentOverride(role, config)}/>}
        </fieldset>;
      })}
      <ProviderConnections providers={providers} busy={busy} onRefresh={onRefresh}/>
      <ConcurrencyFields value={limits} onChange={setLimits}/>
      <details className="settings-disclosure"><summary>How this project runs</summary><RecipeEditor value={recipe} onChange={setRecipe}/></details>
      <UsagePanel title="Project usage" runs={projectRuns(project)} incompleteReason={project.archivedUsageError}/>
      <p className="field-note">Includes Boss conversations, planning, work, verification, integration, retries, and archived task runs.</p>
      <AccountAllowancePanel providers={providers} allowances={allowances} busy={busy} onRefresh={onRefresh}/>
      <div className="repository-info"><h3>Repository</h3><p className="mono">{project.repositoryPath}</p><div><span>Primary branch</span><strong>{project.primaryBranch}</strong></div><div><span>Working checkout</span><strong>{project.dirty ? 'Has local changes' : 'Clean'}</strong></div></div>
      {(onExport || onImport) && <section className="settings-section"><h3>Take your project with you</h3><p className="intro-copy">Export the project, conversations, task records, retained results, and history as a self-contained bundle. Import a bundle into an empty folder.</p><div className="portable-actions">{onExport && <button className="secondary-button" disabled={busy} onClick={onExport}><Icon name="folder" size={15}/> Export project</button>}{onImport && <button className="secondary-button" disabled={busy} onClick={onImport}>Import project</button>}</div></section>}
    </div>
    <div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || !valid} onClick={() => void onSave(configuration, agentOverrides, limits, recipe)}>Save settings</button></div>
  </Modal>;
}
