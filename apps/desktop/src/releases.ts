import { gt, valid } from 'semver';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findExecutable } from '../../../packages/providers/src/process';

export const releaseRepository = 'mintzo/bossbench';
type Release = { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string }[] };

export function availableDownload(release: Release, installed: string, arch: string) {
  const tag = release.tag_name;
  const version = valid(tag);
  if (release.draft || release.prerelease || !version || tag !== `v${version}` || !valid(installed) || !gt(version, installed)) return null;
  if (arch !== 'arm64' && arch !== 'x64') return null;
  const asset = `Bossbench-macOS-${arch}.zip`;
  if (!release.assets.some(item => item.name === asset)) return null;
  return { version, url: `https://github.com/${releaseRepository}/releases/download/${tag}/${asset}` };
}

export async function checkForDownload(installed: string) {
  const endpoint = `repos/${releaseRepository}/releases/latest`;
  const response = await fetch(`https://api.github.com/${endpoint}`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(8000),
  });
  // Private releases are visible with the user's existing GitHub CLI login.
  if (response.status === 404) {
    const gh = await findExecutable('gh');
    if (!gh) return null;
    const { stdout } = await promisify(execFile)(gh, ['api', '--hostname', 'github.com', endpoint], {
      timeout: 8000, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
    return availableDownload(JSON.parse(stdout), installed, process.arch);
  }
  if (!response.ok) return null;
  return availableDownload(await response.json(), installed, process.arch);
}
