/**
 * The names the stack gives its resources, made from the stack name alone so harnesses can find them from a context
 * file without CloudFormation exports. Plain functions with no CDK import: the harnesses under src/ load this.
 */
export type TableKind = 'orgs' | 'roles' | 'access' | 'tokens' | 'rate' | 'audit';

export const TABLE_KINDS: TableKind[] = ['orgs', 'roles', 'access', 'tokens', 'rate', 'audit'];

/** A table's name: `<stack name>-<kind>`, e.g. res-admin-api-preview-access */
export const tableName = (stackName: string, kind: TableKind): string => `${stackName}-${kind}`;

export type FunctionKind = 'ui' | 'api' | 'refresh';

/** A Lambda's name: `<stack name>-<kind>`, e.g. res-admin-api-preview-api */
export const functionName = (stackName: string, kind: FunctionKind): string => `${stackName}-${kind}`;

/** The SSM parameter holding the API's URL (a Function URL's host is fixed only for the life of its function) */
export const apiUrlParameterName = (stackId: string, landscape: string): string => `/${stackId}/${landscape}/api-url`;
