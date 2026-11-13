// Opt-in full runtime smoke using installed authentication and disposable Git repositories.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { BossbenchRuntime } from '../../runtime/src/index.js';
import { ClaudeAdapter } from '../src/claude.js';
import type { AgentRunRequest, AppCommand } from '../../contracts/src/index.js';
const resumeDirectory=process.env.BOSSBENCH_CLAUDE_RESUME_DIR;
if(resumeDirectory&&!basename(resumeDirectory).startsWith('bossbench-claude-runtime-'))throw Error('Resume only a preserved disposable Claude runtime fixture.');
const directory=resumeDirectory?resolve(resumeDirectory):await mkdtemp(join(tmpdir(),'bossbench-claude-runtime-'));let passed=false;
class ProbeAdapter extends ClaudeAdapter {
  override run(request:AgentRunRequest) {
    console.log(JSON.stringify({phase:'role-start',role:request.role,configuration:request.config}));
    return super.run({...request,onEvent(event){if(event.type==='tool'||event.text?.startsWith('Claude '))console.log(JSON.stringify({role:request.role,...event}));request.onEvent?.(event);}});
  }
}
const adapter=()=>new ProbeAdapter({runTimeoutMs:300_000});let runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter()]});
const send=(command:Record<string,unknown>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
let last='';const observe=()=>runtime.subscribe(snapshot=>{const task=snapshot.projects[0]?.tasks.find(task=>!task.parentTaskId);if(!task)return;const text=`${task.stage}/${task.execution}: ${task.history.at(-1)?.message ?? ''}`;if(text!==last){last=text;console.log(text);}});observe();
try{
  await runtime.initialize();const status=(await runtime.snapshot()).providers[0];assert(status?.ready,'Claude connection unavailable');
  let snapshot=resumeDirectory?await runtime.snapshot():await send({type:'createSample',provider:'claude'});const project=snapshot.projects[0]!;
  if(!resumeDirectory){
    const effort=status.models?.find(model=>model.isDefault)?.efforts.includes('low')?'low':undefined;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['verify.mjs']}],artifacts:['claude-smoke.txt']}});
    snapshot=await send({type:'createTask',projectId:project.id,start:true,description:'One tiny task: create a new root file claude-smoke.txt containing exactly "Claude runtime verified" followed by one newline. Leave all existing files unchanged. Commit that file using the scoped Git tool. No questions or feature decomposition are necessary. Provide a concise written result.',configuration:{provider:'claude',...(effort?{effort}:{})}});
  }
  const taskId=snapshot.projects[0]!.tasks.find(task=>!task.parentTaskId)!.id;
  await runtime.waitForIdle();let task=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===taskId)!;
  if(resumeDirectory){
    assert(task.result&&task.acceptedResultId===task.result.id,'Resume requires the already accepted immutable result; do not rerun planning or work.');
    assert(['applying','complete'].includes(task.stage),'Resume only retries accepted integration.');
    if(task.stage!=='complete')await send({type:'retryTask',projectId:project.id,taskId});
  }else{
    assert.equal(task.stage,'results',task.intervention?.prompt ?? task.history.at(-1)?.message ?? 'Unexpected task state');assert.equal(task.evidence,'ready');assert(task.result);
    await send({type:'complete',projectId:project.id,taskId,resultId:task.result.id});
  }
  await runtime.waitForIdle();task=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===taskId)!;
  assert.equal(task.stage,'complete',task.intervention?.prompt ?? task.history.at(-1)?.message ?? 'Unexpected task state');assert(task.operation?.appliedCommit);const commit=task.operation.appliedCommit;
  assert.equal(await readFile(join(project.repositoryPath,'claude-smoke.txt'),'utf8'),'Claude runtime verified\n');
  await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter()]});await runtime.initialize();task=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===taskId)!;
  assert.equal(task.stage,'complete');assert.equal(task.operation?.appliedCommit,commit);
  const report={provider:'claude',passed:true,finishedAt:new Date().toISOString(),taskId,commit,roles:task.runs.map(run=>run.role),runs:task.runs,checks:task.result?.checks,artifactCount:task.result?.artifacts?.length,restartVerified:true};
  const target=resolve('.bossbench-local/claude-runtime-workflow.json');await mkdir(resolve('.bossbench-local'),{recursive:true});await writeFile(target,JSON.stringify(report,null,2));passed=true;console.log(`PASS full Claude runtime workflow and restart. Evidence: ${target}`);
}catch(error){await mkdir(resolve('.bossbench-local'),{recursive:true});await writeFile(resolve('.bossbench-local/claude-runtime-failure.json'),JSON.stringify({dataDirectory:directory,message:String(error),recordedAt:new Date().toISOString(),snapshot:await runtime.snapshot()},null,2));console.log(`Preserved accepted result for integration retry: BOSSBENCH_CLAUDE_RESUME_DIR=${directory}`);throw error;}finally{await runtime.shutdown();if(passed)await rm(directory,{recursive:true,force:true});}
