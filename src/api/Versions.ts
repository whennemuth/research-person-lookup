/** The versions of the API served, and their paths. To add or retire one, see README.md, beside this file. */
import { ApiVersion, Routes } from './ApiVersion';
import { V1 } from './v1/V1';

export const VERSIONS: ApiVersion[] = [V1];

const prefixOf = ({ name }: ApiVersion): string => `/api/${name}`;

/** The start of each version's paths, e.g. /api/v1 */
export const API_PREFIXES: string[] = VERSIONS.map(prefixOf);

/** The routes a JWT opens, by whole path and method. Each is described in its version's specification too */
export const ROUTES: Routes = Object.fromEntries(
  VERSIONS.flatMap(version => Object.entries(version.routes).map(([path, methods]) => [`${prefixOf(version)}${path}`, methods]))
);

/** The token exchange's path, the same exchange under every version, so no client needs another version's path */
export const TOKEN_PATH = new RegExp(`^(?:${API_PREFIXES.join('|')})/token/([^/]+)$`);
