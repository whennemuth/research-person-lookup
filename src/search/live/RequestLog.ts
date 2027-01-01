/**
 * Sends a request to CDM or Huron and logs it, one line each:
 *
 *   Huron GET https://.../api/v2/persons?filter[100!lastName!and]=eq:Bunny&... answered 200 in 340 ms
 *
 * The URL is whole, its query decoded, so the logs can be searched for a BUID, name or email when troubleshooting.
 * Credentials are never in it: they travel in headers, which aren't logged, and integration-huron-person's loggableUrl()
 * redacts a query parameter that looks like one. Nor is anything of the answer logged but its status: a record can hold
 * far more than identifies a person.
 */
import { loggableUrl } from 'integration-huron-person';

/** A request that got no answer: why, in words that name nothing searched for */
export class NoAnswer extends Error {
  constructor(readonly reason: 'timed out' | 'could not be reached') {
    super(reason);
    this.name = 'NoAnswer';
  }
}

/** GET a URL, logged. Throws NoAnswer when it gets none; any status is an answer */
export const loggedGet = async (source: 'CDM' | 'Huron', url: string, headers: Record<string, string>, timeoutMs: number): Promise<Response> => {
  const started = Date.now();
  const log = (outcome: string) => console.log(`${source} GET ${loggableUrl(url)} ${outcome} ${Date.now() - started} ms`);
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    log(`${reason} after`);
    throw new NoAnswer(reason);
  }
  log(`answered ${response.status} in`);
  return response;
};
