// Opt-in installed-provider verification. Only disposable sample repositories are changed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { BossbenchRuntime } from '../../runtime/src/index.js';
import { CodexAdapter } from '../src/codex.js';
import { ClaudeAdapter } from '../src/claude.js';
import { command } from '../src/process.js';
import type { AppCommand, ProjectView } from '../../contracts/src/index.js';

const resume = process.env.BOSSBENCH_CHAT_RESUME_DIR;
const provider = process.env.BOSSBENCH_CHAT_PROVIDER ?? 'codex';
if (provider !== 'codex' && provider !== 'claude') throw new Error('Select codex or claude explicitly for the real chat probe.');
if (resume && !basename(resume).startsWith('bossbench-chat-real-')) throw new Error('Resume only a preserved disposable Boss chat fixture.');
const dataDirectory = resume ? resolve(resume) : await mkdtemp(join(tmpdir(), 'bossbench-chat-real-'));
const makeRuntime = () => new BossbenchRuntime({ dataDirectory, adapters: [provider === 'claude' ? new ClaudeAdapter({ runTimeoutMs: 180_000 }) : new CodexAdapter({ runTimeoutMs: 180_000 })] });
let runtime = makeRuntime(); let passed = false;
const send = (value: Record<string, unknown>) => runtime.command({ ...value, commandId: randomUUID() } as AppCommand);
const project = async (): Promise<ProjectView> => { const value = (await runtime.snapshot()).projects[0]; assert(value, 'Sample project missing'); return value; };
async function turn(index: number, message: string) {
  let current = await project(); let saved = current.conversation?.turns[index];
  if (!saved) await send({ type: 'sendBossMessage', projectId: current.id, message });
  else {
    assert.equal(current.conversation?.messages.find(item => item.id === saved!.userMessageId)?.content, message, 'Resume must preserve the same conversation');
    if (saved.status === 'failed' || saved.status === 'interrupted') await send({ type: 'retryBossMessage', projectId: current.id, turnId: saved.id });
  }
  await runtime.waitForIdle(); current = await project(); saved = current.conversation?.turns[index];
  assert.equal(saved?.status, 'complete', saved?.error ?? 'Boss turn did not complete');
  const reply = current.conversation!.messages.find(item => item.inReplyTo === saved!.userMessageId);
  assert(reply, 'Completed Boss turn must have a persisted reply');
  console.log(JSON.stringify({ turn: index + 1, reply: reply.content, taskIds: reply.taskIds ?? [], taskCount: current.tasks.length }));
  return { current, reply };
}

try {
  await runtime.initialize(); const status = (await runtime.snapshot()).providers.find(item => item.id === provider);
  assert(status?.ready, status?.message ?? `${provider} unavailable`); assert(status.defaultModel, 'Native default model required');
  if (!resume) {
    await send({ type: 'createSample', provider });
    const current = await project(); const model = status.models?.find(item => item.id === status.defaultModel);
    await send({ type: 'updateDefaults', projectId: current.id, configuration: { provider, model: status.defaultModel, ...(model?.efforts.includes('low') ? { effort: 'low' } : {}) } });
    await send({ type: 'updateRecipe', projectId: current.id, recipe: { check: [{ command: 'node', args: ['verify.mjs'] }] } });
  }
  const initial = await project(); const primaryBefore = (await command('git', ['rev-parse', initial.primaryBranch], { cwd: initial.repositoryPath })).trim();
  if (provider === 'claude') {
    if (!initial.conversation?.turns[1]) {
      const discussion = await turn(0, 'I prefer a calm blue accent. How would you fix a signup button that gives no feedback?');
      assert.equal(discussion.current.tasks.length, 0); assert.equal(discussion.reply.taskIds?.length ?? 0, 0);
    }
    const backlog = await turn(1, 'Save one task to backlog: investigate missing signup feedback. Do not start it yet. Include my accent preference if a visual change is later proposed.');
    assert.equal(backlog.current.tasks.length, 1); assert.equal(backlog.reply.taskIds?.length, 1);
    const task = backlog.current.tasks[0]!; assert.equal(task.stage, 'backlog'); assert.equal(task.execution, 'idle'); assert.equal(task.runs.length, 0); assert.match(task.description, /blue/i);
    assert.equal((await command('git', ['rev-parse', initial.primaryBranch], { cwd: initial.repositoryPath })).trim(), primaryBefore);
    const messages = backlog.current.conversation!.messages.map(item => item.id);
    await runtime.shutdown(); runtime = makeRuntime(); await runtime.initialize(); const restored = await project();
    assert.deepEqual(restored.conversation!.messages.map(item => item.id), messages); assert.equal(restored.tasks.length, 1); assert.equal(restored.tasks[0]!.stage, 'backlog'); assert.equal(restored.tasks[0]!.runs.length, 0);
    const report = { passed: true, provider, providerVersion: status.version, finishedAt: new Date().toISOString(), discussionTasks: 0, backlogTasks: 1, workerRuns: 0, primaryUnchanged: true, restartVerified: true, conversation: restored.conversation, task: restored.tasks[0] };
    await mkdir(resolve('.bossbench-local'), { recursive: true }); await writeFile(resolve('.bossbench-local/boss-chat-claude-workflow.json'), JSON.stringify(report, null, 2)); passed = true;
    console.log('PASS: real Claude discussion, contextual backlog, no worker, and restart.');
  } else {
  if (!initial.conversation?.turns[2]) {
    const discussion = await turn(0, 'I prefer a calm blue accent. How would you fix a signup button that gives no feedback?');
    assert.equal(discussion.current.tasks.length, 0); assert.equal(discussion.reply.taskIds?.length ?? 0, 0);
    // Persisted conversation, including the preference, must survive process replacement.
    await runtime.shutdown(); runtime = makeRuntime(); await runtime.initialize();
    const remembered = await turn(1, 'What accent color did I say I prefer?');
    assert.equal(remembered.current.tasks.length, 0); assert.equal(remembered.reply.taskIds?.length ?? 0, 0); assert.match(remembered.reply.content, /blue/i);
  }
  const backlog = await turn(2, 'Save one task to backlog: investigate missing signup feedback. Do not start it yet. Include my accent preference if a visual change is later proposed.');
  const backlogId = backlog.reply.taskIds?.[0]; assert(backlogId); assert.equal(backlog.reply.taskIds?.length, 1);
  const savedTask = backlog.current.tasks.find(item => item.id === backlogId)!;
  assert.equal(savedTask.stage, 'backlog'); assert.equal(savedTask.execution, 'idle'); assert.equal(savedTask.runs.length, 0); assert.match(savedTask.description, /blue/i);
  if (!backlog.current.conversation?.turns[3]) assert.equal(backlog.current.tasks.length, 1);

  let started = await turn(3, 'Please start one new task now to write a short nonvisual report explaining this sample project’s purpose and limitations. Inspect read-only, make no code changes, and provide a written result. This report is separate from the saved signup investigation; leave that backlog task idle.');
  const startedId = started.reply.taskIds?.[0]; assert(startedId); assert.notEqual(startedId, backlogId); assert.equal(started.reply.taskIds?.length, 1);
  let completedWork = started.current.tasks.find(item => item.id === startedId)!;
  if (resume && ['blocked', 'interrupted', 'failed'].includes(completedWork.execution)) {
    await send({ type: 'retryTask', projectId: started.current.id, taskId: startedId }); await runtime.waitForIdle();
    started = { ...started, current: await project() }; completedWork = started.current.tasks.find(item => item.id === startedId)!;
  }
  assert.equal(completedWork.stage, 'results', completedWork.intervention?.prompt ?? 'Report did not reach normal results');
  assert.equal(completedWork.evidence, 'ready'); assert(completedWork.result?.writtenResult.trim());
  for (const role of ['boss', 'worker', 'reviewer']) assert(completedWork.runs.some(run => run.role === role && run.status === 'complete'), `Missing successful ${role}`);
  assert.equal(started.current.tasks.length, 2); assert.equal(started.current.tasks.find(item => item.id === backlogId)?.runs.length, 0);
  const primaryAfter = (await command('git', ['rev-parse', started.current.primaryBranch], { cwd: started.current.repositoryPath })).trim(); assert.equal(primaryAfter, primaryBefore);
  const messageIds = started.current.conversation!.messages.map(item => item.id);
  await runtime.shutdown(); runtime = makeRuntime(); await runtime.initialize(); const restored = await project();
  assert.deepEqual(restored.conversation!.messages.map(item => item.id), messageIds); assert.equal(restored.conversation!.turns.length, 4);
  assert.equal(restored.tasks.length, 2); assert.equal(restored.tasks.find(item => item.id === backlogId)?.stage, 'backlog'); assert.equal(restored.tasks.find(item => item.id === startedId)?.evidence, 'ready');
  const report = { passed: true, provider: 'codex', providerVersion: status.version, finishedAt: new Date().toISOString(), discussionTasks: 0, contextRecalledAcrossRestart: true, backlogTaskId: backlogId, startedTaskId: startedId, taskCount: 2, primaryUnchanged: true, restartVerified: true, conversation: restored.conversation, tasks: restored.tasks.map(item => ({ id: item.id, description: item.description, stage: item.stage, execution: item.execution, runs: item.runs, writtenResult: item.result?.writtenResult })) };
  await mkdir(resolve('.bossbench-local'), { recursive: true }); await writeFile(resolve('.bossbench-local/boss-chat-real-workflow.json'), JSON.stringify(report, null, 2)); passed = true;
  console.log('PASS: real Boss discussion, persisted context, idle backlog, explicit work, and restart.');
  }
} catch (error) {
  await mkdir(resolve('.bossbench-local'), { recursive: true }); await writeFile(resolve('.bossbench-local/boss-chat-real-failure.json'), JSON.stringify({ dataDirectory, error: String(error), snapshot: await runtime.snapshot() }, null, 2));
  console.log(`Preserved fixture: BOSSBENCH_CHAT_RESUME_DIR=${dataDirectory}`); throw error;
} finally { await runtime.shutdown(); if (passed) await rm(dataDirectory, { recursive: true, force: true }); }
