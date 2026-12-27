import { createNavigation, type NavigationOptions } from './navigation.js';
import { NavigationError } from './checkout-root.js';
const REPOSITORY_HELP = 'clone <name|namespace|URL> | path <name|path|URL> | fresh [name|path] | zone';

export async function runRepositoryCommand(
  options: NavigationOptions,
  command: 'clone' | 'path' | 'fresh' | 'zone',
  { target, clone = false, fresh = false }: { target?: string; clone?: boolean; fresh?: boolean } = {},
  io = { out: (text: string) => console.log(text), err: (text: string) => console.error(text) },
) {
  try {
    if (command !== 'zone' && command !== 'fresh' && command !== 'clone' && command !== 'path') {
      throw new NavigationError(`Unknown repository command: ${command}. Usage: ${REPOSITORY_HELP}`);
    }
    const nav = createNavigation(options);
    if (command === 'zone') io.out(JSON.stringify(await nav.scan(), null, 2));
    else if (command === 'fresh') io.out(JSON.stringify(await nav.fresh(target), null, 2));
    else if (command === 'clone' || command === 'path') {
      if (!target) throw new NavigationError(`Expected a repository. Usage: ${REPOSITORY_HELP}`);
      if (command === 'clone') io.out((await nav.clone(target)).abs);
      else {
        const result = await nav.repoPath(target, { clone, fresh });
        if (result.state) io.err(JSON.stringify(result.state));
        io.out(result.abs);
      }
    }
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    if (error instanceof NavigationError)
      for (const candidate of error.candidates) io.err(`  ${candidate.nsPath} (${candidate.kind})`);
    return 1;
  }
}
