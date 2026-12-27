/**
 * The sample people, units and roles the search finds when it runs on sample sources (LOOKUP_SOURCES=sample, a local
 * run only). Cartoon characters at a cartoon university, never real people: these are not the service's sample users
 * (SampleUsers.ts), who sign in to it.
 *
 * Shaped to exercise every search rule: a surname several people share, units below units, two units of the same
 * name, people found through their secondary and additional units, students, affiliates, someone with no title, an
 * inactive person, people holding several roles, and BUIDs found only in CDM, in both CDM and Huron, or only in Huron.
 */
import { HuronPerson } from 'integration-huron-person';
import { OrgEntry, RoleEntry } from '../../search/Lists';
import { CdmRecord } from '../../search/Sources';

const orgHrn = (n: number): string => `hrn:hrs:orgs:sample-${n}`;

/** id, name, parent id */
const ORGS: [string, string, string?][] = [
  ['10000001', 'Acme University'],
  ['10000010', 'College of Cartoon Arts', '10000001'],
  ['10000011', 'Department of Slapstick', '10000010'],
  ['10000012', 'Department of Voice Acting', '10000010'],
  ['10000013', 'Research Office', '10000010'],
  ['10000020', 'School of Hunting and Fishing', '10000001'],
  ['10000021', 'Wabbit Studies', '10000020'],
  ['10000022', 'Research Office', '10000020'],
  ['10000030', 'Office of Carrot Research', '10000001'],
  ['10000031', 'Carrot Genomics Lab', '10000030'],
  ['10000032', 'Root Vegetable Archive', '10000031'],
  ['10000040', 'Acme Gadget Lab', '10000001']
];

export const SAMPLE_ORGS: OrgEntry[] = ORGS.map(([id, name, parent]) => ({
  id, name, hrn: orgHrn(Number(id)), ...(parent ? { parentHrn: orgHrn(Number(parent)) } : {}), active: true
}));

const roleHrn = (key: string): string => `hrn:hrs:lists:roles/${key}`;

export const SAMPLE_ROLES: RoleEntry[] = [
  ['site-user', 'Site User'],
  ['irb-general-user', 'IRB General User'],
  ['pi', 'Principal Investigator'],
  ['dept-admin', 'Department Administrator'],
  ['irb-reviewer', 'IRB Reviewer'],
  ['grants-manager', 'Grants Manager'],
  ['sponsored-programs', 'Sponsored Programs Officer']
].map(([key, name]) => ({ hrn: roleHrn(key), name, description: `The ${name} role (sample)` }));

/** A sample BUID: U9 and seven digits */
export const sampleBuid = (n: number): string => `U9${String(n).padStart(7, '0')}`;

type SamplePerson = {
  n: number; first: string; middle?: string; last: string; title?: string;
  org: string; secondary?: string; additional?: string; roles?: string[]; active?: boolean;
};

const PEOPLE: SamplePerson[] = [
  { n: 1, first: 'Bugs', last: 'Bunny', title: 'Professor of Slapstick', org: '10000011', secondary: '10000031', roles: ['pi', 'dept-admin'] },
  { n: 2, first: 'Daffy', last: 'Duck', title: 'Lecturer', org: '10000012', roles: ['pi'] },
  { n: 3, first: 'Porky', last: 'Pig', title: 'Department Administrator', org: '10000010', additional: '10000011', roles: ['dept-admin', 'grants-manager'] },
  { n: 4, first: 'Elmer', last: 'Fudd', title: 'Research Scientist', org: '10000021', secondary: '10000013', roles: ['pi'] },
  { n: 5, first: 'Lola', last: 'Bunny', title: 'Student', org: '10000011', roles: ['site-user'] },
  { n: 6, first: 'Babs', last: 'Bunny', title: 'Student', org: '10000012' },
  { n: 7, first: 'Buster', last: 'Bunny', title: 'University Affiliate', org: '10000040' },
  { n: 8, first: 'Petunia', last: 'Pig', title: 'Grants Manager', org: '10000030', roles: ['grants-manager'] },
  { n: 9, first: 'Tweety', last: 'Bird', title: 'Student', org: '10000012' },
  { n: 10, first: 'Sylvester', last: 'Cat', title: 'Research Assistant', org: '10000031', secondary: '10000021' },
  { n: 11, first: 'Yosemite', last: 'Sam', title: 'University Affiliate', org: '10000020' },
  { n: 12, first: 'Foghorn', last: 'Leghorn', title: 'Professor of Voice Acting', org: '10000012', additional: '10000013', roles: ['pi', 'irb-reviewer'] },
  { n: 13, first: 'Pepe', last: 'Le Pew', title: 'Visiting Scholar', org: '10000013', active: false },
  { n: 14, first: 'Marvin', last: 'Martian', title: 'Senior Engineer', org: '10000040', roles: ['pi'] },
  { n: 15, first: 'Wile', middle: 'E', last: 'Coyote', title: 'Research Engineer', org: '10000040', secondary: '10000032' },
  { n: 16, first: 'Road', last: 'Runner', org: '10000040' },
  { n: 17, first: 'Speedy', last: 'Gonzales', title: 'Student', org: '10000021' },
  { n: 18, first: 'Henery', last: 'Hawk', title: 'Student', org: '10000020' },
  { n: 19, first: 'Prissy', last: 'Hen', title: 'IRB Coordinator', org: '10000013', roles: ['irb-reviewer'] },
  { n: 20, first: 'Taz', last: 'Devil', title: 'University Affiliate', org: '10000032' },
  { n: 21, first: 'Melissa', last: 'Duck', title: 'Lecturer', org: '10000011', roles: ['pi'] },
  { n: 22, first: 'Pete', last: 'Puma', title: 'Facilities Manager', org: '10000001' },
  { n: 23, first: 'Gossamer', last: 'Monster', title: 'Research Assistant', org: '10000022' }
];

const ref = (id?: string) => {
  const org = id ? SAMPLE_ORGS.find(entry => entry.id === id) : undefined;
  return org ? { id: org.id, hrn: org.hrn, name: org.name } : undefined;
};

const email = (person: { first: string; last: string }): string =>
  `${person.first}.${person.last.replace(/\s/g, '')}@acme.example`.toLowerCase();

/** The sample people as Huron holds them */
export const SAMPLE_HURON_PEOPLE: HuronPerson[] = PEOPLE.map(person => {
  const record: HuronPerson = {
    hrn: `hrn:hrs:persons:sample-${person.n}`,
    id: sampleBuid(person.n),
    sourceIdentifier: sampleBuid(person.n),
    employeeId: sampleBuid(person.n),
    userId: `sample-idp_${email(person)}`,
    firstName: person.first,
    lastName: person.last,
    active: person.active ?? true,
    contactInformation: { email: email(person), city: 'Toontown' },
    employer: ref('10000001')!,
    organization: ref(person.org)!,
    roles: [roleHrn('site-user'), ...(person.roles ?? []).filter(role => role !== 'site-user').map(roleHrn)].map(hrn => ({ hrn }))
  };
  if (person.middle) {
    record.middleName = person.middle;
  }
  if (person.title) {
    record.title = person.title;
  }
  if (person.secondary) {
    record.secondaryUnit = ref(person.secondary);
  }
  if (person.additional) {
    record.additionalUnit = ref(person.additional);
  }
  return record;
});

/** A CDM record of an employee, holding what DataMapper reads (trimmed from integration-huron-person's bugs.json) */
const cdmEmployee = (params: { buid: string; first: string; last: string; position: string; unit: string; unitName: string }): CdmRecord => ({
  personid: params.buid,
  personBasic: {
    names: [{ source: 'SAP', nameType: 'PRI', firstName: params.first, middleName: '', lastName: params.last,
      fullName: `${params.last}, ${params.first}`, effectiveDate: '20240104' }]
  },
  personDetails: {
    affiliation: ['employee'],
    account: [{ name: `${params.first[0]}${params.last}`.toUpperCase(), source: 'SAP' }]
  },
  // DataMapper takes only a University email from VDS (bugs.json's source), with no fallback to another source
  email: [{ type: 'university', address: email(params), source: 'PersonRegistryVDS' }],
  employeeInfo: {
    positions: [{
      positionInfo: {
        BasicData: {
          mainPernrIndicator: 'Y',
          position: { code: '50000001', description: params.position, shortDescription: params.position },
          percentTime: '100',
          sapEmpStatus: { code: '3', description: 'Active' },
          employerName: 'Trustees of Acme Univ',
          hireDate: '20160201',
          employmentDate: '20160201',
          terminationDate: ''
        },
        Department: {
          organizationalUnit: params.unit,
          organizationalUnitDescription: params.unitName,
          orgUnit: [{ level: '2', code: params.unit, description: params.unitName }, { level: '1', code: '10000001', description: 'Acme University' }]
        }
      }
    }]
  }
});

/** BUIDs CDM knows: two also in Huron (Bugs, Daffy), one in CDM only (Michigan J. Frog) */
export const CDM_ONLY_BUID = sampleBuid(99);

export const SAMPLE_CDM_RECORDS: CdmRecord[] = [
  cdmEmployee({ buid: sampleBuid(1), first: 'Bugs', last: 'Bunny', position: 'Professor of Slapstick', unit: '10000011', unitName: 'Department of Slapstick' }),
  cdmEmployee({ buid: sampleBuid(2), first: 'Daffy', last: 'Duck', position: 'Lecturer', unit: '10000012', unitName: 'Department of Voice Acting' }),
  cdmEmployee({ buid: CDM_ONLY_BUID, first: 'Michigan', last: 'Frog', position: 'Visiting Performer', unit: '10000099', unitName: 'Unlisted Unit' })
];

/** The identity provider name the sample mapping builds user IDs with */
export const SAMPLE_IDP_NAME = 'sample-idp';
