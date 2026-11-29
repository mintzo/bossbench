import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateCommand } from '../../../apps/desktop/src/security.js';
import type { AgentRunRequest, AgentRunResponse, AppCommand, ProjectView, RecoveryAction, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { CommandTimeoutError, ProcessResources } from '../../processes/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { RecordsStore } from '../../records/src/index.js';
import { legacyUnavailable } from './workspaces.js';
import { BossbenchRuntime } from './index.js';
import { CheckFailure, ReviewFailure, recoveryFor } from './recovery.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
const identity=['-c','user.name=Recovery fixture','-c','user.email=fix@example.test','-c','commit.gpgSign=false'];
const reviewGuidance={issue:'The required repair fixture is missing.',userRequest:'Choose Continue with agent to create the missing fixture, or explain where it should come from.'};
const failingExample='After reload, the completed step is unchecked.';
async function repeatedPartialReview(request: AgentRunRequest): Promise<AgentRunResponse> {
  const previous=request.context?.previousFindings as unknown[];
  const issue=`Saved progress problem, example ${previous.length+1}`;
  const findings=[{id:'progress',criterion:1,status:previous.length?'partial':'new',issue,example:failingExample}];
  return {text:issue,structured:{passed:false,summary:issue,repairProgress:previous.length?'partial':null,findings,
    guidance:{resolution:'agent',issue,repairInstructions:`Repair variant ${previous.length+1}`,userRequest:null}}};
}
class RepairProvider extends FakeAdapter {
  requests:AgentRunRequest[]=[];fix=true;reviewFinding=false;progress=false;onRepair?: (request:AgentRunRequest)=>Promise<void>;
  reviewResolution?:'agent'|'user';
  assessment={status:'repair',summary:'Use a targeted fixture regression to repair the missing behavior.',instructions:'Create the missing fixed.txt fixture and rerun the unchanged required checks.',question:null as string|null};
  onReassessment?:(request:AgentRunRequest)=>Promise<void>;
  onReview?:(request:AgentRunRequest)=>Promise<AgentRunResponse>;
  override async run(request:AgentRunRequest): Promise<AgentRunResponse> {
    this.requests.push(request);
    if(request.role==='reviewer' && this.onReview)return this.onReview(request);
    if(request.context?.mode==='repair-reassessment') {
      await this.onReassessment?.(request);
      return {text:this.assessment.summary,structured:this.assessment};
    }
    if(request.context?.repair && ['worker','integrator'].includes(request.role)) {
      await this.onRepair?.(request);
      if(this.progress) {
        await writeFile(join(request.cwd,'progress.txt'),String(this.requests.length));await git(request.cwd,['add','progress.txt']);
        await git(request.cwd,[...identity,'commit',...(request.role==='integrator'?['--amend','--no-edit']:['-m','Try another repair'])]);
      }
      if(this.fix) {
      await writeFile(join(request.cwd,'fixed.txt'),'repaired');await git(request.cwd,['add','fixed.txt']);
      await git(request.cwd,[...identity,'commit',...(request.role==='integrator'?['--amend','--no-edit']:['-m','Repair reported failure'])]);
      }
      if(request.role==='integrator')return {text:'Repaired candidate',structured:{status:'integrated',commit:await git(request.cwd,['rev-parse','HEAD']),summary:'Repaired candidate',writtenResult:null,question:null}};
      if(!this.fix && request.context?.mode!=='setup-repair')return {text:'Repair was inconclusive',structured:{summary:'Repair was inconclusive',writtenResult:'The existing implementation is preserved; required verification must still pass.'}};
    }
    if(request.role==='reviewer' && this.reviewFinding && !await readFile(join(request.cwd,'fixed.txt')).catch(()=>undefined)) return {text:'Review needs a fix',structured:{passed:false,summary:this.reviewResolution?'The expected authentication repair is missing.':'The expected repair is missing.',guidance:this.reviewResolution?{issue:reviewGuidance.issue,resolution:this.reviewResolution,suggestedAnswers:this.reviewResolution==='user'?['Use the existing authentication provider.']:[],userRequest:this.reviewResolution==='user'?'Which authentication provider should this project use?':null,repairInstructions:this.reviewResolution==='agent'?'Create fixed.txt and verify the authentication regression.':null}:reviewGuidance}};
    return super.run(request);
  }
}
describe('actionable task recovery',()=>{
  let root:string,runtime:BossbenchRuntime,provider:RepairProvider,project:ProjectView;
  const send=(command:Input<AppCommand>)=>{
    const request={...command,commandId:randomUUID()};
    // Exercise the same command boundary as the recovery buttons in Electron.
    validateCommand(request);
    return runtime.command(request);
  };
  const current=async(id:string)=>(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;
  const count=(role:string)=>provider.requests.filter(request=>request.role===role).length;
  const check={command:'node',args:['-e',"if(!require('node:fs').existsSync('fixed.txt'))throw new Error('expected repair is missing')"]};
  async function create(description='Add a blue newsletter signup.'):Promise<Task>{const snapshot=await send({type:'createTask',projectId:project.id,description,start:true});const id=snapshot.projects[0]!.tasks.at(-1)!.id;await runtime.waitForIdle();return current(id);}
  async function resolve(task:Task,action:RecoveryAction,instructions?:string){await send({type:'resolveRecovery',projectId:project.id,taskId:task.id,interventionId:task.intervention!.id,action,instructions});await runtime.waitForIdle();return current(task.id);}
  async function restart(){await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();}
  beforeEach(async()=>{root=await mkdtemp('/private/tmp/bossbench-recovery-');provider=new RepairProvider();runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});});
  afterEach(async()=>{vi.restoreAllMocks();await runtime.shutdown();await rm(root,{recursive:true,force:true});});

  async function blockedReviewWorkspace() {
    provider.onReview = async request => {
      delete provider.onReview;
      await expect(git(request.cwd,['cherry-pick','HEAD'])).rejects.toThrow();
      await mkdir(join(await git(request.cwd,['rev-parse','--absolute-git-dir']), 'sequencer'));
      return {text:'A check is missing',structured:{passed:false,summary:'A check is missing',
        guidance:{resolution:'agent',issue:'A check is missing',repairInstructions:'Add the requested regression.',userRequest:null}}};
    };
    const task = await create();
    expect(task.intervention?.recovery).toMatchObject({kind:'workspace',actions:['rebuild-workspace','resume']});
    return {task, cwd:provider.requests.find(run=>run.role==='worker')!.cwd};
  }

  it('lets a blocked review repair continue from its checkpoint while preserving an ambiguous checkout', async () => {
    const {task,cwd} = await blockedReviewWorkspace();
    const checkpoint = await git(cwd,['rev-parse','HEAD']);
    const primary = await git(project.repositoryPath,['rev-parse','HEAD']);
    await writeFile(join(cwd,'draft.txt'),'unfinished work');
    await restart();
    expect(count('worker')).toBe(1);
    provider.onRepair = async request => {
      expect(request.cwd).not.toBe(cwd);
      expect(await git(request.cwd,['rev-parse','HEAD'])).toBe(checkpoint);
      expect(request.prompt).toContain('Add the requested regression.');
    };
    const resumed = await resolve(task,'rebuild-workspace');
    expect(resumed.stage,resumed.intervention?.prompt).toBe('results');
    expect(await readFile(join(cwd,'draft.txt'),'utf8')).toBe('unfinished work');
    expect(await git(cwd,['rev-parse','CHERRY_PICK_HEAD'])).toBe(checkpoint);
    expect(await git(project.repositoryPath,['rev-parse','HEAD'])).toBe(primary);
    expect(count('boss')).toBe(1);
    await expect(resolve(task,'rebuild-workspace')).rejects.toThrow(/no longer active/);
  },60000);

  it('resumes an older workspace blocker on launch with the original code repair instructions', async () => {
    const {task,cwd} = await blockedReviewWorkspace();
    await runtime.shutdown();
    await rm(join(await git(cwd,['rev-parse','--absolute-git-dir']),'sequencer'), {recursive:true});
    const store = new RecordsStore(project.repositoryPath,join(root,'records-fixture'));
    const record = (await store.load())!;
    const old = record.tasks.find(item=>item.id===task.id)!;
    old.stage = 'planning';
    old.repair = {id:randomUUID(),phase:'execution',failure:legacyUnavailable};
    old.intervention!.prompt = legacyUnavailable;
    old.intervention!.recovery = {kind:'blocked',summary:'Resolve the issue',details:legacyUnavailable,actions:['resume']};
    record.revision++;
    await store.save(record,'Simulate the previous recovery controls');
    runtime = new BossbenchRuntime({dataDirectory:root,adapters:[provider]});
    await runtime.initialize();
    await runtime.waitForIdle();
    const resumed = await current(task.id);
    expect(resumed.stage,resumed.intervention?.prompt).toBe('results');
    const worker = provider.requests.findLast(run=>run.role==='worker')!;
    expect(worker.cwd).toBe(cwd);
    expect(worker.context?.repair).toMatchObject({reviewIssue:'A check is missing',instructions:expect.stringContaining('Add the requested regression.')});
    expect(worker.prompt).not.toContain(legacyUnavailable);
    expect(count('worker')).toBe(2);
    expect(count('boss')).toBe(1);
  },60000);

  it('can restart the same task from its brief when the checkpoint record is unreadable', async () => {
    const {task,cwd} = await blockedReviewWorkspace();
    const record = join(root,'projects',project.id,'workspaces',task.id,'worker.json');
    await writeFile(record,'{partial write');
    await writeFile(join(cwd,'draft.txt'),'keep this draft');
    const resumed = await resolve(task,'rebuild-workspace');
    expect(resumed.stage,resumed.intervention?.prompt).toBe('results');
    expect(await readFile(join(cwd,'draft.txt'),'utf8')).toBe('keep this draft');
    expect(provider.requests.findLast(run=>run.role==='worker')?.cwd).not.toBe(cwd);
    expect(provider.requests.findLast(run=>run.role==='worker')?.prompt).toContain('Add the requested regression.');
    expect(count('boss')).toBe(1);
    expect(provider.requests.findLast(run=>run.role==='reviewer')?.context?.previousFindings).toMatchObject([{issue:'A check is missing'}]);
  },60000);

  it('automatically fixes failing checks using the existing plan and worktree, then verifies fresh code',async()=>{
    const run=ProcessResources.prototype.run,verified:string[]=[];
    vi.spyOn(ProcessResources.prototype,'run').mockImplementation(async function(this:ProcessResources,options){
      if(options.command.args.includes(check.args[1]!)) verified.push(await git(options.cwd,['rev-parse','HEAD']));
      return run.call(this,options);
    });
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    const task=await create();expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.intervention).toBeUndefined();
    const workers=provider.requests.filter(request=>request.role==='worker');
    expect(count('boss')).toBe(1);expect(workers).toHaveLength(2);expect(workers[1]!.cwd).toBe(workers[0]!.cwd);
    expect(workers[1]!.context!.repair).toMatchObject({automatic:true,failure:expect.stringContaining('expected repair is missing')});
    expect(workers[1]!.prompt).toContain('Do not disable, skip, or weaken');expect(verified).toHaveLength(2);expect(verified[0]).not.toBe(verified[1]);
    expect(task.result!.checks.every(item=>item.status==='passed')).toBe(true);expect(task.automaticRepair).toBeUndefined();
    expect(task.history.some(item=>item.message.includes('attempt 1 of 2'))).toBe(true);
  },60000);

  it('allows one Boss reassessment and at most four verification repairs across restart',async()=>{
    provider.fix=false;provider.progress=true;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    let task=await create();expect(task.execution).toBe('blocked');expect(count('worker')).toBe(5);
    expect(task.automaticRepair).toMatchObject({attempts:4,stopped:'limit',reassessment:{status:'repair'}});expect(task.intervention!.recovery!.actions).toContain('repair');
    await restart();task=await resolve(await current(task.id),'resume');
    expect(task.execution).toBe('blocked');expect(task.automaticRepair).toMatchObject({attempts:4,stopped:'limit'});expect(count('worker')).toBe(5);expect(count('boss')).toBe(2);
    expect(provider.requests.filter(request=>request.context?.mode==='repair-reassessment')).toHaveLength(1);
  },90000);

  it('keeps setup separate, then succeeds with the revised Boss approach in the saved worktree and plan',async()=>{
    provider.fix=false;provider.progress=true;
    const setup={command:'node',args:['-e',"if(!require('node:fs').existsSync('setup-ready.txt'))throw new Error('setup fixture missing')"]};
    provider.onRepair=async request=>{
      if(request.context?.mode==='setup-repair') {
        await writeFile(join(request.cwd,'setup-ready.txt'),'ready');await git(request.cwd,['add','setup-ready.txt']);await git(request.cwd,[...identity,'commit','-m','Fix setup']);
      }
    };
    provider.onReassessment=async request=>{
      const active=(await runtime.snapshot()).projects[0]!.tasks[0]!;
      expect(active.attention).toBe('none');expect(active.automaticRepair).toMatchObject({attempts:2,setup:{attempts:1},reassessment:{status:'running'}});
      expect(request.role).toBe('boss');expect(request.prompt).toContain('read-only');expect(request.prompt).toContain('configured project checks');
      expect((await runtime.snapshot()).projects[0]!.taskActivity![active.id]!.entries.some(entry=>entry.label==='Boss is reassessing the repair approach')).toBe(true);
      provider.fix=true;
    };
    await send({type:'updateRecipe',projectId:project.id,recipe:{prepare:[setup],check:[check]}});
    const task=await create();expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.intervention).toBeUndefined();
    const reassess=provider.requests.find(request=>request.context?.mode==='repair-reassessment')!;
    const worker=provider.requests.findLast(request=>request.role==='worker')!;
    expect(provider.requests.every(request=>request.cwd===worker.cwd)).toBe(true);
    expect(worker.context!.plan).toEqual(reassess.context!.plan);expect(task.plan).toEqual(reassess.context!.plan);
    expect(worker.context!.repair).toMatchObject({instructions:provider.assessment.instructions,automatic:true});
    expect(worker.prompt).toContain(provider.assessment.instructions);expect(task.result!.checks.every(check=>check.status==='passed')).toBe(true);
    expect(provider.requests.filter(request=>request.context?.mode==='setup-repair')).toHaveLength(1);
    expect(provider.requests.filter(request=>request.role==='worker' && request.context?.repair && request.context?.mode!=='setup-repair')).toHaveLength(3);
    expect(task.automaticRepair).toBeUndefined();
  },90000);

  it('asks immediately when review identifies real missing input, and retains the question across restart',async()=>{
    provider.reviewFinding=true;provider.reviewResolution='user';
    let task=await create();expect(task.execution).toBe('blocked');expect(count('worker')).toBe(1);expect(count('boss')).toBe(1);
    await expect(resolve(task,'defer-review')).rejects.toThrow(/not available/);
    await expect(resolve(task,'repair','   ')).rejects.toThrow(/Choose an answer/);
    expect(task.automaticRepair).toBeUndefined();expect(task.intervention!.recovery!.guidance).toMatchObject({resolution:'user',userRequest:'Which authentication provider should this project use?'});
    await restart();task=await current(task.id);
    const guidance = task.intervention!.recovery!.guidance!;
    expect(guidance.userRequest).toContain('authentication provider');
    expect(guidance.suggestedAnswers).toEqual(['Use the existing authentication provider.']);
    // The selected answer resolves the product decision. A newly failing, repairable check needs no second click.
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['-e',"if(!require('node:fs').existsSync('regression.txt'))throw new Error('Missing regression fixture')"]}]}});
    provider.onRepair = async request => {
      if (!(request.context?.repair as Task['repair'])?.automatic) return;
      provider.fix=false;
      await writeFile(join(request.cwd,'regression.txt'),'covered');
      await git(request.cwd,['add','regression.txt']);await git(request.cwd,[...identity,'commit','-m','Add the regression fixture']);
    };
    task=await resolve(task,'repair',guidance.suggestedAnswers![0]);
    expect(count('worker')).toBe(3);
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.answers.at(-1)).toMatchObject({answer:'Use the existing authentication provider.'});
    expect(provider.requests.findLast(run=>run.role==='reviewer')!.context!.previousFindings).toMatchObject([{issue:reviewGuidance.issue}]);
  },60000);

  it('keeps a real Boss question pending without more automatic attempts, then passes the answer to repair',async()=>{
    provider.fix=false;provider.progress=true;provider.assessment={...provider.assessment,status:'needs-input',summary:'A product decision is missing.',question:'Should signed-out users retain their draft?'};
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    let task=await create();expect(task.execution).toBe('blocked');expect(count('worker')).toBe(3);
    expect(task.intervention!.recovery!.guidance).toMatchObject({resolution:'user',userRequest:provider.assessment.question});
    await restart();task=await resolve(await current(task.id),'resume');
    expect(count('boss')).toBe(2);expect(count('worker')).toBe(3);expect(task.intervention!.recovery!.guidance!.userRequest).toBe(provider.assessment.question);
    provider.fix=true;task=await resolve(task,'repair','Discard the draft on logout.');
    expect(task.stage,task.intervention?.prompt).toBe('results');
    const request=provider.requests.findLast(request=>request.role==='worker')!;
    expect(request.context!.repair).toMatchObject({failure:expect.stringContaining('expected repair is missing'),instructions:expect.stringContaining('Discard the draft')});
    expect(task.answers.at(-1)).toEqual({question:provider.assessment.question,answer:'Discard the draft on logout.'});
  },90000);

  it('does not repeat a Boss assessment interrupted by shutdown',async()=>{
    provider.fix=false;provider.progress=true;let assessing=false;
    provider.onReassessment=async request=>{assessing=true;await new Promise<void>((_resolve,reject)=>{const abort=()=>reject(new Error('Run interrupted.'));request.signal!.addEventListener('abort',abort,{once:true});if(request.signal!.aborted)abort();});};
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    const snapshot=await send({type:'createTask',projectId:project.id,description:'Add a blue newsletter signup.',start:true});const taskId=snapshot.projects[0]!.tasks.at(-1)!.id;
    await vi.waitFor(()=>expect(assessing).toBe(true),{timeout:40000});
    await restart();const task=await resolve(await current(taskId),'resume');
    expect(task.execution).toBe('blocked');expect(task.intervention!.recovery!.guidance!.issue).toContain('interrupted');
    expect(count('boss')).toBe(2);expect(count('worker')).toBe(3);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
  },90000);

  it('stops early when a repair makes no code progress and supports cancellation during repair',async()=>{
    provider.fix=false;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    const stalled=await create();await expect(resolve(stalled,'defer-review')).rejects.toThrow(/not available/);expect(stalled.automaticRepair).toMatchObject({attempts:1,stopped:'stalled'});expect(count('worker')).toBe(2);
    let started=false;
    provider.onRepair=async request=>{started=true;await new Promise<void>((_resolve,reject)=>{const abort=()=>reject(new Error('Run interrupted.'));request.signal?.addEventListener('abort',abort,{once:true});if(request.signal?.aborted)abort();});};
    const snapshot=await send({type:'createTask',projectId:project.id,description:'Add another blue signup.',start:true});const id=snapshot.projects[0]!.tasks.at(-1)!.id;
    await vi.waitFor(()=>expect(started).toBe(true),{timeout:20000});
    await send({type:'cancelTask',projectId:project.id,taskId:id});await runtime.waitForIdle();
    const cancelled=await current(id);expect(cancelled.stage).toBe('cancelled');expect(cancelled.intervention).toBeUndefined();expect(count('worker')).toBe(4);
  },60000);

  it('persists the project timeout and applies it to setup, checks, captures, and integration',async()=>{
    const run=ProcessResources.prototype.run,observed:{command:string;timeoutMs?:number}[]=[];
    vi.spyOn(ProcessResources.prototype,'run').mockImplementation(function(this:ProcessResources,options){
      observed.push({command:options.command.args.join(' '),timeoutMs:options.timeoutMs});return run.call(this,options);
    });
    const command=(name:string)=>({command:'node',args:['-e',`console.log('${name}')`]});
    await send({type:'updateRecipe',projectId:project.id,recipe:{commandTimeoutMs:10*60_000,prepare:[command('prepare-budget')],check:[command('check-budget')],capture:[command('capture-budget')]}});
    await restart();expect((await runtime.snapshot()).projects[0]!.recipe.commandTimeoutMs).toBe(10*60_000);
    let task=await create();expect(task.stage,task.intervention?.prompt).toBe('results');
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);expect(task.stage,task.intervention?.prompt).toBe('complete');
    const commands=observed.filter(item=>item.command.includes('-budget'));
    expect(commands.filter(item=>item.command.includes('check-budget'))).toHaveLength(2);
    for(const name of ['prepare-budget','check-budget','capture-budget'])expect(commands.some(item=>item.command.includes(name))).toBe(true);
    expect(commands.every(item=>item.timeoutMs===10*60_000)).toBe(true);
    for(const request of provider.requests.filter(item=>['worker','integrator'].includes(item.role)))expect(request.context!.commandTimeoutMs).toBe(10*60_000);
  },60000);

  it('does not launch a repair when process shutdown cannot be confirmed',async()=>{
    const release=ProcessResources.prototype.release;
    vi.spyOn(ProcessResources.prototype,'release').mockImplementationOnce(async function(this:ProcessResources,leaseId){await release.call(this,leaseId);throw new Error('Shutdown confirmation unavailable');});
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    const task=await create();expect(task.execution).toBe('blocked');expect(count('worker')).toBe(1);expect(task.automaticRepair).toBeUndefined();
    expect(task.intervention!.recovery!.actions).toEqual(['resume']);
  },60000);

  it('offers a timeout fix across restart and resumes saved checks without another worker',async()=>{
    const run=ProcessResources.prototype.run;let timedOut=true;provider.fix=false;
    vi.spyOn(ProcessResources.prototype,'run').mockImplementation(function(this:ProcessResources,options){
      if(options.command.args.includes("console.log('timeout fixture')") && timedOut){return Promise.reject(new CommandTimeoutError('Command timed out after 120s: npm run test',120_000));}
      return run.call(this,options);
    });
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['-e',"console.log('timeout fixture')"]}]}});
    let task=await create();const intervention=task.intervention!;
    expect(intervention.recovery).toMatchObject({kind:'timeout',nextTimeoutMs:30*60_000,actions:['extend-timeout','repair','resume']});
    await restart();task=await current(task.id);expect(task.intervention!.id).toBe(intervention.id);
    timedOut=false;task=await resolve(task,'extend-timeout');expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.commandTimeoutMs).toBe(30*60_000);expect(count('worker')).toBe(2);expect(count('boss')).toBe(1);
    await expect(send({type:'resolveRecovery',projectId:project.id,taskId:task.id,interventionId:intervention.id,action:'repair'})).rejects.toThrow(/no longer active/);
    await send({type:'updateRecipe',projectId:project.id,recipe:{commandTimeoutMs:600_000,check:[]}});
    expect((await current(task.id)).commandTimeoutMs).toBeUndefined();
  },60000);

  it('repairs failed checks in the same worktree with the saved plan and supplied guidance',async()=>{
    provider.fix=false;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    let task=await create();expect(task.intervention!.recovery!.kind).toBe('checks');const cwd=provider.requests.find(request=>request.role==='worker')!.cwd;
    await restart();provider.fix=true;task=await resolve(await current(task.id),'repair','Create the missing fixture without weakening checks.');
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('boss')).toBe(1);expect(count('worker')).toBe(3);
    const repair=provider.requests.findLast(request=>request.role==='worker')!;expect(repair.cwd).toBe(cwd);expect(repair.context!.repair).toMatchObject({instructions:'Create the missing fixture without weakening checks.',failure:expect.stringContaining('expected repair is missing')});
    expect(repair.prompt).toContain('Do not disable, skip, or weaken');expect(task.result!.checks.every(item=>item.status==='passed')).toBe(true);expect(task.repair).toBeUndefined();
    // Check failures have no reviewer guidance object; the owner's reply must
    // still be durable once task.repair is cleared on success.
    expect(task.answers).toContainEqual(expect.objectContaining({answer:'Create the missing fixture without weakening checks.'}));
    await restart();expect((await current(task.id)).answers).toEqual(task.answers);
  },60000);

  it('returns to a fresh fix prompt after an unsuccessful repair without looping',async()=>{
    provider.fix=false;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[check]}});
    let task=await create();const previous=task.intervention!.id;task=await resolve(task,'repair');
    expect(task.execution).toBe('blocked');expect(task.intervention!.id).not.toBe(previous);expect(task.intervention!.recovery!.actions).toContain('repair');expect(count('worker')).toBe(3);expect(count('boss')).toBe(1);
    await runtime.waitForIdle();expect(count('worker')).toBe(3);
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});task=await resolve(task,'resume');
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('worker')).toBe(3);
  },60000);

  it('automatically repairs setup before implementing the saved task plan',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{prepare:[check],check:[check]}});
    const task=await create();expect(task.intervention).toBeUndefined();
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('worker')).toBe(2);
    expect(provider.requests[0]!.role).toBe('boss');expect(provider.requests[1]!.context?.mode).toBe('setup-repair');
  },60000);

  it('automatically repairs review findings and runs a fresh review',async()=>{
    provider.reviewFinding=true;provider.reviewResolution='agent';const task=await create();expect(task.intervention).toBeUndefined();
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('boss')).toBe(1);expect(count('reviewer')).toBe(2);
    expect(provider.requests.findLast(request=>request.role==='worker')!.context!.repair).toMatchObject({instructions:'Create fixed.txt and verify the authentication regression.'});
  },60000);

  it('continues past four verified review repairs and compares each fix with its reviewed revision',async()=>{
    provider.fix=false;
    const findings=['autosave','svg','xhtml','template','encoding'];
    provider.onRepair=async request=>{
      const repair=request.context!.repair as NonNullable<Task['repair']>;
      const name=findings.find(name=>repair.instructions?.includes(`[${name}]`));
      if (!name) throw new Error('The worker did not receive the open finding ID.');
      expect(repair.instructions).toContain(`The ${name} fixture is missing.`);
      await writeFile(join(request.cwd,name),'fixed');await git(request.cwd,['add',name]);
      await git(request.cwd,[...identity,'commit','-m',`Fix ${name}`]);
    };
    provider.onReview=async request=>{
      const prior=request.context!.previousFindings as {issue:string;sourceCommit:string}[];
      if(prior.length) {
        const last=prior.at(-1)!;
        const range=`${last.sourceCommit}..${request.context!.sourceCommit}`;
        expect(request.prompt).toContain(`git diff ${range}`);
        expect(request.prompt).toContain('+fixed');
        expect(await git(request.cwd,['diff','--name-only',range])).toBe(findings[prior.length-1]);
        expect(last.issue).toBe(`Broken ${findings[prior.length-1]}`);
      } else expect(request.prompt).toContain('Compare the ticket delta');
      const name=findings[prior.length];
      const fixed=findings[prior.length-1];
      return {text:'review',structured:{passed:!name,summary:name?`Missing ${name}`:'Verified all fixes',
        findings:[
          ...(fixed?[{id:fixed,criterion:1,status:'resolved',issue:`Broken ${fixed}`,example:`${fixed} now contains the expected content.`}]:[]),
          ...(name?[{id:name,criterion:1,status:'new',issue:`Broken ${name}`,example:`The ${name} fixture is missing.`}]:[]),
        ],
        repairProgress:prior.length?'resolved':null,
        guidance:name?{resolution:'agent',issue:`Broken ${name}`,repairInstructions:`Repair ${name}.`,userRequest:null}:null}};
    };
    const task=await create();
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('worker')).toBe(6);expect(count('reviewer')).toBe(6);
    expect(count('boss')).toBe(1);expect(task.history.some(entry=>entry.message.includes('repair 5. Broken encoding'))).toBe(true);
  },90000);

  it('reassesses two partial reviews before another worker and stops a persistent criterion across restart',async()=>{
    provider.fix=false;provider.progress=true;
    const completionTest='Complete the step, refresh its title, reload and verify that the same ID is checked.';
    provider.onReview=repeatedPartialReview;
    provider.onReassessment=async request=>{
      expect(count('worker')).toBe(3);
      expect(request.context?.previousFindings).toHaveLength(3);
      Object.assign(provider.assessment,{completionTest});
    };
    let task=await create();
    expect(task.execution).toBe('blocked');
    expect(task.intervention?.recovery?.reviewFinding?.items?.[0]).toMatchObject({id:'progress',example:failingExample});
    expect(count('worker')).toBe(5);expect(count('reviewer')).toBe(5);expect(count('boss')).toBe(2);
    const repairs=provider.requests.filter(request=>request.role==='worker');
    expect(repairs[3]!.prompt).toContain(completionTest);
    expect(repairs[3]!.prompt).toContain(failingExample);
    expect(repairs[4]!.prompt).toContain(completionTest);
    // Upgrade a review that was already waiting with the two legacy buttons.
    await runtime.shutdown();
    const store = new RecordsStore(project.repositoryPath, join(root,'records-fixture'));
    const record = (await store.load())!;
    record.tasks.find(item=>item.id===task.id)!.intervention!.recovery!.actions = ['repair','resume'];
    record.revision++;
    await store.save(record,'Retain a review created before deferrals');
    runtime = new BossbenchRuntime({dataDirectory:root,adapters:[provider]});
    await runtime.initialize();
    task=await current(task.id);
    expect(task.automaticRepair?.review?.findings[2]?.reassessment).toMatchObject({status:'repair',criteria:[1],completionTest});
    expect(task.automaticRepair?.review?.exhausted).toBe(true);
    expect(task.automaticRepair?.attempts).toBe(0);
    const review = task.intervention!.recovery!;
    expect(review.actions).toContain('defer-review');
    task = await resolve(task,'defer-review');
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(task.result!.sourceCommit).toBe(review.reviewFinding!.sourceCommit);
    expect(task.result!.deferredReview?.finding).toMatchObject({issue:review.guidance!.issue,items:review.reviewFinding!.items});
    expect(task.result!.writtenResult).toContain(review.guidance!.issue);
    expect(task.result!.checks.at(-1)).toMatchObject({command:'Independent agent review',status:'failed',output:task.result!.deferredReview!.report});
    expect(task.decision).toBe('none');
    expect(task.acceptedResultId).toBeUndefined();
    expect(count('worker')).toBe(5);
    expect(count('reviewer')).toBe(5);
    await restart();
    expect((await current(task.id)).result!.deferredReview).toEqual(task.result!.deferredReview);
  },90000);

  it('keeps a review repair paused when Boss omits the completion test, including after resume',async()=>{
    provider.fix=false;provider.progress=true;provider.onReview=repeatedPartialReview;
    let task=await create();
    expect(task.execution).toBe('blocked');expect(task.intervention?.prompt).toContain('concrete completion test');
    await restart();task=await resolve(await current(task.id),'resume');
    expect(task.execution).toBe('blocked');expect(count('boss')).toBe(2);expect(count('worker')).toBe(3);
  },90000);

  it('pauses on a reworded unresolved finding despite a new commit and preserves the diagnosis on restart',async()=>{
    provider.fix=false;provider.progress=true;
    provider.onReview=async request=>{
      const followup=(request.context!.previousFindings as unknown[]).length>0;
      return {text:'review',structured:{passed:false,summary:'Confirmed missing data.',repairProgress:followup?'stalled':null,
        guidance:{resolution:'agent',issue:followup?'The saved title is still empty.':'The title is lost on save.',repairInstructions:'Persist the title.',userRequest:null}}};
    };
    let task=await create();expect(task.execution).toBe('blocked');expect(count('worker')).toBe(2);
    await restart();task=await current(task.id);
    expect(task.automaticRepair?.review?.stalled).toBe(true);
    expect(task.intervention?.recovery?.guidance?.issue).toBe('The saved title is still empty.');
    expect(count('worker')).toBe(2);
    // A recipe change invalidates the cached verification. The old decision cannot defer the new review.
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['-e','process.exit(0)']}]}});
    provider.onReview = async () => ({text:'Input needed',structured:{passed:false,summary:'A new decision.',
      guidance:{resolution:'user',issue:'Two title sources disagree.',userRequest:'Which stored title takes precedence?',repairInstructions:null}}});
    task=await resolve(task,'defer-review');
    expect(task.intervention?.recovery?.guidance?.userRequest).toBe('Which stored title takes precedence?');
    expect(task.result).toBeUndefined();
    expect(task.automaticRepair?.deferredReview).toBeUndefined();
  },60000);

  it('rechecks an integration review repair against the failed candidate and requires acceptance of the revision',async()=>{
    let failedCandidate:string|undefined;
    provider.onReview=async request=>{
      if(request.context?.expectedBase) {
        failedCandidate=String(request.context.sourceCommit);
        return {text:'review',structured:{passed:false,summary:'A compatibility fixture is missing.',repairProgress:null,
          guidance:{resolution:'agent',issue:'The new primary needs a compatibility fixture.',repairInstructions:'Add fixed.txt.',userRequest:null}}};
      }
      if(failedCandidate)expect(request.prompt).toContain(`git diff ${failedCandidate}..${request.context!.sourceCommit}`);
      return {text:'verified',structured:{passed:true,summary:'Fixture verified.',repairProgress:failedCandidate?'resolved':null,guidance:null}};
    };
    let task=await create();const original=task.result!.id;
    await writeFile(join(project.repositoryPath,'advance.txt'),'Independent primary change');
    await git(project.repositoryPath,['add','advance.txt']);await git(project.repositoryPath,[...identity,'commit','-m','Advance primary']);
    const primary=await git(project.repositoryPath,['rev-parse','HEAD']);
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:original});await runtime.waitForIdle();
    task=await current(task.id);
    expect(failedCandidate).toBeTruthy();expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.result!.id).not.toBe(original);
    expect(task.acceptedResultId).toBeUndefined();expect(count('integrator')).toBe(2);
    expect(await git(project.repositoryPath,['rev-parse','HEAD'])).toBe(primary);
  },90000);

  it('repairs on the saved base and plan after primary advances, then applies onto the latest primary',async()=>{
    provider.reviewFinding=true;provider.fix=false;
    const originalBase=await git(project.repositoryPath,['rev-parse','main']);
    let task=await create();expect(task.execution).toBe('blocked');
    expect(task.intervention!.recovery!.guidance).toEqual(reviewGuidance);
    const reviewers=count('reviewer'),workers=count('worker'),plan=structuredClone(task.plan);
    const cwd=provider.requests.findLast(request=>request.role==='worker')!.cwd;
    const savedHead=await git(cwd,['rev-parse','HEAD']);
    await writeFile(join(cwd,'draft.txt'),'Preserve this unfinished repair.');await git(cwd,['add','draft.txt']);
    await writeFile(join(project.repositoryPath,'external.txt'),'Independent main changes.');
    await git(project.repositoryPath,['add','external.txt']);await git(project.repositoryPath,[...identity,'commit','-m','Advance main while the ticket is blocked']);
    const advanced=await git(project.repositoryPath,['rev-parse','main']);
    await writeFile(join(project.repositoryPath,'local-notes.txt'),'Uncommitted primary notes.');
    await restart();task=await current(task.id);
    expect(task.intervention!.recovery!.guidance).toEqual(reviewGuidance);
    expect(count('reviewer')).toBe(reviewers);
    provider.onRepair=async request=>{
      expect(request.cwd).toBe(cwd);expect(request.context!.plan).toEqual(plan);
      expect(await git(cwd,['rev-parse','HEAD'])).toBe(savedHead);
      expect(await readFile(join(cwd,'draft.txt'),'utf8')).toBe('Preserve this unfinished repair.');
      expect(await git(cwd,['diff','--cached','--name-only'])).toBe('draft.txt');
      await expect(readFile(join(cwd,'external.txt'))).rejects.toThrow();
      await git(cwd,[...identity,'commit','-m','Finish the saved draft']);
    };
    provider.fix=true;task=await resolve(task,'repair','Create fixed.txt using the existing fixture format.');
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(task.result).toMatchObject({baseCommit:originalBase,primaryBaseCommit:originalBase});
    expect(count('boss')).toBe(1);expect(count('worker')).toBe(workers+1);
    expect(task.answers).toContainEqual({question:reviewGuidance.userRequest,answer:'Create fixed.txt using the existing fixture format.'});
    const worker=provider.requests.findLast(request=>request.role==='worker')!;
    expect(worker.context!.repair).toMatchObject({instructions:'Create fixed.txt using the existing fixture format.'});
    expect(worker.context!.answers).toEqual(task.answers);
    expect(count('reviewer')).toBe(reviewers+1);
    expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(advanced);
    expect(await readFile(join(project.repositoryPath,'local-notes.txt'),'utf8')).toBe('Uncommitted primary notes.');
    // Advance once more after result preparation: application must use this latest revision.
    await rm(join(project.repositoryPath,'local-notes.txt'));
    await writeFile(join(project.repositoryPath,'newer.txt'),'More independent main changes.');
    await git(project.repositoryPath,['add','newer.txt']);await git(project.repositoryPath,[...identity,'commit','-m','Advance main before accepting']);
    const latest=await git(project.repositoryPath,['rev-parse','main']);
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);
    expect(task.stage,task.intervention?.prompt).toBe('complete');
    const integration=provider.requests.findLast(request=>request.role==='integrator')!;
    expect(integration.cwd).not.toBe(cwd);expect(integration.context!.expectedBase).toBe(latest);
    expect(await git(project.repositoryPath,['rev-parse','main^'])).toBe(latest);
    expect(await readFile(join(project.repositoryPath,'external.txt'),'utf8')).toBe('Independent main changes.');
    expect(await readFile(join(project.repositoryPath,'newer.txt'),'utf8')).toBe('More independent main changes.');
    expect(await readFile(join(project.repositoryPath,'draft.txt'),'utf8')).toBe('Preserve this unfinished repair.');
    expect(await readFile(join(project.repositoryPath,'fixed.txt'),'utf8')).toBe('repaired');
    expect(task.operation!.checks.every(check=>check.status==='passed')).toBe(true);
    expect(count('reviewer')).toBe(reviewers+2);
  },90000);

  it.each([{automatic:true,setup:false,reassess:false},{automatic:false,setup:false,reassess:false},{automatic:true,setup:true,reassess:false},{automatic:true,setup:false,reassess:true}])('requires fresh acceptance when an integration repair changes the accepted delta (automatic: $automatic, setup: $setup, reassess: $reassess)',async({automatic,setup,reassess})=>{
    provider.fix=automatic;const gate=join(root,'integration-only');
    const guarded={command:'node',args:['-e',`const fs=require('node:fs');if(fs.existsSync(${JSON.stringify(gate)})&&fs.readFileSync('index.html','utf8').includes('data-bossbench-result')&&!fs.existsSync('fixed.txt'))throw new Error('integration requires repair');`]};
    await send({type:'updateRecipe',projectId:project.id,recipe:setup?{prepare:[guarded],check:[]}:{check:[guarded]}});
    let task=await create();const accepted=task.result!.id;const primary=await git(project.repositoryPath,['rev-parse','main']);await writeFile(gate,'yes');
    if(reassess) {provider.fix=false;provider.progress=true;provider.onReassessment=async request=>{expect(request.context!.repair).toMatchObject({phase:'integration'});provider.fix=true;};}
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:accepted});await runtime.waitForIdle();task=await current(task.id);
    if(!automatic) {expect(task.intervention!.recovery!.kind).toBe('checks');const prompt=task.intervention!.id;
    await restart();task=await current(task.id);expect(task.intervention!.id).toBe(prompt);expect(task.intervention!.recovery!.kind).toBe('checks');
    await expect(send({type:'complete',projectId:project.id,taskId:task.id,resultId:accepted})).rejects.toThrow(/Resolve the current task issue/);
    provider.fix=true;task=await resolve(task,'repair');}
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.result!.id).not.toBe(accepted);expect(task.acceptedResultId).toBeUndefined();expect(task.operation).toBeUndefined();
    expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(primary);expect(count('integrator')).toBe(reassess?4:automatic?2:3);
    if(reassess)expect(provider.requests.filter(request=>request.context?.mode==='repair-reassessment')).toHaveLength(1);
  },90000);
});

describe('recovery choices',()=>{
  const task={stage:'validation'} as Task;
  it('retains review guidance without letting it grant recovery actions',()=>{
    const message='Integrated result needs changes: Sandbox permission is missing.';
    const recovery=recoveryFor(task,message,new ReviewFailure(message,'tree',undefined,reviewGuidance));
    expect(recovery.guidance).toEqual(reviewGuidance);expect(recovery.actions).toEqual(['resume']);
  });
  it('bounds timeout increases and does not treat test output as a permissions failure',()=>{
    expect(recoveryFor(task,'Required checks failed. Command timed out after 1800s: npm test\npermission sandbox tests').nextTimeoutMs).toBe(3600_000);
    expect(recoveryFor(task,'Command timed out after 7200s: npm test').actions).not.toContain('extend-timeout');
    const message='Required checks failed. Assertion expected "Command timed out"';
    expect(recoveryFor(task,message,new CheckFailure(message,[{command:'npm test',status:'failed',output:message}])).kind).toBe('checks');
  });
  it('offers manual recovery for authentication, process ownership, and applied changes',()=>{
    for(const text of ['Authentication expired','A previous process is still running','Your checkout has uncommitted changes'])expect(recoveryFor(task,text).actions).toEqual(['resume']);
    expect(recoveryFor({...task,operation:{appliedCommit:'a'.repeat(40)}} as Task,'Required checks failed.').actions).toEqual(['resume']);
  });
});
