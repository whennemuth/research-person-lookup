/**
 * Decides how the local server runs, from scripts/LocalLaunch.env (optional) and the command-line flags, without
 * side effects (so it can be tested). Adapted from pi-status's scripts/LocalLaunchOptions.ts: no public mode (every
 * route here needs a role), and a choice of sources (sample or a landscape's live CDM and Huron).
 *
 * Flags, after `npm run dev --`:
 *   --user <buPrincipal>         the local user (default: USER_PRINCIPAL, else bugs)
 *   --roles <Role,...|none>      the local user's roles, in place of their sample roles; default USER_ROLES, else
 *                                the sample roles (bugs: Admin)
 *   --port <number>              default PORT, else 3000
 *   --sources <sample|live>      who the search asks: the sample people (default, no AWS access), or a landscape's
 *                                real CDM and Huron (read-only; needs --landscape, and AWS credentials or
 *                                INTEGRATION_CONFIG_PATH: src/search/live/LiveConfig.ts)
 *   --landscape <name>           the landscape --sources live asks
 *
 * Every store (access, tokens, rate, audit, orgs, roles) is in memory either way.
 */

/** Set when the local sign-in stands in front of the UI handler */
export const LOCAL_SIGN_IN = 'LOCAL_SIGN_IN';

/** The headers the edge functions name to the app; set so the app runs signed in */
export const LOCAL_SIGN_IN_HEADERS = { APP_LOGIN_HEADER: 'app-login', APP_LOGOUT_HEADER: 'app-logout' };

/** Who the search asks: the environment variable, and its values */
export const LOOKUP_SOURCES = 'LOOKUP_SOURCES';
export type Sources = 'sample' | 'live';

/** The service's roles --roles may name (not imported from the server: nothing of it may load before its environment is set) */
export const ROLE_NAMES = ['Searcher', 'ApiUser', 'Admin'];

/** The landscape name a local run with sample sources plays */
export const LOCAL_LANDSCAPE = 'local';

export class LocalLaunchOptions {
  readonly user: string;
  /** The local user's roles, when given; otherwise they keep their sample roles */
  readonly roles?: string[];
  readonly port: string;
  readonly sources: Sources;
  /** The landscape asked with --sources live */
  readonly landscape?: string;

  constructor(private readonly settings: Record<string, string>, args: string[]) {
    const flags = LocalLaunchOptions.parseFlags(args);
    this.user = (flags.user ?? settings.USER_PRINCIPAL ?? 'bugs').trim().toLowerCase();
    if (!this.user) {
      throw new Error('--user (USER_PRINCIPAL) must not be empty');
    }
    const roles = flags.roles ?? settings.USER_ROLES;
    this.roles = roles === undefined ? undefined : LocalLaunchOptions.parseRoles(roles);
    this.port = flags.port ?? settings.PORT ?? '3000';
    if (!/^\d+$/.test(this.port)) {
      throw new Error(`--port (PORT) must be a number, not ${this.port}`);
    }

    const sources = flags.sources ?? settings.SOURCES ?? 'sample';
    if (sources !== 'sample' && sources !== 'live') {
      throw new Error(`--sources (SOURCES) must be sample or live, not ${sources}`);
    }
    this.sources = sources;
    const landscape = (flags.landscape ?? settings.LANDSCAPE)?.trim();
    if (sources === 'live') {
      if (!landscape) {
        throw new Error('--sources live needs --landscape <name> (or LANDSCAPE): the landscape whose CDM and Huron to ask');
      }
      this.landscape = landscape;
    } else if (flags.landscape) {
      throw new Error('--landscape goes only with --sources live');
    }
  }

  /** The environment the server runs with */
  environment(): { variables: Record<string, string>; unset: string[] } {
    const variables: Record<string, string> = {
      ...this.settings,
      NODE_ENV: 'development',
      LOCAL_OFFLINE: 'true',
      [LOOKUP_SOURCES]: this.sources,
      LANDSCAPE: this.landscape ?? LOCAL_LANDSCAPE,
      PORT: this.port,
      [LOCAL_SIGN_IN]: 'true',
      USER_PRINCIPAL: this.user,
      ...LOCAL_SIGN_IN_HEADERS,
      APP_AUTHORIZATION: 'true',
      LOCAL_USER_SWITCHER: 'true'
    };
    delete variables.SOURCES;

    // Without roles given, the local user keeps their sample roles: clear any USER_ROLES the shell carries
    const unset: string[] = this.roles ? [] : ['USER_ROLES'];
    delete variables.USER_ROLES;
    if (this.roles) {
      variables.USER_ROLES = this.roles.join(',') || 'none';
    }
    return { variables, unset };
  }

  static parseRoles(value: string): string[] {
    const names = value.split(',').map(name => name.trim()).filter(Boolean);
    if (names.length === 1 && names[0].toLowerCase() === 'none') {
      return [];
    }
    const unknown = names.filter(name => !ROLE_NAMES.includes(name));
    if (unknown.length) {
      throw new Error(`--roles (USER_ROLES) names unknown role(s): ${unknown.join(', ')} (known: ${ROLE_NAMES.join(', ')}, or none)`);
    }
    return names;
  }

  static parseFlags(args: string[]): { user?: string; roles?: string; port?: string; sources?: string; landscape?: string } {
    const flags: { user?: string; roles?: string; port?: string; sources?: string; landscape?: string } = {};
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      const value = (): string => {
        const next = args[++i];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`${flag} must be followed by a value`);
        }
        return next;
      };
      switch (flag) {
        case '--user': flags.user = value(); break;
        case '--roles': flags.roles = value(); break;
        case '--port': flags.port = value(); break;
        case '--sources': flags.sources = value(); break;
        case '--landscape': flags.landscape = value(); break;
        default: throw new Error(`Unknown flag ${flag} (known: --user <buPrincipal>, --roles <Role,...|none>, ` +
          '--port <number>, --sources <sample|live>, --landscape <name>)');
      }
    }
    return flags;
  }
}
