import { execFile } from 'node:child_process';
import { access, copyFile, lstat, mkdir, open, realpath, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
export class RepositoryError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'RepositoryError'; }
}
export interface RepositoryInspection { root: string; primaryBranch: string; head: string; dirty: boolean }
export interface PublicationReceipt { commit: string; alreadyApplied: boolean }

const managedWorktrees = new Map<string, { gitDirectory: string; commonDirectory: string }>();

/** Only registered worktrees may grant a provider access outside its checkout. */
export async function workspaceGitWriteRoots(workspace: string): Promise<string[]> {
  const root = await realpath(workspace);
  const registered = managedWorktrees.get(root);
  if (!registered) {
    if ((await lstat(path.join(root, '.git')).catch(() => undefined))?.isFile()) throw new RepositoryError('UNREGISTERED_WORKTREE', 'This worktree must be registered by the runtime before a worker can write to Git.');
    return [workspace, path.join(workspace, '.git')];
  }
  const gitDirectory = await realpath(await git(root, ['rev-parse', '--absolute-git-dir']));
  const commonDirectory = await realpath(path.resolve(root, await git(root, ['rev-parse', '--git-common-dir'])));
  if (gitDirectory !== registered.gitDirectory || commonDirectory !== registered.commonDirectory) throw new RepositoryError('WORKTREE_CHANGED', 'The assigned worktree Git metadata changed.');
  // Detached commits need this worktree's index/HEAD and the shared object store.
  // Do not grant the shared refs, config, other worktree indexes, or main checkout.
  return [workspace, path.join(workspace, '.git'), gitDirectory, path.join(commonDirectory, 'objects')];
}

/** All Git arguments are passed directly, without a shell. */
export async function git(cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string | Buffer; maxBuffer?: number } = {}): Promise<string> {
  const maxBuffer = options.maxBuffer ?? 32 * 1024 * 1024;
  if (options.input !== undefined) {
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
        cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }, maxBuffer,
      }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr })); else resolve(stdout.toString().trimEnd());
      });
      child.stdin?.on('error', () => { /* The exit callback supplies the command error. */ });
      child.stdin?.end(options.input);
    });
  }
  const { stdout } = await execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }, maxBuffer,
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
async function assertNoOperation(repo: string, savedResultHead?: string): Promise<void> {
  // Check the cherry-pick last so a sequence, lock or other active operation always wins.
  for (const name of ['MERGE_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock', 'CHERRY_PICK_HEAD']) {
    const location = await git(repo, ['rev-parse', '--git-path', name]);
    if (!await exists(path.resolve(repo, location))) continue;
    if (name === 'CHERRY_PICK_HEAD' && savedResultHead && await alreadyPickedResult(repo, savedResultHead)) {
      await git(repo, ['cherry-pick', '--quit']);
      return;
    }
    throw new RepositoryError('REPOSITORY_BUSY', 'Finish the existing Git operation before applying this result.');
  }
}

async function alreadyPickedResult(repo: string, savedHead: string): Promise<boolean> {
  if (await commit(repo, 'HEAD') !== oid(savedHead) || await git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])) return false;
  // Compare the paths, modes and full old/new object IDs. The parents can differ
  // because a worker may have replayed its review commit on repaired application code.
  const delta = (revision: string) => git(repo, ['diff-tree', '--no-commit-id', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', '-r', '-z', revision, '--']);
  const picked = await delta(await commit(repo, 'CHERRY_PICK_HEAD'));
  // The Git wrapper decodes UTF-8. An undecodable path cannot prove identity.
  if (!picked) return false;
  const saved = await delta(savedHead);
  if (!saved) return false;
  if (!picked.includes('\uFFFD') && picked === saved) return true;

  // The same edit can have different blob IDs after nearby application code
  // changes. Replay the single pick on the saved parent in Git's object store
  // and require the entire resulting tree to match. Leave conflicts alone.
  const parents = async (revision: string) => (await git(repo, ['rev-list', '--parents', '-n', '1', revision])).split(' ');
  const [original, result] = await Promise.all([parents('CHERRY_PICK_HEAD'), parents(savedHead)]);
  if (original.length !== 2 || result.length !== 2) return false;
  const replay = await git(repo, ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${original[1]}`, result[1]!, original[0]!]).catch(() => undefined);
  return !!replay && replay === await git(repo, ['rev-parse', `${savedHead}^{tree}`]);
}

async function detectPrimaryBranch(root: string): Promise<string> {
  const remote = await git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).catch(() => '');
  const current = await git(root, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '');
  const candidates = ['main', remote.replace(/^refs\/remotes\/origin\//, ''), 'master', current.replace(/^refs\/heads\//, '')];
  for (const branch of new Set(candidates.filter(Boolean))) {
    try { await commit(root, `refs/heads/${branch}`); return branch; }
    catch { /* A remote default may have no local branch. */ }
  }
  throw new RepositoryError('NO_PRIMARY', 'The repository needs an initial commit and a primary branch.');
}

export class RepositoryService {
  async inspect(repositoryPath: string, configuredBranch?: string): Promise<RepositoryInspection> {
    let root: string;
    try { root = await realpath(await git(repositoryPath, ['rev-parse', '--show-toplevel'])); }
    catch { throw new RepositoryError('NOT_REPOSITORY', 'Choose an existing Git working repository.'); }
    const primaryBranch = configuredBranch ?? await detectPrimaryBranch(root);
    return { root, primaryBranch, head: await commit(root, `refs/heads/${primaryBranch}`), dirty: await this.changed(root) };
  }

  async createWorktree(repo: string, workspacePath: string, baseCommit: string): Promise<string> {
    oid(baseCommit);
    const source = await realpath(repo);
    const destination = path.resolve(workspacePath);
    if (destination === source || destination.startsWith(source + path.sep)) throw new RepositoryError('UNSAFE_WORKSPACE', 'Task worktrees must be outside the source checkout.');
    if (await exists(destination)) throw new RepositoryError('WORKSPACE_EXISTS', 'A worker workspace already exists at the requested location.');
    await mkdir(path.dirname(destination), { recursive: true });
    await git(source, ['worktree', 'add', '--detach', '--', destination, baseCommit]);
    await this.registerWorktree(source, destination);
    await this.copyIncludedFiles(source, destination);
    return destination;
  }

  async registerWorktree(repo: string, workspace: string): Promise<void> {
    const root = await realpath(workspace);
    const commonDirectory = await realpath(path.resolve(repo, await git(repo, ['rev-parse', '--git-common-dir'])));
    const actualCommon = await realpath(path.resolve(root, await git(root, ['rev-parse', '--git-common-dir'])));
    const gitDirectory = await realpath(await git(root, ['rev-parse', '--absolute-git-dir']));
    const registeredRoots = await Promise.all((await worktrees(repo)).map(item => realpath(item.root).catch(() => item.root)));
    if (actualCommon !== commonDirectory || path.dirname(gitDirectory) !== path.join(commonDirectory, 'worktrees') || !registeredRoots.includes(root)) throw new RepositoryError('INVALID_WORKTREE', 'The workspace is not a linked worktree of this project.');
    if ((await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])) !== 'HEAD') throw new RepositoryError('WORKTREE_BRANCH_CHANGED', 'The managed worktree is no longer detached. Its files and branch have been preserved.');
    managedWorktrees.set(root, { gitDirectory, commonDirectory });
  }

  async reusableWorktree(repo: string, workspace: string, base: string, allowDirty = false, savedResultHead?: string): Promise<boolean> {
    try {
      await this.registerWorktree(repo, workspace);
      await git(workspace, ['merge-base', '--is-ancestor', oid(base), 'HEAD']);
      await assertNoOperation(workspace, savedResultHead);
      return allowDirty || !await this.changed(workspace);
    } catch { return false; }
  }

  async removeWorktree(repo: string, workspace: string): Promise<void> {
    await this.registerWorktree(repo, workspace);
    const root = await realpath(workspace);
    await assertNoOperation(root);
    await git(repo, ['worktree', 'remove', '--', root]);
    managedWorktrees.delete(root);
  }

  private async copyIncludedFiles(source: string, destination: string): Promise<void> {
    const include = path.join(source, '.worktreeinclude');
    if (!(await lstat(include).catch(() => undefined))?.isFile()) return;
    // Git itself interprets the ignore patterns. Intersect with the project's
    // ignored files so ordinary untracked files never get copied implicitly.
    const selected = await git(source, ['ls-files', '--others', '--ignored', `--exclude-from=${include}`, '-z']);
    if (!selected) return;
    let ignored: string;
    try { ignored = await git(source, ['check-ignore', '--stdin', '-z'], { input: selected }); }
    catch (error) { if ((error as { code?: number }).code === 1) return; throw error; }
    for (const file of ignored.split('\0').filter(Boolean)) {
      const parts = file.split('/');
      if (parts.some(part => !part || part === '..' || part === '.git') || path.isAbsolute(file)) continue;
      let safe = true;
      for (let i = 1; i <= parts.length; i++) {
        const entry = await lstat(path.join(source, ...parts.slice(0, i))).catch(() => undefined);
        const target = await lstat(path.join(destination, ...parts.slice(0, i))).catch(() => undefined);
        if (!entry || entry.isSymbolicLink() || target?.isSymbolicLink() || (i < parts.length && target && !target.isDirectory())) { safe = false; break; }
      }
      if (!safe || !(await lstat(path.join(source, file))).isFile()) continue;
      const target = path.join(destination, file);
      await mkdir(path.dirname(target), { recursive: true });
      try { await copyFile(path.join(source, file), target, constants.COPYFILE_EXCL); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
  }

  async head(workspace: string): Promise<string> { return commit(workspace, 'HEAD'); }
  async changed(workspace: string): Promise<boolean> { return (await git(workspace, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).length > 0; }

  async retainCommit(repo: string, candidateCommit: string, refName: string): Promise<string> {
    oid(candidateCommit);
    if (!refName.startsWith('refs/bossbench/')) throw new RepositoryError('INVALID_REFERENCE', 'Retained results must use a Bossbench reference.');
    try { await git(repo, ['check-ref-format', refName]); } catch { throw new RepositoryError('INVALID_REFERENCE', 'The result reference is invalid.'); }
    // All task worktrees already share their objects with the project. Never
    // fetch, clone, or alter a remote to retain a candidate.
    await commit(repo, candidateCommit);
    let previous: string | undefined;
    try { previous = await commit(repo, refName); } catch { /* New pin. */ }
    if (previous === candidateCommit) return candidateCommit;
    if (previous) throw new RepositoryError('REFERENCE_CONFLICT', 'A retained result reference cannot be replaced by another commit.');
    try { await git(repo, ['update-ref', refName, candidateCommit, '0'.repeat(candidateCommit.length)]); }
    catch (error) { if (await commit(repo, refName).catch(() => undefined) !== candidateCommit) throw error; }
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
      for (const source of sources) {
        // Each accepted delta can add a file that another delta also adds.
        // Refresh stat entries after prior applies for Git's three-way add/add
        // path. Only this private index is refreshed; its tree is unchanged.
        try { await git(repo,['update-index','--refresh'],{env}); } catch(error) {if((error as {code?:number}).code!==1)throw error;}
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
