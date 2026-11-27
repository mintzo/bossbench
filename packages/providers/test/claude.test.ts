import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeAdapter, claudeToolPermission } from '../src/claude.js';
import { claudePartialUsage, claudeUsage } from '../src/usage.js';
import type { AgentEvent, AgentRunRequest } from '../../contracts/src/index.js';
const fixture=fileURLToPath(new URL('./fixtures/claude.mjs',import.meta.url));
const dirs:string[]=[];
beforeAll(()=>chmod(fixture,0o755));
afterEach(async()=>{await Promise.all(dirs.splice(0).map(path=>rm(path,{recursive:true,force:true})));});
const request=(extra:Partial<AgentRunRequest>={}):AgentRunRequest=>({id:'claude-test',role:'worker',cwd:tmpdir(),prompt:'Return output.',config:{provider:'claude'},outputSchema:{type:'object'},...extra});
const mock=(mode='success')=>new ClaudeAdapter({executable:fixture,env:{CLAUDE_MOCK_MODE:mode},requestTimeoutMs:3000,runTimeoutMs:5000});
describe('Claude installed CLI bridge',()=>{
  it('observes native tool starts and results without retaining file contents',async()=>{
    const events:AgentEvent[]=[];
    const response=await mock('activity').run(request({onEvent:event=>events.push(event)}));
    expect(events.filter(event=>event.activity?.id==='read').map(event=>event.activity)).toEqual([
      {id:'read',kind:'tool',label:'Reading file',detail:'README.md',status:'running'},
      {id:'read',kind:'tool',label:'Reading file',detail:'README.md',status:'complete'},
    ]);
    expect(JSON.stringify(events)).not.toContain('Private file contents');
    expect(response.usage?.totalTokens).toBe(19);
  });
  it('resolves concrete native default, verifies role settings, and normalizes cumulative usage',async()=>{
    const provider=mock(); expect(await provider.resolveConfiguration({provider:'claude'})).toMatchObject({configuration:{provider:'claude',model:'test-model'}});
    const result=await provider.run(request());expect(result.structured).toEqual({summary:'ok'});
    expect(result.usage).toMatchObject({status:'measured',inputTokens:15,outputTokens:4,totalTokens:19,cost:0.01,costKind:'estimated',measurementId:'claude-test'});
    expect(result.actualConfiguration).toEqual({provider:'claude',model:'test-model',effort:'low'});
  });
  it('denies paths outside the assigned workspace through the permission callback',async()=>{expect((await mock('approval').run(request())).structured).toEqual({decision:'deny'});});
  it('fails unsupported model, effort, authentication result and missing structured output',async()=>{
    await expect(mock().run(request({config:{provider:'claude',model:'unknown'}}))).rejects.toThrow('not in the installed provider catalog');
    await expect(mock().run(request({config:{provider:'claude',effort:'max'}}))).rejects.toThrow('not supported');
    await expect(mock('error').run(request())).rejects.toThrow('Authentication expired');
    await expect(mock('invalid').run(request())).rejects.toThrow('required structured result');
  });
  it('reaps the owned process before cancellation returns',async()=>{
    const controller=new AbortController();let pid:number|undefined;
    await expect(mock('hang').run(request({signal:controller.signal,onEvent(event){if(event.text?.startsWith('waiting:')){pid=Number(event.text.split(':')[1]);controller.abort();}}}))).rejects.toMatchObject({name:'AbortError'});
    expect(pid).toBeGreaterThan(0);expect(()=>process.kill(pid!,0)).toThrow();
  });
  it('blocks reviewer writes, native agents, unsandboxed commands, and symlink escapes',async()=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'bossbench-claude-permissions-')));dirs.push(root);await symlink(tmpdir(),join(root,'escape'));
    expect(await claudeToolPermission('Write',{file_path:join(root,'file')},root,[],false)).toContain('unavailable');
    expect(await claudeToolPermission('mcp__bossbench_git__workspace',{action:'review-diff'},root,[],false)).toBeUndefined();
    expect(await claudeToolPermission('mcp__bossbench_git__workspace',{action:'commit'},root,[],false)).toContain('unavailable');
    expect(await claudeToolPermission('Agent',{},root,[],true)).toContain('unavailable');
    expect(await claudeToolPermission('Bash',{dangerouslyDisableSandbox:true},root,[],true)).toContain('Unsandboxed');
    expect(await claudeToolPermission('Read',{file_path:join(root,'escape','outside.txt')},root,[],true)).toContain('outside');
    expect(await claudeToolPermission('Write',{file_path:join(root,'file')},root,[],true)).toBeUndefined();
  });
  it('does not present startup zero usage as measured',()=>{expect(claudeUsage({modelUsage:{},total_cost_usd:0},'id',true)).toMatchObject({status:'unavailable'});});
  it('reports missing third-party allowance explicitly and keeps partial message usage distinct from final totals',async()=>{
    expect(await mock().accountAllowance()).toMatchObject({status:'unavailable',windows:[],scope:'account'});
    const messages=new Map<string,{model:string;usage:{input_tokens:number;output_tokens:number}}>();
    messages.set('same-message',{model:'test-model',usage:{input_tokens:10,output_tokens:1}});
    messages.set('same-message',{model:'test-model',usage:{input_tokens:10,output_tokens:3}});
    expect(claudePartialUsage(messages.values(),'run')).toMatchObject({status:'partial',inputTokens:10,outputTokens:3,totalTokens:13,measurementId:'run'});
  });
  it('reads reported first-party windows and bounds a stalled optional quota control call',async()=>{
    const env={CLAUDE_MOCK_MODE:'quota'};const provider=new ClaudeAdapter({executable:fixture,env,requestTimeoutMs:500});
    const allowance=await provider.accountAllowance();expect(allowance).toMatchObject({status:'available',windows:[{id:'five_hour',usedPercent:42,resetsAt:'2030-01-01T00:00:00.000Z'}]});
    env.CLAUDE_MOCK_MODE='quota-hang';const started=Date.now();const stale=await provider.accountAllowance();
    expect(stale).toMatchObject({status:'stale',updatedAt:allowance.updatedAt,windows:allowance.windows});expect(Date.now()-started).toBeLessThan(2500);
  });
});
