import { IContext } from '../context/IContext';

/**
 * The Shibboleth construct names a bucket `<stack name>-context-config-<account>-<region>`, and bucket names stop at
 * 63 characters. With a 12-digit account and a region such as us-east-2, that leaves the stack name 25.
 */
export const MAX_STACK_NAME_LENGTH = 25;

/** A landscape's stack name: `${STACK_ID}-${TAGS.Landscape}`, refused when longer than the Shibboleth bucket allows */
export const stackName = (context: Pick<IContext, 'STACK_ID' | 'TAGS'>): string => {
  const name = `${context.STACK_ID}-${context.TAGS.Landscape}`;
  if (name.length > MAX_STACK_NAME_LENGTH) {
    throw new Error(`Stack name ${name} is ${name.length} characters; the Shibboleth construct's bucket name allows ` +
      `${MAX_STACK_NAME_LENGTH}. Shorten STACK_ID or TAGS.Landscape.`);
  }
  return name;
};
