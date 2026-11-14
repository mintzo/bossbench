// Opt-in inference smoke; all project effects stay in disposable private repositories.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeAdapter } from '../src/index.js';
import { command } from '../src/process.js';
import { RepositoryService } from '../../git/src/index.js';
const root = await mkdtemp(join(tmpdir(), 'bossbench-claude-probe-')); const cwd = join(root, 'worker');
const adapter = new ClaudeAdapter({ runTimeoutMs: 180_000 });
const identity = ['-c', 'user.name=Bossbench Probe', '-c', 'user.email=probe@bossbench.local', '-c', 'commit.gpgsign=false'];
const git = (args: string[], path = cwd) => command('git', args, { cwd: path });
const schema = { type: 'object', additionalProperties: false, required: ['summary', 'writtenResult'], properties: { summary: { type: 'string' }, writtenResult: { type: 'string' } } };
try {
  await command('git', ['init', '-b', 'main', cwd]); await writeFile(join(cwd, 'sample.txt'), 'initial\n'); await git(['add', 'sample.txt']); await git([...identity, 'commit', '-m', 'Initial fixture']);
  const base = (await git(['rev-parse', 'HEAD'])).trim();
  const status = await adapter.detect(); console.log(JSON.stringify({ phase: 'detection', ready: status.ready, version: status.version, defaultModel: status.defaultModel, message: status.message })); assert(status.ready, status.message ?? 'Claude unavailable');
  const {configuration} = await adapter.resolveConfiguration({provider:'claude'});
  const worker = await adapter.run({ id: 'claude-worker-probe', role: 'worker', cwd, config: configuration, prompt: 'This is an authorized disposable repository. Change only sample.txt to exactly "verified\\n". Commit that file using your scoped Git tool. Do not inspect other folders. Report any sandbox/authentication blocker honestly.', outputSchema: schema, onEvent(event) { if (event.type === 'tool' || event.text?.startsWith('Claude request retry')) console.log(JSON.stringify(event)); } });
  const source = (await git(['rev-parse', 'HEAD'])).trim(); assert.notEqual(base, source); assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'verified\n'); assert.equal((await git(['status', '--porcelain'])).trim(), '');
  console.log(JSON.stringify({phase:'worker',usage:worker.usage,actualConfiguration:worker.actualConfiguration,verifiedCommit:true}));
  const reviewer = await adapter.run({ id: 'claude-reviewer-probe', role: 'reviewer', cwd, config: configuration, prompt: 'Read sample.txt and verify its exact content is verified followed by one newline. Return passed true only after inspecting it. Do not write any files.', outputSchema:{type:'object',additionalProperties:false,required:['passed','summary'],properties:{passed:{type:'boolean'},summary:{type:'string'}}} });
  assert.equal((reviewer.structured as {passed:boolean}).passed,true); assert.equal((await git(['rev-parse','HEAD'])).trim(),source); assert.equal((await git(['status','--porcelain'])).trim(),'');
  console.log(JSON.stringify({phase:'reviewer',verifiedReadOnly:true,usage:reviewer.usage}));
  const candidate=join(root,'candidate'); await new RepositoryService().createWorktree(cwd,candidate,base);
  const integrated=await adapter.run({id:'claude-integrator-probe',role:'integrator',cwd:candidate,config:configuration,context:{baseCommit:base,sourceCommit:source,operationId:'probe'},prompt:'Use your scoped Git tool to integrate the accepted source and commit the result. Verify sample.txt is exactly verified followed by a newline.',outputSchema:schema});
  assert.equal(await readFile(join(candidate,'sample.txt'),'utf8'),'verified\n'); assert.notEqual((await git(['rev-parse','HEAD'],candidate)).trim(),base); assert.equal((await git(['status','--porcelain'],candidate)).trim(),'');
  console.log(JSON.stringify({phase:'integrator',verifiedCommit:true,usage:integrated.usage}));
} finally { await rm(root, {recursive:true,force:true}); }
