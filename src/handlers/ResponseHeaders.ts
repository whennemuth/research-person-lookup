/**
 * The headers every response starts from, kept apart from the responses so that origin verification can use them too.
 *
 * JSON always names its charset. Deployed, the sign-in's viewer-response edge function (shibboleth-sp-at-edge) turns a
 * Content-Type of exactly `application/json` into `text/html`, and a browser opening such a route would then run any
 * markup in it (a token's label is free text). With the charset the type passes as it is. `nosniff` keeps a browser
 * from guessing another type than the one given.
 */
const COMMON = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', ...COMMON };
export const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', ...COMMON };
export const TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8', ...COMMON };
