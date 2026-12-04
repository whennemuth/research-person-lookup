/**
 * The service's sample users, for local runs: who signs in and which of the service's roles they hold. Not the people
 * searched for (those come with the search core's sample data). Cartoon characters, never real people, as in
 * pi-status's sample data.
 */
export type SampleUser = {
  buPrincipal: string;
  givenName: string;
  surname: string;
  /** The service's roles (Searcher, ApiUser, Admin); none means a BU sign-in without access */
  roles: string[];
  /** What this user is for, as the user switcher shows it */
  about: string;
};

export const SAMPLE_USERS: SampleUser[] = [
  { buPrincipal: 'bugs', givenName: 'Bugs', surname: 'Bunny', roles: ['Admin'], about: 'an Admin' },
  { buPrincipal: 'porky', givenName: 'Porky', surname: 'Pig', roles: ['ApiUser'], about: 'an API user' },
  { buPrincipal: 'daffy', givenName: 'Daffy', surname: 'Duck', roles: ['Searcher'], about: 'a showcase-only searcher' },
  { buPrincipal: 'elmer', givenName: 'Elmer', surname: 'Fudd', roles: [], about: 'signed in, with no access' }
];

export const sampleUser = (buPrincipal: string): SampleUser | undefined =>
  SAMPLE_USERS.find(user => user.buPrincipal === buPrincipal.trim().toLowerCase());

/** A sample user's claims, array-valued as the IdP sends them */
export const sampleClaims = (user: SampleUser): Record<string, string[]> => ({
  buPrincipal: [user.buPrincipal],
  eduPersonPrincipalName: [`${user.buPrincipal}@bu.edu`],
  mail: [`${user.buPrincipal}@example.edu`],
  givenName: [user.givenName],
  sn: [user.surname]
});
