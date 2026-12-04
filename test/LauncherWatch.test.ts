import { MAX_ANCESTORS, ancestorsOf, isAlive, parseProcessTable, readProcessTable, watchAncestors } from '../scripts/LauncherWatch';

describe('the launcher watch', () => {
  // server 50 <- tsx 40 <- cmd 30 <- npm 20 <- shell 10, whose parent 5 is already gone
  const table = [
    { pid: 50, ppid: 40 }, { pid: 40, ppid: 30 }, { pid: 30, ppid: 20 }, { pid: 20, ppid: 10 }, { pid: 10, ppid: 5 },
    { pid: 99, ppid: 10 }
  ];

  it('finds a process\'s ancestors, nearest first, up to one whose parent is gone', () => {
    expect(ancestorsOf(50, table)).toEqual([40, 30, 20, 10]);
    expect(ancestorsOf(10, table)).toEqual([]);
    expect(ancestorsOf(7, table)).toEqual([]);
  });

  it('stops at a cycle and at the limit', () => {
    expect(ancestorsOf(1, [{ pid: 1, ppid: 2 }, { pid: 2, ppid: 1 }])).toEqual([2]);
    expect(ancestorsOf(0, [{ pid: 0, ppid: 0 }])).toEqual([]);
    const chain = Array.from({ length: 40 }, (_, i) => ({ pid: i + 1, ppid: i + 2 }));
    chain.push({ pid: 41, ppid: 0 });
    expect(ancestorsOf(1, chain)).toHaveLength(MAX_ANCESTORS);
  });

  it('parses pid and parent pairs, skipping anything else', () => {
    expect(parseProcessTable('  50 40\r\n40   30\n\nheader line\n 0 0\n')).toEqual([{ pid: 50, ppid: 40 }, { pid: 40, ppid: 30 }]);
  });

  it('calls back once, with the first ancestor gone', () => {
    jest.useFakeTimers();
    try {
      const alive = new Set([40, 30, 20]);
      const onGone = jest.fn();
      watchAncestors({ ancestors: [40, 30, 20], onGone, alive: pid => alive.has(pid), intervalMs: 1000 });
      jest.advanceTimersByTime(3000);
      expect(onGone).not.toHaveBeenCalled();
      alive.delete(20);
      alive.delete(30);
      jest.advanceTimersByTime(1000);
      expect(onGone).toHaveBeenCalledWith(30);
      jest.advanceTimersByTime(5000);
      expect(onGone).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads this machine\'s process table, in which this process has its parent', async () => {
    expect(isAlive(process.pid)).toBe(true);
    const ancestors = ancestorsOf(process.pid, await readProcessTable());
    expect(ancestors[0]).toBe(process.ppid);
    ancestors.forEach(pid => expect(isAlive(pid)).toBe(true));
  }, 30000);
});
