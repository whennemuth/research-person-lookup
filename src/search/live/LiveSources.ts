/**
 * The real CDM and Huron, and Huron's units and roles, read-only. Adapted from the dashboard's PersonLookup
 * (integration-huron-person-fargate/dashboard/src/services/PersonLookup.ts), which asks CDM through
 * BuCdmPersonDataSource and Huron through ReadPerson and ReadPeople. Those log their request URLs, which carry the
 * BUID, names and emails searched for, so these make the same requests without logging (HuronClient.ts, and a fetch
 * with the CDM API key here).
 */
import { Config, EndpointConfigForApiKey, HuronPerson } from 'integration-huron-person';
import { PERSONS_PATH, Query, filterParams, queryString } from '../HuronQuery';
import { ListSource, OrgEntry, RoleEntry } from '../Lists';
import { CdmRecord, CdmSource, HuronPage, HuronSource, SourceError } from '../Sources';
import { HuronClient } from './HuronClient';

type ListPage<T> = { data?: T[]; pagination?: { total?: number } };

export class LiveHuronSource implements HuronSource {
  constructor(private readonly client: HuronClient) {}

  async search(query: Query, page: number, pageSize: number, includeFields?: string[]): Promise<HuronPage> {
    const params: [string, string][] = [
      ...filterParams(query),
      ['pagination[offset]', `${page}`],
      ['pagination[pageSize]', `${pageSize}`],
      ...(includeFields ? [['include', includeFields.join(',')] as [string, string]] : [])
    ];
    const response = await this.client.get<ListPage<HuronPerson>>(`${PERSONS_PATH}?${queryString(params)}`);
    const people = response?.data ?? [];
    return { people, total: response?.pagination?.total ?? people.length };
  }

  async byHrn(hrn: string): Promise<HuronPerson | undefined> {
    const response = await this.client.get<{ data?: HuronPerson }>(`${PERSONS_PATH}/${encodeURIComponent(hrn)}`);
    return response?.data;
  }
}

const isEmptyValue = (value: unknown): boolean => value === null || value === undefined || value === '' ||
  (Array.isArray(value) ? value.every(isEmptyValue) : typeof value === 'object' ? Object.values(value as object).every(isEmptyValue) : false);

/**
 * Whether a CDM record holds a person. CDM answers a BUID it doesn't know with a record of that personid whose every
 * section is empty (checked against preview's CDM, 2026-12-04), so that record means "not found".
 */
export const holdsPerson = (record: CdmRecord): boolean =>
  Object.entries(record).some(([field, value]) => field !== 'personid' && !isEmptyValue(value));

export class LiveCdmSource implements CdmSource {
  constructor(private readonly endpoint: EndpointConfigForApiKey, private readonly fetchPath: string) {}

  async byBuid(buid: string): Promise<CdmRecord | undefined> {
    const url = new URL(this.fetchPath, this.endpoint.baseUrl);
    url.searchParams.append('buid', buid);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { 'x-api-key': this.endpoint.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.endpoint.timeout ?? 30000)
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      throw new SourceError('cdm', undefined, `The BU CDM API ${reason}`);
    }
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw new SourceError('cdm', response.status, `The BU CDM API answered HTTP ${response.status}`);
    }
    const body = await response.json() as { response?: CdmRecord[] };
    return (body.response ?? []).find(record => `${record.personid}`.toUpperCase() === buid.toUpperCase() && holdsPerson(record));
  }
}

type HuronOrg = { hrn?: string; id?: string; sourceIdentifier?: string; name?: string; active?: boolean; parent?: { hrn?: string } };
type HuronListItem = { hrn?: string; name?: string; description?: string; active?: boolean };

/** Huron's role list */
export const ROLES_LIST_HRN = 'hrn:hrs:lists:roles';
const LIST_PAGE_SIZE = 100;

/** Read every page of a Huron list endpoint */
const readAll = async <T>(client: HuronClient, path: string): Promise<T[]> => {
  const all: T[] = [];
  for (let page = 0; ; page++) {
    const response = await client.get<ListPage<T>>(`${path}?pagination[offset]=${page}&pagination[pageSize]=${LIST_PAGE_SIZE}`);
    const data = response?.data ?? [];
    all.push(...data);
    if (data.length < LIST_PAGE_SIZE) {
      return all;
    }
  }
};

/**
 * Huron's units and roles, read whole from Huron (preview's 3,567 units take about 10 seconds): the refresh's source
 * (src/lists/Refresh.ts). The search reads the org and role tables it fills, not this.
 */
export class HuronListSource implements ListSource {
  constructor(private readonly client: HuronClient) {}

  async orgs(): Promise<OrgEntry[]> {
    const orgs = await readAll<HuronOrg>(this.client, '/api/v2/organizations');
    return orgs
      .filter(org => org.hrn && org.name && (org.sourceIdentifier || org.id))
      .map(org => ({
        id: (org.sourceIdentifier || org.id)!,
        hrn: org.hrn!,
        name: org.name!,
        ...(org.parent?.hrn ? { parentHrn: org.parent.hrn } : {}),
        active: org.active !== false
      }));
  }

  async roles(): Promise<RoleEntry[]> {
    const items = await readAll<HuronListItem>(this.client, `/api/v1/lists/${encodeURIComponent(ROLES_LIST_HRN)}/items`);
    return items
      .filter(item => item.hrn && item.name && item.active !== false)
      .map(item => ({ hrn: item.hrn!, name: item.name!, ...(item.description ? { description: item.description } : {}) }));
  }
}

/** The pieces a live search needs from a landscape's integration config */
export const liveEndpoints = (config: Config) => {
  const target = config.dataTarget?.endpointConfig as (Config['dataTarget']['endpointConfig'] & { externalToken?: string; userId?: string; loginSvcPath?: string }) | undefined;
  const person = config.dataSource?.person;
  const missing = [
    !target?.baseUrl && 'dataTarget.endpointConfig.baseUrl',
    !target?.externalToken && 'dataTarget.endpointConfig.externalToken',
    !target?.userId && 'dataTarget.endpointConfig.userId',
    !person?.endpointConfig?.baseUrl && 'dataSource.person.endpointConfig.baseUrl',
    !person?.endpointConfig?.apiKey && 'dataSource.person.endpointConfig.apiKey',
    !person?.fetchPath && 'dataSource.person.fetchPath'
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`The integration config lacks what a live search needs: ${missing.join(', ')}`);
  }
  return {
    huron: {
      authMethod: 'externalToken' as const,
      baseUrl: target!.baseUrl,
      externalToken: target!.externalToken!,
      userId: target!.userId!,
      ...(target!.loginSvcPath ? { loginSvcPath: target!.loginSvcPath } : {}),
      timeout: target!.timeout || config.integration?.timeout
    },
    cdm: {
      endpoint: { ...person!.endpointConfig, timeout: person!.endpointConfig.timeout || config.integration?.timeout },
      fetchPath: person!.fetchPath
    },
    idpName: config.dataSource.idpName,
    idpDomain: config.dataSource.idpDomain
  };
};
