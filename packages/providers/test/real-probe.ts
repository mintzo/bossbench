// Explicit, opt-in provider probe. Creates and changes only a disposable repository.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAdapter } from '../src/index.js';
import { command } from '../src/process.js';

const cwd = await mkdtemp(join(tmpdir(), 'bossbench-codex-probe-'));
try {
  await command('git', ['init', '-b', 'main'], { cwd });
  await writeFile(join(cwd, 'sample.txt'), 'initial\n');
  await command('git', ['add', 'sample.txt'], { cwd });
  const identity = ['-c', 'user.name=Bossbench Probe', '-c', 'user.email=probe@bossbench.local', '-c', 'commit.gpgsign=false'];
  await command('git', [...identity, 'commit', '-m', 'Initial disposable fixture'], { cwd });
  const before = (await command('git', ['rev-parse', 'HEAD'], { cwd })).trim();
  const adapter = new CodexAdapter({ runTimeoutMs: 180_000 });
  const status = await adapter.detect();
  console.log(JSON.stringify({ phase: 'detection', ready: status.ready, version: status.version, modelCount: status.models?.length, message: status.message }));
  if (!status.ready) throw new Error(status.message);
  const result = await adapter.run({
    id: 'real-probe', role: 'worker', cwd, config: { provider: 'codex' },
    prompt: 'This is an authorized disposable fixture. Change sample.txt to exactly "verified\\n". Commit that one file using git -c user.name="Bossbench Probe" -c user.email="probe@bossbench.local" -c commit.gpgsign=false commit. Do not inspect any other folders. Return summary and whether you actually committed the change. If permission prevents Git, report it honestly.',
    outputSchema: { type: 'object', additionalProperties: false, required: ['summary', 'committed'], properties: { summary: { type: 'string' }, committed: { type: 'boolean' } } },
    onEvent(event) { if (event.type === 'tool' || event.text?.startsWith('Running')) console.log(JSON.stringify(event)); },
  });
  const after = (await command('git', ['rev-parse', 'HEAD'], { cwd })).trim();
  const content = await readFile(join(cwd, 'sample.txt'), 'utf8');
  const dirty = (await command('git', ['status', '--porcelain'], { cwd })).trim();
  console.log(JSON.stringify({ phase: 'result', result, verifiedCommit: before !== after && content === 'verified\n' && !dirty }));
  if (before === after || content !== 'verified\n' || dirty) process.exitCode = 1;
} finally {
  await rm(cwd, { recursive: true, force: true });
}
