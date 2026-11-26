// src/main.ts
import { readFileSync } from "fs";
import { join } from "path";

// src/audit.ts
import { appendFileSync } from "fs";
var FileAudit = class {
  constructor(path) {
    this.path = path;
  }
  path;
  append(r) {
    appendFileSync(this.path, `${JSON.stringify(r)}
`);
  }
};

// src/grant.ts
import { createHmac, timingSafeEqual } from "crypto";

// src/rules.ts
var ORDER_ID = /^dnr-[0-9a-f]{10}$/;
function isProtectedPath(path) {
  const p = path.replace(/^\.\/+/, "").toLowerCase();
  return p === ".github" || p === ".dnr" || p.startsWith(".github/") || p.startsWith(".dnr/");
}
function protectedPaths(paths) {
  return [...new Set([...paths].filter(isProtectedPath))].sort();
}
function sameLogin(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}
function notHumanReason(user, policy) {
  if (sameLogin(user.login, policy.botLogin)) return "it is the dnr-bot itself";
  if (user.type !== "User") return `it is a ${user.type} account`;
  if (/\[bot\]$/i.test(user.login)) return "it is a bot account";
  if (policy.automationLogins.some((l) => sameLogin(l, user.login)))
    return "it is a Crew automation identity";
  return null;
}
function isWriteOrAbove(p) {
  return p === "admin" || p === "write" || p === "maintain";
}
function parseAllow(body) {
  const first = (body.split(/\r?\n/, 1)[0] ?? "").trim();
  if (!/^\/dnr\s+allow(\s|$)/.test(first)) return null;
  const parts = first.split(/\s+/);
  if (parts.length !== 3) return { error: "usage: `/dnr allow <order_id>` with exactly one order id" };
  const id = parts[2];
  if (!ORDER_ID.test(id)) return { error: "the order id must look like `dnr-` followed by 10 hex digits" };
  return { orderId: id };
}
function commentSkipReason(event, policy) {
  if (!event.issue?.pull_request) return "not a pull request comment";
  const c = event.comment;
  if (!c) return "no comment in the event";
  if (!c.body.startsWith("/dnr allow")) return "not a /dnr allow comment";
  if (sameLogin(c.user.login, policy.botLogin)) return "the bot's own comment";
  if (c.performed_via_github_app !== null && c.performed_via_github_app !== void 0)
    return `posted via the GitHub App ${c.performed_via_github_app.slug ?? c.performed_via_github_app.id}`;
  if (c.user.type !== "User") return `posted by a ${c.user.type} account`;
  return null;
}
function overrideRejection(input) {
  const nh = notHumanReason(input.commenter, input.policy);
  if (nh) return `@${input.commenter.login} cannot override: ${nh}`;
  if (!input.allowAuthorOverride && input.commenter.id === input.prAuthor.id)
    return `@${input.commenter.login} cannot override: the pull request author cannot approve their own re-application`;
  if (!isWriteOrAbove(input.permission))
    return `@${input.commenter.login} cannot override: write access or above is required (has ${input.permission})`;
  return null;
}
function protectedPathRejection(input) {
  const nh = notHumanReason(input.author, input.policy);
  if (nh) return `the author @${input.author.login} is not a human maintainer (${nh})`;
  if (!isWriteOrAbove(input.permission))
    return `the author @${input.author.login} has ${input.permission} access; write or above is required`;
  return null;
}

// src/grant.ts
var GRANT_MARKER = "<!-- dnr:grant v1 -->";
var DOMAIN = "dnr-grant/v1\n";
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v;
    return `{${Object.keys(o).filter((k) => o[k] !== void 0).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
function mac(key, payload) {
  return createHmac("sha256", key).update(DOMAIN + canonicalJson(payload)).digest("hex");
}
function normalizeBlobs(blobs) {
  return [...blobs].sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}
function signGrant(key, payload) {
  if (!key) throw new Error("DNR_GRANT_HMAC_KEY is empty");
  const p = { ...payload, repo: payload.repo.toLowerCase(), blobs: normalizeBlobs(payload.blobs) };
  return { ...p, sig: mac(key, p) };
}
function isPayload(x) {
  if (!x || typeof x !== "object") return false;
  const g = x;
  return g.v === 1 && typeof g.repo === "string" && typeof g.pr === "number" && Number.isInteger(g.pr) && typeof g.order_id === "string" && ORDER_ID.test(g.order_id) && Array.isArray(g.blobs) && g.blobs.every(
    (b) => b && typeof b === "object" && typeof b.file === "string" && typeof b.sha256 === "string" && /^[0-9a-f]{64}$/.test(b.sha256)
  ) && typeof g.approver === "string" && typeof g.approver_id === "number" && typeof g.comment_id === "number" && typeof g.head_sha === "string" && typeof g.at === "string" && typeof g.sig === "string" && /^[0-9a-f]{64}$/.test(g.sig);
}
function verifyGrant(key, candidate, expect) {
  if (!key) return { ok: false, reason: "no grant key in this run" };
  if (!isPayload(candidate)) return { ok: false, reason: "malformed grant" };
  const { sig, ...rest } = candidate;
  const payload = {
    v: 1,
    repo: rest.repo,
    pr: rest.pr,
    order_id: rest.order_id,
    blobs: rest.blobs.map((b) => ({ file: b.file, sha256: b.sha256 })),
    approver: rest.approver,
    approver_id: rest.approver_id,
    comment_id: rest.comment_id,
    head_sha: rest.head_sha,
    at: rest.at
  };
  const want = Buffer.from(mac(key, payload), "hex");
  const got = Buffer.from(sig, "hex");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "bad signature" };
  if (payload.repo !== expect.repo.toLowerCase())
    return { ok: false, reason: `grant is for ${payload.repo}, not ${expect.repo.toLowerCase()}` };
  if (payload.pr !== expect.pr) return { ok: false, reason: `grant is for PR #${payload.pr}, not #${expect.pr}` };
  return { ok: true, grant: { ...payload, sig } };
}
function grantCommentBody(g) {
  const files = g.blobs.map((b) => `\`${b.file}\``).join(", ");
  return [
    GRANT_MARKER,
    `**DNR override recorded.** @${g.approver} allowed \`${g.order_id}\` on this pull request (from comment ${g.comment_id}).`,
    "",
    `The \`dnr\` check passes for this order while ${files} keep${g.blobs.length === 1 ? "s" : ""} the content below. Any further change to ${g.blobs.length === 1 ? "that file" : "those files"} needs a new \`/dnr allow\`.`,
    "",
    "```json",
    JSON.stringify(g, null, 2),
    "```"
  ].join("\n");
}
function parseGrantComment(body) {
  if (!body.startsWith(GRANT_MARKER)) return [];
  const out = [];
  for (const m of body.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
    }
  }
  return out;
}
function grantCovers(g, orderId, headBlobs) {
  if (g.order_id !== orderId) return false;
  const want = normalizeBlobs(headBlobs);
  const have = normalizeBlobs(g.blobs);
  if (want.length === 0 || want.length !== have.length) return false;
  return want.every((b, i) => have[i]?.file === b.file && have[i]?.sha256 === b.sha256);
}

// src/orders.ts
var ORDERS_DIR = ".dnr/orders";
var CONFIG_FILE = ".dnr/config.json";
function modeFromConfig(text) {
  if (text === null) return "enforce";
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "enforce";
    const m = raw.mode;
    if (m === "warn-only" || m === "commit-enforce" || m === "enforce") return m;
    return "enforce";
  } catch {
    return "enforce";
  }
}
function parseOrder(id, text) {
  if (text === null) return null;
  try {
    const o = JSON.parse(text);
    if (o.id !== id) return null;
    const units = Array.isArray(o.units) ? o.units : [];
    const files = [...new Set(units.map((u) => u.file).filter((f) => typeof f === "string"))].sort();
    if (files.length === 0) return null;
    return {
      id,
      reason: typeof o.reason === "string" ? o.reason : "",
      original_sha: typeof o.original_sha === "string" ? o.original_sha : "",
      revert_sha: typeof o.revert_sha === "string" ? o.revert_sha : null,
      links: Array.isArray(o.links) ? o.links.filter((l) => isHttps(l?.url)) : [],
      tickets: Array.isArray(o.tickets) ? o.tickets.filter((t) => isHttps(t?.url)) : [],
      files
    };
  } catch {
    return null;
  }
}
function isHttps(u) {
  if (typeof u !== "string") return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

// src/render.ts
var STATUS_MARKER = "<!-- dnr:status -->";
var DEMO_CASES = /* @__PURE__ */ new Set(["43933a1dca", "d0e4dd5cdd"]);
function inert(s) {
  return s.replace(/[\r\n]+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "'").replace(/@/g, "@\u200B").slice(0, 400);
}
function orderFileUrl(cfg, baseSha, id) {
  return `${cfg.serverUrl}/${cfg.repo}/blob/${baseSha}/${ORDERS_DIR}/${id}.json`;
}
function rawOrderUrl(cfg, baseSha, id) {
  return `https://raw.githubusercontent.com/${cfg.repo}/${baseSha}/${ORDERS_DIR}/${id}.json`;
}
function playgroundUrl(cfg, baseSha, id) {
  if (!cfg.playgroundUrl) return null;
  const pg = cfg.playgroundUrl.replace(/\/+$/, "");
  const sha10 = id.replace(/^dnr-/, "");
  if (DEMO_CASES.has(sha10)) return `${pg}/play/${sha10}`;
  return `${pg}/orders/view?src=${encodeURIComponent(rawOrderUrl(cfg, baseSha, id))}`;
}
function linksOf(m, r, cfg) {
  const o = m.order;
  const out = [];
  if (o) {
    const original = o.links.find((l) => l.rel === "original")?.url ?? (o.original_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.original_sha}` : null);
    const revert = o.links.find((l) => l.rel === "revert")?.url ?? (o.revert_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.revert_sha}` : null);
    if (original) out.push(`[original commit](${original})`);
    if (revert) out.push(`[revert](${revert})`);
    for (const t of o.tickets) out.push(`[ticket ${inert(t.id)}](${t.url})`);
  }
  out.push(`[order file at ${r.pr.base.sha.slice(0, 10)}](${orderFileUrl(cfg, r.pr.base.sha, m.order_id)})`);
  const pg = playgroundUrl(cfg, r.pr.base.sha, m.order_id);
  if (pg) out.push(`[view in the DNR Playground](${pg})`);
  return out;
}
function renderCheck(r, cfg) {
  const blocked = r.matches.filter((m) => !m.grant);
  const allowed = r.matches.filter((m) => m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  let title;
  if (r.error) title = "DNR could not complete the scan";
  else if (pathFail) title = "Changes .github/** or .dnr/** without a write-access human author";
  else if (blocked.length)
    title = `${r.mode === "warn-only" ? "Advisory: re-applies" : "Re-applies"} ${blocked.length === 1 ? "a reverted change" : `${blocked.length} reverted changes`}: ${blocked.map((m) => m.order_id).join(", ")}`;
  else if (allowed.length) title = `Allowed by override: ${allowed.map((m) => m.order_id).join(", ")}`;
  else title = "No reverted change re-applied";
  const lines = [];
  lines.push(
    `Mode \`${r.mode}\` (from \`.dnr/config.json\` at base ${r.pr.base.sha.slice(0, 10)}). Orders from the base ref. Checked ${r.commitsChecked} of ${r.commitsTotal} commit(s) in \`${r.mergeBase.slice(0, 10)}..${r.pr.head.sha.slice(0, 10)}\` plus the whole range.`
  );
  if (r.commitsChecked < r.commitsTotal)
    lines.push(`Only the newest ${r.commitsChecked} commits were checked one by one; the whole-range check covers the rest.`);
  if (r.error) lines.push("", `Error: ${inert(r.error)}`, "", "Re-run the job; the check stays failed until a scan completes.");
  if (pathFail)
    lines.push(
      "",
      `This pull request changes ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(", ")}: ${inert(r.protectedRejection)}. Only a write-access human maintainer may change these paths. An override cannot lift this rule.`
    );
  for (const m of r.matches) {
    lines.push(
      "",
      `- \`${m.order_id}\` ${m.grant ? `allowed by @${m.grant.approver}` : "matched"} (edit ${m.edit.toFixed(2)}; in ${m.where.join(", ")})${m.order ? `: ${inert(m.order.reason)}` : " (order file not found at base)"}`
    );
  }
  if (r.relanded.length)
    lines.push("", `Re-landed (already in history before this PR, warn only): ${r.relanded.join(", ")}`);
  return { title, summary: lines.join("\n") };
}
function renderStatusComment(r, cfg) {
  const out = [STATUS_MARKER];
  const head = r.pr.head.sha.slice(0, 10);
  const blocked = r.matches.filter((m) => !m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  if (r.error) {
    out.push(`### DNR: the scan did not complete at ${head}`, "", `Error: ${inert(r.error)}`);
  } else if (!r.matches.length && !pathFail) {
    out.push(`### DNR: no reverted change re-applied at ${head}`);
  } else {
    const advisory = r.mode === "warn-only" ? " (advisory, warn-only mode)" : "";
    out.push(
      blocked.length ? `### DNR: this pull request re-applies ${blocked.length === 1 ? "a reverted change" : `${blocked.length} reverted changes`}${advisory}` : pathFail ? "### DNR: protected paths changed" : `### DNR: matched orders are allowed by override at ${head}`
    );
  }
  if (pathFail)
    out.push(
      "",
      `**Protected paths.** This pull request changes ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(", ")}, and ${inert(r.protectedRejection)}. Only a human maintainer with write access may change \`.github/**\` or \`.dnr/**\`, so the \`dnr\` check fails whatever the mode. \`/dnr allow\` does not lift this rule.`
    );
  for (const m of r.matches) {
    out.push("", `#### \`${m.order_id}\` ${m.grant ? "(allowed)" : "(blocked)"}`);
    if (m.order) out.push("", `> ${inert(m.order.reason)}`);
    else out.push("", "> The order file was not found at the base ref.");
    out.push(
      "",
      `Matched in ${m.where.map((w) => w === "range" ? "the whole range" : `\`${w}\``).join(", ")} (edit score ${m.edit.toFixed(2)}${m.qualnames.length ? `; ${m.qualnames.map((q) => `\`${inert(q)}\``).join(", ")}` : ""}).`,
      "",
      linksOf(m, r, cfg).join(" \xB7 ")
    );
    if (m.grant)
      out.push("", `Allowed by @${m.grant.approver} while the order's files keep the approved content.`);
  }
  if (blocked.length)
    out.push(
      "",
      `To approve a deliberate re-land, a maintainer with write access who is not the pull request author comments \`/dnr allow ${blocked[0]?.order_id}\` (one order per comment). Comments by bots, GitHub Apps or Crew are ignored.`
    );
  if (r.relanded.length)
    out.push("", `Already re-landed before this pull request (warn only): ${r.relanded.map((x) => `\`${x}\``).join(", ")}.`);
  if (cfg.runUrl) out.push("", `<sub>[Workflow run](${cfg.runUrl})</sub>`);
  return out.join("\n");
}

// src/bot.ts
function policyOf(cfg) {
  return { botLogin: cfg.botLogin, automationLogins: cfg.automationLogins };
}
function isOwnComment(c, cfg) {
  return sameLogin(c.user.login, cfg.botLogin) && c.user.type === "Bot";
}
function loadGrants(comments, cfg, pr, audit) {
  const out = [];
  for (const c of comments) {
    if (!isOwnComment(c, cfg)) continue;
    for (const cand of parseGrantComment(c.body)) {
      const v = verifyGrant(cfg.hmacKey, cand, { repo: cfg.repo, pr });
      if (v.ok) out.push({ grant: v.grant, commentId: c.id });
      else
        audit?.append({
          at: cfg.now().toISOString(),
          kind: "grant_ignored",
          repo: cfg.repo,
          pr,
          comment_id: c.id,
          reason: v.reason
        });
    }
  }
  return out;
}
function decide(input) {
  const blocking = input.error !== null || input.matches.some((m) => m.grant === null);
  if (input.protectedChanged.length && input.protectedRejection) return "failure";
  if (!blocking) return "success";
  return input.mode === "warn-only" ? "neutral" : "failure";
}
async function orderBlobs(git, head, order) {
  const out = [];
  for (const f of order.files) out.push({ file: f, sha256: await git.blobSha256(head, f) });
  return out;
}
async function scanPull(prNumber, deps, cfg) {
  const { gh, git, dnr } = deps;
  const pr = await gh.getPull(prNumber);
  const base = pr.base.sha;
  const head = pr.head.sha;
  let mode = "enforce";
  const res = {
    pr,
    mergeBase: base,
    mode,
    commitsChecked: 0,
    commitsTotal: 0,
    matches: [],
    relanded: [],
    protectedChanged: [],
    protectedRejection: null,
    error: null,
    conclusion: "failure"
  };
  try {
    await git.prepare(base, head, prNumber);
    mode = modeFromConfig(await git.show(base, CONFIG_FILE));
    res.mode = mode;
    const mb = await git.mergeBase(base, head);
    res.mergeBase = mb;
    res.protectedChanged = protectedPaths(await git.changedPaths(mb, head));
    if (res.protectedChanged.length) {
      const creatorApp = await gh.getPullCreatorApp(prNumber);
      if (creatorApp)
        res.protectedRejection = `the pull request was opened via the GitHub App ${creatorApp.slug ?? creatorApp.id}`;
      else
        res.protectedRejection = protectedPathRejection({
          author: pr.user,
          permission: notHumanReason(pr.user, policyOf(cfg)) ? "none" : await gh.getPermission(pr.user.login),
          policy: policyOf(cfg)
        });
    }
    const commits = await git.revList(mb, head);
    res.commitsTotal = commits.length;
    const checked = commits.length > cfg.maxCommits ? commits.slice(-cfg.maxCommits) : commits;
    res.commitsChecked = checked.length;
    const byOrder = /* @__PURE__ */ new Map();
    const relanded = /* @__PURE__ */ new Set();
    const add = (f, where) => {
      if (f.relanded) relanded.add(f.order_id);
      if (!f.crossing) return;
      const m = byOrder.get(f.order_id) ?? {
        order_id: f.order_id,
        order: null,
        where: [],
        edit: 0,
        qualnames: [],
        grant: null,
        grantCommentId: null
      };
      m.where.push(where);
      m.edit = Math.max(m.edit, f.edit);
      m.qualnames = [.../* @__PURE__ */ new Set([...m.qualnames, ...f.qualnames])];
      byOrder.set(f.order_id, m);
    };
    for (const c of checked) for (const f of await dnr.checkCommit(c)) add(f, c.slice(0, 10));
    if (commits.length > 0) {
      const range = await git.rangeCommit(mb, head);
      for (const f of await dnr.checkCommit(range)) add(f, "range");
    }
    res.relanded = [...relanded].filter((id) => !byOrder.has(id)).sort();
    const grants = byOrder.size ? loadGrants(await gh.listComments(prNumber), cfg, prNumber, deps.audit) : [];
    const permCache = /* @__PURE__ */ new Map();
    const stillWrite = async (login) => {
      if (!permCache.has(login)) permCache.set(login, isWriteOrAbove(await gh.getPermission(login)));
      return permCache.get(login);
    };
    for (const m of byOrder.values()) {
      m.order = parseOrder(m.order_id, await git.show(base, `${ORDERS_DIR}/${m.order_id}.json`));
      if (!m.order) continue;
      const blobs = await orderBlobs(git, head, m.order);
      for (const { grant, commentId } of grants) {
        if (!grantCovers(grant, m.order_id, blobs)) continue;
        if (!cfg.allowAuthorOverride && grant.approver_id === pr.user.id) continue;
        if (!await stillWrite(grant.approver)) continue;
        m.grant = grant;
        m.grantCommentId = commentId;
        deps.audit.append({
          at: cfg.now().toISOString(),
          kind: "grant_applied",
          repo: cfg.repo,
          pr: prNumber,
          order_id: m.order_id,
          actor: grant.approver,
          comment_id: commentId,
          head_sha: head
        });
        break;
      }
    }
    res.matches = [...byOrder.values()].sort((a, b) => a.order_id.localeCompare(b.order_id));
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
    deps.log(`scan error: ${res.error}`);
  }
  res.conclusion = decide(res);
  return res;
}
async function publish(r, deps, cfg) {
  const check = renderCheck(r, cfg);
  await deps.gh.createCheckRun({
    head_sha: r.pr.head.sha,
    conclusion: r.conclusion,
    title: check.title,
    summary: check.summary,
    ...check.text ? { text: check.text } : {},
    ...cfg.runUrl ? { details_url: cfg.runUrl } : {}
  });
  const comments = await deps.gh.listComments(r.pr.number);
  const mine = comments.find((c) => isOwnComment(c, cfg) && c.body.startsWith(STATUS_MARKER));
  const noisy = r.matches.length > 0 || r.error !== null || r.protectedChanged.length > 0 && r.protectedRejection;
  if (!mine && !noisy) return;
  const body = renderStatusComment(r, cfg);
  if (mine) {
    if (mine.body !== body) await deps.gh.updateComment(mine.id, body);
  } else await deps.gh.createComment(r.pr.number, body);
}
async function handlePullRequest(prNumber, deps, cfg) {
  const r = await scanPull(prNumber, deps, cfg);
  await publish(r, deps, cfg);
  return r;
}
async function handleComment(event, deps, cfg) {
  const policy = policyOf(cfg);
  const skip = commentSkipReason(event, policy);
  if (skip) {
    deps.log(`skipping comment: ${skip}`);
    return { kind: "skipped", reason: skip };
  }
  const comment = event.comment;
  const prNumber = event.issue?.number;
  const now = cfg.now().toISOString();
  const reject = async (reason, orderId2) => {
    deps.audit.append({
      at: now,
      kind: "override_rejected",
      repo: cfg.repo,
      pr: prNumber,
      actor: comment.user.login,
      comment_id: comment.id,
      ...orderId2 ? { order_id: orderId2 } : {},
      reason
    });
    await deps.gh.createComment(prNumber, `**DNR override not applied** (comment ${comment.id}): ${reason}`);
    return { kind: "rejected", reason };
  };
  const parsed = parseAllow(comment.body);
  if (!parsed) return { kind: "skipped", reason: "not a /dnr allow command" };
  if ("error" in parsed) return reject(parsed.error);
  const orderId = parsed.orderId;
  const pr = await deps.gh.getPull(prNumber);
  if (pr.state !== "open") return reject("the pull request is not open", orderId);
  const permission = notHumanReason(comment.user, policy) ? "none" : await deps.gh.getPermission(comment.user.login);
  const who = overrideRejection({
    commenter: comment.user,
    permission,
    prAuthor: pr.user,
    policy,
    allowAuthorOverride: cfg.allowAuthorOverride
  });
  if (who) return reject(who, orderId);
  if (!cfg.hmacKey) return reject("this run has no grant key (DNR_GRANT_HMAC_KEY in the dnr-grants environment)", orderId);
  const r = await scanPull(prNumber, deps, cfg);
  if (r.error) {
    await publish(r, deps, cfg);
    return reject(`the scan failed, so nothing was granted: ${r.error.slice(0, 200)}`, orderId);
  }
  const m = r.matches.find((x) => x.order_id === orderId);
  if (!m || !m.order)
    return reject(`\`${orderId}\` is not matched by this pull request at ${r.pr.head.sha.slice(0, 10)}; nothing to allow`, orderId);
  if (m.grant) {
    await publish(r, deps, cfg);
    return { kind: "granted", grant: m.grant, result: r };
  }
  const grant = signGrant(cfg.hmacKey, {
    v: 1,
    repo: cfg.repo,
    pr: prNumber,
    order_id: orderId,
    blobs: await orderBlobs(deps.git, r.pr.head.sha, m.order),
    approver: comment.user.login,
    approver_id: comment.user.id,
    comment_id: comment.id,
    head_sha: r.pr.head.sha,
    at: now
  });
  await deps.gh.createComment(prNumber, grantCommentBody(grant));
  deps.audit.append({
    at: now,
    kind: "grant_created",
    repo: cfg.repo,
    pr: prNumber,
    order_id: orderId,
    actor: comment.user.login,
    comment_id: comment.id,
    head_sha: r.pr.head.sha
  });
  const after = await scanPull(prNumber, deps, cfg);
  await publish(after, deps, cfg);
  return { kind: "granted", grant, result: after };
}

// src/dnr.ts
import { execFile as execFile2 } from "child_process";

// src/git.ts
import { execFile } from "child_process";
import { createHash } from "crypto";
var SHA40 = /^[0-9a-f]{40}$/;
function sha(s, what) {
  if (!SHA40.test(s)) throw new Error(`${what} is not a 40-hex commit id: ${JSON.stringify(s).slice(0, 60)}`);
  return s;
}
var FIXED_IDENT = {
  GIT_AUTHOR_NAME: "dnr-crew",
  GIT_AUTHOR_EMAIL: "dnr-crew@invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "dnr-crew",
  GIT_COMMITTER_EMAIL: "dnr-crew@invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z"
};
var CliGit = class {
  constructor(dir, remote = "origin") {
    this.dir = dir;
    this.remote = remote;
  }
  dir;
  remote;
  run(args, opts = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        "git",
        ["-c", "core.hooksPath=/dev/null", "-c", "advice.detachedHead=false", ...args],
        {
          cwd: this.dir,
          encoding: "buffer",
          maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env }
        },
        (err, stdout, stderr) => {
          const code = err ? typeof err.code === "number" ? err.code : 1 : 0;
          const r = { code, stdout, stderr: stderr.toString("utf8") };
          if (code !== 0 && !(opts.okCodes ?? []).includes(code))
            reject(new Error(`git ${args.join(" ")} failed (${code}): ${r.stderr.slice(0, 400)}`));
          else resolve(r);
        }
      );
    });
  }
  async has(rev) {
    return (await this.run(["cat-file", "-e", `${rev}^{commit}`], { okCodes: [1, 128] })).code === 0;
  }
  async prepare(baseSha, headSha, prNumber) {
    sha(baseSha, "base");
    sha(headSha, "head");
    if (!Number.isInteger(prNumber) || prNumber <= 0) throw new Error("bad PR number");
    if (!await this.has(baseSha)) await this.run(["fetch", "--no-tags", this.remote, baseSha]);
    if (!await this.has(headSha))
      await this.run(["fetch", "--no-tags", this.remote, `+refs/pull/${prNumber}/head:refs/dnr/pr-head`]);
    if (!await this.has(headSha)) await this.run(["fetch", "--no-tags", this.remote, headSha]);
    if (!await this.has(headSha)) throw new Error(`head ${headSha} is not reachable from the remote`);
    await this.run(["checkout", "--force", "--detach", baseSha]);
    await this.run(["clean", "-ffdqx"]);
  }
  async mergeBase(a, b) {
    const r = await this.run(["merge-base", sha(a, "base"), sha(b, "head")]);
    return sha(r.stdout.toString("utf8").trim(), "merge-base");
  }
  async revList(base, head) {
    const r = await this.run(["rev-list", "--reverse", `${sha(base, "base")}..${sha(head, "head")}`]);
    return r.stdout.toString("utf8").split("\n").filter(Boolean).map((s) => sha(s, "rev-list entry"));
  }
  async changedPaths(base, head) {
    sha(base, "base");
    sha(head, "head");
    const net = await this.run(["diff", "--name-only", "--no-renames", "-z", base, head]);
    const each = await this.run([
      "log",
      "-m",
      "--name-only",
      "--no-renames",
      "--format=",
      "-z",
      `${base}..${head}`
    ]);
    const paths = /* @__PURE__ */ new Set();
    for (const buf of [net.stdout, each.stdout])
      for (const p of buf.toString("utf8").split("\0")) {
        const t = p.replace(/^\n+/, "");
        if (t) paths.add(t);
      }
    return [...paths].sort();
  }
  async blob(rev, path) {
    const r = await this.run(["cat-file", "blob", `${sha(rev, "rev")}:${path}`], { okCodes: [128] });
    return r.code === 0 ? r.stdout : null;
  }
  async show(rev, path) {
    const b = await this.blob(rev, path);
    return b ? b.toString("utf8") : null;
  }
  async blobSha256(rev, path) {
    const b = await this.blob(rev, path) ?? Buffer.alloc(0);
    return createHash("sha256").update(b).digest("hex");
  }
  async rangeCommit(base, head) {
    const r = await this.run(
      ["commit-tree", `${sha(head, "head")}^{tree}`, "-p", sha(base, "base"), "-m", "dnr-crew whole-range check"],
      { env: FIXED_IDENT }
    );
    return sha(r.stdout.toString("utf8").trim(), "range commit");
  }
};

// src/dnr.ts
var STRIP = /^DNR_/;
var CliDnr = class {
  /** `bin` is a command (`dnr`) or a path to `cli.js` (run with node). */
  constructor(bin, cwd, timeoutMs = 12e4) {
    this.bin = bin;
    this.cwd = cwd;
    this.timeoutMs = timeoutMs;
  }
  bin;
  cwd;
  timeoutMs;
  checkCommit(sha2) {
    if (!SHA40.test(sha2)) return Promise.reject(new Error(`bad commit id ${sha2}`));
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v;
    const [cmd, pre] = /\.(c|m)?js$/.test(this.bin) ? [process.execPath, [this.bin]] : [this.bin, []];
    return new Promise((resolve, reject) => {
      execFile2(
        cmd,
        [...pre, "check", "--commit", sha2, "--json"],
        { cwd: this.cwd, env, timeout: this.timeoutMs, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const code = err ? typeof err.code === "number" ? err.code : -1 : 0;
          if (code !== 0 && code !== 1)
            return reject(new Error(`dnr check --commit ${sha2.slice(0, 10)} exited ${code}: ${stderr.slice(0, 400)}`));
          try {
            const parsed = JSON.parse(stdout.trim() || "[]");
            if (!Array.isArray(parsed)) throw new Error("not an array");
            resolve(parsed);
          } catch (e) {
            reject(new Error(`dnr check --commit ${sha2.slice(0, 10)}: unreadable output (${String(e)})`));
          }
        }
      );
    });
  }
};

// src/github.ts
var UA = "dnr-crew-bot";
var RestGitHub = class {
  constructor(token, repo, api = "https://api.github.com") {
    this.token = token;
    this.repo = repo;
    this.api = api;
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`bad repository name ${repo}`);
  }
  token;
  repo;
  api;
  async req(method, path, body) {
    const res = await fetch(`${this.api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": UA,
        ...body ? { "content-type": "application/json" } : {}
      },
      ...body ? { body: JSON.stringify(body) } : {}
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`GitHub ${method} ${path} \u2192 ${res.status}: ${t.slice(0, 300)}`);
    }
    const data = res.status === 204 ? null : await res.json();
    return { data, headers: res.headers };
  }
  async getPull(n) {
    return (await this.req("GET", `/repos/${this.repo}/pulls/${n}`)).data;
  }
  async getPullCreatorApp(n) {
    const { data } = await this.req(
      "GET",
      `/repos/${this.repo}/issues/${n}`
    );
    return data.performed_via_github_app ?? null;
  }
  async listComments(n) {
    const out = [];
    for (let page = 1; page <= 50; page++) {
      const { data } = await this.req(
        "GET",
        `/repos/${this.repo}/issues/${n}/comments?per_page=100&page=${page}`
      );
      out.push(...data);
      if (data.length < 100) break;
    }
    return out;
  }
  async createComment(n, body) {
    return (await this.req("POST", `/repos/${this.repo}/issues/${n}/comments`, { body })).data;
  }
  async updateComment(id, body) {
    await this.req("PATCH", `/repos/${this.repo}/issues/comments/${id}`, { body });
  }
  async getPermission(login) {
    try {
      const { data } = await this.req(
        "GET",
        `/repos/${this.repo}/collaborators/${encodeURIComponent(login)}/permission`
      );
      return data.permission;
    } catch (e) {
      if (/→ 404/.test(String(e))) return "none";
      throw e;
    }
  }
  async createCheckRun(i) {
    const { data } = await this.req("POST", `/repos/${this.repo}/check-runs`, {
      name: "dnr",
      head_sha: i.head_sha,
      status: "completed",
      conclusion: i.conclusion,
      completed_at: (/* @__PURE__ */ new Date()).toISOString(),
      ...i.details_url ? { details_url: i.details_url } : {},
      output: {
        title: i.title.slice(0, 250),
        summary: i.summary.slice(0, 65e3),
        ...i.text ? { text: i.text.slice(0, 65e3) } : {}
      }
    });
    return data;
  }
};

// src/main.ts
function need(env, k) {
  const v = env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
}
function configFromEnv(env) {
  const server = env.GITHUB_SERVER_URL ?? "https://github.com";
  const repo = need(env, "GITHUB_REPOSITORY");
  const max = Number(env.DNR_CREW_MAX_COMMITS ?? "250");
  return {
    repo,
    botLogin: need(env, "DNR_CREW_BOT_LOGIN"),
    automationLogins: (env.DNR_CREW_AUTOMATION ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
    allowAuthorOverride: env.DNR_CREW_ALLOW_AUTHOR_OVERRIDE === "true",
    hmacKey: env.DNR_GRANT_HMAC_KEY ?? "",
    playgroundUrl: env.DNR_CREW_PLAYGROUND_URL ?? "",
    serverUrl: server,
    ...env.GITHUB_RUN_ID ? { runUrl: `${server}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` } : {},
    maxCommits: Number.isInteger(max) && max > 0 ? max : 250,
    now: () => /* @__PURE__ */ new Date()
  };
}
async function main(env = process.env) {
  const cfg = configFromEnv(env);
  const token = need(env, "DNR_CREW_TOKEN");
  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const deps = {
    gh: new RestGitHub(token, cfg.repo, env.GITHUB_API_URL ?? "https://api.github.com"),
    git: new CliGit(workspace),
    dnr: new CliDnr(env.DNR_CREW_DNR_BIN ?? "dnr", workspace),
    audit: new FileAudit(env.DNR_CREW_AUDIT_PATH ?? join(env.RUNNER_TEMP ?? workspace, "audit.jsonl")),
    log: (l) => process.stderr.write(`dnr-crew: ${l}
`)
  };
  const name = need(env, "GITHUB_EVENT_NAME");
  const event = JSON.parse(readFileSync(need(env, "GITHUB_EVENT_PATH"), "utf8"));
  if (name === "pull_request_target") {
    const r = await handlePullRequest(Number(event.pull_request?.number), deps, cfg);
    deps.log(`PR #${r.pr.number} at ${r.pr.head.sha.slice(0, 10)}: ${r.conclusion}`);
    return r.error ? 1 : 0;
  }
  if (name === "issue_comment") {
    const o = await handleComment(event, deps, cfg);
    deps.log(`comment: ${o.kind}${"reason" in o ? ` (${o.reason})` : ""}`);
    return o.kind === "granted" && o.result.error ? 1 : 0;
  }
  deps.log(`ignoring event ${name}`);
  return 0;
}
var isEntry = process.argv[1] && /bot\.js$|main\.ts$/.test(process.argv[1]);
if (isEntry)
  main().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`dnr-crew: ${e instanceof Error ? e.stack : String(e)}
`);
      process.exit(1);
    }
  );
export {
  configFromEnv,
  main
};
