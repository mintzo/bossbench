import React, { useState } from 'react';
import type { AgentConfig, ProjectRecipe, ProjectView, ProviderAllowance, ProviderStatus, SchedulingSettings, SchedulingStatus } from '../../../contracts/src/index';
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
  onSave: (configuration: AgentConfig, scheduling: SchedulingSettings, recipe: ProjectRecipe) => Promise<void>;
  onExport?: () => void; onImport?: () => void;
}
export function ProjectSettings({ project, scheduling, providers, allowances, busy, onClose, onRename, onSave, onRefresh, onExport, onImport }: Props) {
  const [nameDraft, setNameDraft] = useState<string>();
  const [configuration, setConfiguration] = useState(project.defaults);
  const [recipe, setRecipe] = useState(project.recipe);
  const [limits, setLimits] = useState<SchedulingSettings>({ projectLimit: project.scheduling?.concurrency ?? 2, globalLimit: scheduling?.globalLimit ?? 4, providerLimits: scheduling?.providerLimits ?? {} });
  const name = (nameDraft ?? project.name).trim();
  const canRename = !busy && name.length > 0 && name.length <= MAX_PROJECT_NAME_LENGTH && name !== project.name;
  const valid = validScheduling(limits) && validRecipe(recipe) && !agentConfigurationIssue(providers, configuration);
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
      <h3>Default agent</h3>
      <p className="intro-copy">Boss conversations use these choices. Tasks inherit them unless you override them. Active runs keep the configuration they started with.</p>
      <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/>
      <ProviderConnections providers={providers} busy={busy} onRefresh={onRefresh}/>
      <ConcurrencyFields value={limits} onChange={setLimits}/>
      <details className="settings-disclosure"><summary>How this project runs</summary><RecipeEditor value={recipe} onChange={setRecipe}/></details>
      <UsagePanel title="Project usage" runs={projectRuns(project)} incompleteReason={project.archivedUsageError}/>
      <p className="field-note">Includes Boss conversations, planning, work, verification, integration, retries, and archived task runs.</p>
      <AccountAllowancePanel providers={providers} allowances={allowances} busy={busy} onRefresh={onRefresh}/>
      <div className="repository-info"><h3>Repository</h3><p className="mono">{project.repositoryPath}</p><div><span>Primary branch</span><strong>{project.primaryBranch}</strong></div><div><span>Working checkout</span><strong>{project.dirty ? 'Has local changes' : 'Clean'}</strong></div></div>
      {(onExport || onImport) && <section className="settings-section"><h3>Take your project with you</h3><p className="intro-copy">Export the project, conversations, task records, retained results, and history as a self-contained bundle. Import a bundle into an empty folder.</p><div className="portable-actions">{onExport && <button className="secondary-button" disabled={busy} onClick={onExport}><Icon name="folder" size={15}/> Export project</button>}{onImport && <button className="secondary-button" disabled={busy} onClick={onImport}>Import project</button>}</div></section>}
    </div>
    <div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || !valid} onClick={() => void onSave(configuration, limits, recipe)}>Save settings</button></div>
  </Modal>;
}
