/** Static checks on the reusable workflow, the install action and the `dnr init --crew` caller. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const reusable: any = parse(read('.github/workflows/dnr.yml'));
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const caller: any = parse(read('examples/caller-dnr.yml'));
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const action: any = parse(read('action.yml'));

describe('reusable workflow', () => {
  const call = reusable.on.workflow_call;
  const jobs = reusable.jobs as Record<string, any>;

  it('is workflow_call only', () => {
    expect(Object.keys(reusable.on)).toEqual(['workflow_call']);
  });

  it('declares the secrets the caller passes, plus the grant key', () => {
    expect(Object.keys(call.secrets).sort()).toEqual(['DNR_BOT_APP_ID', 'DNR_BOT_APP_KEY', 'DNR_GRANT_HMAC_KEY']);
  });

  it('accepts every input and secret the dnr init --crew caller passes', () => {
    const job = caller.jobs['dnr-scan'];
    for (const k of Object.keys(job.with ?? {})) expect(Object.keys(call.inputs)).toContain(k);
    for (const k of Object.keys(job.secrets ?? {})) expect(Object.keys(call.secrets)).toContain(k);
  });

  it('no job or job name is "dnr" (that name belongs to the App check run)', () => {
    for (const [id, j] of Object.entries(jobs)) {
      expect(id).not.toBe('dnr');
      expect(j.name).not.toBe('dnr');
    }
    expect(jobs['dnr-scan']?.name).toBe('dnr-scan');
  });

  it('GITHUB_TOKEN is reduced to contents: read', () => {
    expect(reusable.permissions).toEqual({});
    for (const j of Object.values(jobs)) expect(j.permissions).toEqual({ contents: 'read' });
  });

  it('runs in the protected environment', () => {
    for (const j of Object.values(jobs)) expect(j.environment).toBe('${{ inputs.environment }}');
  });

  it('filters issue_comment: PR, /dnr allow, no App, no bot', () => {
    const cond: string = jobs['dnr-scan'].if;
    expect(cond).toContain('github.event.issue.pull_request');
    expect(cond).toContain("startsWith(github.event.comment.body, '/dnr allow')");
    expect(cond).toContain('github.event.comment.performed_via_github_app == null');
    expect(cond).toContain("github.event.comment.user.type == 'User'");
    expect(cond).toContain("!endsWith(github.event.comment.user.login, '[bot]')");
    expect(cond).toContain("github.event_name == 'pull_request_target' ||");
  });

  it('checks out the base commit only', () => {
    const steps = jobs['dnr-scan'].steps as any[];
    const co = steps.filter((s) => String(s.uses ?? '').startsWith('actions/checkout@'));
    expect(co).toHaveLength(1);
    expect(co[0].with.ref).toBe('${{ github.event.pull_request.base.sha || github.sha }}');
    expect(JSON.stringify(steps)).not.toMatch(/head\.sha|head\.ref|refs\/pull/);
  });

  it('pins every third-party action to a full commit SHA', () => {
    const uses = [
      ...(jobs['dnr-scan'].steps as any[]).map((s) => s.uses),
      ...(action.runs.steps as any[]).map((s: any) => s.uses),
    ].filter(Boolean) as string[];
    for (const u of uses) {
      if (u.startsWith('OWNER/dnr-crew@')) continue; // this repo's own action, moved with the v1 tag
      expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  });

  it('passes untrusted values to scripts through env, never inline', () => {
    for (const s of [...jobs['dnr-scan'].steps, ...action.runs.steps] as any[])
      if (s.run) expect(s.run).not.toMatch(/\$\{\{/);
  });
});

describe('install action', () => {
  it('is composite with dnr-bin and bot outputs', () => {
    expect(action.runs.using).toBe('composite');
    expect(Object.keys(action.outputs).sort()).toEqual(['bot', 'dnr-bin']);
  });
  it('pins dnr to a full SHA by default', () => {
    expect(action.inputs['dnr-sha'].default).toMatch(/^[0-9a-f]{40}$/);
  });
  it('ships the bundled bot', () => {
    expect(existsSync(resolve(root, 'dist/bot.js'))).toBe(true);
  });
});

describe('dnr init --crew caller', () => {
  const hooks = resolve(root, '../dnr/packages/cli/src/hooks.ts');
  it.skipIf(!existsSync(hooks))('examples/caller-dnr.yml is exactly what dnr init --crew writes', () => {
    const src = readFileSync(hooks, 'utf8');
    const m = /export function crewWorkflow\(crewRepo: string\): string \{\n {2}return `([\s\S]*?)`;\n\}/.exec(src);
    expect(m).not.toBeNull();
    const text = (m?.[1] ?? '')
      .replaceAll('${crewRepo}', 'OWNER/dnr-crew')
      .replaceAll('\\${{', '${{')
      .replaceAll('\\`', '`');
    expect(read('examples/caller-dnr.yml')).toBe(text);
  });

  it('calls this reusable workflow with both triggers', () => {
    expect(Object.keys(caller.on).sort()).toEqual(['issue_comment', 'pull_request_target']);
    expect(caller.jobs['dnr-scan'].uses).toBe('OWNER/dnr-crew/.github/workflows/dnr.yml@v1');
  });
});

const hasActionlint = spawnSync('actionlint', ['--version']).status === 0;
describe.skipIf(!hasActionlint)('actionlint', () => {
  it('passes on every workflow and the caller example', () => {
    const out = execFileSync(
      'actionlint',
      ['.github/workflows/dnr.yml', '.github/workflows/ci.yml', 'examples/caller-dnr.yml'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(out).toBe('');
  });
});
