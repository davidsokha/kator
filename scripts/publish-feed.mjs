// Offers a published release to installed apps, by copying its latest.json to a channel release.
//   node scripts/publish-feed.mjs <tag> <updater-test|updater>
// Every file is downloaded and verified first. Needs the GitHub CLI with permission to edit releases.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadFile, verifyPublishedFeed } from './release-files.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [tag, channel] = process.argv.slice(2);
if (!/^v\d/.test(tag ?? '') || !['updater-test', 'updater'].includes(channel)) {
  throw new Error('Usage: publish-feed.mjs <v-tag> <updater-test|updater>');
}
const gh = (...args) => execFileSync('gh', args, { cwd: repoRoot, encoding: 'utf8' });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-feed-'));
const readFeed = (release) => {
  const dir = path.join(work, release);
  gh('release', 'download', release, '--pattern', 'latest.json', '--dir', dir);
  return JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
};

try {
  const releases = JSON.parse(
    gh('release', 'list', '--limit', '1000', '--json', 'tagName,isDraft'),
  );
  const release = releases.find((entry) => entry.tagName === tag);
  if (!release || release.isDraft) throw new Error(`${tag} is not a published release`);
  const channelExists = releases.some((entry) => entry.tagName === channel);
  // A channel left without its feed by an interrupted upload is repaired by running this again.
  const hasFeed =
    channelExists &&
    JSON.parse(gh('release', 'view', channel, '--json', 'assets')).assets.some(
      (asset) => asset.name === 'latest.json',
    );

  await verifyPublishedFeed({
    feed: readFeed(tag),
    version: tag.slice(1),
    current: hasFeed ? readFeed(channel) : null,
    publicKey: fs.readFileSync(
      path.join(repoRoot, 'apps/desktop/src-tauri/update-key.pub'),
      'utf8',
    ),
    download: downloadFile,
  });

  if (!channelExists) {
    const notes = 'Used by Kator to find updates. Download Kator from a version release instead.';
    gh('release', 'create', channel, '--prerelease', '--title', channel, '--notes', notes);
  }
  gh('release', 'upload', channel, path.join(work, tag, 'latest.json'), '--clobber');
  console.log(`${channel} now offers ${tag}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
