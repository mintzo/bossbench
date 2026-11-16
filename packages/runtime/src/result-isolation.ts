import type { ResultManifest } from '../../contracts/src/index.js';
import { needsReviewIsolation } from '../../contracts/src/presentation.js';
import { git, RepositoryError } from '../../git/src/index.js';

export function assertReviewIsolation(result: ResultManifest): void {
  if (needsReviewIsolation(result)) throw new RepositoryError('REVIEW_ISOLATION_REQUIRED', 'This older result may include review-only code. Prepare a new revision that separates the application changes from its preview before completing it.');
}

/** Check the two immutable boundaries before any checks, captures or publication. */
export async function resultCommits(workspace: string, base: string, applicationCommit: string | null | undefined, hasPresentation: boolean): Promise<{ source: string; reviewSource: string }> {
  const reviewSource = await git(workspace, ['rev-parse', 'HEAD']);
  if (!applicationCommit && hasPresentation && reviewSource !== base) throw new RepositoryError('REVIEW_ISOLATION_REQUIRED', 'The result must identify its clean applicationCommit before preview-only edits. Reprepare the result with application changes committed first and review scaffolding in a separate descendant commit.');
  const source = applicationCommit ?? reviewSource;
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source)) throw new RepositoryError('INVALID_RESULT', 'applicationCommit must be an exact Git commit ID.');
  try {
    await git(workspace, ['merge-base', '--is-ancestor', base, source]);
    await git(workspace, ['merge-base', '--is-ancestor', source, reviewSource]);
  } catch { throw new RepositoryError('INVALID_RESULT', 'The application commit must descend from the task base, and the review snapshot must descend from that application commit.'); }
  return { source, reviewSource };
}
