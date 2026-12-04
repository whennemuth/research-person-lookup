import * as cdk from 'aws-cdk-lib/core';
import { Template } from 'aws-cdk-lib/assertions';
import { loadContext } from '../context/loadContext';
import { PersonLookupStack } from '../lib/PersonLookupStack';
import { MAX_STACK_NAME_LENGTH, stackName } from '../lib/StackName';

describe('the CDK app', () => {
  it('falls back to the example context when a landscape has no context file', () => {
    const { context, example } = loadContext('no-such-landscape');
    expect(example).toBe(true);
    expect(context.STACK_ID).toBe('person-lookup');
  });

  it('synthesizes a landscape stack from the example context', () => {
    const { context } = loadContext('no-such-landscape');
    const app = new cdk.App();
    const stack = new PersonLookupStack(app, stackName(context), { context });
    expect(stack.stackName).toBe('person-lookup-example');
    // Still empty; this proves the context types and the stack wire together
    expect(Template.fromStack(stack).toJSON()).toBeDefined();
  });

  it('keeps stack names within what the Shibboleth construct\'s bucket name allows', () => {
    const tags = { Service: 's', Function: 'f' };
    expect(stackName({ STACK_ID: 'person-lookup', TAGS: { ...tags, Landscape: 'migration' } })).toBe('person-lookup-migration');
    expect(stackName({ STACK_ID: 'person-lookup', TAGS: { ...tags, Landscape: 'abcdefghijk' } })).toHaveLength(MAX_STACK_NAME_LENGTH);
    expect(() => stackName({ STACK_ID: 'research-person-lookup', TAGS: { ...tags, Landscape: 'preview' } })).toThrow(/30 characters/);
  });
});
