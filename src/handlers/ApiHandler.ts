/**
 * The API Lambda's handler: the token exchange and /api/v1/*, authenticated by API tokens and the JWTs exchanged for
 * them, never by the sign-in. Deployed on its own Function URL with no CloudFront; locally, behind the same port as
 * the UI (src/platform/local/LocalServer.ts), without the local sign-in.
 *
 * A stub so far: every route answers 501 until the token exchange and the search are built.
 */
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';

export const handler = async (event: LambdaFunctionUrlEvent): Promise<LambdaFunctionUrlResult> => {
  const method = event.requestContext.http.method.toUpperCase();
  return {
    statusCode: 501,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ error: 'NOT_IMPLEMENTED', message: `${method} ${event.rawPath}: the API is not built yet` })
  };
};
