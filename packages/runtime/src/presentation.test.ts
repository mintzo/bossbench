import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AppCommand } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';
import { resultOutput } from './presentation.js';
import { presentationSchema, previewPath } from '../../contracts/src/presentation.js';

type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
const server = fileURLToPath(new URL('../../processes/test/fixtures/server.mjs', import.meta.url));
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=';

it('rejects off-server preview routes and nonportable evidence', () => {
  for (const path of ['https://example.com', '//example.com', '/\\example.com', '/\n/example.com']) expect(previewPath.safeParse(path).success).toBe(false);
  expect(previewPath.parse('/mintz?demo=summary#overview')).toBe('/mintz?demo=summary#overview');
  const presentation = { kind:'visual', instructions:['Inspect the Overview.'], capture:[], preview:null, unavailableReason:null, artifacts:[{path:'../private.png',label:'Overview',caption:''}] };
  expect(() => resultOutput.parse({summary:'Done',writtenResult:'Details',presentation})).toThrow();
  expect(resultOutput.parse({summary:'Legacy report',writtenResult:'Retained notes'}).presentation).toBeUndefined();
});

it('retains task-specific review media and reopens the exact preview route after restart and revision', async () => {
  const directory = await mkdtemp('/private/tmp/bossbench-presentation-');
  const receipt = join(directory,'capture.json');
  class Presenter extends FakeAdapter {
    requests: AgentRunRequest[] = [];
    override async run(request: AgentRunRequest) {
      this.requests.push(request);
      const response = await super.run(request);
      if (request.role === 'reviewer') {
        response.structured = {...response.structured as object, verifiedCriteria:[{criterion:1,evidence:'Checked the rendered signup field and submit control.'}]};
      }
      if (request.role === 'worker') {
        response.structured = {...response.structured as object, presentation: {
          kind:'visual', instructions:['Open the Overview and compare the summary.'],
          preview:{command:{command:'node',args:[server]},path:'/mintz?demo=summary#overview'},
          capture:[{command:'node',args:['-e',`(async()=>{const fs=require('node:fs');const url=process.env.BOSSBENCH_PREVIEW_URL;const body=await(await fetch(url)).json();fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify({url,pid:body.pid}));fs.writeFileSync('overview.png',Buffer.from('${pixel}','base64'));})().catch(e=>{console.error(e);process.exitCode=1;})`]}],
          artifacts:[{path:'overview.png',label:'Presentation Overview',caption:'Fixture state for the result revision.'}],unavailableReason:null,
        }};
      }
      return response;
    }
  }
  const adapter = new Presenter();
  let runtime = new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send = (command:Input<AppCommand>) => runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize(); const project = (await send({type:'createSample',provider:'fake'})).projects[0]!;
    // No project-wide preview or artifact configuration is required.
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const task = (await send({type:'createTask',projectId:project.id,description:'Add a newsletter signup',start:true})).projects[0]!.tasks[0]!;
    await runtime.waitForIdle();
    const ready = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    expect(ready.stage,ready.intervention?.prompt).toBe('results');
    const result = ready.result!;
    expect(result.acceptance?.[0]).toEqual({criterion:ready.plan!.acceptanceCriteria[0], evidence:'Checked the rendered signup field and submit control.'});
    expect(result.presentation).toMatchObject({kind:'visual',artifacts:[{path:result.artifacts[0]!.path,label:'Presentation Overview'}]});
    expect(presentationSchema.safeParse(result.presentation).success).toBe(true);
    expect(result.presentation).not.toHaveProperty('capture');
    expect(adapter.requests.find(request=>request.role==='reviewer')!.context!.presentation).toMatchObject({capture:expect.any(Array)});
    const captured = JSON.parse(await readFile(receipt,'utf8'));
    expect(new URL(captured.url).pathname).toBe('/mintz');
    await expect(fetch(captured.url)).rejects.toThrow();
    expect(()=>process.kill(captured.pid,0)).toThrow();
    expect((await runtime.readArtifact(project.id,task.id,result.id,result.artifacts[0]!.path)).base64).toBe(pixel);
    await expect(runtime.readArtifact(project.id,task.id,result.id,'../private.png')).rejects.toThrow('unavailable');
    await runtime.shutdown();
    runtime = new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]}); await runtime.initialize();
    const preview = await runtime.getPreviewUrl(project.id,task.id,result.id);
    expect(new URL(preview).pathname + new URL(preview).search + new URL(preview).hash).toBe('/mintz?demo=summary#overview');
    expect((await fetch(preview)).ok).toBe(true);
    await send({type:'requestChanges',projectId:project.id,taskId:task.id,feedback:'Update the review example.'}); await runtime.waitForIdle();
    const revised = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    expect(revised.stage,revised.intervention?.prompt).toBe('results');
    expect(revised.result!.id).not.toBe(result.id);
    expect((await runtime.readArtifact(project.id,task.id,result.id,result.artifacts[0]!.path)).base64).toBe(pixel);
    expect(new URL(await runtime.getPreviewUrl(project.id,task.id,result.id)).pathname).toBe('/mintz');
  } finally { await runtime.shutdown(); await rm(directory,{recursive:true,force:true}); }
},120_000);

it('does not publish a failed capture and closes its temporary preview', async () => {
  const directory = await mkdtemp('/private/tmp/bossbench-presentation-failure-');
  const receipt = join(directory,'preview.json');
  class FailingCapture extends FakeAdapter {
    override async run(request:AgentRunRequest) {
      const response = await super.run(request);
      if (request.role === 'worker') response.structured = {...response.structured as object,presentation:{
        kind:'visual',instructions:['Inspect the signup.'],artifacts:[],unavailableReason:null,
        preview:{command:{command:'node',args:[server]},path:'/'},
        capture:[{command:'node',args:['-e',`(async()=>{const fs=require('node:fs');const url=process.env.BOSSBENCH_PREVIEW_URL;const body=await(await fetch(url)).json();fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify({url,pid:body.pid}));throw Error('Capture fixture failed');})().catch(e=>{console.error(e);process.exitCode=1})`]}],
      }};
      return response;
    }
  }
  const runtime = new BossbenchRuntime({dataDirectory:directory,adapters:[new FailingCapture()]});
  const send = (command:Input<AppCommand>) => runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize(); const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    await send({type:'createTask',projectId:project.id,description:'Add a signup.',start:true});
    await runtime.waitForIdle();
    const task=(await runtime.snapshot()).projects[0]!.tasks[0]!;
    expect(task.result).toBeUndefined();
    expect(task.execution).toBe('blocked');
    expect(task.repair?.failure).toContain('Capture fixture failed');
    const preview=JSON.parse(await readFile(receipt,'utf8'));
    await expect(fetch(preview.url)).rejects.toThrow();
    expect(()=>process.kill(preview.pid,0)).toThrow();
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},120_000);
