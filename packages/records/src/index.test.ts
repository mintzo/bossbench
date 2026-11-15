import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProjectRecord, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { RecordsStore } from './index.js';
import { validate } from './schema.js';

describe('RecordsStore portable milestones', () => {
  let directory: string; let repo: string; let store: RecordsStore; let record: ProjectRecord;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'bossbench-records-'));
    repo = path.join(directory, 'source'); await mkdir(repo);
    await git(repo, ['init', '-b', 'main']);
    await writeFile(path.join(repo, 'app.txt'), 'Application\n'); await git(repo, ['add', 'app.txt']);
    await git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'Initial']);
    store = new RecordsStore(repo, path.join(directory, 'local'));
    record = { schemaVersion: 2, id: 'project_1', name: 'Sample', primaryBranch: 'main', defaults: { provider: 'fake' }, recipe: { check: [] }, tasks: [], revision: 1, commandIds: [], createdAt: new Date().toISOString() };
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
  it('retains separate bounded repair budgets and the one saved reassessment',async()=>{
    const state:NonNullable<Task['automaticRepair']>={phase:'execution',kind:'verification',attempts:4,lastFailure:'a'.repeat(64),stopped:'limit',setup:{attempts:1,lastFailure:'b'.repeat(64)},reassessment:{status:'repair',summary:'Use the event payload.',instructions:'Test each queued logout and login.'}};
    record.tasks.push({...task(),automaticRepair:state});await store.save(record,'Save bounded reassessment');
    expect((await store.load())!.tasks[0]!.automaticRepair).toEqual(state);
    for(const patch of [{attempts:5},{reassessment:undefined},{setup:{...state.setup!,attempts:3}},{reassessment:{status:'needs-input' as const,summary:'Missing choice.'}}]) {
      record.tasks[0]!.automaticRepair={...state,...patch};expect(()=>validate(record)).toThrow(/bounded budgets/);
    }
  });
  function task(): Task {
    return { id: 'task_1', ticketId: 'ticket_1', title: 'Accepted outcome', description: 'Preserve this intent', revision: 1, createdAt: record.createdAt, updatedAt: record.createdAt, configuration: { provider: 'fake' }, stage: 'applying', execution: 'queued', evidence: 'ready', decision: 'completion-requested', attention: 'none', integration: 'queued', acceptedResultId: 'result_1', answers: [{ question: 'Which color?', answer: 'Blue' }], runs: [], history: [] };
  }
  it('reconstructs decisions without local indexes and never stages unrelated edits', async () => {
    expect(await store.load()).toBeNull();
    const main = await git(repo, ['rev-parse', 'main']);
    await writeFile(path.join(repo, 'app.txt'), 'User draft\n'); await git(repo, ['add', 'app.txt']);
    const staged = await git(repo, ['diff', '--cached']);
    record.recipe.commandTimeoutMs=600_000;
    record.tasks.push({...task(),automaticRepair:{phase:'execution',attempts:2,lastFailure:'a'.repeat(64),stopped:'limit'}}); await store.save(record, 'Accept selected result');
    await rm(path.join(directory, 'local'), { recursive: true, force: true });
    const reopened = new RecordsStore(repo, path.join(directory, 'new-installation'));
    expect(await reopened.load()).toEqual(record);
    expect(await git(repo, ['rev-parse', 'main'])).toBe(main);
    expect(await git(repo, ['diff', '--cached'])).toBe(staged);
    expect(await readFile(path.join(repo, 'app.txt'), 'utf8')).toBe('User draft\n');
    expect(await reopened.readText('.boss/tasks/task_1/brief.md')).toContain('Preserve this intent');
  });
  it('makes repeated saves idempotent and rejects stale changed records', async () => {
    const first = await store.save(record, 'Create');
    expect(await store.save(record, 'Retry')).toBe(first);
    await expect(store.save({ ...record, name: 'Stale overwrite' }, 'Bad')).rejects.toMatchObject({ code: 'RECORD_CONFLICT' });
    record.revision++; record.name = 'Updated';
    const second = await store.save(record, 'Update');
    expect(second).not.toBe(first);
    expect(await store.load()).toEqual(record);
  });
  it('serializes snapshots independently of subsequent caller mutations', async () => {
    const first = store.save(record, 'First');
    record.revision++; record.name = 'Second';
    const second = store.save(record, 'Second');
    const [a, b] = await Promise.all([first, second]);
    expect(a).not.toBe(b);
    expect(await store.load()).toEqual(record);
    expect(await git(repo, ['rev-list', '--count', 'bossbench/state'])).toBe('2');
  });
  it('refuses silent active-task deletion and nonportable artifact paths', async () => {
    record.tasks.push(task()); await store.save(record, 'Create');
    await expect(store.save({ ...record, revision: 2, tasks: [] }, 'Delete')).rejects.toMatchObject({ code: 'ARCHIVE_REQUIRED' });
    record.revision++;
    record.tasks[0].result = { id: 'result_1', taskId: 'task_1', ticketId: 'ticket_1', runId: 'run_1', sourceCommit: 'a'.repeat(40), baseCommit: 'b'.repeat(40), summary: 'Done', writtenResult: 'Done', checks: [], artifacts: [{ path: '/tmp/private.png', sha256: 'a', mediaType: 'image/png', size: 1 }], createdAt: record.createdAt };
    await expect(store.save(record, 'Bad artifact')).rejects.toMatchObject({ code: 'INVALID_RECORD' });
  });
  it('does not advance metadata behind a user checkout of the state branch', async () => {
    const initial = await store.save(record, 'Create');
    await git(repo, ['checkout', 'bossbench/state']);
    await expect(store.save({ ...record, revision: 2 }, 'Unsafe')).rejects.toMatchObject({ code: 'RECORD_BRANCH_CHECKED_OUT' });
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(initial);
  });
});
