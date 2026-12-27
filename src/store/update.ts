import { defaultChannel, fetchBytes, unpack, verifyChecksum, versionPattern } from './archive.mjs';
import { current, install } from './install.js';
import { record } from './files.js';

export interface Release {
  version: string;
  prerelease: boolean;
  archive: string;
  checksums: string;
}
export type UpdateChannel = (name: string, requested?: string) => Promise<readonly Release[]>;

export function githubReleases(url = defaultChannel): UpdateChannel {
  return async (name, requested) => {
    const endpoint = requested ? url + '/tags/v' + requested : url + '?per_page=100';
    const result: unknown = JSON.parse((await fetchBytes(endpoint)).toString());
    const rows = requested ? [result] : result;
    if (!Array.isArray(rows)) throw Error('Invalid release feed');
    const releases: Release[] = [];
    for (const entry of rows) {
      if (
        !record(entry) ||
        entry.draft ||
        typeof entry.tag_name !== 'string' ||
        typeof entry.prerelease !== 'boolean' ||
        !Array.isArray(entry.assets)
      )
        continue;
      const version = entry.tag_name.slice(1);
      if (!entry.tag_name.startsWith('v') || !versionPattern.test(version)) continue;
      const assets = entry.assets;
      function asset(file: string) {
        const match = assets.find((item) => item?.name === file);
        return typeof match?.browser_download_url === 'string' ? match.browser_download_url : undefined;
      }
      const archive = asset(`${name}-${version}-standalone.tgz`);
      const checksums = asset('SHA256SUMS');
      if (archive && checksums) releases.push({ version, prerelease: entry.prerelease, archive, checksums });
    }
    return releases;
  };
}

function compareStable(a: string, b: string) {
  const right = b.split('.');
  for (const [i, part] of a.split('.').entries()) {
    const diff = BigInt(part) - BigInt(right[i]);
    if (diff !== 0n) return diff < 0n ? -1 : 1;
  }
  return 0;
}

export async function update(home: string, name: string, channel: UpdateChannel, requested?: string) {
  if (requested !== undefined && !versionPattern.test(requested))
    throw Error('Expected an exact release version');
  const items = await channel(name, requested);
  const release = requested
    ? items.find((item) => item.version === requested)
    : items
        .filter((item) => !item.prerelease && /^\d+\.\d+\.\d+$/.test(item.version))
        .sort((a, b) => compareStable(b.version, a.version))[0];
  if (!release || !versionPattern.test(release.version)) throw Error('No matching release');
  const active = current(home, name);
  if (
    active &&
    (release.version === active.version ||
      (!requested && !active.version.includes('-') && compareStable(active.version, release.version) > 0))
  )
    return active;
  const [bytes, sums] = await Promise.all([fetchBytes(release.archive), fetchBytes(release.checksums)]);
  const checksum = verifyChecksum(`${name}-${release.version}-standalone.tgz`, bytes, sums.toString());
  return unpack(bytes, checksum, name, release.version, (source) => install(home, name, source, checksum));
}
