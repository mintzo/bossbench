import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { validateCommand } from '../../../apps/desktop/src/security.js';
import type { AgentRunRequest, AppCommand, CheckResult } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
const server=fileURLToPath(new URL('../../processes/test/fixtures/server.mjs',import.meta.url));
it.each(['passed','failed','cancelled'] as const)('runs browser checks before review and closes their preview (%s)',async(outcome)=>{
  const directory=await mkdtemp('/private/tmp/bossbench-browser-check-');
  class Reviewer extends FakeAdapter {
    reviews:AgentRunRequest[]=[];
    override async run(request:AgentRunRequest) {
      if(request.role==='reviewer')this.reviews.push({...request,context:structuredClone(request.context)});
      return super.run(request);
    }
  }
  const adapter=new Reviewer();const runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>{const input={...command,commandId:randomUUID()} as AppCommand;validateCommand(input);return runtime.command(input);};
  const receipt=join(directory,'browser-check.json');
  const browserCheck={command:'node',args:['-e',`(async()=>{const assert=require('node:assert/strict'),fs=require('node:fs');const url=process.env.BOSSBENCH_PREVIEW_URL;assert.equal(new URL(url).hostname,'127.0.0.1');assert.equal(new URL(url).protocol,'http:');const body=await (await fetch(url)).json();assert.equal(body.run,process.env.BOSSBENCH_RUN_ID);fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify({url,pid:body.pid,browser:process.env.BOSSBENCH_RUN_BROWSER_DIR}));${outcome==='failed'?'throw new Error("Synthetic browser assertion failed");':outcome==='cancelled'?'setInterval(()=>{},1000);':'console.log("Browser fixture passed");'}})().catch(error=>{console.error(error);process.exitCode=1});`]};
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    expect(()=>send({type:'updateRecipe',projectId:project.id,recipe:{check:[],browserCheck:[browserCheck]}})).toThrow();
    await expect(runtime.command({type:'updateRecipe',commandId:randomUUID(),projectId:project.id,recipe:{check:[],browserCheck:[browserCheck]}})).rejects.toThrow('Browser checks require');
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[],browserCheck:[browserCheck],preview:{command:'node',args:[server,'--expected-port','{port}']}}});
    // A written task avoids starting a separate result-preview after verification.
    const created=(await send({type:'createTask',projectId:project.id,description:'Written report of the sample.',start:true})).projects[0]!.tasks[0]!;
    if(outcome==='cancelled') {
      const deadline=Date.now()+30_000;
      while(!await readFile(receipt).catch(()=>undefined)) {
        if(Date.now()>deadline)throw new Error('Browser check never started.');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      await send({type:'cancelTask',projectId:project.id,taskId:created.id});
    }
    await runtime.waitForIdle();
    const task=(await runtime.snapshot()).projects[0]!.tasks[0]!;
    const recorded=JSON.parse(await readFile(receipt,'utf8'));
    await expect(fetch(recorded.url)).rejects.toThrow();
    expect(()=>process.kill(recorded.pid,0)).toThrow();
    expect(recorded.browser).toContain('/browser');
    if(outcome==='cancelled') {
      expect(task.stage).toBe('cancelled');expect(task.result).toBeUndefined();expect(adapter.reviews).toHaveLength(0);
    } else if(outcome==='failed') {
      expect(task.execution).toBe('blocked');expect(task.result).toBeUndefined();expect(adapter.reviews).toHaveLength(0);
      expect(task.intervention!.prompt).toContain('Synthetic browser assertion failed');
    } else {
      expect(task.stage,task.intervention?.prompt).toBe('results');expect(adapter.reviews).toHaveLength(1);
      const checks=adapter.reviews[0]!.context!.checks as CheckResult[];
      expect(checks).toEqual([expect.objectContaining({status:'passed',output:expect.stringContaining('Browser fixture passed')})]);
      expect(task.result!.checks[0]!.status).toBe('passed');
    }
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},90000);
