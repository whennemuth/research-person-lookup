/**
 * Before the local server starts: if an earlier copy of this app still holds the port, stop it and take the port.
 *
 * Why: on Windows, stopping `npm run dev` from outside can stop only the top of its process chain and leave the server
 * running (a backgrounded task under Git Bash, for one, loses the server from its process tree before it is stopped).
 * LauncherWatch.ts stops the server when it can see its launcher go; this covers the cases it can't, so a leftover
 * never has to be found and killed by hand. Its wrappers (tsx, cmd, npm), waiting on it, exit with it.
 *
 * Only a server that answers SERVER_INFO_PATH as this app is stopped; anything else on the port is left alone, and the
 * server's own start then reports the port in use.
 */
import { LOCAL_SERVER_APP, SERVER_INFO_PATH, ServerInfo } from '../src/platform/local/ServerInfo';

export type StaleServerOutcome = 'free' | 'replaced' | 'other-program' | 'still-running';

export type StaleServerDependencies = {
  /** The server info a local server on the port answers, or undefined when nothing of ours answers */
  serverInfo: (port: string) => Promise<ServerInfo | undefined>;
  stop: (pid: number) => void;
  sleep: (ms: number) => Promise<void>;
};

/** Asks the port, over IPv4 loopback, which app and process answers it; anything but our JSON is undefined */
export const fetchServerInfo = async (port: string): Promise<ServerInfo | undefined> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${SERVER_INFO_PATH}`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) {
      return undefined;
    }
    const info = await response.json() as Partial<ServerInfo>;
    return typeof info?.app === 'string' && Number.isInteger(info?.pid) ? info as ServerInfo : undefined;
  } catch {
    return undefined;
  }
};

const DEFAULTS: StaleServerDependencies = {
  serverInfo: fetchServerInfo,
  stop: pid => process.kill(pid),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};

/**
 * Stop an earlier copy of this app on the port, and wait (up to waitMs) until it no longer answers.
 * @returns free: nothing of ours answered; other-program: another app answered; replaced: ours was stopped;
 *   still-running: ours was told to stop but still answers
 */
export const replaceStaleServer = async (port: string, options: Partial<StaleServerDependencies> & { waitMs?: number } = {}):
  Promise<StaleServerOutcome> => {
  const { serverInfo, stop, sleep } = { ...DEFAULTS, ...options };
  const { waitMs = 10000 } = options;
  const info = await serverInfo(port);
  if (!info) {
    return 'free';
  }
  if (info.app !== LOCAL_SERVER_APP) {
    return 'other-program';
  }
  if (info.pid === process.pid) {
    return 'free';
  }
  console.log(`An earlier local server (pid ${info.pid}, started ${info.startedAt}) still holds port ${port}: stopping it.`);
  try {
    stop(info.pid);
  } catch (error) {
    console.warn(`Couldn't stop pid ${info.pid}: ${error instanceof Error ? error.message : error}`);
  }
  for (let waited = 0; waited < waitMs; waited += 250) {
    if (!(await serverInfo(port))) {
      return 'replaced';
    }
    await sleep(250);
  }
  return 'still-running';
};
