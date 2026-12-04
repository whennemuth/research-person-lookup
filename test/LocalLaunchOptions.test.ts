import { LOCAL_SIGN_IN, LOCAL_SIGN_IN_HEADERS, LOOKUP_SOURCES, LocalLaunchOptions, ROLE_NAMES } from '../scripts/LocalLaunchOptions';
import { SAMPLE_USERS } from '../src/services/offline/SampleUsers';

describe('the local launch options', () => {
  it('defaults to bugs with their sample roles, signed in, offline, on sample sources', () => {
    const options = new LocalLaunchOptions({}, []);
    const { variables, unset } = options.environment();
    expect(variables).toMatchObject({
      USER_PRINCIPAL: 'bugs', LOCAL_OFFLINE: 'true', [LOCAL_SIGN_IN]: 'true', [LOOKUP_SOURCES]: 'sample',
      LANDSCAPE: 'local', PORT: '3000', APP_AUTHORIZATION: 'true', ...LOCAL_SIGN_IN_HEADERS
    });
    expect(variables.USER_ROLES).toBeUndefined();
    expect(unset).toEqual(['USER_ROLES']);
  });

  it('takes the user, roles and port from the flags over the settings', () => {
    const options = new LocalLaunchOptions({ USER_PRINCIPAL: 'bugs', USER_ROLES: 'Admin', PORT: '3001' },
      ['--user', 'Porky', '--roles', 'Searcher,ApiUser', '--port', '3002']);
    expect(options.user).toBe('porky');
    expect(options.roles).toEqual(['Searcher', 'ApiUser']);
    expect(options.environment().variables).toMatchObject({ USER_ROLES: 'Searcher,ApiUser', PORT: '3002' });
  });

  it('accepts none for no role, and refuses unknown roles, flags and ports', () => {
    const none = new LocalLaunchOptions({}, ['--roles', 'none']);
    expect(none.roles).toEqual([]);
    expect(none.environment().variables.USER_ROLES).toBe('none');
    expect(() => new LocalLaunchOptions({}, ['--roles', 'Preparer'])).toThrow(/unknown role/);
    expect(() => new LocalLaunchOptions({}, ['--auth', 'none'])).toThrow(/Unknown flag/);
    expect(() => new LocalLaunchOptions({}, ['--port', 'abc'])).toThrow(/number/);
    expect(() => new LocalLaunchOptions({}, ['--user'])).toThrow(/followed by a value/);
  });

  it('asks a landscape\'s live sources only when given one', () => {
    const live = new LocalLaunchOptions({}, ['--sources', 'live', '--landscape', 'staging']);
    expect(live.sources).toBe('live');
    expect(live.environment().variables).toMatchObject({ [LOOKUP_SOURCES]: 'live', LANDSCAPE: 'staging' });
    expect(new LocalLaunchOptions({ SOURCES: 'live', LANDSCAPE: 'preview' }, []).landscape).toBe('preview');
    expect(() => new LocalLaunchOptions({}, ['--sources', 'live'])).toThrow(/needs --landscape/);
    expect(() => new LocalLaunchOptions({}, ['--landscape', 'staging'])).toThrow(/only with --sources live/);
    expect(() => new LocalLaunchOptions({}, ['--sources', 'cdm'])).toThrow(/sample or live/);
  });

  it('keeps a sample run on the local landscape whatever LANDSCAPE the settings carry', () => {
    const { variables } = new LocalLaunchOptions({ LANDSCAPE: 'staging' }, []).environment();
    expect(variables.LANDSCAPE).toBe('local');
    expect(variables.SOURCES).toBeUndefined();
  });

  it('names only roles the sample users may hold', () => {
    const sampleRoles = new Set(SAMPLE_USERS.flatMap(user => user.roles));
    sampleRoles.forEach(role => expect(ROLE_NAMES).toContain(role));
  });
});
