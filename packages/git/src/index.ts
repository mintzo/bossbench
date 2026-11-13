import { execFile } from 'node:child_process';
import { access, mkdir, open, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
export class RepositoryError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'RepositoryError'; }
}
export interface RepositoryInspection { root: string; primaryBranch: string; head: string; dirty: boolean }
export interface PublicationReceipt { commit: string; alreadyApplied: boolean }

/** All Git arguments are passed directly, without a shell. */
export async function git(cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string | Buffer } = {}): Promise<string> {
  if (options.input !== undefined) {
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
        cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }, maxBuffer: 32 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr })); else resolve(stdout.toString().trimEnd());
      });
      child.stdin?.on('error', () => { /* The exit callback supplies the command error. */ });
      child.stdin?.end(options.input);
    });
  }
  const { stdout } = await execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.trimEnd();
}
function oid(value: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)) throw new RepositoryError('INVALID_REVISION', 'An exact commit ID is required.');
  return value;
}
async function exists(file: string): Promise<boolean> { try { await access(file); return true; } catch { return false; } }
async function branchRef(repo: string, branch: string): Promise<string> {
  const ref = `refs/heads/${branch}`;
  try { await git(repo, ['check-ref-format', ref]); } catch { throw new RepositoryError('INVALID_BRANCH', 'The target branch name is invalid.'); }
  if (branch.startsWith('-')) throw new RepositoryError('INVALID_BRANCH', 'The target branch name is invalid.');
  return ref;
}
async function commit(repo: string, revision: string): Promise<string> {
  return git(repo, ['rev-parse', '--verify', `${revision}^{commit}`]);
}
async function worktrees(repo: string): Promise<{ root: string; branch?: string }[]> {
  const listing = await git(repo, ['worktree', 'list', '--porcelain', '-z']);
  return listing.split('\0\0').filter(Boolean).map(block => {
    const lines = block.split('\0');
    return { root: lines.find(line => line.startsWith('worktree '))!.slice(9), branch: lines.find(line => line.startsWith('branch '))?.slice(7) };
  });
}
async function assertNoOperation(repo: string): Promise<void> {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']) {
    const location = await git(repo, ['rev-parse', '--git-path', name]);
    if (await exists(path.resolve(repo, location))) throw new RepositoryError('REPOSITORY_BUSY', 'Finish the existing Git operation before applying this result.');
  }
}

export class RepositoryService {
  async inspect(repositoryPath: string): Promise<RepositoryInspection> {
    let root: string;
    try { root = await realpath(await git(repositoryPath, ['rev-parse', '--show-toplevel'])); }
    catch { throw new RepositoryError('NOT_REPOSITORY', 'Choose an existing Git working repository.'); }
    let primaryBranch: string | undefined;
    try {
      const remoteHead = await git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD']);
      const candidate = remoteHead.replace(/^refs\/remotes\/origin\//, '');
      await commit(root, `refs/heads/${candidate}`); primaryBranch = candidate;
    } catch { /* A local repository need not have an origin. */ }
    for (const candidate of ['main', 'master']) {
      if (primaryBranch) break;
      try { await commit(root, `refs/heads/${candidate}`); primaryBranch = candidate; } catch { /* Try the next conventional primary. */ }
    }
    if (!primaryBranch) {
      try { primaryBranch = await git(root, ['symbolic-ref', '--short', 'HEAD']); await commit(root, 'HEAD'); }
      catch { throw new RepositoryError('NO_PRIMARY', 'The repository needs an initial commit and a primary branch.'); }
    }
    return { root, primaryBranch, head: await commit(root, `refs/heads/${primaryBranch}`), dirty: await this.changed(root) };
  }

  async createWorkspace(repo: string, workspacePath: string, baseCommit: string): Promise<string> {
    oid(baseCommit);
    const source = await realpath(repo);
    const destination = path.resolve(workspacePath);
    if (destination === source || destination.startsWith(source + path.sep)) throw new RepositoryError('UNSAFE_WORKSPACE', 'Worker clones must be outside the source checkout.');
    if (await exists(destination)) throw new RepositoryError('WORKSPACE_EXISTS', 'A worker workspace already exists at the requested location.');
    await mkdir(path.dirname(destination), { recursive: true });
    // --no-local prevents hardlinks and alternates, including for a local source.
    await git(source, ['clone', '--no-local', '--no-hardlinks', '--no-checkout', '--', source, destination]);
    try {
      // Custom pinned refs are not necessarily copied by clone. Fetch the exact ID.
      await git(destination, ['fetch', '--no-tags', 'origin', baseCommit]);
      await git(destination, ['checkout', '-b', 'bossbench/work', baseCommit]);
      await git(destination, ['remote', 'remove', 'origin']);
      await rm(path.join(destination, '.git', 'FETCH_HEAD'), { force: true });
      await git(destination, ['config', '--local', 'user.name', 'Bossbench Worker']);
      await git(destination, ['config', '--local', 'user.email', 'worker@bossbench.local']);
      await git(destination, ['config', '--local', 'commit.gpgSign', 'false']);
      return destination;
    } catch (error) {
      // Preserve a failed clone for diagnosis; never silently reuse a partial one.
      try { await git(destination, ['remote', 'remove', 'origin']); } catch { /* Already absent. */ }
      throw error;
    }
  }

  async head(workspace: string): Promise<string> { return commit(workspace, 'HEAD'); }
  async changed(workspace: string): Promise<boolean> { return (await git(workspace, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).length > 0; }

  async importCandidate(repo: string, workspace: string, candidateCommit: string, refName: string): Promise<string> {
    oid(candidateCommit);
    if (!refName.startsWith('refs/bossbench/')) throw new RepositoryError('INVALID_REFERENCE', 'Imported results must use a Bossbench reference.');
    try { await git(repo, ['check-ref-format', refName]); } catch { throw new RepositoryError('INVALID_REFERENCE', 'The result reference is invalid.'); }
    await commit(workspace, candidateCommit);
    await git(repo, ['fetch', '--no-tags', '--no-write-fetch-head', '--', await realpath(workspace), candidateCommit]);
    let previous: string | undefined;
    try { previous = await commit(repo, refName); } catch { /* New pin. */ }
    if (previous === candidateCommit) return candidateCommit;
    if (previous) throw new RepositoryError('REFERENCE_CONFLICT', 'A retained result reference cannot be replaced by another commit.');
    await git(repo, ['update-ref', refName, candidateCommit, '0'.repeat(candidateCommit.length)]);
    return candidateCommit;
  }

  async isApplied(repo: string, primaryBranch: string, candidateCommit: string): Promise<boolean> {
    oid(candidateCommit);
    const target = await branchRef(repo, primaryBranch);
    try { await git(repo, ['merge-base', '--is-ancestor', candidateCommit, target]); return true; }
    catch (error) { if ((error as { code?: number }).code === 1) return false; throw error; }
  }

  /** Verify immutable deltas in an independent index; the harness never commits application changes. */
  async verifyAcceptedCandidate(repo: string, candidateCommit: string, currentBase: string, acceptedBase: string, acceptedSource: string, lineageBase = acceptedBase): Promise<{ tree: string; changedPaths: string[] }> {
    return this.verifyCombinedCandidate(repo, candidateCommit, currentBase, [{ baseCommit: acceptedBase, sourceCommit: acceptedSource }], lineageBase);
  }

  async verifyCombinedCandidate(repo: string, candidateCommit: string, currentBase: string, sources: {baseCommit: string; sourceCommit: string}[], lineageBase = currentBase): Promise<{ tree: string; changedPaths: string[] }> {
    [candidateCommit, currentBase, lineageBase, ...sources.flatMap(source => [source.baseCommit, source.sourceCommit])].forEach(oid);
    const parents = (await git(repo, ['rev-list', '--parents', '-n', '1', candidateCommit])).split(' ');
    if (candidateCommit !== currentBase && (parents.length !== 2 || parents[1] !== currentBase)) throw new RepositoryError('INVALID_CANDIDATE', 'The integration worker must create one commit directly on the current primary base.');
    try {
      await git(repo, ['merge-base', '--is-ancestor', lineageBase, currentBase]);
      for (const source of sources) await git(repo, ['merge-base', '--is-ancestor', source.baseCommit, source.sourceCommit]);
    } catch { throw new RepositoryError('BASE_REWRITTEN', 'The recorded source or primary history changed. Prepare and accept a fresh result.'); }
    const index = path.resolve(repo, await git(repo, ['rev-parse', '--git-path', `bossbench-verify-${randomUUID()}.index`]));
    const env = { GIT_INDEX_FILE: index }; const changedPaths = new Set<string>();
    try {
      await git(repo, ['read-tree', currentBase], { env });
      // Git's three-way add/add path consults index stat entries even with --cached.
      // Refresh only the private index; differing candidate files remain unchanged in its tree.
      try { await git(repo,['update-index','--refresh'],{env}); } catch(error) {if((error as {code?:number}).code!==1)throw error;}
      for (const source of sources) {
        const patch = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--full-index', '--no-renames', source.baseCommit, source.sourceCommit, '--']);
        if (patch) {
          try { await git(repo, ['apply', '--cached', '--3way', '--whitespace=nowarn', '-'], { env, input: patch + '\n' }); }
          catch { throw new RepositoryError('ACCEPTED_CHANGE_CONFLICT', 'The accepted change requires conflict resolution. A worker must prepare fresh evidence for any changed result.'); }
        }
        for (const name of (await git(repo, ['diff', '--no-renames', '--name-only', '-z', source.baseCommit, source.sourceCommit, '--'])).split('\0').filter(Boolean)) changedPaths.add(name);
      }
      const expectedTree = await git(repo, ['write-tree'], { env });
      const actualTree = await git(repo, ['rev-parse', `${candidateCommit}^{tree}`]);
      if (expectedTree !== actualTree) throw new RepositoryError('ACCEPTED_CHANGE_MISMATCH', 'The integration candidate changes more than the accepted result. New evidence and acceptance are required.');
      return { tree: expectedTree, changedPaths: [...changedPaths] };
    } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
  }

  async publish(repo: string, primaryBranch: string, expectedBase: string, candidateCommit: string): Promise<PublicationReceipt> {
    oid(expectedBase); oid(candidateCommit);
    const target = await branchRef(repo, primaryBranch);
    await commit(repo, candidateCommit);
    if (await this.isApplied(repo, primaryBranch, candidateCommit)) return { commit: candidateCommit, alreadyApplied: true };
    const commonDirectory = path.resolve(repo, await git(repo, ['rev-parse', '--git-common-dir']));
    const lockPath = path.join(commonDirectory, 'bossbench-publication.lock');
    let lock;
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new RepositoryError('REPOSITORY_BUSY', 'Another publication or interrupted repository operation needs to be settled.'); throw error; }
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, operation: randomUUID() }));
      if (await this.isApplied(repo, primaryBranch, candidateCommit)) return { commit: candidateCommit, alreadyApplied: true };
      if (await commit(repo, target) !== expectedBase) throw new RepositoryError('BASE_CHANGED', 'The primary branch advanced; rebuild and verify the candidate against its current head.');
      const parents = (await git(repo, ['rev-list', '--parents', '-n', '1', candidateCommit])).split(' ');
      if (parents.length !== 2 || parents[1] !== expectedBase) throw new RepositoryError('INVALID_CANDIDATE', 'The verified candidate must be one commit based directly on the expected primary head.');
      const targetWorktrees = (await worktrees(repo)).filter(item => item.branch === target);
      if (targetWorktrees.length > 1) throw new RepositoryError('UNSAFE_CHECKOUT', 'The primary branch is checked out in multiple workspaces.');
      if (targetWorktrees.length === 1) {
        const checkout = targetWorktrees[0].root;
        await assertNoOperation(checkout);
        if (await this.changed(checkout)) throw new RepositoryError('DIRTY_CHECKOUT', 'The primary checkout has local changes. Preserve or commit your work before applying this result.');
        if (await git(checkout, ['symbolic-ref', 'HEAD']) !== target || await this.head(checkout) !== expectedBase) throw new RepositoryError('BASE_CHANGED', 'The primary checkout changed before publication.');
        try { await git(checkout, ['-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', candidateCommit]); }
        catch (error) {
          throw new RepositoryError('PUBLICATION_FAILED', `Git refused publication; no reset or cleanup was attempted. ${(error as { stderr?: string }).stderr ?? ''}`.trim());
        }
      } else {
        // Re-enumerate immediately before CAS; never knowingly move a checked-out ref.
        if ((await worktrees(repo)).some(item => item.branch === target)) throw new RepositoryError('REPOSITORY_BUSY', 'The target was checked out during publication.');
        try { await git(repo, ['update-ref', target, candidateCommit, expectedBase]); }
        catch { throw new RepositoryError('BASE_CHANGED', 'The target changed before its guarded update.'); }
      }
      if (await commit(repo, target) !== candidateCommit) throw new RepositoryError('OUTCOME_CHANGED', 'Primary changed after publication. Inspect the applied result before retrying.');
      return { commit: candidateCommit, alreadyApplied: false };
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
  }
}
