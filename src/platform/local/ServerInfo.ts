/**
 * How the local server identifies itself, so a new launch can tell an earlier copy of this app still holding the port
 * (stopped from outside, which on Windows can leave it running) from some other program. Imports nothing: the
 * launcher reads it before the server's modules may load.
 */

/** Answered by the local server itself, never by a Lambda handler */
export const SERVER_INFO_PATH = '/local/server-info';

/** Which app a local server is */
export const LOCAL_SERVER_APP = 'research-person-lookup';

export type ServerInfo = { app: string; pid: number; startedAt: string };
