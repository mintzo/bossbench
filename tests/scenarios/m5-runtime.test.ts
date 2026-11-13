import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppCommand, ProjectView, Task } from '../../packages/contracts/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { BossbenchRuntime } from '../../packages/runtime/src/index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
describe('M5 runtime archival and reconstruction',()=>{
  let directory:string,runtime:BossbenchRuntime,project:ProjectView;
  const instances=new Set<BossbenchRuntime>();
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  async function current(id:string):Promise<Task>{return (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;}
  async function create(description:string,dependsOn:string[]=[]):Promise<Task>{const snapshot=await send({type:'createTask',projectId:project.id,description,start:true,dependsOn});const task=snapshot.projects[0]!.tasks.find(task=>task.description===description)!;await runtime.waitForIdle();return current(task.id);}
  async function complete(task:Task){await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();return current(task.id);}
  beforeEach(async()=>{directory=await mkdtemp('/private/tmp/bossbench-m5-runtime-');runtime=new BossbenchRuntime({dataDirectory:join(directory,'local'),adapters:[new FakeAdapter()]});instances.add(runtime);await runtime.initialize();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});});
  afterEach(async()=>{for(const instance of instances)await instance.shutdown();instances.clear();await rm(directory,{recursive:true,force:true});});
  it('archives retained evidence and usage, then imports and restores on a machine with no prior cache',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[],capture:[{command:'node',args:['-e',"require('node:fs').writeFileSync('evidence.txt','Retained evidence bytes\\n')"]}],artifacts:['evidence.txt']}});
    const ready=await create('Prepare a nonvisual written report.');expect(ready.stage,ready.intervention?.prompt).toBe('results');const done=await complete(ready);expect(done.stage,done.intervention?.prompt).toBe('complete');
    const original=await runtime.readArtifact(project.id,done.id,done.result!.id,done.result!.artifacts[0]!.path);expect(Buffer.from(original.base64,'base64').toString()).toBe('Retained evidence bytes\n');
    await send({type:'archiveTask',projectId:project.id,taskId:done.id});const archived=(await runtime.snapshot()).projects[0]!;expect(archived.tasks).toHaveLength(0);expect(archived.archives!.map(item=>item.id)).toContain(done.id);expect(archived.archivedRuns!.map(run=>run.id)).toEqual(done.runs.map(run=>run.id));
    const bundle=join(directory,'outcome.bossbench');await runtime.exportProject(project.id,bundle);await runtime.shutdown();await rm(join(directory,'local'),{recursive:true,force:true});
    const reconstructed=new BossbenchRuntime({dataDirectory:join(directory,'new-local'),adapters:[new FakeAdapter()]});instances.add(reconstructed);await reconstructed.initialize();runtime=reconstructed;
    const imported=await runtime.importProject(bundle,join(directory,'imported'));expect(imported.projects[0]!.id).toBe(project.id);expect(imported.projects[0]!.archives).toHaveLength(1);
    const retained=await runtime.readArtifact(project.id,done.id,done.result!.id,done.result!.artifacts[0]!.path);expect(retained.base64).toBe(original.base64);
    await send({type:'restoreTask',projectId:project.id,taskId:done.id});const restored=await current(done.id);expect(restored.stage).toBe('complete');expect(restored.runs.map(run=>run.id)).toEqual(done.runs.map(run=>run.id));expect(restored.resultHistory).toEqual(done.resultHistory);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
  },120000);
  it('archives and restores a fully completed delegated family with one shared integration receipt',async()=>{
    const prepared=await create('Delegated demo: retain the completed feature family.');expect(prepared.stage,prepared.intervention?.prompt).toBe('results');const done=await complete(prepared);expect(done.stage,done.intervention?.prompt).toBe('complete');
    const children=await Promise.all(done.childTaskIds!.map(current));await send({type:'archiveTask',projectId:project.id,taskId:done.id});
    const archived=(await runtime.snapshot()).projects[0]!;expect(archived.tasks).toHaveLength(0);expect(archived.archives).toHaveLength(4);
    const bundle=join(directory,'family.bossbench');await runtime.exportProject(project.id,bundle);await runtime.shutdown();await rm(join(directory,'local'),{recursive:true,force:true});
    runtime=new BossbenchRuntime({dataDirectory:join(directory,'family-local'),adapters:[new FakeAdapter()]});instances.add(runtime);await runtime.initialize();await runtime.importProject(bundle,join(directory,'family-imported'));
    await send({type:'restoreTask',projectId:project.id,taskId:done.id});const restored=await current(done.id);expect(restored.stage).toBe('complete');expect(restored.result!.id).toBe(done.result!.id);expect(restored.operation!.appliedCommit).toBe(done.operation!.appliedCommit);
    for(const child of children){const retained=await current(child.id);expect(retained.stage).toBe('complete');expect(retained.acceptedResultId).toBe(child.result!.id);expect(retained.operation!.appliedCommit).toBe(done.operation!.appliedCommit);expect(retained.runs.map(run=>run.id)).toEqual(child.runs.map(run=>run.id));}
    expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
  },300000);
  it('relocates a missing registered repository after import while preserving the same local database',async()=>{
    const ready=await create('Prepare a nonvisual written report before repository recovery.');const done=await complete(ready);expect(done.stage).toBe('complete');const bundle=join(directory,'relocation.bossbench');await runtime.exportProject(project.id,bundle);
    await expect(runtime.importProject(bundle,join(directory,'duplicate'))).rejects.toThrow(/already connected/);expect((await runtime.snapshot()).projects[0]!.repositoryPath).toBe(project.repositoryPath);
    await runtime.shutdown();await rm(project.repositoryPath,{recursive:true,force:true});runtime=new BossbenchRuntime({dataDirectory:join(directory,'local'),adapters:[new FakeAdapter()]});instances.add(runtime);await runtime.initialize();expect((await runtime.snapshot()).projects).toHaveLength(0);
    const recoveredPath=join(directory,'relocated');const imported=await runtime.importProject(bundle,recoveredPath);expect(imported.projects[0]!.id).toBe(project.id);expect(imported.projects[0]!.repositoryPath).toBe(recoveredPath);expect(imported.projects[0]!.tasks[0]!.runs.map(run=>run.id)).toEqual(done.runs.map(run=>run.id));
    await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:join(directory,'local'),adapters:[new FakeAdapter()]});instances.add(runtime);await runtime.initialize();const restarted=(await runtime.snapshot()).projects[0]!;expect(restarted.repositoryPath).toBe(recoveredPath);expect(restarted.tasks[0]!.stage).toBe('complete');expect(restarted.tasks[0]!.result!.id).toBe(done.result!.id);
  },180000);
  it('uses an archived completed prerequisite without rerunning or silently dropping its ancestry',async()=>{
    const alpha=await complete(await create('Parallel demo: alpha'));expect(alpha.stage,alpha.intervention?.prompt).toBe('complete');
    await send({type:'archiveTask',projectId:project.id,taskId:alpha.id});
    const beta=await create('Parallel demo: beta',[alpha.id]);expect(beta.stage,beta.intervention?.prompt).toBe('results');expect(beta.dependsOn).toEqual([alpha.id]);
    expect((await runtime.snapshot()).projects[0]!.archivedRuns!.map(run=>run.id)).toEqual(alpha.runs.map(run=>run.id));expect((await complete(beta)).stage).toBe('complete');
  },120000);
});
