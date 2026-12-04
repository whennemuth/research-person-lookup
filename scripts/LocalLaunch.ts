/**
 * Starts the local server (src/platform/local/LocalServer.ts) at http://localhost:3000/, on in-memory stores, signed
 * in as the local user, with the settings in scripts/LocalLaunch.env if there is one (git-ignored; see
 * LocalLaunch.env.example) and the flags given after `--` (see LocalLaunchOptions.ts):
 *
 *   npm run dev                                         signed in as bugs, an Admin, on sample sources
 *   npm run dev -- --user porky --roles ApiUser
 *   npm run dev -- --roles none                         the no-access page
 *   npm run dev -- --sources live --landscape staging   (not yet: live sources arrive with the search core)
 *   npm run dev:watch                                   the same, restarting when a TypeScript file changes
 *
 * With the local sign-in (LocalSignIn.ts) in front of the UI handler, every page request arrives signed in as the
 * local user, as the edge functions would sign it in. API requests (/api/v1) skip it, as they do deployed.
 *
 * Adapted from pi-status's scripts/LocalLaunch.ts (itself from integration-huron-person-fargate/dashboard/scripts/
 * LocalLaunch.ts): no public mode, and a choice of sources. TypeScript rather than a shell script because npm runs
 * scripts in cmd.exe on Windows.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { parse } from 'dotenv';
import { LocalLaunchOptions } from './LocalLaunchOptions';

export const ENV_FILE = join(__dirname, 'LocalLaunch.env');

/** Whether --sources live works yet: it needs the search core's live sources */
export const LIVE_SOURCES_AVAILABLE = false;

const readSettings = (): Record<string, string> => existsSync(ENV_FILE) ? parse(readFileSync(ENV_FILE)) : {};

/**
 * Start the server with the local sign-in in front of its UI handler. Required, not imported: the server's modules
 * read some variables when they load.
 */
const startServer = (): void => {
  const { startLocalServer } = require('../src/platform/local/LocalServer') as typeof import('../src/platform/local/LocalServer');
  const { LocalSignIn } = require('./LocalSignIn') as typeof import('./LocalSignIn');
  const { sampleUser, sampleClaims } = require('../src/services/offline/SampleUsers') as typeof import('../src/services/offline/SampleUsers');

  // A sample user signs in with their sample claims; LocalLaunch.env's USER_* settings win over them
  const sample = sampleUser(process.env.USER_PRINCIPAL ?? '');
  const localSignIn = new LocalSignIn({
    claims: { ...(sample ? sampleClaims(sample) : {}), ...LocalSignIn.claimsFrom(process.env) },
    cookieName: process.env.AUTH_COOKIE_NAME || undefined
  });
  // The UI handler verifies sign-in tokens (ClaimsReader): this server's are signed with the local sign-in's key pair
  process.env.JWT_PUBLIC_KEY = localSignIn.publicKey;
  const roles = process.env.USER_ROLES ?? (sample ? `${sample.roles.join(',') || 'none'} (sample roles)` : 'none');
  console.log(`Local sign-in: every page request is signed in as ${localSignIn.userName}, with role(s) ${roles}`);
  startLocalServer({ requestDecorator: localSignIn });
};

export const launch = (args: string[]): void => {
  const options = new LocalLaunchOptions(readSettings(), args);
  if (options.sources === 'live' && !LIVE_SOURCES_AVAILABLE) {
    throw new Error('--sources live is not available yet: it arrives with the search core. Use --sources sample (the default).');
  }
  const { variables, unset } = options.environment();
  unset.forEach(name => { delete process.env[name]; });
  Object.assign(process.env, variables);
  console.log(options.sources === 'live'
    ? `Local launch: in-memory stores; LIVE sources: the ${options.landscape} landscape's CDM and Huron (read-only)`
    : 'Local launch: in-memory stores and sample sources (no AWS access)');
  startServer();
};

if (require.main === module) {
  try {
    launch(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
