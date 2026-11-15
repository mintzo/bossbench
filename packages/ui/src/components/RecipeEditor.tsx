import React from 'react';
import type { CommandSpec, ProjectRecipe } from '../../../contracts/src/index';
import { DEFAULT_COMMAND_TIMEOUT_MS, MAX_COMMAND_TIMEOUT_MS } from '../../../contracts/src/index';
import { Icon } from './primitives';

export function validRecipe(recipe: ProjectRecipe): boolean {
  const valid = (value: CommandSpec) => value.command.trim().length > 0 && value.command.length <= 4096 &&
    value.args.every(argument => typeof argument === 'string' && argument.length <= 8192);
  return validTimeout(recipe) && recipe.check.every(valid) && (recipe.prepare || []).every(valid) && (recipe.capture || []).every(valid) && (recipe.browserCheck || []).every(valid) && (!recipe.browserCheck?.length || !!recipe.preview) && (!recipe.preview || valid(recipe.preview)) &&
    (recipe.artifacts || []).every(path => path.length > 0 && !path.startsWith('/') && !path.includes('\\') && !path.split('/').some(part => !part || part === '..' || part === '.'));
}
function validTimeout(recipe:ProjectRecipe):boolean {
  const timeout = recipe.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  return Number.isInteger(timeout/60000) && timeout>=60000 && timeout<=MAX_COMMAND_TIMEOUT_MS;
}

function CommandFields({ value, onChange, onRemove, label }: {
  value: CommandSpec; onChange: (value: CommandSpec) => void; onRemove: () => void; label: string;
}) {
  return <div className="recipe-command">
    <div className="recipe-command-heading"><strong>{label}</strong><button type="button" className="icon-button" aria-label={`Remove ${label.toLowerCase()}`} onClick={onRemove}><Icon name="close" size={15}/></button></div>
    <div className="recipe-command-fields"><label>Program<input aria-label={`${label} program`} value={value.command} onChange={event => onChange({ ...value, command: event.target.value })} placeholder="npm"/></label>
      <label>Arguments<span className="field-note">One per line</span><textarea aria-label={`${label} arguments`} rows={2} value={value.args.join('\n')} onChange={event => onChange({ ...value, args: event.target.value ? event.target.value.split('\n') : [] })} placeholder={'run\ndev'}/></label></div>
  </div>;
}

export function RecipeEditor({ value, onChange }: { value: ProjectRecipe; onChange: (value: ProjectRecipe) => void }) {
  const commands = (kind: 'prepare' | 'check' | 'browserCheck' | 'capture', title: string) => {
    const items = value[kind] || [];
    return <section className="recipe-group"><div className="section-heading"><h4>{title}</h4><button type="button" className="text-button" onClick={() => onChange({ ...value, [kind]: [...items, { command: '', args: [] }] })}><Icon name="plus" size={13}/> Add command</button></div>
      {items.map((item, index) => <CommandFields key={index} label={`${title} ${index + 1}`} value={item} onChange={next => onChange({ ...value, [kind]: items.map((command, at) => at === index ? next : command) })} onRemove={() => onChange({ ...value, [kind]: items.filter((_command, at) => at !== index) })}/>)}
      {!items.length && <p className="field-note">{kind === 'check' ? 'No automated command configured. Each result still records the checks and evidence it provides.' : `No ${title.toLowerCase()} commands configured.`}</p>}
    </section>;
  };
  return <section className="settings-section recipe-editor"><h3>How this project runs</h3><p className="intro-copy">Reusable setup and verification instructions help each worker prepare a result you can use.</p>
    <label>Command timeout (minutes)<input aria-label="Command timeout (minutes)" type="number" min={1} max={MAX_COMMAND_TIMEOUT_MS/60000} step={1} value={value.commandTimeoutMs===0?'':(value.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS)/60000} onChange={event=>onChange({...value,commandTimeoutMs:Number(event.target.value)*60000})}/></label>
    <p className="field-note">Time allowed for each setup, verification, or evidence-capture command. Default: 30 minutes. Running commands keep their current limit.</p>
    {!validTimeout(value) && <p className="field-error">Choose a whole number from 1 to 120 minutes.</p>}
    <p className="field-note">When project setup or verification fails, the worker makes up to two repair attempts before asking for help.</p>
    <label className="checkbox-label"><input type="checkbox" checked={value.dependencySetup !== 'manual'} onChange={event => onChange({ ...value, dependencySetup: event.target.checked ? 'auto' : 'manual' })}/> Install npm dependencies automatically</label>
    <p className="field-note">Prepare each worktree before work begins. Existing installations are reused while dependencies and tools match. Use Prepare commands for other package managers or custom setup.</p>
    {commands('prepare', 'Prepare')}{commands('check', 'Verify')}{commands('browserCheck', 'Browser checks')}
    <p className="field-note">Bossbench runs browser checks locally against the web preview before review. Configure commands you trust to run on this computer. Each check receives BOSSBENCH_PREVIEW_URL and the assigned browser and temporary directories.</p>
    {!!value.browserCheck?.length && !value.preview && <p className="field-error">Add a web preview command for browser checks.</p>}
    {commands('capture', 'Capture evidence')}
    <section className="recipe-group"><div className="section-heading"><h4>Web preview</h4>{!value.preview && <button type="button" className="text-button" onClick={() => onChange({ ...value, preview: { command: '', args: [] } })}><Icon name="plus" size={13}/> Add preview</button>}</div>
      {value.preview ? <CommandFields label="Preview" value={value.preview} onChange={preview => onChange({ ...value, preview })} onRemove={() => { const { preview: _preview, ...rest } = value; onChange(rest); }}/> : <p className="field-note">Written results and retained artifacts work without a web preview.</p>}
    </section>
    <label className="resource-label">Retained result files<textarea aria-label="Retained result files" rows={3} placeholder={'reports/result.md\nscreenshots/preview.png'} value={(value.artifacts || []).join('\n')} onChange={event => onChange({ ...value, artifacts: event.target.value.split('\n').map(path => path.trim()).filter(Boolean) })}/></label>
    <p className="field-note">Project-relative files to retain with each result. One path per line; no wildcard patterns. Size limits are checked before results are retained.</p>
    <label className="resource-label">Inspection guidance<textarea aria-label="Inspection guidance" rows={3} value={value.inspection || ''} onChange={event => onChange({ ...value, inspection: event.target.value })} placeholder="What should someone try or look for when opening the result?"/></label>
    <p className="field-note">Programs run in the assigned project workspace. Preview servers receive an allocated PORT; use {'{port}'} in arguments when the program requires a port flag. Commands are executed directly; shell operators such as | and && are not interpreted.</p>
    {validTimeout(value) && !validRecipe(value) && <p className="field-error">Each command needs a program name and valid arguments. Check retained file paths and remove any empty commands before saving.</p>}
  </section>;
}
