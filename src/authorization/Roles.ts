/**
 * The service's actions and roles. Adapted from the fargate dashboard's Actions.ts, Role.ts and RoleCatalog.ts
 * (integration-huron-person-fargate/dashboard/src/authorization/), without its policies: a role here is a set of
 * actions. Every route needs one action (RoutePermissions.ts), and a person may hold several roles.
 */

export const ACTIONS = [
  /** Search for people: the showcase, and the API */
  'people:search',
  /** Read Huron's units and roles (the picklists) */
  'lists:read',
  /** See one person's whole record, not only the display subset */
  'person:full',
  /** Issue, list and revoke one's own API tokens */
  'tokens:own',
  /** See and revoke anyone's API tokens */
  'tokens:all',
  /** Read and change who holds which roles */
  'access:admin',
  /** Read the audit trail */
  'audit:read'
] as const;

export type Action = typeof ACTIONS[number];

export class Role {
  readonly actions: ReadonlySet<Action>;

  constructor(readonly name: string, readonly description: string, actions: Action[]) {
    this.actions = new Set(actions);
  }

  allows(action: Action): boolean {
    return this.actions.has(action);
  }
}

/** The role that can't be left without a holder */
export const ADMIN_ROLE = 'Admin';

const SEARCHER: Action[] = ['people:search', 'lists:read'];
const API_USER: Action[] = [...SEARCHER, 'person:full', 'tokens:own'];
const ADMIN: Action[] = [...API_USER, 'tokens:all', 'access:admin', 'audit:read'];

/** The roles, from least to most, in code: a role can be added here without changing the model */
export const ROLES: Role[] = [
  new Role('Searcher', 'Searches for people in the showcase: a person\'s display subset, slim records of several', SEARCHER),
  new Role('ApiUser', 'Also sees a person\'s whole record, and issues and revokes their own API tokens', API_USER),
  new Role(ADMIN_ROLE, 'Also sees and revokes anyone\'s tokens, assigns roles and reads the audit trail', ADMIN)
];

export const roleNamed = (name: string): Role | undefined => ROLES.find(role => role.name === name);

/** What pruning a set of roles kept, and what it dropped with the kept role covering each */
export type PrunedRoles = { kept: string[]; pruned: { role: string; coveredBy: string }[] };

/**
 * Drop the roles another chosen role covers: a role is covered when another chosen role grants every action it does,
 * so holding it adds nothing. Of two granting the same actions, the later in ROLES is kept. Names ROLES doesn't know
 * are kept as they are (refusing them is the caller's business); known ones come back in ROLES' order. Copied from
 * the dashboard's pruneCoveredRoles().
 */
export const pruneCoveredRoles = (names: string[]): PrunedRoles => {
  const order = ROLES.map(role => role.name);
  const chosen = [...new Set(names)];
  const known = chosen.filter(name => order.includes(name)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const covers = (by: string, role: string): boolean => {
    const mine = roleNamed(role)!.actions;
    const theirs = roleNamed(by)!.actions;
    if (by === role || [...mine].some(action => !theirs.has(action))) {
      return false;
    }
    return theirs.size > mine.size || order.indexOf(by) > order.indexOf(role);
  };
  const kept = known.filter(role => !known.some(by => covers(by, role)));
  const pruned = known
    .filter(role => !kept.includes(role))
    .map(role => ({ role, coveredBy: kept.find(by => covers(by, role))! }));
  return { kept: [...kept, ...chosen.filter(name => !order.includes(name))], pruned };
};

/** Every action the roles grant (names ROLES doesn't know grant nothing), in ACTIONS' order */
export const actionsOf = (roleNames: string[]): Action[] => {
  const roles = roleNames.map(roleNamed).filter((role): role is Role => !!role);
  return ACTIONS.filter(action => roles.some(role => role.allows(action)));
};
