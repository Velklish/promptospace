import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { physical, readJson, record, validName } from '../store/files.js';
import type { CliExtension, ExtensionInstall } from './contracts.js';

function readDeclarations(install: ExtensionInstall, reserved: readonly string[]) {
  const { installRoot, confirmedRoot } = install;
  if (
    !path.isAbsolute(installRoot) ||
    realpathSync(installRoot) !== confirmedRoot ||
    path.resolve(installRoot) !== confirmedRoot
  )
    throw Error('Unconfirmed extension root');
  const root = physical(path.dirname(confirmedRoot), path.basename(confirmedRoot), true, true);
  const names = new Set(reserved);
  return install.packages.map((pkg) => {
    const directory = physical(root, pkg, true, true);
    physical(directory, 'package.json', false, true);
    const manifest = readJson(directory, 'package.json');
    if (!record(manifest) || manifest.name !== pkg || !record(manifest.promptospace))
      throw Error(`Invalid extension manifest: ${pkg}`);
    const { apiVersion, commands, entry } = manifest.promptospace;
    if (apiVersion !== 1 || !Array.isArray(commands) || typeof entry !== 'string' || !/\.m?js$/.test(entry))
      throw Error(`Invalid extension metadata: ${pkg}`);
    for (const command of commands) {
      if (typeof command !== 'string' || names.has(validName(command)))
        throw Error(`Reserved command: ${command}`);
      names.add(command);
    }
    const file = physical(directory, entry, false, true);
    if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error('Invalid extension entry');
    return { directory, entry, file, commands };
  });
}

function isExtension(value: unknown): value is CliExtension {
  const functions = (item: unknown) =>
    record(item) && Object.values(item).every((x) => typeof x === 'function');
  return (
    record(value) &&
    value.apiVersion === 1 &&
    functions(value.commands) &&
    (value.validators === undefined || functions(value.validators)) &&
    (value.doctorChecks === undefined ||
      (Array.isArray(value.doctorChecks) && value.doctorChecks.every((x) => typeof x === 'function')))
  );
}

export async function loadExtensions(install: ExtensionInstall | undefined, reserved: readonly string[]) {
  const extensions: CliExtension[] = [];
  if (!install) return extensions;
  // Validate the entire batch before executing any extension.
  const declarations = readDeclarations(install, reserved);
  for (const { directory, entry, file, commands } of declarations) {
    if (physical(directory, entry, false, true) !== file) throw Error('Extension moved');
    const verifiedEntry = pathToFileURL(file).href;
    const value: unknown = (await import(verifiedEntry)).default;
    if (
      !isExtension(value) ||
      commands.length !== Object.keys(value.commands).length ||
      !commands.every((name) => Object.hasOwn(value.commands, name))
    )
      throw Error('Extension contract mismatch');
    extensions.push(value);
  }
  return extensions;
}
