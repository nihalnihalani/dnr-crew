/**
 * The slice of the GitHub REST API the bot uses, behind an interface so the tests can mock it.
 * Every call uses the dnr-bot App installation token; `GITHUB_TOKEN` is never used to post.
 */
import type { GhComment, GhUser, Permission } from './rules';

export interface PullRequest {
  number: number;
  state: string;
  user: GhUser;
  base: { sha: string; ref: string; repo: { full_name: string } };
  head: { sha: string; ref: string; repo: { full_name: string } | null };
}

export type Conclusion = 'success' | 'failure' | 'neutral';

export interface CheckRunInput {
  head_sha: string;
  conclusion: Conclusion;
  title: string;
  summary: string;
  text?: string;
  details_url?: string;
}

export interface GitHubApi {
  getPull(n: number): Promise<PullRequest>;
  /** The PR's issue `performed_via_github_app`: non-null when an App opened it, even as a user. */
  getPullCreatorApp(n: number): Promise<{ id: number; slug?: string } | null>;
  /** All comments on the PR's issue thread, oldest first. */
  listComments(n: number): Promise<GhComment[]>;
  createComment(n: number, body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<void>;
  getPermission(login: string): Promise<Permission>;
  createCheckRun(input: CheckRunInput): Promise<{ id: number; html_url?: string }>;
}

const UA = 'dnr-crew-bot';

export class RestGitHub implements GitHubApi {
  constructor(
    private readonly token: string,
    private readonly repo: string,
    private readonly api = 'https://api.github.com',
  ) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`bad repository name ${repo}`);
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
    const res = await fetch(`${this.api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': UA,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`GitHub ${method} ${path} → ${res.status}: ${t.slice(0, 300)}`);
    }
    const data = (res.status === 204 ? null : await res.json()) as T;
    return { data, headers: res.headers };
  }

  async getPull(n: number): Promise<PullRequest> {
    return (await this.req<PullRequest>('GET', `/repos/${this.repo}/pulls/${n}`)).data;
  }

  async getPullCreatorApp(n: number): Promise<{ id: number; slug?: string } | null> {
    const { data } = await this.req<{ performed_via_github_app?: { id: number; slug?: string } | null }>(
      'GET',
      `/repos/${this.repo}/issues/${n}`,
    );
    return data.performed_via_github_app ?? null;
  }

  async listComments(n: number): Promise<GhComment[]> {
    const out: GhComment[] = [];
    for (let page = 1; page <= 50; page++) {
      const { data } = await this.req<GhComment[]>(
        'GET',
        `/repos/${this.repo}/issues/${n}/comments?per_page=100&page=${page}`,
      );
      out.push(...data);
      if (data.length < 100) break;
    }
    return out;
  }

  async createComment(n: number, body: string): Promise<GhComment> {
    return (await this.req<GhComment>('POST', `/repos/${this.repo}/issues/${n}/comments`, { body })).data;
  }

  async updateComment(id: number, body: string): Promise<void> {
    await this.req('PATCH', `/repos/${this.repo}/issues/comments/${id}`, { body });
  }

  async getPermission(login: string): Promise<Permission> {
    try {
      const { data } = await this.req<{ permission: Permission }>(
        'GET',
        `/repos/${this.repo}/collaborators/${encodeURIComponent(login)}/permission`,
      );
      return data.permission;
    } catch (e) {
      // 404: not a collaborator (or not a user). Anything else is a real failure.
      if (/→ 404/.test(String(e))) return 'none';
      throw e;
    }
  }

  async createCheckRun(i: CheckRunInput): Promise<{ id: number; html_url?: string }> {
    const { data } = await this.req<{ id: number; html_url?: string }>('POST', `/repos/${this.repo}/check-runs`, {
      name: 'dnr',
      head_sha: i.head_sha,
      status: 'completed',
      conclusion: i.conclusion,
      completed_at: new Date().toISOString(),
      ...(i.details_url ? { details_url: i.details_url } : {}),
      output: {
        title: i.title.slice(0, 250),
        summary: i.summary.slice(0, 65000),
        ...(i.text ? { text: i.text.slice(0, 65000) } : {}),
      },
    });
    return data;
  }
}
