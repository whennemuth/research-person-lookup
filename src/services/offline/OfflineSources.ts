/**
 * Offline stand-ins for CDM and Huron over the sample people. The Huron stand-in answers a query as Phase 0 found
 * Huron does: groups joined by `or`, `eq` and `in` ignoring case, `neq` leaving out people without the field, roles
 * matched among a person's roles, inactive people left out unless a group carries includeInactive, page numbers for
 * pagination, and a refusal (403, as the CDN in front of Huron gives) of a request too long.
 */
import { HuronPerson } from 'integration-huron-person';
import { Condition, PERSONS_PATH, Query, filterParams, queryString } from '../../search/HuronQuery';
import { ListSource, OrgEntry, RoleEntry } from '../../search/Lists';
import { CdmRecord, CdmSource, HuronPage, HuronSource, SourceError } from '../../search/Sources';

/** About where the CDN in front of Huron starts refusing requests (Phase 0: 2,055 characters passed, about 2,300 didn't) */
export const HURON_URL_LIMIT = 2100;

export class InMemoryCdmSource implements CdmSource {
  private readonly records: Map<string, CdmRecord>;

  constructor(records: CdmRecord[]) {
    this.records = new Map(records.map(record => [record.personid.toUpperCase(), record]));
  }

  async byBuid(buid: string): Promise<CdmRecord | undefined> {
    const record = this.records.get(buid.toUpperCase());
    return record ? structuredClone(record) : undefined;
  }
}

/** The values a person holds for a filter field (roles: each role's HRN) */
const valuesAt = (person: HuronPerson, field: string): string[] => {
  if (field === 'roles') {
    return (person.roles ?? []).map(role => role.hrn);
  }
  const value = field.split('.').reduce<any>((holder, key) => holder?.[key], person);
  return value === undefined || value === null || value === '' ? [] : [String(value)];
};

const holds = (person: HuronPerson, { field, op, value }: Condition): boolean => {
  const values = valuesAt(person, field).map(held => held.toLowerCase());
  const wanted = value.toLowerCase();
  switch (op) {
    case 'eq': return values.includes(wanted);
    case 'neq': return values.length > 0 && !values.includes(wanted);
    case 'in': {
      const list = wanted.split(',').map(part => part.trim());
      return values.some(held => list.includes(held));
    }
  }
};

const isInactiveFlag = (condition: Condition): boolean => condition.field === 'includeInactive';

const pick = (person: HuronPerson, fields?: string[]): HuronPerson => fields
  ? Object.fromEntries(fields.filter(field => field in person).map(field => [field, structuredClone((person as any)[field])])) as HuronPerson
  : structuredClone(person);

export class InMemoryHuronSource implements HuronSource {
  /** Every request's query string, for tests to inspect */
  readonly requests: string[] = [];

  constructor(private readonly people: HuronPerson[], private readonly urlLimit: number = HURON_URL_LIMIT) {}

  async search(query: Query, page: number, pageSize: number, includeFields?: string[]): Promise<HuronPage> {
    const url = `${PERSONS_PATH}?${queryString([
      ...filterParams(query),
      ['pagination[offset]', `${page}`],
      ['pagination[pageSize]', `${pageSize}`],
      ...(includeFields ? [['include', includeFields.join(',')] as [string, string]] : [])
    ])}`;
    this.requests.push(url);
    if (url.length > this.urlLimit) {
      throw new SourceError('huron', 403, 'The request was refused before it reached Huron (too long)');
    }
    const includeInactive = query.some(group => group.some(condition => isInactiveFlag(condition) && condition.value === 'true'));
    const matches = this.people
      .filter(person => includeInactive || person.active !== false)
      .filter(person => query.some(group => group.filter(condition => !isInactiveFlag(condition)).every(condition => holds(person, condition))))
      .sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    return {
      people: matches.slice(page * pageSize, (page + 1) * pageSize).map(person => pick(person, includeFields)),
      total: matches.length
    };
  }

  async byHrn(hrn: string): Promise<HuronPerson | undefined> {
    const person = this.people.find(candidate => candidate.hrn === hrn);
    return person ? structuredClone(person) : undefined;
  }
}

export class StaticListSource implements ListSource {
  constructor(private readonly orgList: OrgEntry[], private readonly roleList: RoleEntry[]) {}

  async orgs(): Promise<OrgEntry[]> {
    return this.orgList;
  }

  async roles(): Promise<RoleEntry[]> {
    return this.roleList;
  }
}
