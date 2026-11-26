/**
 * Entry point run by the reusable workflow (`node dist/bot.js`). Reads the event GitHub wrote to
 * `GITHUB_EVENT_PATH` and dispatches: `pull_request_target` → scan; `issue_comment` → override.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileAudit } from './audit';
import { type Deps, handleComment, handlePullRequest } from './bot';
import type { BotConfig } from './decide';
import { CliDnr } from './dnr';
import { CliGit } from './git';
import { RestGitHub } from './github';

function need(env: NodeJS.ProcessEnv, k: string): string {
  const v = env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
}

export function configFromEnv(env: NodeJS.ProcessEnv): BotConfig {
  const server = env.GITHUB_SERVER_URL ?? 'https://github.com';
  const repo = need(env, 'GITHUB_REPOSITORY');
  const max = Number(env.DNR_CREW_MAX_COMMITS ?? '250');
  return {
    repo,
    botLogin: need(env, 'DNR_CREW_BOT_LOGIN'),
    automationLogins: (env.DNR_CREW_AUTOMATION ?? '')
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean),
    allowAuthorOverride: env.DNR_CREW_ALLOW_AUTHOR_OVERRIDE === 'true',
    hmacKey: env.DNR_GRANT_HMAC_KEY ?? '',
    playgroundUrl: env.DNR_CREW_PLAYGROUND_URL ?? '',
    serverUrl: server,
    ...(env.GITHUB_RUN_ID ? { runUrl: `${server}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` } : {}),
    maxCommits: Number.isInteger(max) && max > 0 ? max : 250,
    now: () => new Date(),
  };
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const cfg = configFromEnv(env);
  const token = need(env, 'DNR_CREW_TOKEN');
  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const deps: Deps = {
    gh: new RestGitHub(token, cfg.repo, env.GITHUB_API_URL ?? 'https://api.github.com'),
    git: new CliGit(workspace, 'origin', env.DNR_CREW_FETCH_TOKEN ?? ''),
    dnr: new CliDnr(env.DNR_CREW_DNR_BIN ?? 'dnr', workspace),
    audit: new FileAudit(env.DNR_CREW_AUDIT_PATH ?? join(env.RUNNER_TEMP ?? workspace, 'audit.jsonl')),
    log: (l) => process.stderr.write(`dnr-crew: ${l}\n`),
  };
  const name = need(env, 'GITHUB_EVENT_NAME');
  const event = JSON.parse(readFileSync(need(env, 'GITHUB_EVENT_PATH'), 'utf8'));
  if (name === 'pull_request_target') {
    const r = await handlePullRequest(Number(event.pull_request?.number), deps, cfg);
    deps.log(`PR #${r.prNumber} at ${r.scan.headSha.slice(0, 10)}: ${r.conclusion}`);
    return r.scan.error ? 1 : 0;
  }
  if (name === 'issue_comment') {
    const o = await handleComment(event, deps, cfg);
    deps.log(`comment: ${o.kind}${'reason' in o ? ` (${o.reason})` : ''}`);
    return o.kind === 'granted' && o.evaluation.scan.error ? 1 : 0;
  }
  deps.log(`ignoring event ${name}`);
  return 0;
}

const isEntry = process.argv[1] && /bot\.m?js$|main\.ts$/.test(process.argv[1]);
if (isEntry)
  main().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`dnr-crew: ${e instanceof Error ? e.stack : String(e)}\n`);
      process.exit(1);
    },
  );
