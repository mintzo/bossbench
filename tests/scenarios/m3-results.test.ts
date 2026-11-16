import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand, ProjectView, Task } from '../../packages/contracts/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { BossbenchRuntime } from '../../packages/runtime/src/index.js';
import { ProcessResources } from '../../packages/processes/src/index.js';
import { git, RepositoryService } from '../../packages/git/src/index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class RevisingAdapter extends FakeAdapter {
  decision = false; revised = false;
  override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
    if(request.role==='boss' && String(request.context?.description).includes('Delegated written outcome')) {const structured={title:'Written assessment',summary:'Prepare a written assessment from two scoped reports.',acceptanceCriteria:['Both reports explain their scope.'],steps:['Delegate the reports.','Review them together.'],question:null,tickets:['alpha','beta'].map(key=>({key,title:`Report ${key}`,description:`Prepare a nonvisual written report about ${key}.`,acceptanceCriteria:['Explain the sample purpose and limits.'],steps:['Inspect and write the report.'],dependsOn:[],resources:[]}))};return {text:JSON.stringify(structured),structured};}
    if (request.role==='integrator' && this.decision) {
      this.decision=false;
      return {text:'Choose how to resolve the changed primary result.',structured:{status:'needs-decision',summary:'Primary changed the same outcome.',question:{prompt:'Keep the accepted Alpha result instead of the external wording?',choices:['Keep the accepted result']},commit:null}};
    }
    if (request.role==='integrator' && this.revised) {
      this.revised=false;await writeFile(join(request.cwd,'alpha.txt'),'Alpha result\n');await git(request.cwd,['add','alpha.txt']);await git(request.cwd,['commit','-m','Resolve alpha against current primary']);
      const applicationCommit=await git(request.cwd,['rev-parse','HEAD']);
      await writeFile(join(request.cwd,'revision-preview.html'),'Reconciliation review only');await git(request.cwd,['add','.']);await git(request.cwd,['commit','-m','Retain reconciliation preview']);
      return {text:'Prepared revised evidence.',structured:{status:'revised',applicationCommit,presentation:{kind:'written',instructions:['Review the updated Alpha wording.'],artifacts:[],capture:[],preview:null,unavailableReason:null},summary:'Resolved the changed alpha wording.',writtenResult:'Replaces the external alpha wording with the accepted Alpha result. This changed reconciliation requires a new acceptance.',commit:await git(request.cwd,['rev-parse','HEAD'])}};
    }
    return super.run(request);
  }
}

describe('M3 immutable results and delegated outcomes',()=>{
  let directory:string,runtime:BossbenchRuntime,project:ProjectView,adapter:RevisingAdapter;
  const instances=new Set<BossbenchRuntime>();
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  async function current(id:string):Promise<Task>{return (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;}
  async function create(description:string):Promise<Task>{const snapshot=await send({type:'createTask',projectId:project.id,description,start:true});const task=snapshot.projects[0]!.tasks.find(task=>task.description===description)!;await runtime.waitForIdle();return current(task.id);}
  async function complete(task:Task){await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();return current(task.id);}
  beforeEach(async()=>{directory=await mkdtemp('/private/tmp/bossbench-m3-');adapter=new RevisingAdapter();runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});instances.add(runtime);await runtime.initialize();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['verify.mjs']}]}});});
  afterEach(async()=>{vi.restoreAllMocks();for(const instance of instances)await instance.shutdown();instances.clear();await rm(directory,{recursive:true,force:true});});
  it('delegates actual tickets and accepts exactly one combined outcome without intermediate publication',async()=>{
    const initial=await git(project.repositoryPath,['rev-parse','main']);
    const parent=await create('Delegated demo: prepare alpha, beta, and their combined output.');
    expect(parent.stage,parent.intervention?.prompt).toBe('results');expect(parent.childTaskIds).toHaveLength(3);expect(parent.result!.kind).toBe('combined');
    const children=await Promise.all(parent.childTaskIds!.map(current));
    expect(children.every(child=>child.result && child.evidence==='ready' && !child.acceptedResultId)).toBe(true);
    expect(children.every(child=>child.runs.some(run=>run.role==='worker') && !child.runs.some(run=>run.role==='boss'))).toBe(true);
    expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(initial);
    expect(parent.result!.includedResults!.map(item=>item.resultId).sort()).toEqual(children.map(child=>child.result!.id).sort());
    const done=await complete(parent);expect(done.stage,done.intervention?.prompt).toBe('complete');
    for(const child of children){const applied=await current(child.id);expect(applied.stage).toBe('complete');expect(applied.acceptedResultId).toBe(child.result!.id);expect(applied.operation!.appliedCommit).toBe(done.operation!.appliedCommit);}
    expect(await readFile(join(project.repositoryPath,'combined.txt'),'utf8')).toBe('Alpha result\nBeta result\n');
    expect(await git(project.repositoryPath,['rev-list','--count','main'])).toBe('2');
  },120000);
  it('records a combined commit that already landed when cancellation arrives at the publication boundary',async()=>{
    const prepared=await create('Delegated demo: cancel after publication.');expect(prepared.stage,prepared.intervention?.prompt).toBe('results');await runtime.shutdown();
    let published!:()=>void;let finish!:()=>void;const publication=new Promise<void>(resolve=>{published=resolve;});const gate=new Promise<void>(resolve=>{finish=resolve;});
    runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter],afterPublish:async()=>{published();await gate;}});instances.add(runtime);await runtime.initialize();
    await send({type:'complete',projectId:project.id,taskId:prepared.id,resultId:prepared.result!.id});await publication;
    try{await send({type:'cancelTask',projectId:project.id,taskId:prepared.id});}finally{finish();}
    await runtime.waitForIdle();const done=await current(prepared.id);expect(done.stage,done.intervention?.prompt).toBe('complete');expect(done.acceptedResultId).toBe(prepared.result!.id);for(const childId of done.childTaskIds!)expect((await current(childId)).stage).toBe('complete');expect(await git(project.repositoryPath,['rev-list','--count','main'])).toBe('2');
  },300000);
  it('combines delegated written evidence without inventing an application commit',async()=>{
    const parent=await create('Delegated written outcome: inspect and report.');expect(parent.stage,parent.intervention?.prompt).toBe('results');expect(parent.result!.kind).toBe('combined');expect(parent.result!.sourceCommit).toBe(parent.result!.baseCommit);expect(parent.result!.writtenResult).toMatch(/Report alpha/);
    const done=await complete(parent);expect(done.stage,done.intervention?.prompt).toBe('complete');for(const childId of done.childTaskIds!)expect((await current(childId)).stage).toBe('complete');expect(await git(project.repositoryPath,['rev-list','--count','main'])).toBe('1');
  },120000);
  it('invalidates combined evidence and dependent tickets when a prerequisite revision changes',async()=>{
    const first=await create('Delegated demo: revise an included prerequisite.');expect(first.stage,first.intervention?.prompt).toBe('results');
    const children=await Promise.all(first.childTaskIds!.map(current));const alpha=children.find(task=>task.description==='Parallel demo: alpha')!;const combined=children.find(task=>task.description==='Parallel demo: combined')!;
    await send({type:'requestChanges',projectId:project.id,taskId:alpha.id,feedback:'Recheck alpha and prepare a new revision.'});
    await expect(send({type:'complete',projectId:project.id,taskId:first.id,resultId:first.result!.id})).rejects.toThrow(/current stable/);
    await runtime.waitForIdle();const updated=await current(first.id);const revisedAlpha=await current(alpha.id);const revisedCombined=await current(combined.id);
    expect(updated.stage,updated.intervention?.prompt).toBe('results');expect(updated.result!.id).not.toBe(first.result!.id);expect(revisedAlpha.result!.id).not.toBe(alpha.result!.id);expect(revisedCombined.result!.id).not.toBe(combined.result!.id);
    expect(revisedCombined.result!.includedResults!.find(item=>item.taskId===alpha.id)!.resultId).toBe(revisedAlpha.result!.id);expect(updated.acceptedResultId).toBeUndefined();expect((await complete(updated)).stage).toBe('complete');
  },300000);
  it('accepts feedback immediately after ready evidence while the prior resource release is still settling',async()=>{
    let entered!:()=>void;let release!:()=>void;const entering=new Promise<void>(resolve=>{entered=resolve;});const gate=new Promise<void>(resolve=>{release=resolve;});let held=false;const originalRelease=ProcessResources.prototype.release;
    vi.spyOn(ProcessResources.prototype,'release').mockImplementation(async function(this:ProcessResources,leaseId){if(!held){held=true;entered();await gate;}return originalRelease.call(this,leaseId);});
    const snapshot=await send({type:'createTask',projectId:project.id,description:'Prepare a nonvisual written report for immediate feedback.',start:true});const task=snapshot.projects[0]!.tasks.at(-1)!;await entering;
    const ready=await current(task.id);expect(ready.stage).toBe('results');expect(ready.evidence).toBe('ready');let settled=false;
    const feedback=send({type:'requestChanges',projectId:project.id,taskId:task.id,feedback:'Clarify the written result.'}).finally(()=>{settled=true;});
    try{await new Promise(resolve=>setTimeout(resolve,25));expect(settled).toBe(false);}finally{release();}
    await feedback;await runtime.waitForIdle();const revised=await current(task.id);expect(revised.stage,revised.intervention?.prompt).toBe('results');expect(revised.result!.id).not.toBe(ready.result!.id);expect(revised.feedbackHistory![0]!.resultId).toBe(ready.result!.id);
  },120000);
  it('retains immutable revision evidence and refuses stale acceptance after feedback',async()=>{
    const first=await create('Prepare a nonvisual written report.');expect(first.stage,first.intervention?.prompt).toBe('results');
    const original=structuredClone(first.result!);delete original.preview;
    await send({type:'approve',projectId:project.id,taskId:first.id,resultId:first.result!.id});
    await send({type:'requestChanges',projectId:project.id,taskId:first.id,feedback:'Explain the limitations more clearly.'});await runtime.waitForIdle();
    const revised=await current(first.id);expect(revised.stage,revised.intervention?.prompt).toBe('results');expect(revised.result!.id).not.toBe(first.result!.id);expect(revised.resultHistory!.find(result=>result.id===first.result!.id)).toEqual(original);
    expect(revised.feedbackHistory![0]!.resultId).toBe(first.result!.id);expect(revised.acceptanceHistory![0]!.resultId).toBe(first.result!.id);expect(revised.acceptedResultId).toBeUndefined();
    await expect(send({type:'complete',projectId:project.id,taskId:first.id,resultId:first.result!.id})).rejects.toThrow(/current stable/);
    expect((await complete(revised)).stage).toBe('complete');
  },90000);
  it('asks an integration question, then requires fresh acceptance for the worker-resolved result',async()=>{
    const ready=await create('Parallel demo: alpha');
    await writeFile(join(project.repositoryPath,'alpha.txt'),'External wording\n');await git(project.repositoryPath,['add','alpha.txt']);await git(project.repositoryPath,['-c','commit.gpgSign=false','-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-m','External conflicting alpha']);
    const external=await git(project.repositoryPath,['rev-parse','main']);adapter.decision=true;adapter.revised=true;
    const waiting=await complete(ready);expect(waiting.intervention?.phase).toBe('integration');expect(waiting.execution).toBe('waiting');
    await send({type:'answer',projectId:project.id,taskId:ready.id,interventionId:waiting.intervention!.id,answer:'Keep the accepted result'});await runtime.waitForIdle();
    const revised=await current(ready.id);expect(revised.stage,revised.intervention?.prompt).toBe('results');expect(revised.result!.kind).toBe('reconciliation');expect(revised.result!.presentation).toMatchObject({kind:'written',instructions:['Review the updated Alpha wording.']});expect(revised.acceptedResultId).toBeUndefined();expect(revised.result!.supersedesResultId).toBe(ready.result!.id);
    expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(external);expect(revised.runs.filter(run=>run.role==='boss')).toHaveLength(1);
    expect(revised.result!.sourceCommit).not.toBe(revised.result!.reviewSourceCommit);
    expect((await complete(revised)).stage).toBe('complete');expect(await readFile(join(project.repositoryPath,'alpha.txt'),'utf8')).toBe('Alpha result\n');
    await expect(readFile(join(project.repositoryPath,'revision-preview.html'))).rejects.toMatchObject({code:'ENOENT'});
  },120000);
  it('rebuilds a verified candidate when external primary advances just before publication',async()=>{
    const ready=await create('Parallel demo: alpha');let advanced=false;const publish=RepositoryService.prototype.publish;
    vi.spyOn(RepositoryService.prototype,'publish').mockImplementation(async function(this:RepositoryService,repo,branch,base,candidate){if(!advanced){advanced=true;await writeFile(join(repo,'external.txt'),'External work\n');await git(repo,['add','external.txt']);await git(repo,['-c','commit.gpgSign=false','-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-m','External advancement']);}return publish.call(this,repo,branch,base,candidate);});
    const done=await complete(ready);expect(done.stage,done.intervention?.prompt).toBe('complete');expect(done.acceptedResultId).toBe(ready.result!.id);expect(done.runs.filter(run=>run.role==='integrator')).toHaveLength(2);expect(done.operationHistory!.length).toBeGreaterThan(0);expect(await readFile(join(project.repositoryPath,'external.txt'),'utf8')).toBe('External work\n');
  },120000);
});
