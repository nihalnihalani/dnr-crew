/**
 * Runs the real `dnr check --commit <sha> --json` (dnr-guard CLI, plan §8) in the base checkout.
 * The CLI loads orders and config from the committed tree at HEAD, which is the PR's base.
 */
import { execFile } from 'node:child_process';
import { SHA40 } from './git';

/** `CrossingFinding` from `@dnr/hook` (packages/hook/src/commit.ts). */
export interface CrossingFinding {
  order_id: string;
  crossing: boolean;
  relanded: boolean;
  stale: boolean;
  edit: number;
  parent_edit: number;
  qualnames: string[];
  granted: boolean;
}

export interface DnrRunner {
  checkCommit(sha: string): Promise<CrossingFinding[]>;
}

/** Environment variables that would let the caller change what dnr enforces; never passed through. */
const STRIP = /^DNR_/;

export class CliDnr implements DnrRunner {
  /** `bin` is a command (`dnr`) or a path to `cli.js` (run with node). */
  constructor(
    private readonly bin: string,
    private readonly cwd: string,
    private readonly timeoutMs = 120_000,
  ) {}

  checkCommit(sha: string): Promise<CrossingFinding[]> {
    if (!SHA40.test(sha)) return Promise.reject(new Error(`bad commit id ${sha}`));
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v;
    const [cmd, pre] = /\.(c|m)?js$/.test(this.bin) ? [process.execPath, [this.bin]] : [this.bin, []];
    return new Promise((resolve, reject) => {
      execFile(
        cmd,
        [...pre, 'check', '--commit', sha, '--json'],
        { cwd: this.cwd, env, timeout: this.timeoutMs, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
          // 0: no crossing; 1: findings. Anything else (usage, invalid data, internal) is an error.
          if (code !== 0 && code !== 1)
            return reject(new Error(`dnr check --commit ${sha.slice(0, 10)} exited ${code}: ${stderr.slice(0, 400)}`));
          try {
            const parsed = JSON.parse(stdout.trim() || '[]');
            if (!Array.isArray(parsed)) throw new Error('not an array');
            resolve(parsed as CrossingFinding[]);
          } catch (e) {
            reject(new Error(`dnr check --commit ${sha.slice(0, 10)}: unreadable output (${String(e)})`));
          }
        },
      );
    });
  }
}
