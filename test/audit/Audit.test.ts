import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { Audited, AuditMasker, auditedParameters, errorCodeOf, outcomeOf, record } from '../../src/audit/Audit';
import { AUDIT_RETENTION_DAYS, AuditError, DynamoDbAuditStore, InMemoryAuditStore } from '../../src/audit/AuditStore';

const masker = new AuditMasker('a key of at least sixteen characters');

/** What is kept of each parameter of a made-up request */
const audited: Record<string, Audited> = {
  person: { mask: 'sourceIdentifier' }, email: { mask: 'email' }, firstName: { mask: 'firstName' }, lastName: { mask: 'lastName' },
  unit: 'keep', roles: 'keep', below: 'keep', size: 'keep', cursor: 'given'
};

describe('the audit\'s masking', () => {
  it('masks a value the same however it is typed, apart by parameter, and differently under another key', () => {
    const smith = masker.mask('lastName', 'Smith');
    expect(smith).toMatch(/^hmac:[A-Za-z0-9_-]{22}$/);
    expect(masker.mask('lastName', '  SMITH ')).toBe(smith);
    expect(masker.mask('firstName', 'Smith')).not.toBe(smith);
    expect(masker.mask('sourceIdentifier', ' u12345678 ')).toBe(masker.mask('sourceIdentifier', 'U12345678'));
    expect(new AuditMasker('another key of sixteen characters').mask('lastName', 'Smith')).not.toBe(smith);
    expect(() => new AuditMasker('short')).toThrow(/at least 16/);
  });

  it('keeps units, roles, types and flags as given; identifying values masked; unknown ones by name; a cursor as given', () => {
    const kept = auditedParameters({
      person: 'U12345678', email: 'lola@bu.edu', firstName: 'Lola', lastName: 7, unit: 'Acme University',
      roles: ['Principal Investigator'], below: true, size: 50, cursor: 'abc', alias: 'Lola B', constructor: 'Lola B', ignored: null
    }, audited, masker)!;
    expect(kept).toEqual({
      person: masker.mask('sourceIdentifier', 'U12345678'), email: masker.mask('email', 'lola@bu.edu'),
      firstName: masker.mask('firstName', 'Lola'), lastName: '(not a string)', unit: 'Acme University',
      roles: ['Principal Investigator'], below: true, size: 50, cursor: '(given)',
      alias: '(unknown parameter)', constructor: '(unknown parameter)'
    });
    expect(JSON.stringify(kept)).not.toMatch(/U12345678|lola|Lola/);
    expect(auditedParameters('lastName=Bunny', audited, masker)).toBeUndefined();
    expect(auditedParameters([1], audited, masker)).toBeUndefined();
    expect((auditedParameters({ unit: 'x'.repeat(500) }, audited, masker)!.unit as string).length).toBe(200);
  });

  it('reads a refusal\'s code, and tells an outcome from a status', () => {
    expect(errorCodeOf(JSON.stringify({ error: 'TOO_BROAD', message: 'x' }))).toBe('TOO_BROAD');
    expect(errorCodeOf('<html>')).toBeUndefined();
    expect([200, 201, 304, 400, 429, 500].map(outcomeOf)).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'REFUSED', 'REFUSED', 'FAILED']);
  });

  it('never throws when the store can\'t write, and logs no value', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = { append: jest.fn().mockRejectedValue(new Error('lola@bu.edu could not be written')), list: jest.fn() };
    await expect(record(store, { event: 'search', via: 'api', actor: 'porky', status: 200 })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('Couldn\'t record a search by porky in the audit trail: Error');
    error.mockRestore();
  });
});

describe('the audit store', () => {
  it('lists newest first, by person or event, a page at a time', async () => {
    let clock = Date.parse('2026-12-07T12:00:00Z');
    const store = new InMemoryAuditStore(() => new Date(clock += 1000));
    for (const [actor, event] of [['bugs', 'search'], ['porky', 'token:exchange'], ['bugs', 'access:change'], ['porky', 'search']] as const) {
      await store.append({ event, via: 'ui', actor, status: 200, outcome: 'SUCCEEDED' });
    }
    expect((await store.list()).items.map(item => `${item.actor} ${item.event}`)).toEqual([
      'porky search', 'bugs access:change', 'porky token:exchange', 'bugs search'
    ]);
    expect((await store.list({ actor: 'bugs@bu.edu' })).items.map(item => item.event)).toEqual(['access:change', 'search']);
    expect((await store.list({ event: 'search' })).items.map(item => item.actor)).toEqual(['porky', 'bugs']);
    const first = await store.list({ limit: 3 });
    expect(first.items).toHaveLength(3);
    expect((await store.list({ limit: 3, cursor: first.cursor })).items.map(item => item.actor)).toEqual(['bugs']);
    await expect(store.list({ limit: 0 })).rejects.toBeInstanceOf(AuditError);
    await expect(store.list({ event: 'everything' })).rejects.toMatchObject({ code: 'INVALID_FILTER' });
    await expect(store.list({ cursor: 'nonsense' })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });

  it('writes to DynamoDB with a TTL 90 days on, never over a record, and reads one person\'s through the actor index', async () => {
    const at = new Date('2026-12-07T12:00:00Z');
    const send = jest.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Items: [{ pk: 'AUDIT', sk: 'x', expiresAt: 1, event: 'search', actor: 'bugs', id: 'i', at: 't' }], LastEvaluatedKey: { pk: 'AUDIT', sk: 'x', actor: 'bugs' } });
    const store = new DynamoDbAuditStore('audit', { send } as any);
    const written = await store.append({ event: 'search', via: 'api', actor: 'porky', tokenId: '0123456789abcdef', status: 200, outcome: 'SUCCEEDED' }, at);
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutCommand);
    expect(send.mock.calls[0][0].input).toMatchObject({
      TableName: 'audit', ConditionExpression: 'attribute_not_exists(sk)',
      Item: { pk: 'AUDIT', sk: `2026-12-07T12:00:00.000Z#${written.id}`, actor: 'porky', expiresAt: at.getTime() / 1000 + AUDIT_RETENTION_DAYS * 86400 }
    });

    const page = await store.list({ actor: 'bugs', event: 'search', limit: 1 });
    expect(send.mock.calls[1][0]).toBeInstanceOf(QueryCommand);
    expect(send.mock.calls[1][0].input).toMatchObject({
      IndexName: 'actor-index', KeyConditionExpression: 'actor = :key', FilterExpression: '#event = :event',
      ExpressionAttributeValues: { ':key': 'bugs', ':event': 'search' }, ScanIndexForward: false, Limit: 1
    });
    expect(page.items).toEqual([{ event: 'search', actor: 'bugs', id: 'i', at: 't' }]);
    // A cursor from one person's list doesn't continue everyone's
    await expect(store.list({ cursor: page.cursor })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });
});
