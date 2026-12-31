/**
 * The API at the page's host: the distribution that serves the page behind the sign-in (lib/SignIn.ts) sends each API
 * version's paths, e.g. /api/v1/*, to the API Lambda instead. They carry no edge function, so no sign-in: the API checks
 * its own tokens (src/handlers/ApiHandler.ts). The page's own routes are /api/... with no version, so none is caught.
 */
import {
  AllowedMethods, CachePolicy, Distribution, IOrigin, OriginRequestPolicy, ViewerProtocolPolicy
} from 'aws-cdk-lib/aws-cloudfront';
import { API_PREFIXES } from '../src/api/Versions';

export const addApiBehaviors = (distribution: Distribution, apiOrigin: IOrigin): void => {
  for (const prefix of API_PREFIXES) {
    distribution.addBehavior(`${prefix}/*`, apiOrigin, {
      allowedMethods: AllowedMethods.ALLOW_ALL,
      cachePolicy: CachePolicy.CACHING_DISABLED,
      // Authorization among them. A Function URL answers only to its own Host
      originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      // Refused, not redirected as the page is: a redirect would come after the token had been sent unencrypted
      viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY
    });
  }
};
