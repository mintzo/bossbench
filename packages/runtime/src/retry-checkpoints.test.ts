import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, CommandSpec, ProjectView, RunRole, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
const identity = ['-c','user.name=Retry fixture','-c','user.email=retry@example.test','-c','commit.gpgSign=false'];
class RetryProvider extends FakeAdapter {
  readonly supportsWorkerSessions = true;
  requests: AgentRunRequest[] = [];
  failReview = false;
  partialWorker = false;
  holdWorker = false;
  serialPlan = false;
  override async run(request:AgentRunRequest) {
    this.requests.push(request);
    if(request.role==='worker') await request.onSession?.(request.session ?? {id:randomUUID()});
    if(request.role==='worker' && this.holdWorker) await new Promise<void>((_,reject)=>{
      const stop=()=>reject(new Error('Worker interrupted by shutdown'));
      if(request.signal?.aborted)stop();else request.signal?.addEventListener('abort',stop,{once:true});
    });
    if(request.role==='boss' && this.serialPlan) {
      const tickets=['state','menu','tests'].map((key,index)=>({key,title:key,description:key,steps:[`Complete ${key}`],acceptanceCriteria:[`${key} works`],dependsOn:index ? [['state','menu'][index-1]!] : [],resources:[]}));
      const structured={title:'Written report',summary:'Prepare the written assessment',steps:['Inspect and write'],acceptanceCriteria:['Explain the sample'],question:null,tickets};
      return {text:JSON.stringify(structured),structured};
    }
    if (request.role === 'reviewer' && this.failReview) throw new Error('Reviewer connection lost');
    if (request.role === 'worker' && this.partialWorker) {
      this.partialWorker = false;
      await writeFile(join(request.cwd,'partial.txt'),'Keep the interrupted implementation.\n');
      throw new Error('Worker connection lost after writing files');
    }
    if (request.role === 'worker' && this.requests.some(previous => previous.role === 'worker' && previous !== request)) {
      const partial = await readFile(join(request.cwd,'partial.txt'),'utf8').catch(() => undefined);
      if (partial) { await git(request.cwd,['add','partial.txt']); await git(request.cwd,[...identity,'commit','-m','Finish interrupted implementation']); }
    }
    // Simulate a worker reconciling this fixture's generated capture output;
    // verification will regenerate it rather than committing evidence as code.
    if(request.role==='worker' && String((request.context?.repair as Task['repair'])?.failure).includes('Evidence capture failed')) await rm(join(request.cwd,'evidence.txt'),{force:true});
    if(request.role==='integrator' && request.context?.repair) return {text:'Candidate unchanged',structured:{summary:'Candidate unchanged',commit:await git(request.cwd,['rev-parse','HEAD'])}};
    return super.run(request);
  }
}

describe('task retry checkpoints',()=>{
  let root:string,runtime:BossbenchRuntime,provider:RetryProvider,project:ProjectView;
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  const current=async(id:string)=>(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;
  const count=(role:RunRole)=>provider.requests.filter(request=>request.role===role).length;
  async function create(description='Prepare a nonvisual written report.'):Promise<Task> {
    const snapshot=await send({type:'createTask',projectId:project.id,description,start:true});
    const id=snapshot.projects[0]!.tasks.at(-1)!.id;await runtime.waitForIdle();return current(id);
  }
  async function retry(task:Task):Promise<Task> {await send({type:'retryTask',projectId:project.id,taskId:task.id});await runtime.waitForIdle();return current(task.id);}
  async function restart() {await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();}
  function counter(name:string,gate?:string,extra=''):CommandSpec {
    return {command:'node',args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(join(root,name))},'run'+String.fromCharCode(10));${extra}${gate ? `if(!fs.existsSync(${JSON.stringify(join(root,gate))}))throw new Error('check fixture blocked');` : ''}`]};
  }
  const runs=async(name:string)=>(await readFile(join(root,name),'utf8')).trim().split('\n').length;
  beforeEach(async()=>{
    root=await mkdtemp('/private/tmp/bossbench-retry-');provider=new RetryProvider();
    runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();
    project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
  });
  afterEach(async()=>{await runtime.shutdown();await rm(root,{recursive:true,force:true});});

  it('runs an unnecessary serial decomposition as one worker, checks and one review',async()=>{
    provider.serialPlan=true;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('checks')]}});
    const task=await create();
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect((await runtime.snapshot()).projects[0]!.tasks).toHaveLength(1);
    expect(task.childTaskIds).toBeUndefined();
    expect(task.runs.map(run=>run.role)).toEqual(['boss','worker','reviewer']);
    expect(task.plan!.acceptanceCriteria).toEqual(['Explain the sample','state works','menu works','tests works']);
    expect(await runs('checks')).toBe(1);
  });

  it('stops agent and stage clocks at shutdown and resumes the interrupted worker session explicitly',async()=>{
    provider.holdWorker=true;
    const snapshot=await send({type:'createTask',projectId:project.id,description:'Prepare a nonvisual written report.',start:true});
    const taskId=snapshot.projects[0]!.tasks.at(-1)!.id;
    await vi.waitFor(()=>expect(count('worker')).toBe(1),{timeout:15000});
    await runtime.shutdown();
    const stopped=await current(taskId), run=stopped.runs.find(run=>run.role==='worker')!;
    expect(stopped.execution).toBe('interrupted');
    expect(run.status).toBe('interrupted');expect(run.finishedAt).toBeDefined();
    expect(stopped.timing!.transitions.at(-1)?.state).toBe('blocked');
    await restart();expect(count('worker')).toBe(1);
    provider.holdWorker=false;
    expect((await retry(stopped)).stage).toBe('results');
    expect(provider.requests.filter(request=>request.role==='worker').at(-1)?.session?.id).toBe(run.sessionId);
  },60000);

  it('allows long project checks, captures, and integration checks beyond the short process deadline',async()=>{
    // Accelerate just the two command deadlines, retaining real child processes.
    // The old two-minute default expires before this command finishes; the
    // project budget allows it to finish without a multi-minute regression test.
    const schedule = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis,'setTimeout').mockImplementation((callback,delay,...args)=>schedule(callback,delay===120_000?25:delay===30*60_000?5000:delay,...args));
    try {
      const slow={command:'node',args:['-e',"setTimeout(()=>console.log('long command completed'),200)"]};
      await send({type:'updateRecipe',projectId:project.id,recipe:{check:[slow],capture:[slow]}});
      let task=await create('Add a blue newsletter signup.');expect(task.stage,task.intervention?.prompt).toBe('results');
      expect(task.result!.checks[0]!.output).toContain('long command completed');
      await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);
      expect(task.stage,task.intervention?.prompt).toBe('complete');expect(task.operation!.checks[0]!.output).toContain('long command completed');
    } finally { timer.mockRestore(); }
  },60000);

  it('resumes failed checks after restart without rerunning the plan, implementation, or passing checks',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('passed'),counter('failed','ready')]}});
    let task=await create();expect(task.intervention?.prompt).toMatch(/Required checks failed/);
    expect(count('boss')).toBe(1);expect(count('worker')).toBe(2);expect(count('reviewer')).toBe(0);
    await restart();await send({type:'updateRecipe',projectId:project.id,recipe:{commandTimeoutMs:600_000,check:[counter('passed'),counter('failed','ready')]}});
    await writeFile(join(root,'ready'),'yes');task=await retry(task);
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(count('boss')).toBe(1);expect(count('worker')).toBe(2);expect(count('reviewer')).toBe(1);
    expect(await runs('passed')).toBe(2);expect(await runs('failed')).toBe(3);
    expect(task.result!.writtenResult).toContain('local static web project');
    expect(task.result!.checks.every(check=>check.status==='passed')).toBe(true);
    expect(task.timing?.commands.some(command=>command.status==='failed')).toBe(true);
    expect(task.timing?.commands.every(command=>command.startedAt && command.finishedAt)).toBe(true);
    expect(task.timing?.transitions.some(transition=>transition.state==='blocked')).toBe(true);
    expect(task.timing?.transitions.at(-1)?.state).toBe('review');
    const timing=task.timing;await restart();expect((await current(task.id)).timing).toEqual(timing);
  },60000);

  it('resumes review after restart and resumes capture without repeating successful review',async()=>{
    const capture=counter('capture','capture-ready',"fs.writeFileSync('evidence.txt','retained evidence');");
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('checks')],capture:[capture],artifacts:['evidence.txt']}});
    provider.failReview=true;let task=await create();expect(task.intervention?.prompt).toMatch(/Reviewer connection lost/);
    await restart();provider.failReview=false;task=await retry(task);
    expect(task.intervention?.prompt).toMatch(/Evidence capture failed/);expect(count('reviewer')).toBe(3);
    await restart();await writeFile(join(root,'capture-ready'),'yes');task=await retry(task);
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(task.result!.artifacts).toHaveLength(1);
    expect(count('boss')).toBe(1);expect(count('worker')).toBe(2);expect(count('reviewer')).toBe(3);
    expect(await runs('checks')).toBe(2);expect(await runs('capture')).toBe(3);
  },60000);

  it('continues partial worker files using the saved plan and the same worktree',async()=>{
    provider.partialWorker=true;let task=await create();expect(task.intervention?.prompt).toMatch(/Worker connection lost/);
    const cwd=provider.requests.find(request=>request.role==='worker')!.cwd;
    await restart();task=await retry(task);
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('boss')).toBe(1);expect(count('worker')).toBe(2);
    expect(provider.requests.filter(request=>request.role==='worker').every(request=>request.cwd===cwd)).toBe(true);
    expect(await git(cwd,['show','HEAD:partial.txt'])).toBe('Keep the interrupted implementation.');
    expect(await git(project.repositoryPath,['status','--porcelain'])).toBe('');
    const workers=provider.requests.filter(request=>request.role==='worker');
    expect(workers[0]!.session).toBeUndefined();
    expect(workers[1]!.session?.id).toBe(task.runs.find(run=>run.role==='worker')!.sessionId);
    expect(provider.requests.filter(request=>request.role==='reviewer').every(request=>!request.session && !request.onSession)).toBe(true);
    const other=await create();
    expect(provider.requests.filter(request=>request.role==='worker').at(-1)?.session).toBeUndefined();
    expect(other.runs.find(run=>run.role==='worker')!.sessionId).not.toBe(workers[1]!.session?.id);
  },60000);

  it('invalidates verification when the recipe changes without repeating implementation, and treats feedback as new work',async()=>{
    provider.failReview=true;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('checks')]}});
    let task=await create();expect(task.execution).toBe('blocked');provider.failReview=false;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('checks'),counter('new-check')]}});
    task=await retry(task);expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(count('worker')).toBe(1);expect(await runs('checks')).toBe(2);expect(await runs('new-check')).toBe(1);
    await send({type:'requestChanges',projectId:project.id,taskId:task.id,feedback:'Expand the report to explain its limits.'});await runtime.waitForIdle();task=await current(task.id);
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('boss')).toBe(2);expect(count('worker')).toBe(2);
  },60000);

  it('rechecks changed source and continues implementation without redoing the plan',async()=>{
    provider.failReview=true;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('checks')]}});
    let task=await create();const cwd=provider.requests.find(request=>request.role==='worker')!.cwd;
    await writeFile(join(cwd,'partial.txt'),'Keep the interrupted implementation.\n');provider.failReview=false;
    task=await retry(task);expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(count('boss')).toBe(1);expect(count('worker')).toBe(2);expect(await runs('checks')).toBe(2);
    expect(await git(cwd,['show','HEAD:partial.txt'])).toBe('Keep the interrupted implementation.');
  },60000);

  it('resumes integration checks using the saved candidate without another integration worker',async()=>{
    const blocked=`if(fs.existsSync(${JSON.stringify(join(root,'block-integration'))})&&!fs.existsSync(${JSON.stringify(join(root,'ready'))}))throw new Error('integration fixture blocked');`;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[counter('passed'),counter('gated',undefined,blocked)]}});
    let task=await create('Add a blue newsletter signup.');expect(task.stage,task.intervention?.prompt).toBe('results');
    await writeFile(join(root,'block-integration'),'yes');
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);
    expect(task.intervention?.prompt).toMatch(/Integration checks failed/);expect(count('integrator')).toBe(2);
    await restart();await writeFile(join(root,'ready'),'yes');task=await retry(task);
    expect(task.stage,task.intervention?.prompt).toBe('complete');expect(count('integrator')).toBe(2);expect(count('worker')).toBe(1);
    expect(await runs('passed')).toBe(3);expect(await runs('gated')).toBe(4);
  },90000);

  it('resumes saved verification when primary advances without repeating planning or implementation',async()=>{
    provider.failReview=true;let task=await create();const cwd=provider.requests.find(request=>request.role==='worker')!.cwd;
    const oldHead=await git(cwd,['rev-parse','HEAD']);
    await writeFile(join(project.repositoryPath,'external.txt'),'New primary work');
    await git(project.repositoryPath,['add','external.txt']);await git(project.repositoryPath,[...identity,'commit','-m','Advance primary']);
    provider.failReview=false;task=await retry(task);
    expect(task.stage,task.intervention?.prompt).toBe('results');expect(count('boss')).toBe(1);expect(count('worker')).toBe(1);
    expect(provider.requests.findLast(request=>request.role==='reviewer')!.cwd).toBe(cwd);
    expect(task.result!.sourceCommit).toBe(oldHead);
    expect(await git(cwd,['rev-parse','HEAD'])).toBe(oldHead);
  },60000);
});
