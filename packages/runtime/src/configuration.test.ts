import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentConfig, AgentRunRequest, AppCommand, ProviderId, ProjectView, Task } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class ControlledProvider implements AgentAdapter {
  ready=true; hold?: 'boss'|'worker'; failWorker=false; requests:AgentRunRequest[]=[];private releases=new Set<()=>void>();private readonly fake=new FakeAdapter();
  constructor(readonly id:ProviderId){}
  async detect(){return {id:this.id,installed:true,ready:this.ready,version:'controlled-1',message:this.ready?'Ready':'Sign in again.'};}
  async resolveConfiguration(configuration:AgentConfig){return {configuration:{...configuration,model:configuration.model ?? `${this.id}-resolved`},providerVersion:'controlled-1'};}
  release(){this.hold=undefined;for(const release of this.releases)release();this.releases.clear();}
  async run(request:AgentRunRequest){
    this.requests.push(request);
    request.onEvent?.({type:'usage',usage:{status:'measured',inputTokens:10,outputTokens:2,totalTokens:12,measurementId:request.id,model:request.config.model}});
    request.onEvent?.({type:'usage',usage:{status:'measured',inputTokens:20,outputTokens:4,totalTokens:24,measurementId:request.id,model:request.config.model}});
    if(request.role===this.hold)await new Promise<void>((resolve,reject)=>{const done=()=>{request.signal?.removeEventListener('abort',abort);this.releases.delete(done);resolve();};const abort=()=>{this.releases.delete(done);reject(new Error('Stopped'));};this.releases.add(done);request.signal?.addEventListener('abort',abort,{once:true});if(request.signal?.aborted)abort();});
    if(request.role==='worker' && this.failWorker){this.ready=false;throw new Error('Authentication expired after the reported partial usage.');}
    const response=await this.fake.run(request);return {...response,actualConfiguration:request.config,providerVersion:'controlled-1'};
  }
}
async function eventually(predicate:()=>Promise<boolean>|boolean){const deadline=Date.now()+60000;while(!await predicate()){if(Date.now()>deadline)throw new Error('Expected provider state did not arrive.');await new Promise(resolve=>setTimeout(resolve,20));}}
describe('runtime configuration and partial usage',()=>{
  let directory:string,runtime:BossbenchRuntime,project:ProjectView,fake:ControlledProvider,codex:ControlledProvider;
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  async function current(id:string):Promise<Task>{return (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;}
  async function create(description:string,configuration?:AgentConfig){const snapshot=await send({type:'createTask',projectId:project.id,description,start:true,configuration});return snapshot.projects[0]!.tasks.find(task=>task.description===description)!;}
  beforeEach(async()=>{directory=await mkdtemp('/private/tmp/bossbench-runtime-config-');fake=new ControlledProvider('fake');codex=new ControlledProvider('codex');runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[fake,codex]});await runtime.initialize();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});});
  afterEach(async()=>{fake.release();codex.release();await runtime.shutdown();await rm(directory,{recursive:true,force:true});});
  it('bounds a never-resolving adapter without preventing startup or work with another provider',async()=>{
    await runtime.shutdown();const hung:AgentAdapter={id:'codex',detect:()=>new Promise(()=>undefined),accountAllowance:()=>new Promise(()=>undefined),run:async()=>{throw new Error('A timed-out provider must not run.');}};
    runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[new FakeAdapter(),hung],providerTimeoutMs:30});await runtime.initialize();const snapshot=await runtime.snapshot();
    expect(snapshot.providers.find(provider=>provider.id==='fake')!.ready).toBe(true);expect(snapshot.providers.find(provider=>provider.id==='codex')).toMatchObject({ready:false,message:expect.stringMatching(/did not respond/)});expect(snapshot.allowances!.find(item=>item.provider==='codex')).toMatchObject({status:'unavailable',message:expect.stringMatching(/did not respond/)});
    const task=await create('Prepare a nonvisual written report while another provider is unavailable.');await runtime.waitForIdle();expect((await current(task.id)).stage).toBe('results');await send({type:'refreshProviders'});expect((await runtime.snapshot()).providers.find(provider=>provider.id==='fake')!.ready).toBe(true);
  },120000);
  it('stops a ready preview on cancellation after its preparation job has settled',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[],preview:{command:'node',args:['server.mjs']}}});const task=await create('Prepare a nonvisual written report with an inspectable sample.');await runtime.waitForIdle();const ready=await current(task.id);expect(ready.stage).toBe('results');
    const url=await runtime.getPreviewUrl(project.id,task.id);expect((await fetch(url)).ok).toBe(true);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
    await send({type:'cancelTask',projectId:project.id,taskId:task.id});const cancelled=await current(task.id);expect(cancelled.stage).toBe('cancelled');expect(cancelled.execution).toBe('idle');expect(cancelled.result!.id).toBe(ready.result!.id);expect(cancelled.result!.preview!.status).toBe('stopped');await expect(fetch(url)).rejects.toThrow();
  },120000);
  it('retains cumulative partial usage after lost authentication and refuses a duplicate retry until refreshed',async()=>{
    fake.failWorker=true;const task=await create('Prepare a nonvisual written report after authentication loss.');await runtime.waitForIdle();
    const failed=await current(task.id);expect(failed.execution).toBe('blocked');const worker=failed.runs.find(run=>run.role==='worker')!;expect(worker.status).toBe('failed');expect(worker.usage).toMatchObject({status:'partial',inputTokens:20,outputTokens:4,totalTokens:24});
    expect(worker.requestedConfiguration).toEqual({provider:'fake'});expect(worker.configuration).toEqual({provider:'fake',model:'fake-resolved'});expect(worker.actualConfiguration).toBeUndefined();expect(failed.runs.find(run=>run.role==='boss')!.actualConfiguration).toEqual({provider:'fake',model:'fake-resolved'});expect(worker.providerVersion).toBe('controlled-1');
    await send({type:'refreshProviders'});await expect(send({type:'retryTask',projectId:project.id,taskId:task.id})).rejects.toThrow(/Sign in/);expect(fake.requests).toHaveLength(2);
    fake.ready=true;fake.failWorker=false;await send({type:'refreshProviders'});await send({type:'retryTask',projectId:project.id,taskId:task.id});await runtime.waitForIdle();const recovered=await current(task.id);expect(recovered.stage,recovered.intervention?.prompt).toBe('results');expect(recovered.runs.find(run=>run.id===worker.id)!.usage!.totalTokens).toBe(24);
  },120000);
  it('resolves new defaults for the next role without bypassing an occupied provider cap',async()=>{
    await send({type:'updateScheduling',projectId:project.id,projectLimit:2,globalLimit:4,providerLimits:{codex:1}});fake.hold='boss';codex.hold='worker';
    const inherited=await create('Prepare a nonvisual written report with inherited configuration.');await eventually(()=>fake.requests.some(request=>request.role==='boss'));
    const held=await create('Prepare a nonvisual written report on the occupied provider.',{provider:'codex'});await eventually(()=>codex.requests.some(request=>request.role==='worker'));
    await expect(send({type:'updateTaskConfiguration',projectId:project.id,taskId:inherited.id,configuration:{provider:'codex'}})).rejects.toThrow(/settle/);
    await send({type:'updateDefaults',projectId:project.id,configuration:{provider:'codex',model:'new-default'}});fake.release();await eventually(async()=>(await current(inherited.id)).execution==='blocked');
    expect((await current(inherited.id)).intervention!.prompt).toMatch(/provider.*slot/);expect(codex.requests.filter(request=>String(request.context?.description).includes('inherited'))).toHaveLength(0);
    codex.release();await runtime.waitForIdle();expect((await current(held.id)).stage).toBe('results');await send({type:'retryTask',projectId:project.id,taskId:inherited.id});await runtime.waitForIdle();const ready=await current(inherited.id);expect(ready.stage,ready.intervention?.prompt).toBe('results');expect(ready.runs[0]!.configuration.provider).toBe('fake');expect(ready.runs.at(-1)!.requestedConfiguration).toEqual({provider:'codex',model:'new-default'});
  },150000);
  it('persists role assignments and routes Boss, planning, coding, review, and integration independently', async () => {
    const boss = { provider: 'codex', model: 'conversation' } as const;
    const planning = { provider: 'codex', model: 'planner', effort: 'high' } as const;
    const coding = { provider: 'fake', model: 'worker' } as const;
    const agentOverrides = { boss, planning, coding };
    await send({ type: 'updateDefaults', projectId: project.id, configuration: { provider: 'fake' }, agentOverrides });
    await runtime.shutdown();
    runtime = new BossbenchRuntime({ dataDirectory: directory, adapters: [fake, codex] });
    await runtime.initialize();
    expect((await runtime.snapshot()).projects[0]!.agentOverrides).toEqual(agentOverrides);

    await send({ type: 'sendBossMessage', projectId: project.id, message: 'What is the project status?' });
    await runtime.waitForIdle();
    const turn = (await runtime.snapshot()).projects[0]!.conversation!.turns.at(-1)!;
    expect(turn).toMatchObject({ status: 'complete', configuration: boss });
    expect(codex.requests.find(request => request.context?.mode === 'project-chat')?.config).toEqual(boss);

    const task = await create('Add a green newsletter signup.');
    await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.runs.map(run => [run.role, run.requestedConfiguration])).toEqual([
      ['boss', planning], ['worker', coding], ['reviewer', planning],
    ]);
    await send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: ready.result!.id });
    await runtime.waitForIdle();
    const completed = await current(task.id);
    expect(completed.stage, completed.intervention?.prompt).toBe('complete');
    expect(completed.runs.find(run => run.role === 'integrator')?.requestedConfiguration).toEqual(coding);

    const custom = { provider: 'fake', model: 'task-override' } as const;
    const customTask = await create('Prepare a nonvisual written report with a task override.', custom);
    await runtime.waitForIdle();
    expect((await current(customTask.id)).runs.map(run => run.requestedConfiguration)).toEqual([custom, custom, custom]);

    const reset = await send({ type: 'updateDefaults', projectId: project.id, configuration: { provider: 'fake' }, agentOverrides: {} });
    expect(reset.projects[0]!.agentOverrides).toEqual({});
    const inherited = await create('Prepare a nonvisual written report using the shared default.');
    await runtime.waitForIdle();
    expect((await current(inherited.id)).runs.map(run => run.requestedConfiguration)).toEqual(Array(3).fill({ provider: 'fake' }));
  }, 150000);
  it('starts with the planning slot and waits for an occupied coding slot without blocking the task', async () => {
    await send({ type: 'updateScheduling', projectId: project.id, projectLimit: 2, globalLimit: 4, providerLimits: { codex: 1 } });
    await send({ type: 'updateDefaults', projectId: project.id, configuration: { provider: 'fake' }, agentOverrides: { coding: { provider: 'codex' } } });
    codex.hold = 'worker';
    await create('Prepare a nonvisual written report holding the coding slot.', { provider: 'codex' });
    await eventually(() => codex.requests.some(request => request.role === 'worker'));
    const task = await create('Prepare a nonvisual written report with distinct planning and coding agents.');
    await eventually(async () => (await runtime.snapshot()).projects[0]!.taskActivity?.[task.id]?.entries.some(entry => entry.label === 'Waiting for a codex agent slot') ?? false);
    expect((await current(task.id)).runs.map(run => run.role)).toEqual(['boss']);

    codex.release();
    await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.runs.map(run => [run.role, run.configuration.provider])).toEqual([
      ['boss', 'fake'], ['worker', 'codex'], ['reviewer', 'fake'],
    ]);
  }, 150000);
});
