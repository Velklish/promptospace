import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function releaseChannel(tag: string, version: string, refs: string[]) {
  const match = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.(?:0|[1-9]\d*))?$/.exec(tag);
  if (!match || tag !== `v${version}`) throw Error('Tag must match the package version');
  const prerelease = Boolean(match[1]);
  if (
    !refs.includes('refs/remotes/origin/main') &&
    !(prerelease && refs.some((ref) => ref.startsWith('refs/remotes/origin/rc/')))
  )
    throw Error('The tagged commit is not on an eligible release branch');
  return prerelease;
}
if (import.meta.main) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const refs = execFileSync(
    'git',
    ['for-each-ref', '--contains=HEAD', '--format=%(refname)', 'refs/remotes/origin'],
    { encoding: 'utf8' },
  ).split('\n');
  const vendor = JSON.parse(readFileSync('vendor.json', 'utf8'));
  if (vendor && !/^v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(vendor.tag)) throw Error('Invalid vendor tag');
  console.log('vendor=' + (vendor ? 'vendor-promptobus-' + vendor.tag : ''));
  console.log(`prerelease=${releaseChannel(process.env.GITHUB_REF_NAME ?? '', version, refs)}`);
}
