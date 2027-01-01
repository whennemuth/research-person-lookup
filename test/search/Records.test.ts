import { OrgIndex } from '../../src/search/Lists';
import { CdmDisplayMapper } from '../../src/search/Records';

describe('mapping a CDM record that DataMapper can\'t map', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs the BUID and the error, never the record, and still answers', () => {
    const output = (['log', 'info', 'warn', 'error'] as const).map(method => jest.spyOn(console, method).mockImplementation(() => undefined));
    const record = { personid: 'U90000001', personBasic: { names: 5, birthDate: '1940-07-27' }, citizenship: 'Toon' };
    const display = new CdmDisplayMapper({ currentTerms: [], idpName: 'idp' }).display(record, new OrgIndex([]));
    expect(display.sourceIdentifier).toBe('U90000001');
    const logged = output.flatMap(spy => spy.mock.calls.flat().map(String));
    expect(logged).toEqual([expect.stringMatching(/^The CDM record of U90000001 could not be mapped: ./)]);
    expect(logged.join()).not.toMatch(/1940|Toon/);
  });
});
