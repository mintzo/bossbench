import React, { useState } from 'react';
import type { AgentConfig, ProjectRecipe, ProviderId, ProviderStatus, Snapshot } from '../../../contracts/src/index';
import { AgentFields } from './AgentFields';
import { ProviderConnections } from './ProviderConnections';
import { RecipeEditor, validRecipe } from './RecipeEditor';
import { Icon, Modal } from './primitives';

interface Props {
  providers: ProviderStatus[]; readiness?: Snapshot['readiness']; busy: boolean;
  chooseDirectory: () => Promise<string | null>; onConnect: (path: string, provider: ProviderId, recipe?: ProjectRecipe) => Promise<void>;
  onSample: (provider: ProviderId) => Promise<void>; onClose: () => void; onRefresh: () => void; onImport?: () => void;
}
export function ConnectProject({ providers, readiness, busy, chooseDirectory, onConnect, onSample, onClose, onRefresh, onImport }: Props) {
  const [path, setPath] = useState('');
  const [configuration, setConfiguration] = useState<AgentConfig>({ provider: providers.find(provider => provider.ready && provider.id !== 'fake')?.id || 'codex' });
  const [localError, setLocalError] = useState('');
  const [customRecipe, setCustomRecipe] = useState(false);
  const [recipe, setRecipe] = useState<ProjectRecipe>({ check: [] });
  return <Modal title="Connect a project" onClose={onClose}><div className="modal-body">
    <p className="intro-copy">Choose an existing Git repository and the agent you’d like to work with.</p>
    {readiness?.git && !readiness.git.ready && <div className="detail-error"><Icon name="alert"/><div><strong>Git needs setup</strong><p>{readiness.git.message || 'Install Git or the macOS command line tools, then refresh connections.'}</p><button className="text-button" onClick={onRefresh} disabled={busy}>Refresh connections</button></div></div>}
    <label className="field-label">Project folder</label><button className="folder-picker" onClick={async () => { try { const folder = await chooseDirectory(); if (folder) setPath(folder); } catch (error) { setLocalError(String(error)); } }}><Icon name="folder"/><span>{path || 'Choose a repository…'}</span><Icon name="chevron" size={16}/></button>
    {localError && <p role="alert" className="field-error">{localError}</p>}
    <AgentFields showModelOptions={false} providers={providers} value={configuration} onChange={setConfiguration}/>
    <ProviderConnections providers={providers} busy={busy} onRefresh={onRefresh}/>
    <label className="checkbox-label"><input type="checkbox" checked={customRecipe} onChange={event => setCustomRecipe(event.target.checked)}/> Set project run and check instructions now</label>
    {customRecipe && <RecipeEditor value={recipe} onChange={setRecipe}/>}
    <p className="field-note">You can update reusable instructions in Project settings. Task execution requires a working agent connection.</p>
    <div className="sample-option"><div><strong>Just looking around?</strong><p>Create a disposable sample project with a demo agent.</p></div><button className="text-button" disabled={busy} onClick={() => void onSample('fake')}>Try sample <Icon name="arrow" size={14}/></button></div>
    {onImport && <div className="sample-option"><div><strong>Have a project bundle?</strong><p>Restore its project records and retained history into an empty folder.</p></div><button className="text-button" disabled={busy} onClick={onImport}>Import project <Icon name="arrow" size={14}/></button></div>}
  </div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={!path || busy || readiness?.git.ready === false || (customRecipe && !validRecipe(recipe))} onClick={() => void onConnect(path, configuration.provider, customRecipe ? recipe : undefined)}>Connect project <Icon name="arrow" size={16}/></button></div></Modal>;
}
