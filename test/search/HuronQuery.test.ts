import { Condition, Group, distribute, filterLength, filterParams, queryString, splitQuery } from '../../src/search/HuronQuery';
import { readFilters } from '../../src/services/offline/OfflineSources';
import { SearchProblem } from '../../src/search/SearchProblem';

const c = (field: string, value: string, op: Condition['op'] = 'eq'): Condition => ({ field, op, value });

/**
 * Read filters back as Huron does (Phase 0): by priority, each filter's operator joining it to the next, `and`
 * binding tighter than `or`. So a filter carrying `or` ends an and-group.
 */
const asHuronReadsIt = (params: [string, string][]): string[][] => {
  const groups: string[][] = [[]];
  params
    .map(([name, value]) => ({ match: /^filter\[(\d+)!(.+)!(and|or)\]$/.exec(name)!, value }))
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .forEach(({ match, value }) => {
      groups[groups.length - 1].push(`${match[2]}=${decodeURIComponent(value)}`);
      if (match[3] === 'or') {
        groups.push([]);
      }
    });
  return groups;
};

describe('Huron filters', () => {
  it('writes and-groups joined by or so that Huron reads the same groups back', () => {
    const query: Group[] = [
      [c('organization.hrn', 'hrn:hrs:orgs:1'), c('lastName', 'Bunny')],
      [c('secondaryUnit.hrn', 'hrn:hrs:orgs:1'), c('lastName', 'Bunny')],
      [c('roles', 'hrn:hrs:lists:roles/pi')]
    ];
    const params = filterParams(query);
    expect(params.map(([name]) => name)).toEqual([
      'filter[100!organization.hrn!and]', 'filter[101!lastName!or]',
      'filter[102!secondaryUnit.hrn!and]', 'filter[103!lastName!or]',
      'filter[104!roles!and]'
    ]);
    expect(asHuronReadsIt(params)).toEqual(query.map(group => group.map(({ field, op, value }) => `${field}=${op}:${value}`)));
  });

  it('gives a single condition per group an or, and the last condition an and', () => {
    expect(filterParams([[c('roles', 'a')], [c('roles', 'b')]]).map(([name]) => name))
      .toEqual(['filter[100!roles!or]', 'filter[101!roles!and]']);
    expect(filterParams([[c('lastName', 'Bunny'), c('firstName', 'Bugs')]]).map(([name]) => name))
      .toEqual(['filter[100!lastName!and]', 'filter[101!firstName!and]']);
  });

  it('writes includeInactive first in its group, never carrying the or Huron would drop with it', () => {
    const inactive = c('includeInactive', 'true');
    const params = filterParams([
      [c('organization.hrn', 'U'), inactive], [c('secondaryUnit.hrn', 'U'), c('lastName', 'Bunny'), inactive], [c('roles', 'R'), inactive]
    ]);
    expect(params.map(([name]) => name)).toEqual([
      'filter[100!includeInactive!and]', 'filter[101!organization.hrn!or]',
      'filter[102!includeInactive!and]', 'filter[103!secondaryUnit.hrn!and]', 'filter[104!lastName!or]',
      'filter[105!includeInactive!and]', 'filter[106!roles!and]'
    ]);
  });

  it('keeps its order past ten filters, as Huron sorts priorities as text', () => {
    const query = Array.from({ length: 12 }, (_, i) => [c('roles', `R${i}`), c('lastName', `L${i}`)]);
    expect(readFilters(filterParams(query)).groups).toEqual(query);
  });

  it('encodes values (HRNs, emails, spaces) and keeps the commas of an in list', () => {
    const params = filterParams([[
      c('roles', 'hrn:hrs:lists:roles/bu~pi'),
      c('contactInformation.email', 'bugs+1@acme.example'),
      c('lastName', 'Le Pew'),
      c('organization.hrn', 'hrn:hrs:orgs:1, hrn:hrs:orgs:2', 'in')
    ]]);
    expect(params.map(([, value]) => value)).toEqual([
      'eq:hrn%3Ahrs%3Alists%3Aroles%2Fbu~pi',
      'eq:bugs%2B1%40acme.example',
      'eq:Le%20Pew',
      'in:hrn%3Ahrs%3Aorgs%3A1,hrn%3Ahrs%3Aorgs%3A2'
    ]);
    expect(queryString(params)).toContain('filter[102!lastName!and]=eq:Le%20Pew');
  });

  it('distributes alternatives: every unit field with every role, skipping a list of none', () => {
    const units = [[c('organization.hrn', 'U')], [c('secondaryUnit.hrn', 'U')]];
    const roles = [[c('roles', 'R1')], [c('roles', 'R2')]];
    expect(distribute(units, roles)).toEqual([
      [c('organization.hrn', 'U'), c('roles', 'R1')], [c('organization.hrn', 'U'), c('roles', 'R2')],
      [c('secondaryUnit.hrn', 'U'), c('roles', 'R1')], [c('secondaryUnit.hrn', 'U'), c('roles', 'R2')]
    ]);
    expect(distribute([], roles)).toEqual(roles);
    expect(distribute([], [])).toEqual([[]]);
  });

  it('splits groups over queries that each stay within the budget, keeping their order', () => {
    const groups: Group[] = Array.from({ length: 12 }, (_, i) => [c('roles', `hrn:hrs:lists:roles/${i}`), c('lastName', 'Bunny')]);
    const queries = splitQuery(groups, 300);
    expect(queries.length).toBeGreaterThan(1);
    queries.forEach(query => expect(filterLength(query)).toBeLessThanOrEqual(300));
    expect(queries.flat()).toEqual(groups);
    expect(splitQuery(groups)).toHaveLength(1);
  });

  it('never names a unit field twice in a query, and fills as few queries as that allows', () => {
    const units = ['organization.hrn', 'secondaryUnit.hrn', 'additionalUnit.hrn'].map(field => [c(field, 'U')]);
    const roles = ['R1', 'R2', 'R3'].map(role => [c('roles', role)]);
    const groups = distribute(units, roles);
    const queries = splitQuery(groups);
    expect(queries).toHaveLength(3);
    queries.forEach(query => {
      const fields = query.flat().map(({ field }) => field).filter(field => field !== 'roles');
      expect(new Set(fields).size).toBe(fields.length);
    });
    expect(queries.flat()).toHaveLength(groups.length);
    expect(queries.flat()).toEqual(expect.arrayContaining(groups));
  });

  it('halves an in list until each group fits, keeping every value once', () => {
    const hrns = Array.from({ length: 100 }, (_, i) => `hrn:hrs:orgs:${i}`);
    const queries = splitQuery([[c('organization.hrn', hrns.join(','), 'in'), c('lastName', 'Bunny')]], 500);
    const groups = queries.flat();
    expect(groups.length).toBeGreaterThan(1);
    groups.forEach(group => {
      expect(filterLength([group])).toBeLessThanOrEqual(500);
      expect(group[1]).toEqual(c('lastName', 'Bunny'));
    });
    expect(groups.flatMap(group => group[0].value.split(','))).toEqual(hrns);
  });

  it('refuses a group that no halving brings within the budget', () => {
    const long = [c('lastName', 'x'.repeat(600))];
    expect(() => splitQuery([long], 500)).toThrow(SearchProblem);
    expect(() => splitQuery([long], 500)).toThrow(/tooLong/);
  });
});
