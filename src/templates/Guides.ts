/**
 * Which guides the page's "Your role" tab shows: the guide of every role the person's roles cover, most capable first,
 * then the overview of how the service works. Roles here include the ones below them (an Admin holds only Admin, yet
 * may do all an ApiUser and a Searcher may), so an Admin also sees those roles' guides, and each guide covers only
 * what its role adds. Adapted from pi-status's src/services/Guides.ts.
 */
import { ROLES, actionsOf } from '../authorization/Roles';
import type { ConvertedGuide } from './Markdown';

/** The overview everyone with a role sees: guides/overview.md */
export const OVERVIEW_GUIDE = 'overview';

/** Each role's guide: guides/<name>.md */
export const ROLE_GUIDES: Record<string, string> = {
  Searcher: 'searcher',
  ApiUser: 'api-user',
  Admin: 'admin'
};

/** A guide as the page shows it: a tab and its content */
export type GuideTab = { id: string; label: string; html: string; first: boolean };

/** The roles the given ones cover (every action of theirs granted), most capable first */
export const coveredRoles = (roleNames: string[]): string[] => {
  const granted = new Set(actionsOf(roleNames));
  return ROLES.filter(role => [...role.actions].every(action => granted.has(action))).map(role => role.name).reverse();
};

/**
 * The guides for these roles: the covered roles' guides, most capable first, then the overview. A role without a
 * guide, or a guide missing from the build, is skipped rather than failing the page.
 */
export const guidesFor = (roleNames: string[], guides: Record<string, ConvertedGuide>): GuideTab[] => {
  const names = coveredRoles(roleNames).map(role => ROLE_GUIDES[role]).filter(Boolean);
  return [...new Set([...names, OVERVIEW_GUIDE])]
    .filter(name => guides[name])
    .map((name, i) => ({
      id: name,
      // "Your role: ApiUser" is shown as "ApiUser"; the overview keeps its own title
      label: guides[name].title.replace(/^Your role:\s*/, ''),
      html: guides[name].html,
      first: i === 0
    }));
};
