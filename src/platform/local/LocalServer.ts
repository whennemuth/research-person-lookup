/**
 * Adapted from pi-status's src/platform/local/LocalServer.ts (itself from integration-huron-person-fargate/dashboard/
 * src/LocalServer.ts); changed: two handlers behind one port. Runs the Lambda handlers locally behind Express, turning
 * each request into the Function URL event the deployed Lambdas receive. Started by scripts/LocalLaunch.ts
 * (npm run dev).
 *
 * Deployed, the UI Lambda (behind CloudFront and the sign-in edge functions) and the API Lambda (its own Function URL,
 * token authentication) are two hosts. Here they share http://localhost:<PORT>/: /api/v1 and below go to the API
 * handler, everything else to the UI handler. Only UI requests pass through the request decorator (the local
 * sign-in), as only the UI sits behind the edge functions.
 */
import express from 'express';
import { handler as apiHandler } from '../../handlers/ApiHandler';
import { handler as uiHandler } from '../../handlers/UiHandler';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../handlers/LambdaTypes';
import { LOCAL_SERVER_APP, SERVER_INFO_PATH, ServerInfo } from './ServerInfo';

/** A response the local server sends itself, without a Lambda handler */
export type LocalResponse = {
  statusCode: number;
  headers?: Record<string, string>;
  body: string;
};

/**
 * Stands in, locally, for what sits in front of the deployed UI Lambda (the sign-in edge functions): the local
 * launcher passes one to startLocalServer(). This module never imports one, so nothing local-only reaches a Lambda
 * bundle.
 */
export interface LocalRequestDecorator {
  /** Answer a request the deployed Lambda never sees (e.g. /logout), or return undefined to pass it on */
  respond?(path: string, query?: Record<string, string>): LocalResponse | undefined;
  /** Change the event before the Lambda handler gets it, as what sits in front of the Lambda would */
  decorate(event: { headers: { [name: string]: string } }): void;
}

type Handler = (event: LambdaFunctionUrlEvent) => Promise<LambdaFunctionUrlResult>;

/** The path prefix the API Lambda serves */
export const API_PATH_PREFIX = '/api/v1';

/** Whether a path is the API Lambda's (deployed, a request to the API's own host) */
export const isApiPath = (path: string): boolean => path === API_PATH_PREFIX || path.startsWith(`${API_PATH_PREFIX}/`);

let requestDecorator: LocalRequestDecorator | undefined;

const app = express();

// The handlers read the body as the Function URL passes it: a string
app.use(express.text({ type: '*/*', limit: '10mb' }));

/** An Express request as the Function URL event the deployed Lambda receives */
function transformRequest(req: express.Request): LambdaFunctionUrlEvent {
  const query = req.query as Record<string, string>;
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: req.path,
    rawQueryString: new URLSearchParams(query).toString(),
    // A copy: a request decorator may change it
    headers: { ...req.headers } as { [name: string]: string },
    queryStringParameters: Object.keys(query).length > 0 ? query : undefined,
    requestContext: {
      accountId: 'local-account',
      apiId: 'local-api-id',
      domainName: 'localhost',
      domainPrefix: 'local',
      http: {
        method: req.method,
        path: req.path,
        protocol: 'HTTP/1.1',
        sourceIp: req.ip || '127.0.0.1',
        userAgent: req.get('User-Agent') || ''
      },
      requestId: Math.random().toString(36).substring(7),
      routeKey: '$default',
      stage: 'local',
      time: new Date().toISOString(),
      timeEpoch: Date.now()
    },
    body: typeof req.body === 'string' && req.body.length ? req.body : undefined,
    pathParameters: undefined,
    isBase64Encoded: false
  };
}

const startedAt = new Date().toISOString();

// Which app and process this is, for a later launch that finds the port held (scripts/StaleServer.ts)
app.get(SERVER_INFO_PATH, (_req, res) => {
  const info: ServerInfo = { app: LOCAL_SERVER_APP, pid: process.pid, startedAt };
  res.json(info);
});

// Every request goes to one of the Lambda handlers, as its Function URL sends it
app.all('*', async (req, res) => {
  try {
    console.log(`${req.method} ${req.path}`);
    const api = isApiPath(req.path);

    // A request the deployed UI Lambda never sees, answered by what stands in for the edge functions
    const local = api ? undefined : requestDecorator?.respond?.(req.path, req.query as Record<string, string>);
    if (local) {
      res.status(local.statusCode).set(local.headers ?? {}).send(local.body);
      return;
    }

    const lambdaEvent = transformRequest(req);
    if (!api) {
      requestDecorator?.decorate(lambdaEvent);
    }

    const handler: Handler = api ? apiHandler : uiHandler;
    const result = await handler(lambdaEvent);
    Object.entries(result.headers ?? {}).forEach(([key, value]) => {
      if (value !== undefined && value !== '') {
        res.set(key, `${value}`);
      }
    });
    res.status(result.statusCode).send(result.body ?? '');
  } catch (error) {
    console.error('Local server error:', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

/**
 * Start the server.
 * @param options.requestDecorator What stands in for the edge functions (the local launcher's local sign-in)
 */
export const startLocalServer = async (options: { requestDecorator?: LocalRequestDecorator } = {}) => {
  requestDecorator = options.requestDecorator;
  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => {
    console.log(`Research person lookup running locally at http://localhost:${port}/ (the API at http://localhost:${port}${API_PATH_PREFIX})`);
  });
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is in use by another program (not an earlier copy of this server, which the launcher ` +
        'would have stopped). Stop that program, or start this one on another port: npm run dev -- --port <number>');
      process.exit(1);
    }
    throw error;
  });
};

export default app;
