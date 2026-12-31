/**
 * Adapted from the fargate dashboard's src/handlers/OriginVerification.ts (integration-huron-person-fargate/
 * dashboard/): the UI and API Lambdas answer only requests that came through their CloudFront distribution, which adds
 * the X-Origin-Verify header with a secret the Lambdas know (ORIGIN_VERIFY_SECRET). A function instead of the dashboard's
 * class, with this service's JSON headers, and a refused header is no longer logged in part. Outside Lambda (the local
 * server, tests) there is no CloudFront, so every request passes.
 */
import { JSON_HEADERS } from '../../handlers/ResponseHeaders';
import { isRunningInLambda } from '../Utils';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from './LambdaTypes';

export const ORIGIN_VERIFY_SECRET = 'ORIGIN_VERIFY_SECRET';
export const ORIGIN_VERIFY_HEADER = 'x-origin-verify';

const refusal = (statusCode: number, error: string, message: string): LambdaFunctionUrlResult => ({
  statusCode, headers: JSON_HEADERS, body: JSON.stringify({ error, message })
});

/** The response refusing the request, or undefined when it came through CloudFront */
export const verifyOrigin = (event: LambdaFunctionUrlEvent): LambdaFunctionUrlResult | undefined => {
  if (!isRunningInLambda()) {
    return undefined;
  }
  const expected = process.env[ORIGIN_VERIFY_SECRET];
  if (!expected) {
    console.error(`${ORIGIN_VERIFY_SECRET} is not set: refusing every request`);
    return refusal(500, 'SERVER_CONFIGURATION', 'Origin verification is not configured');
  }
  const header = Object.entries(event.headers ?? {}).find(([name]) => name.toLowerCase() === ORIGIN_VERIFY_HEADER)?.[1];
  if (header !== expected) {
    console.warn(`Refused a request ${header ? 'with the wrong' : 'without an'} ${ORIGIN_VERIFY_HEADER} header (${event.requestContext?.http?.sourceIp ?? 'unknown address'})`);
    return refusal(403, 'ACCESS_DENIED', 'Direct access is not allowed');
  }
  return undefined;
};
