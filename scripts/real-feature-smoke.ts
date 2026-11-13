import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BossbenchRuntime } from '../packages/runtime/src/index.js';
import { CodexAdapter } from '../packages/providers/src/index.js';
import { git } from '../packages/git/src/index.js';
import type { AppCommand } from '../packages/contracts/src/index.js';

const dataDirectory=process.env.BOSSBENCH_FEATURE_DATA_DIR ?? await mkdtemp('/private/tmp/bossbench-real-feature-');
let runtime=new BossbenchRuntime({dataDirectory,adapters:[new CodexAdapter()]});
let last='';runtime.subscribe(snapshot=>{const state=snapshot.projects[0]?.tasks.map(task=>`${task.title}: ${task.stage}/${task.execution}`).join('\n')??'';if(state&&state!==last){console.log(state);last=state;}});
try{
  await runtime.initialize();const send=(command:Record<string,unknown>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  const existing=(await runtime.snapshot()).projects[0];
  const project=existing??(await send({type:'createSample',provider:'codex'})).projects[0]!;
  if(!existing)await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['verify.mjs']}],preview:{command:'node',args:['server.mjs']},artifacts:['index.html']}});
  const description='Create a small three-ticket feature. Boss must return tickets in the plan: ticket alpha creates alpha.txt containing exactly "alpha ready\\n"; independent ticket beta creates beta.txt containing exactly "beta ready\\n"; ticket combined depends on alpha and beta, reads both completed input files, and creates combined.txt with their exact contents concatenated in that order. Do not change any other existing project files. The parent outcome needs one combined reviewed result. There are no missing product choices. Delegate these three tickets; do not implement them as one worker.';
  const created=existing?await runtime.snapshot():await send({type:'createTask',projectId:project.id,description,start:true,configuration:{provider:'codex',effort:'low'}});const taskId=created.projects[0]!.tasks.find(task=>!task.parentTaskId)!.id;
  if(existing)for(const task of existing.tasks)if(['blocked','interrupted','failed'].includes(task.execution)&&task.stage!=='cancelled')await send({type:'retryTask',projectId:project.id,taskId:task.id});
  await runtime.waitForIdle();let parent=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===taskId)!;
  assert.equal(parent.stage,'results',parent.intervention?.prompt??'Combined result was not prepared.');assert.equal(parent.childTaskIds?.length,3);assert.equal(parent.result?.kind,'combined');assert.equal(parent.result?.includedResults?.length,3);
  assert.equal(await git(project.repositoryPath,['rev-list','--count','main']),'1');
  await send({type:'complete',projectId:project.id,taskId,resultId:parent.result!.id});await runtime.waitForIdle();parent=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===taskId)!;assert.equal(parent.stage,'complete',parent.intervention?.prompt??'Combined result was not applied.');
  const files=await Promise.all(['alpha.txt','beta.txt','combined.txt'].map(name=>readFile(join(project.repositoryPath,name),'utf8')));assert.equal(files[0],'alpha ready\n');assert.equal(files[1],'beta ready\n');assert.equal(files[2],files[0]!+files[1]!);
  assert.equal(await git(project.repositoryPath,['rev-list','--count','main']),'2');
  await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory,adapters:[new CodexAdapter()]});await runtime.initialize();const snapshot=await runtime.snapshot();assert(snapshot.projects[0]!.tasks.every(task=>task.stage==='complete'));
  await mkdir('.bossbench-local',{recursive:true});const file=resolve('.bossbench-local/real-feature-workflow.json');await writeFile(file,JSON.stringify({status:'passed',provider:'codex',dataDirectory,repository:project.repositoryPath,checks:['Boss delegated three actual tickets','Internal prerequisites assembled without publication','Combined reviewed evidence lists exact current revisions','Parent acceptance published one worker-created integration commit','Exact outputs correct','Parent and child receipts survive restart'],tasks:snapshot.projects[0]!.tasks},null,2));console.log(`PASS: real delegated feature\nReport: ${file}`);
}catch(error){await mkdir('.bossbench-local',{recursive:true});await writeFile(resolve('.bossbench-local/real-feature-failure.json'),JSON.stringify({status:'failed',dataDirectory,error:String(error),snapshot:await runtime.snapshot()},null,2));throw error;}
finally{await runtime.shutdown();}
