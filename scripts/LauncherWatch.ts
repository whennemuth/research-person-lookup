/**
 * Stops the local server when whatever launched it is gone, so stopping `npm run dev` never leaves a server holding
 * the port.
 *
 * Why: on Windows, stopping a process doesn't stop its children. `npm run dev` runs as a chain (a shell, npm, cmd.exe,
 * tsx's CLI, then the node process running the server), and a tool that stops only the top of it (a backgrounded
 * task's stop, a closed terminal tab) leaves the rest running, still listening on port 3000.
 *
 * How: at start-up the launcher reads the chain of processes above it (its ancestors), then checks every second that
 * each is still there. When one is gone, the server exits; tsx, cmd and npm, waiting on it, then exit too.
 *
 * Local only: scripts/LocalLaunch.ts uses it, never a Lambda.
 */
import { execFile } from 'child_process';

export type ProcessRow = { pid: number; ppid: number };

/** At most this many ancestors are watched (a guard against a cycle in the table) */
export const MAX_ANCESTORS = 16;

/**
 * The ancestors of a process, nearest first, from a table of every process and its parent. Stops at a process whose
 * parent isn't in the table (already gone, or the system's root).
 */
export const ancestorsOf = (pid: number, table: ProcessRow[]): number[] => {
  const parentOf = new Map(table.map(row => [row.pid, row.ppid]));
  const ancestors: number[] = [];
  let current = pid;
  while (ancestors.length < MAX_ANCESTORS) {
    const parent = parentOf.get(current);
    if (!parent || parent === pid || !parentOf.has(parent) || ancestors.includes(parent)) {
      break;
    }
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
};

/** Parse `<pid> <ppid>` lines (ps's output, and the PowerShell query's below) */
export const parseProcessTable = (text: string): ProcessRow[] => text.split(/\r?\n/)
  .map(line => line.trim().split(/\s+/).map(Number))
  .filter(([pid, ppid]) => Number.isInteger(pid) && Number.isInteger(ppid) && pid > 0)
  .map(([pid, ppid]) => ({ pid, ppid }));

/** Every process and its parent, read from the operating system */
export const readProcessTable = (): Promise<ProcessRow[]> => new Promise((resolve, reject) => {
  const [command, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }']]
    : ['ps', ['-A', '-o', 'pid=,ppid=']];
  execFile(command, args as string[], { windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
    if (error) {
      reject(error);
    } else {
      resolve(parseProcessTable(stdout));
    }
  });
});

/** Whether a process exists: signal 0 tests for it without signalling it (EPERM means it exists, but isn't ours) */
export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Check the ancestors every intervalMs, and call onGone with the first one missing (once). The timer doesn't keep the
 * process alive. Returns a function that stops watching.
 */
export const watchAncestors = (params: {
  ancestors: number[];
  onGone: (pid: number) => void;
  alive?: (pid: number) => boolean;
  intervalMs?: number;
}): (() => void) => {
  const { ancestors, onGone, alive = isAlive, intervalMs = 1000 } = params;
  const timer = setInterval(() => {
    const gone = ancestors.find(pid => !alive(pid));
    if (gone !== undefined) {
      clearInterval(timer);
      onGone(gone);
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
};

/**
 * Exit when the process that launched this one is gone. Reading the process table takes a moment (PowerShell on
 * Windows), so the server starts meanwhile. A failure to read it only warns: the server then runs as before.
 */
export const exitWithLauncher = async (): Promise<void> => {
  try {
    const ancestors = ancestorsOf(process.pid, await readProcessTable());
    if (!ancestors.length) {
      console.warn('Found no process above the local server, so it won\'t stop by itself if its launcher is stopped.');
      return;
    }
    console.log(`The local server stops when its launcher does (watching ${ancestors.length} processes above it).`);
    watchAncestors({
      ancestors,
      onGone: pid => {
        console.log(`The process that launched the local server (pid ${pid}) is gone: stopping the server.`);
        process.exit(0);
      }
    });
  } catch (error) {
    console.warn(`Couldn't read the process table, so the server won't stop by itself if its launcher is stopped: ${
      error instanceof Error ? error.message : error}`);
  }
};
