import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import {
  checkShellCommand,
  computeProtectedPids,
  findKillTargets,
  parsePsOutput,
  snapshotProcesses,
  type ProcessInfo,
  type ProcessSnapshot,
} from '@/lib/process-guard.js';

/**
 * Process tree modelled on the incident in issue #15 (`npm run dev`, web mode):
 *
 *   zsh (50)
 *   └─ node start-instabuild.mjs (100)
 *      ├─ npm run dev:web (200) ─ sh (201) ─ node vite  [Instabuild UI, :3007]  (202)
 *      │                                     └─ esbuild (203)
 *      └─ npm run _dev:server (300) ─ node tsx watch (301) ─ node src/index.ts  [server, :3008] (302)
 *                                                           └─ claude CLI (400) ─ bash (401)
 *                                                              └─ node vite --port 5173  [agent's own] (402)
 *   launchd (1) ─ node vite --port 5174  [orphan from an earlier run] (500)
 */
const SERVER_PID = 302;

const proc = (pid: number, ppid: number, name: string, args: string, pgid = pid): ProcessInfo => ({
  pid,
  ppid,
  pgid,
  name,
  args,
});

const PROCESSES: ProcessInfo[] = [
  proc(1, 0, 'launchd', '/sbin/launchd'),
  proc(50, 1, 'zsh', '-zsh'),
  proc(100, 50, 'node', 'node start-instabuild.mjs', 100),
  proc(200, 100, 'npm', 'npm run dev:web', 100),
  proc(201, 200, 'sh', 'sh -c cross-env VITE_SKIP_ELECTRON=true vite', 100),
  proc(202, 201, 'node', 'node /repo/apps/ui/node_modules/.bin/vite', 100),
  proc(203, 202, 'esbuild', '/repo/node_modules/esbuild/bin/esbuild --service=0.25.0 --ping', 100),
  proc(300, 100, 'npm', 'npm run _dev:server', 100),
  proc(301, 300, 'node', 'node /repo/node_modules/.bin/tsx watch src/index.ts', 100),
  proc(SERVER_PID, 301, 'node', 'node --require tsx/cjs src/index.ts', 100),
  proc(400, SERVER_PID, 'claude', 'claude --output-format stream-json', 100),
  proc(401, 400, 'bash', '/bin/bash -c npm run dev -- --port 5173', 401),
  proc(402, 401, 'node', 'node /project/node_modules/.bin/vite --port 5173', 401),
  proc(500, 1, 'node', 'node /project/node_modules/.bin/vite --port 5174', 500),
];

const LISTENERS: Record<number, number[]> = {
  3007: [202],
  3008: [SERVER_PID],
  5173: [402],
  5174: [500],
};

const fakeSnapshot = async (): Promise<ProcessSnapshot> => ({
  processes: PROCESSES,
  protectedPids: computeProtectedPids(PROCESSES, SERVER_PID),
  listenersOnPort: async (port) => LISTENERS[port] ?? [],
});

const check = (command: string) =>
  checkShellCommand(command, { snapshot: fakeSnapshot, protectedPorts: new Set([3007, 3008]) });

describe('process-guard', () => {
  describe('computeProtectedPids', () => {
    it('protects the server, its ancestors and their other descendants', () => {
      const protectedPids = computeProtectedPids(PROCESSES, SERVER_PID);
      for (const pid of [SERVER_PID, 301, 300, 100, 50, 200, 201, 202, 203]) {
        expect(protectedPids.has(pid), `pid ${pid}`).toBe(true);
      }
    });

    it("does not protect the server's own subtree (agents), init, or orphans", () => {
      const protectedPids = computeProtectedPids(PROCESSES, SERVER_PID);
      for (const pid of [400, 401, 402, 500, 1]) {
        expect(protectedPids.has(pid), `pid ${pid}`).toBe(false);
      }
    });
  });

  describe('blocks commands that would kill Instabuild', () => {
    it.each([
      // The exact command from issue #15
      'pkill -f "vite" 2>/dev/null; sleep 1; npx playwright test verify-admin.spec.ts',
      'pkill -f vite',
      'pkill node',
      'pkill -9 node',
      'pkill -if VITE',
      'killall node',
      'sudo killall -9 node',
      'killall -m nod.*',
      'kill 202',
      'kill -9 302',
      'kill -s KILL 100',
      'kill -- -100',
      'kill -9 -1',
      'kill 0',
      'lsof -ti:3007 | xargs kill -9',
      'lsof -ti :3008 | xargs kill',
      'kill $(lsof -t -i:3007)',
      'kill -9 `lsof -ti:3008`',
      'fuser -k 3007/tcp',
      'npx kill-port 3007',
      'npx -y kill-port 3008',
      'kill $(pgrep -f vite)',
      'pgrep node | xargs kill',
      "ps aux | grep vite | awk '{print $2}' | xargs kill",
      'bash -c "pkill -f vite"',
      "sh -lc 'killall node'",
      'cd /project && npm run build && pkill -f "tsx watch"',
      'echo cleaning; (pkill -f esbuild || true)',
      'timeout 5 pkill node',
      'FOO=1 nohup pkill node &',
    ])('%s', async (command) => {
      const verdict = await check(command);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain('Blocked by Instabuild');
    });

    it('names the protected process in the reason', async () => {
      const verdict = await check('pkill -f vite');
      expect(verdict.reason).toContain('pid 202');
    });
  });

  describe("allows commands that only touch the agent's own processes", () => {
    it.each([
      'kill 402',
      'kill -9 402',
      'kill -- -401',
      'lsof -ti:5173 | xargs kill',
      'kill $(lsof -t -i:5173)',
      'fuser -k 5173/tcp',
      'npx kill-port 5173',
      'pkill -f "vite --port 5173"',
      'pkill -f "vite --port 5174"',
      'kill 500',
      'kill %1',
      'kill $SERVER_PID',
      'kill -l',
      'npm test',
      'npx playwright test',
      'echo "pkill node"',
      'git commit -m "kill the old server with pkill"',
      'grep -r "killall" src/',
    ])('%s', async (command) => {
      const verdict = await check(command);
      expect(verdict).toEqual({ allowed: true });
    });
  });

  it('skips the process snapshot for commands that do not kill anything', async () => {
    let snapshots = 0;
    const verdict = await checkShellCommand('npm run build && npm test', {
      snapshot: async () => {
        snapshots++;
        return null;
      },
    });
    expect(verdict.allowed).toBe(true);
    expect(snapshots).toBe(0);
  });

  it('fails closed when the guard itself errors', async () => {
    const verdict = await checkShellCommand('pkill -f vite', {
      snapshot: async () => {
        throw new Error('boom');
      },
    });
    expect(verdict.allowed).toBe(false);
  });

  describe('findKillTargets', () => {
    it('parses pkill flags', () => {
      expect(findKillTargets('pkill -9 -f "next dev"')).toEqual([
        expect.objectContaining({ kind: 'pattern', pattern: 'next dev', fullCommandLine: true }),
      ]);
    });

    it('ignores kill words inside quoted arguments of other commands', () => {
      expect(findKillTargets('echo "pkill node" && git log --grep=kill')).toEqual([]);
    });
  });

  describe('parsePsOutput', () => {
    it('joins args and comm output by pid', () => {
      const args =
        '  302   301   100 node --require tsx/cjs src/index.ts\n    1     0     1 /sbin/launchd\n';
      const comm = '  302 /usr/local/bin/node\n    1 /sbin/launchd\n';
      expect(parsePsOutput(args, comm)).toEqual([
        proc(302, 301, 'node', 'node --require tsx/cjs src/index.ts', 100),
        proc(1, 0, 'launchd', '/sbin/launchd', 1),
      ]);
    });
  });

  describe.skipIf(process.platform === 'win32')('against the real process table', () => {
    let child: ChildProcess | undefined;
    afterEach(() => {
      child?.kill();
      child = undefined;
    });

    it('finds this process and protects its parent', async () => {
      const snapshot = await snapshotProcesses();
      expect(snapshot).not.toBeNull();
      expect(snapshot!.processes.some((p) => p.pid === process.pid)).toBe(true);
      expect(snapshot!.protectedPids.has(process.ppid)).toBe(true);

      const verdict = await checkShellCommand(`kill -9 ${process.ppid}`);
      expect(verdict.allowed).toBe(false);
    });

    it('allows killing a process this process started', async () => {
      child = spawn('sleep', ['30'], { stdio: 'ignore' });
      expect(child.pid).toBeDefined();
      const verdict = await checkShellCommand(`kill ${child.pid}`);
      expect(verdict).toEqual({ allowed: true });
    });
  });
});
