import { AddressInfo } from 'net';
import { Server } from 'http';
import { fetchServerInfo, replaceStaleServer } from '../scripts/StaleServer';
import { LOCAL_SERVER_APP, ServerInfo } from '../src/platform/local/ServerInfo';

const ours = (pid: number): ServerInfo => ({ app: LOCAL_SERVER_APP, pid, startedAt: '2026-12-04T00:00:00.000Z' });
const noSleep = async () => undefined;

describe('replacing an earlier local server on the port', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('leaves the port alone when nothing of ours answers', async () => {
    const stop = jest.fn();
    expect(await replaceStaleServer('3000', { serverInfo: async () => undefined, stop, sleep: noSleep })).toBe('free');
    expect(stop).not.toHaveBeenCalled();
  });

  it('never stops another app\'s server', async () => {
    const stop = jest.fn();
    const serverInfo = async () => ({ ...ours(4242), app: 'some-other-app' });
    expect(await replaceStaleServer('3000', { serverInfo, stop, sleep: noSleep })).toBe('other-program');
    expect(stop).not.toHaveBeenCalled();
  });

  it('never stops itself', async () => {
    const stop = jest.fn();
    expect(await replaceStaleServer('3000', { serverInfo: async () => ours(process.pid), stop, sleep: noSleep })).toBe('free');
    expect(stop).not.toHaveBeenCalled();
  });

  it('stops an earlier copy and waits until it no longer answers', async () => {
    let answers = 3;
    const serverInfo = jest.fn(async () => answers-- > 0 ? ours(4242) : undefined);
    const stop = jest.fn();
    expect(await replaceStaleServer('3000', { serverInfo, stop, sleep: noSleep })).toBe('replaced');
    expect(stop).toHaveBeenCalledWith(4242);
    expect(serverInfo).toHaveBeenCalledTimes(4);
  });

  it('reports an earlier copy that still answers after the wait, even if stopping it threw', async () => {
    const stop = jest.fn(() => { throw new Error('no such process'); });
    const outcome = await replaceStaleServer('3000', { serverInfo: async () => ours(4242), stop, sleep: noSleep, waitMs: 1000 });
    expect(outcome).toBe('still-running');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('no such process'));
  });
});

describe('the local server\'s server info', () => {
  let server: Server;
  let port: string;

  beforeAll(async () => {
    Object.assign(process.env, { LOCAL_OFFLINE: 'true', LOOKUP_SOURCES: 'sample', LANDSCAPE: 'local' });
    const app = (require('../src/platform/local/LocalServer') as typeof import('../src/platform/local/LocalServer')).default;
    server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    port = `${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

  it('names this app and its process, read as a later launch reads it', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const info = await fetchServerInfo(port);
    expect(info).toEqual({ app: LOCAL_SERVER_APP, pid: process.pid, startedAt: expect.any(String) });
    jest.restoreAllMocks();
  });

  it('is undefined where nothing listens', async () => {
    const closed = await new Promise<Server>(resolve => {
      const s = require('http').createServer().listen(0, '127.0.0.1', () => resolve(s));
    });
    const freePort = `${(closed.address() as AddressInfo).port}`;
    await new Promise(resolve => closed.close(resolve));
    expect(await fetchServerInfo(freePort)).toBeUndefined();
  });
});
