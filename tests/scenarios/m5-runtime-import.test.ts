import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AppCommand } from '../../packages/contracts/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { RecordsStore } from '../../packages/records/src/index.js';
import { BossbenchRuntime } from '../../packages/runtime/src/index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class CountingFake extends FakeAdapter {calls=0;override async run(request:AgentRunRequest){this.calls++;return super.run(request);}}
it('reconstructs imported active work without dispatch while retaining candidate, usage, configuration and a waiting question',async()=>{
  const directory=await mkdtemp('/private/tmp/bossbench-import-active-');let runtime=new BossbenchRuntime({dataDirectory:join(directory,'old-local'),adapters:[new FakeAdapter()]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const alpha=(await send({type:'createTask',projectId:project.id,description:'Parallel demo: alpha',start:true})).projects[0]!.tasks[0]!;await runtime.waitForIdle();
    const question=(await send({type:'createTask',projectId:project.id,description:'Add newsletter signup with an accent color',start:true})).projects[0]!.tasks.at(-1)!;await runtime.waitForIdle();await runtime.shutdown();
    const store=new RecordsStore(project.repositoryPath,join(directory,'record-fixture'));const record=(await store.load())!;const active=record.tasks.find(task=>task.id===alpha.id)!;const waiting=record.tasks.find(task=>task.id===question.id)!;
    const result=structuredClone(active.result!);const requested={provider:'fake' as const,model:'retained-model',effort:'retained-effort'};const runId=`run-${randomUUID()}`;
    active.configuration=requested;active.configurationMode='override';active.acceptedResultId=result.id;active.decision='completion-requested';active.stage='applying';active.execution='running';active.integration='applying';
    active.operation={id:`operation-${randomUUID()}`,resultId:result.id,sourceCommit:result.sourceCommit,expectedBase:result.baseCommit,candidateCommit:result.sourceCommit,workerRunId:runId,epoch:2,status:'applying',checks:result.checks,requestedAt:new Date().toISOString()};
    active.runs.push({id:runId,role:'integrator',status:'running',configuration:requested,requestedConfiguration:requested,actualConfiguration:requested,providerVersion:'recorded-version',startedAt:new Date().toISOString(),usage:{status:'measured',inputTokens:30,outputTokens:5,totalTokens:35,measurementId:runId}});
    record.revision++;await store.save(record,'Retain fixture at an active integration checkpoint');const operation=structuredClone(active.operation);const bundle=join(directory,'active.bossbench');await store.exportBundle(bundle);
    const adapter=new CountingFake();runtime=new BossbenchRuntime({dataDirectory:join(directory,'new-local'),adapters:[adapter]});await runtime.initialize();const imported=(await runtime.importProject(bundle,join(directory,'imported'))).projects[0]!;
    const recovered=imported.tasks.find(task=>task.id===alpha.id)!;expect(recovered.execution).toBe('interrupted');expect(recovered.attention).toBe('recovery');expect(recovered.operation).toEqual(operation);expect(recovered.result).toEqual(result);expect(recovered.acceptedResultId).toBe(result.id);expect(recovered.configuration).toEqual(requested);
    expect(recovered.runs.find(run=>run.id===runId)).toMatchObject({status:'interrupted',providerVersion:'recorded-version',requestedConfiguration:requested,actualConfiguration:requested,usage:{status:'partial',totalTokens:35,measurementId:runId}});
    const importedQuestion=imported.tasks.find(task=>task.id===question.id)!;expect(importedQuestion.execution).toBe('waiting');expect(importedQuestion.intervention).toEqual(waiting.intervention);expect(adapter.calls).toBe(0);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);await runtime.waitForIdle();expect(adapter.calls).toBe(0);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},180000);
