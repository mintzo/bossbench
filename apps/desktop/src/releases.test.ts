import { expect, it } from 'vitest';
import { availableDownload } from './releases';

const release = { tag_name: 'v0.10.0', draft: false, prerelease: false, assets: [{ name: 'Bossbench-macOS-arm64.zip' }] };

it('offers a published download for this Mac when its version is newer', () => {
  expect(availableDownload(release, '0.9.9', 'arm64')).toEqual({
    version: '0.10.0', url: 'https://github.com/mintzo/bossbench/releases/download/v0.10.0/Bossbench-macOS-arm64.zip',
  });
  expect(availableDownload(release, '0.10.0-beta.1', 'arm64')).toBeTruthy();
  expect(availableDownload(release, '0.10.0', 'arm64')).toBeNull();
  expect(availableDownload(release, '1.0.0', 'arm64')).toBeNull();
  expect(availableDownload(release, '0.9.9', 'x64')).toBeNull();
  expect(availableDownload({ ...release, prerelease: true }, '0.9.9', 'arm64')).toBeNull();
  expect(availableDownload({ ...release, draft: true }, '0.9.9', 'arm64')).toBeNull();
});
