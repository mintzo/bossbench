import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, RepositoryService } from './index.js';

describe('RepositoryService real Git workflows', () => {
  let directory: string; let repo: string; let base: string;
  const service = new RepositoryService();
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'bossbench-git-'));
    repo = path.join(directory, 'source'); await mkdir(repo);
    await git(repo, ['init', '-b', 'main']);
    await git(repo, ['config', 'user.name', 'Test']); await git(repo, ['config', 'user.email', 'test@example.invalid']);
    await writeFile(path.join(repo, 'README.md'), 'Original\n');
    await git(repo, ['add', 'README.md']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Initial']);
    base = await service.head(repo);
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
  async function candidate(file = 'result.txt', contents = 'Accepted result\n'): Promise<{ workspace: string; head: string }> {
    const workspace = await service.createWorkspace(repo, path.join(directory, 'worker'), base);
    await writeFile(path.join(workspace, file), contents);
    await git(workspace, ['add', '-f', file]); await git(workspace, ['commit', '-m', 'Worker result']);
    const head = await service.head(workspace);
    await service.importCandidate(repo, workspace, head, 'refs/bossbench/candidates/first');
    return { workspace, head };
  }
  it('publishes the worker commit while keeping checkout, index and primary consistent; retry is idempotent', async () => {
    const { workspace, head } = await candidate();
    expect(await git(workspace, ['remote'])).toBe('');
    await expect(readFile(path.join(workspace, '.git/objects/info/alternates'))).rejects.toThrow();
    expect(await service.head(repo)).toBe(base);
    expect(await service.publish(repo, 'main', base, head)).toEqual({ commit: head, alreadyApplied: false });
    expect(await readFile(path.join(repo, 'result.txt'), 'utf8')).toBe('Accepted result\n');
    expect(await service.changed(repo)).toBe(false);
    expect(await service.publish(repo, 'main', base, head)).toEqual({ commit: head, alreadyApplied: true });
    expect(await git(repo, ['rev-list', '--count', 'main'])).toBe('2');
  });
  it('preserves dirty tracked files and the index when completion is blocked', async () => {
    const { head } = await candidate();
    await writeFile(path.join(repo, 'README.md'), 'User draft\n');
    await git(repo, ['add', 'README.md']);
    const staged = await git(repo, ['diff', '--cached']);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'DIRTY_CHECKOUT' });
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('User draft\n');
    expect(await git(repo, ['diff', '--cached'])).toBe(staged);
    expect(await service.head(repo)).toBe(base);
  });
  it('does not overwrite ignored files obstructing an accepted change', async () => {
    await writeFile(path.join(repo, '.gitignore'), 'result.txt\n');
    await git(repo, ['add', '.gitignore']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Ignore local output']);
    base = await service.head(repo);
    const { head } = await candidate();
    await writeFile(path.join(repo, 'result.txt'), 'Private local data\n');
    expect(await service.changed(repo)).toBe(false);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'PUBLICATION_FAILED' });
    expect(await readFile(path.join(repo, 'result.txt'), 'utf8')).toBe('Private local data\n');
    expect(await service.head(repo)).toBe(base);
  });
  it('rejects advancing primary without losing either branch', async () => {
    const { head } = await candidate();
    await writeFile(path.join(repo, 'external.txt'), 'External work\n');
    await git(repo, ['add', 'external.txt']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'External']);
    const external = await service.head(repo);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'BASE_CHANGED' });
    expect(await service.head(repo)).toBe(external);
    expect(await git(repo, ['rev-parse', 'refs/bossbench/candidates/first'])).toBe(head);
  });
  it('rebuilds a workspace from a commit retained only by a custom source ref', async () => {
    const { head } = await candidate();
    const recreated = await service.createWorkspace(repo, path.join(directory, 'recovered'), head);
    expect(await service.head(recreated)).toBe(head);
    expect(await git(recreated, ['remote'])).toBe('');
    expect(await readFile(path.join(recreated, 'result.txt'), 'utf8')).toBe('Accepted result\n');
  });
  it('updates unchecked-out primary while preserving another dirty branch checkout', async () => {
    const { head } = await candidate();
    await git(repo, ['checkout', '-b', 'personal']);
    await writeFile(path.join(repo, 'README.md'), 'Personal draft\n');
    await service.publish(repo, 'main', base, head);
    expect(await service.head(repo)).toBe(base);
    expect(await git(repo, ['rev-parse', 'main'])).toBe(head);
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('Personal draft\n');
  });
  it('blocks an active Git operation and keeps retained pins immutable', async () => {
    const { workspace, head } = await candidate();
    await writeFile(path.join(repo, '.git', 'CHERRY_PICK_HEAD'), base + '\n');
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'REPOSITORY_BUSY' });
    await expect(service.importCandidate(repo, workspace, base, 'refs/bossbench/candidates/first')).rejects.toMatchObject({ code: 'REFERENCE_CONFLICT' });
    await expect(service.importCandidate(repo, workspace, head, 'refs/heads/main')).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
  });
  it('validates the exact accepted change on an advanced primary without losing independent work', async () => {
    const source = await candidate();
    await writeFile(path.join(repo, 'external.txt'), 'Another accepted ticket\n');
    await git(repo, ['add', 'external.txt']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Independent integration']);
    const currentBase = await service.head(repo);
    const integrated = await service.createWorkspace(repo, path.join(directory, 'integration'), currentBase);
    await service.importCandidate(integrated, source.workspace, source.head, 'refs/bossbench/source');
    await writeFile(path.join(integrated, 'result.txt'), 'Accepted result\n');
    await git(integrated, ['add', 'result.txt']); await git(integrated, ['commit', '-m', 'Apply accepted result']);
    const head = await service.head(integrated);
    expect((await service.verifyAcceptedCandidate(integrated, head, currentBase, base, source.head)).changedPaths).toEqual(['result.txt']);
    expect(await service.changed(integrated)).toBe(false);
    await service.importCandidate(repo, integrated, head, 'refs/bossbench/verified');
    await service.publish(repo, 'main', currentBase, head);
    expect(await readFile(path.join(repo, 'external.txt'), 'utf8')).toBe('Another accepted ticket\n');
    expect(await readFile(path.join(repo, 'result.txt'), 'utf8')).toBe('Accepted result\n');
  });
  it('verifies a clean three-way reconciliation when current edits changed patch context', async () => {
    const original='First\nMiddle one\nMiddle two\nLast\n';
    await writeFile(path.join(repo,'README.md'),original);await git(repo,['add','README.md']);await git(repo,['-c','commit.gpgSign=false','commit','-m','Prepare context fixture']);base=await service.head(repo);
    const source=await candidate('README.md',original.replace('First','Accepted first'));
    await writeFile(path.join(repo,'README.md'),original.replace('Last','External last'));await git(repo,['add','README.md']);await git(repo,['-c','commit.gpgSign=false','commit','-m','External context edit']);const current=await service.head(repo);
    const integrated=await service.createWorkspace(repo,path.join(directory,'integration'),current);await service.importCandidate(integrated,source.workspace,source.head,'refs/bossbench/source');
    await writeFile(path.join(integrated,'README.md'),original.replace('First','Accepted first').replace('Last','External last'));await git(integrated,['add','README.md']);await git(integrated,['commit','-m','Worker clean reconciliation']);
    expect((await service.verifyAcceptedCandidate(integrated,await service.head(integrated),current,base,source.head)).changedPaths).toEqual(['README.md']);expect(await service.changed(integrated)).toBe(false);expect(await service.head(repo)).toBe(current);
  });
  it('accepts an unchanged candidate only when the exact accepted change is already committed', async () => {
    const source=await candidate();
    await expect(service.verifyAcceptedCandidate(repo,base,base,base,source.head)).rejects.toMatchObject({code:'ACCEPTED_CHANGE_MISMATCH'});
    await service.publish(repo,'main',base,source.head);
    expect((await service.verifyAcceptedCandidate(repo,source.head,source.head,base,source.head)).tree).toBe(await git(repo,['rev-parse',`${source.head}^{tree}`]));
    expect(await git(repo,['rev-list','--count','main'])).toBe('2');
  });
  it('rejects an integration candidate that includes an unaccepted extra file', async () => {
    const source = await candidate();
    const integrated = await service.createWorkspace(repo, path.join(directory, 'integration'), base);
    await service.importCandidate(integrated, source.workspace, source.head, 'refs/bossbench/source');
    await writeFile(path.join(integrated, 'result.txt'), 'Accepted result\n');
    await writeFile(path.join(integrated, 'unaccepted.txt'), 'This was not accepted\n');
    await git(integrated, ['add', '.']); await git(integrated, ['commit', '-m', 'Incorrect candidate']);
    await expect(service.verifyAcceptedCandidate(integrated, await service.head(integrated), base, base, source.head)).rejects.toMatchObject({ code: 'ACCEPTED_CHANGE_MISMATCH' });
    expect(await service.head(repo)).toBe(base);
  });
  it('rejects guessed conflict resolution even if an integration worker committed it', async () => {
    const source = await candidate('README.md', 'Selected behavior\n');
    await writeFile(path.join(repo, 'README.md'), 'Different behavior on primary\n');
    await git(repo, ['add', '.']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Different product choice']);
    const currentBase = await service.head(repo);
    const integrated = await service.createWorkspace(repo, path.join(directory, 'integration'), currentBase);
    await service.importCandidate(integrated, source.workspace, source.head, 'refs/bossbench/source');
    await writeFile(path.join(integrated, 'README.md'), 'Selected behavior\n');
    await git(integrated, ['add', '.']); await git(integrated, ['commit', '-m', 'Guessed conflict resolution']);
    await expect(service.verifyAcceptedCandidate(integrated, await service.head(integrated), currentBase, base, source.head)).rejects.toMatchObject({ code: 'ACCEPTED_CHANGE_CONFLICT' });
    expect(await service.head(repo)).toBe(currentBase);
  });
});
