/** What the handlers and the API's versions read requests and write responses with: JSON, HTML, a body, a header */
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { HTML_HEADERS, JSON_HEADERS } from './ResponseHeaders';

export const json = (statusCode: number, body: unknown, headers: Record<string, string> = {}): LambdaFunctionUrlResult =>
  ({ statusCode, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });

export const html = (statusCode: number, body: string): LambdaFunctionUrlResult => ({ statusCode, headers: HTML_HEADERS, body });

export const bodyOf = (event: LambdaFunctionUrlEvent): string | undefined =>
  event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;

/** A header's value, whatever case the request gave its name in */
export const headerOf = (event: LambdaFunctionUrlEvent, name: string): string | undefined =>
  Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

export const describe = (error: unknown): string => error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
