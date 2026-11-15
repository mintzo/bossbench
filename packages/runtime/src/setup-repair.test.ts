import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, ProjectView, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { ProcessResources } from '../../processes/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { npmFixture } from '../test/npm-fixture.js';
import { BossbenchRuntime } from './index.js';
import { PreparationFailure } from './preparation.js';
import { recoveryFor } from './recovery.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
const identity=['-c','user.name=Setup fixture','-c','user.email=setup@example.test','-c','commit.gpgSign=false'];
class SetupProvider extends FakeAdapter {
  requests:AgentRunRequest[]=[];
  progress=false;needsInput=false;onRepair?: (request:AgentRunRequest)=>Promise<void>;
  override async run(request:AgentRunRequest) {
    this.requests.push(request);
    if(request.context?.mode==='setup-repair') {
      await this.onRepair?.(request);
      if(this.needsInput)return {text:'Need a dependency decision',structured:{status:'needs-input',summary:'The repair would change the supported database version.',question:'Which database version should this project support?'}};
      if(this.progress)await writeFile(join(request.cwd,'repair-progress.txt'),String(this.requests.length));
      if(await git(request.cwd,['status','--porcelain'])) {
        await git(request.cwd,['add','--all']);await git(request.cwd,[...identity,'commit','-m','Repair project setup']);
      }
      return {text:'Reviewed the setup repair',structured:{status:'repaired',summary:'Reviewed and committed the project setup repair.',question:null}};
    }
    return super.run(request);
  }
}

describe('automatic project setup repair',()=>{
  let root:string,runtime:BossbenchRuntime,provider:SetupProvider,project:ProjectView;
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  const current=async(id:string)=>(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;
  const repairs=()=>provider.requests.filter(request=>request.context?.mode==='setup-repair');
  const failure={command:'node',args:['-e',"throw new Error('setup fixture failure')"]};
  async function create(description='Prepare a nonvisual written report.'){const snapshot=await send({type:'createTask',projectId:project.id,description,start:true});const id=snapshot.projects[0]!.tasks.at(-1)!.id;await runtime.waitForIdle();return current(id);}
  async function restart(){await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();}
  beforeEach(async()=>{root=await mkdtemp('/private/tmp/bossbench-setup-repair-');provider=new SetupProvider();runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{dependencySetup:'manual',check:[],prepare:[failure]}});});
  afterEach(async()=>{vi.restoreAllMocks();await runtime.shutdown();await rm(root,{recursive:true,force:true});});

  it('refreshes a stale npm lockfile, reviews it with the worker, and verifies setup before continuing',async()=>{
    await npmFixture(project.repositoryPath);
    await mkdir(join(project.repositoryPath,'vendor','new-tool'));
    await writeFile(join(project.repositoryPath,'vendor','new-tool','package.json'),JSON.stringify({name:'new-tool',version:'1.0.0'}));
    const pkg=JSON.parse(await readFile(join(project.repositoryPath,'package.json'),'utf8'));pkg.devDependencies['new-tool']='file:vendor/new-tool';
    await writeFile(join(project.repositoryPath,'package.json'),JSON.stringify(pkg));
    await git(project.repositoryPath,['add','.']);await git(project.repositoryPath,[...identity,'commit','-m','Add a dependency without updating the lockfile']);
    const original=await git(project.repositoryPath,['rev-parse','HEAD']);const originalLock=await readFile(join(project.repositoryPath,'package-lock.json'),'utf8');
    const run=ProcessResources.prototype.run;const installs:string[][]=[];
    vi.spyOn(ProcessResources.prototype,'run').mockImplementation(async function(this:ProcessResources,options){
      if(options.command.command==='npm')installs.push(options.command.args);
      if(options.command.args.includes('--package-lock-only')) {
        const repairing=(await runtime.snapshot()).projects[0]!.tasks[0]!;
        expect(repairing.execution).toBe('running');expect(repairing.repair).toMatchObject({automatic:true,setup:{refreshNpmLockfile:true}});
      }
      return run.call(this,options);
    });
    provider.onRepair=async request=>{
      expect(request.context!.repair).toMatchObject({automatic:true,setup:{refreshNpmLockfile:true},failure:expect.stringContaining('in sync')});
      const lock=JSON.parse(await readFile(join(request.cwd,'package-lock.json'),'utf8'));expect(lock.packages['node_modules/new-tool']).toBeTruthy();
      await expect(readFile(join(request.cwd,'.setup-count'))).rejects.toMatchObject({code:'ENOENT'});
      expect(await git(request.cwd,['diff','--name-only'])).toBe('package-lock.json');
    };
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['--input-type=module','-e',"import tool from 'fixture-tool';if(tool!=='installed')throw new Error('dependency missing')"]}]}});
    const task=await create();expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.intervention).toBeUndefined();
    expect(repairs()).toHaveLength(1);expect(provider.requests.map(request=>request.context?.mode ?? request.role)).toEqual(['boss','setup-repair','worker','reviewer']);
    const cwd=repairs()[0]!.cwd;expect(provider.requests.every(request=>request.cwd===cwd)).toBe(true);
    expect(await readFile(join(cwd,'.setup-count'),'utf8')).toBe('installed\n');
    expect(installs.filter(args=>args[0]==='ci')).toHaveLength(2);
    expect(installs.find(args=>args.includes('--package-lock-only'))).toContain('--ignore-scripts');
    expect(task.result!.writtenResult).toContain('Project setup repairs:');expect(task.result!.checks.every(check=>check.status==='passed')).toBe(true);
    expect(await git(project.repositoryPath,['diff','--name-only',task.result!.baseCommit,task.result!.sourceCommit])).toBe('package-lock.json');
    expect(await git(project.repositoryPath,['rev-parse','HEAD'])).toBe(original);expect(await readFile(join(project.repositoryPath,'package-lock.json'),'utf8')).toBe(originalLock);
  },90000);

  it.each([false,true])('bounds unsuccessful setup repairs and preserves the budget across restart (source progress: %s)',async progress=>{
    provider.progress=progress;let task=await create();
    expect(task.execution).toBe('blocked');expect(task.automaticRepair).toMatchObject({attempts:0,kind:'setup',setup:{attempts:progress?2:1,stopped:progress?'limit':'stalled'}});
    expect(repairs()).toHaveLength(progress?2:1);expect(provider.requests.filter(request=>request.context?.mode!=='setup-repair').map(request=>request.role)).toEqual(['boss']);
    await restart();task=await current(task.id);
    await send({type:'resolveRecovery',projectId:project.id,taskId:task.id,interventionId:task.intervention!.id,action:'resume'});await runtime.waitForIdle();
    expect(repairs()).toHaveLength(progress?2:1);expect((await current(task.id)).execution).toBe('blocked');
  },90000);

  it('retains setup fixes when delegated tickets are assembled into the combined result',async()=>{
    provider.onRepair=request=>writeFile(join(request.cwd,'setup-ready.txt'),'setup fixed\n');
    await send({type:'updateRecipe',projectId:project.id,recipe:{dependencySetup:'manual',prepare:[{command:'node',args:['-e',"if(!require('node:fs').existsSync('setup-ready.txt'))throw new Error('setup fixture missing')"]}],check:[]}});
    const task=await create('Delegated demo: prepare alpha, beta, and combined.');
    const state=(await runtime.snapshot()).projects[0]!;
    expect(task.stage,JSON.stringify(state.tasks.map(item=>({title:item.title,error:item.intervention?.prompt})))).toBe('results');
    expect(task.childTaskIds).toHaveLength(3);expect(repairs()).toHaveLength(2);
    expect(await git(project.repositoryPath,['show',`${task.result!.sourceCommit}:setup-ready.txt`])).toBe('setup fixed');
    await expect(readFile(join(project.repositoryPath,'setup-ready.txt'))).rejects.toMatchObject({code:'ENOENT'});
  },120000);

  it('asks for a meaningful dependency decision and resumes with the supplied guidance',async()=>{
    provider.needsInput=true;let task=await create();expect(task.execution).toBe('blocked');expect(repairs()).toHaveLength(1);
    expect(task.intervention!.recovery!.guidance!.userRequest).toContain('database version');
    await restart();task=await current(task.id);provider.needsInput=false;
    provider.onRepair=async request=>{
      expect(request.context!.repair).toMatchObject({instructions:'Keep the existing database version.'});
      await writeFile(join(request.cwd,'fixed.txt'),'setup fixed');
    };
    await send({type:'updateRecipe',projectId:project.id,recipe:{dependencySetup:'manual',check:[],prepare:[{command:'node',args:['-e',"if(!require('node:fs').existsSync('fixed.txt'))throw new Error('missing setup fixture')"]}]}});
    await send({type:'resolveRecovery',projectId:project.id,taskId:task.id,interventionId:task.intervention!.id,action:'repair',instructions:'Keep the existing database version.'});await runtime.waitForIdle();
    task=await current(task.id);expect(task.stage,task.intervention?.prompt).toBe('results');expect(repairs()).toHaveLength(2);
  },90000);

  it('leaves authentication failures for the user without starting a repair worker',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{dependencySetup:'manual',check:[],prepare:[{command:'node',args:['-e',"console.error('npm warn EBADENGINE Unsupported engine\\nnpm error code E401\\nnpm error Unable to authenticate');process.exit(1)"]}]}});
    let task=await create();expect(task.execution).toBe('blocked');expect(provider.requests.map(request=>request.role)).toEqual(['boss']);expect(repairs()).toHaveLength(0);expect(task.intervention!.recovery!.actions).toEqual(['resume']);
    await restart();task=await current(task.id);expect(task.intervention!.recovery!.actions).toEqual(['resume']);
  },60000);

  it('keeps setup repair visible and cancellable before resuming the original task',async()=>{
    let repairing=false;
    provider.onRepair=async request=>{repairing=true;await new Promise<void>((_resolve,reject)=>{const abort=()=>reject(new Error('Run interrupted.'));request.signal!.addEventListener('abort',abort,{once:true});if(request.signal!.aborted)abort();});};
    const snapshot=await send({type:'createTask',projectId:project.id,description:'Prepare a nonvisual written report.',start:true});const id=snapshot.projects[0]!.tasks.at(-1)!.id;
    await vi.waitFor(()=>expect(repairing).toBe(true),{timeout:20000});
    const active=await current(id);expect(active.repair).toMatchObject({automatic:true,setup:{refreshNpmLockfile:false}});expect(active.attention).toBe('none');
    expect((await runtime.snapshot()).projects[0]!.taskActivity![id]!.entries.some(entry=>entry.label.startsWith('Fixing project setup'))).toBe(true);
    await send({type:'cancelTask',projectId:project.id,taskId:id});await runtime.waitForIdle();
    expect((await current(id)).stage).toBe('cancelled');expect(provider.requests).toHaveLength(2);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
  },60000);
});

describe('setup failure classification',()=>{
  it('distinguishes actual npm access/toolchain failures from engine warnings before a repairable error',()=>{
    for(const code of ['E401','E403','E404','EACCES','ENOTFOUND','ECONNRESET','EBADENGINE']) {
      const error=new PreparationFailure(`Project preparation failed. npm exited 1: npm warn EBADENGINE Unsupported engine\nnpm error code ${code}`, 'tree', {command:'npm',args:['ci']});
      expect(recoveryFor({} as Task,error.message,error).actions).toEqual(['resume']);
    }
    const repairable=new PreparationFailure('Project preparation failed. npm exited 1: npm warn EBADENGINE Unsupported engine\nnpm error code EUSAGE\nnpm error lockfile out of sync','tree',{command:'npm',args:['ci']});
    expect(recoveryFor({} as Task,repairable.message,repairable).actions).toContain('repair');
    const denied=new PreparationFailure('Project preparation failed. EPERM: operation not permitted, mkdir /restricted','tree',undefined);
    expect(recoveryFor({} as Task,denied.message,denied).actions).toEqual(['resume']);
  });
});
