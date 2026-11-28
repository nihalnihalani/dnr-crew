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
function safeCell(s) {
  return s.replace(/[\r\n]+/g, " ").replace(/`/g, "'").replace(/\|/g, "\\|");
}
function grantCommentBody(g) {
  const files = g.blobs.map((b) => `\`${safeCell(b.file)}\``).join(", ");
  const single = g.blobs.length === 1;
  return [
    GRANT_MARKER,
    `### DNR override recorded for \`${g.order_id}\``,
    "",
    "| Field | Value |",
    "| :--- | :--- |",
    `| Order | \`${g.order_id}\` |`,
    `| Approved by | @${safeCell(g.approver)} (comment \`${g.comment_id}\`) |`,
    `| Bound ${single ? "file" : "files"} | ${files} |`,
    `| Head commit | \`${safeCell(g.head_sha.slice(0, 10))}\` |`,
    "",
    `The \`dnr\` check passes for this order while ${single ? "the bound file keeps its" : "the bound files keep their"} approved content. Any further change requires a new \`/dnr allow ${g.order_id}\`.`,
    "",
    "<details>",
    "<summary>Inspect signed grant payload</summary>",
    "",
    "```json",
    JSON.stringify(g, null, 2),
    "```",
    "",
    "</details>"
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

// src/decide.ts
function policyOf(cfg) {
  return { botLogin: cfg.botLogin, automationLogins: cfg.automationLogins };
}
function isOwnComment(c, cfg) {
  return sameLogin(c.user.login, cfg.botLogin) && c.user.type === "Bot";
}
function readGrants(comments, cfg, pr) {
  const grants = [];
  const ignored = [];
  for (const c of comments) {
    if (!isOwnComment(c, cfg)) continue;
    for (const cand of parseGrantComment(c.body)) {
      const v = verifyGrant(cfg.hmacKey, cand, { repo: cfg.repo, pr });
      if (v.ok) grants.push({ grant: v.grant, commentId: c.id });
      else ignored.push({ commentId: c.id, reason: v.reason });
    }
  }
  return { grants, ignored };
}
function conclusionOf(e) {
  if (e.protectedChanged.length && e.protectedRejection) return "failure";
  const blocking = e.error !== null || e.matches.some((m) => m.grant === null);
  if (!blocking) return "success";
  return e.mode === "warn-only" ? "neutral" : "failure";
}
function evaluate(scan, pr, cfg) {
  const now = cfg.now().toISOString();
  const audit = [];
  const protectedChanged = protectedPaths(scan.changedPaths);
  let protectedRejection = null;
  if (protectedChanged.length)
    protectedRejection = pr.creatorApp ? `the pull request was opened via the GitHub App ${pr.creatorApp.slug ?? pr.creatorApp.id}` : protectedPathRejection({ author: pr.author, permission: pr.authorPermission, policy: policyOf(cfg) });
  const { grants, ignored } = readGrants(pr.comments, cfg, pr.number);
  for (const i of ignored)
    audit.push({ at: now, kind: "grant_ignored", repo: cfg.repo, pr: pr.number, comment_id: i.commentId, reason: i.reason });
  const matches = scan.crossings.map((c) => {
    const m = { ...c, grant: null, grantCommentId: null };
    if (!c.order) return m;
    for (const { grant, commentId } of grants) {
      if (!grantCovers(grant, c.order_id, c.headBlobs)) continue;
      if (!cfg.allowAuthorOverride && grant.approver_id === pr.author.id) continue;
      if (!isWriteOrAbove(pr.approverPermissions[grant.approver])) continue;
      m.grant = grant;
      m.grantCommentId = commentId;
      audit.push({
        at: now,
        kind: "grant_applied",
        repo: cfg.repo,
        pr: pr.number,
        order_id: c.order_id,
        actor: grant.approver,
        comment_id: commentId,
        head_sha: scan.headSha
      });
      break;
    }
    return m;
  });
  return {
    scan,
    prNumber: pr.number,
    matches,
    protectedChanged,
    protectedRejection,
    conclusion: conclusionOf({ mode: scan.mode, error: scan.error, protectedChanged, protectedRejection, matches }),
    audit
  };
}
function approversToCheck(comments, cfg, pr) {
  return [...new Set(readGrants(comments, cfg, pr).grants.map((g) => g.grant.approver))];
}
function overrideGate(event, facts, cfg) {
  const policy = policyOf(cfg);
  const skip = commentSkipReason(event, policy);
  if (skip) return { kind: "skip", reason: skip };
  const comment = event.comment;
  const parsed = parseAllow(comment.body);
  if (!parsed) return { kind: "skip", reason: "not a /dnr allow command" };
  if ("error" in parsed) return { kind: "reject", reason: parsed.error };
  if (!facts) return { kind: "proceed", orderId: parsed.orderId, comment };
  if (facts.prState !== "open") return { kind: "reject", reason: "the pull request is not open", orderId: parsed.orderId };
  const who = overrideRejection({
    commenter: comment.user,
    permission: notHumanReason(comment.user, policy) ? "none" : facts.commenterPermission,
    prAuthor: facts.prAuthor,
    policy,
    allowAuthorOverride: cfg.allowAuthorOverride
  });
  if (who) return { kind: "reject", reason: who, orderId: parsed.orderId };
  if (!cfg.hmacKey)
    return {
      kind: "reject",
      reason: "this run has no grant key (DNR_GRANT_HMAC_KEY in the dnr-grants environment)",
      orderId: parsed.orderId
    };
  return { kind: "proceed", orderId: parsed.orderId, comment };
}
function grantFor(ev, orderId, comment, cfg) {
  if (ev.scan.error) return { kind: "reject", reason: `the scan failed, so nothing was granted: ${ev.scan.error.slice(0, 200)}` };
  const m = ev.matches.find((x) => x.order_id === orderId);
  if (!m || !m.order)
    return {
      kind: "reject",
      reason: `\`${orderId}\` is not matched by this pull request at ${ev.scan.headSha.slice(0, 10)}; nothing to allow`
    };
  if (m.grant) return { kind: "already", grant: m.grant };
  return {
    kind: "grant",
    grant: signGrant(cfg.hmacKey, {
      v: 1,
      repo: cfg.repo,
      pr: ev.prNumber,
      order_id: orderId,
      blobs: m.headBlobs,
      approver: comment.user.login,
      approver_id: comment.user.id,
      comment_id: comment.id,
      head_sha: ev.scan.headSha,
      at: cfg.now().toISOString()
    })
  };
}
function rejectionReply(commentId, reason) {
  const clean = reason.replace(/[\r\n]+/g, " ").trim();
  return [
    "> [!WARNING]",
    `> **DNR override not applied** (comment \`${commentId}\`)`,
    ">",
    `> ${clean}`
  ].join("\n");
}
function notHumanFor(user, cfg) {
  return notHumanReason(user, policyOf(cfg)) !== null;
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
var DEMO_CASES = /* @__PURE__ */ new Set(["43933a1dca", "afc44f0957", "d0e4dd5cdd"]);
function inert(s) {
  return s.replace(/[\r\n]+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "'").replace(/@/g, "@\u200B").slice(0, 400);
}
function inertCell(s) {
  return inert(s).replace(/\|/g, "\\|");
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
function referenceLinksOf(m, r, cfg) {
  const o = m.order;
  const out = [];
  if (o) {
    const original = o.links.find((l) => l.rel === "original")?.url ?? (o.original_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.original_sha}` : null);
    const revert = o.links.find((l) => l.rel === "revert")?.url ?? (o.revert_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.revert_sha}` : null);
    if (original) out.push(`[View original commit](${original})`);
    if (revert) out.push(`[View revert commit](${revert})`);
    for (const t of o.tickets) out.push(`[Open ticket ${inert(t.id)}](${t.url})`);
  }
  out.push(`[Read order file at ${r.scan.baseSha.slice(0, 10)}](${orderFileUrl(cfg, r.scan.baseSha, m.order_id)})`);
  return out;
}
function formatWhere(where) {
  return where.map((w) => w === "range" ? "whole range" : `\`${inertCell(w)}\``).join(", ");
}
function matchStatus(m, mode) {
  if (m.grant) return `Allowed by @${inertCell(m.grant.approver)}`;
  return mode === "warn-only" ? "Advisory" : "Blocked";
}
function renderCheck(r, cfg) {
  const blocked = r.matches.filter((m) => !m.grant);
  const allowed = r.matches.filter((m) => m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  let title;
  if (r.scan.error) title = "DNR could not complete the scan";
  else if (pathFail) title = "Changes .github/** or .dnr/** without a write-access human author";
  else if (blocked.length)
    title = `${r.scan.mode === "warn-only" ? "Advisory: re-applies" : "Re-applies"} ${blocked.length === 1 ? "a reverted change" : `${blocked.length} reverted changes`}: ${blocked.map((m) => m.order_id).join(", ")}`;
  else if (allowed.length) title = `Allowed by override: ${allowed.map((m) => m.order_id).join(", ")}`;
  else title = "No reverted change re-applied";
  const summary = [
    "| Check detail | Value |",
    "| :--- | :--- |",
    `| Mode | \`${r.scan.mode}\` (from \`.dnr/config.json\` at base \`${r.scan.baseSha.slice(0, 10)}\`) |`,
    `| Commit range | \`${r.scan.mergeBase.slice(0, 10)}..${r.scan.headSha.slice(0, 10)}\` |`,
    `| Commits scanned | \`${r.scan.commitsChecked}\` of \`${r.scan.commitsTotal}\` plus whole range |`
  ];
  if (r.scan.commitsChecked < r.scan.commitsTotal)
    summary.push(
      "",
      "> [!NOTE]",
      `> Only the newest ${r.scan.commitsChecked} commits were checked individually; the whole-range check covers the rest.`
    );
  if (r.scan.error)
    summary.push(
      "",
      "> [!CAUTION]",
      `> **Scan failed closed:** ${inert(r.scan.error)}`,
      ">",
      "> Re-run the workflow job. The `dnr` check stays failed until a scan completes."
    );
  if (pathFail)
    summary.push(
      "",
      "> [!CAUTION]",
      `> **Protected paths changed:** ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(", ")}`,
      ">",
      `> ${inert(r.protectedRejection)}. Only a write-access human maintainer may change \`.github/**\` or \`.dnr/**\`. Overrides cannot lift this rule.`
    );
  if (r.matches.length) {
    summary.push(
      "",
      "### Matched orders",
      "",
      "| Order | Status | Edit score | Matched in | Reason |",
      "| :--- | :--- | ---: | :--- | :--- |"
    );
    for (const m of r.matches) {
      const reason = m.order ? inertCell(m.order.reason) : "Order file not found at base";
      summary.push(
        `| \`${m.order_id}\` | ${matchStatus(m, r.scan.mode)} | \`${m.edit.toFixed(2)}\` | ${formatWhere(m.where)} | ${reason} |`
      );
    }
  }
  if (r.scan.relanded.length)
    summary.push(
      "",
      "> [!WARNING]",
      `> Already re-landed before this pull request (warn only): ${r.scan.relanded.map((x) => `\`${x}\``).join(", ")}.`
    );
  if (!r.matches.length) return { title, summary: summary.join("\n") };
  const text = [];
  for (const m of r.matches) {
    text.push(`#### \`${m.order_id}\` (${matchStatus(m, r.scan.mode)})`);
    text.push("", `> ${m.order ? inert(m.order.reason) : "The order file was not found at the base ref."}`);
    if (m.qualnames.length)
      text.push("", `- **Symbols:** ${m.qualnames.map((q) => `\`${inert(q)}\``).join(", ")}`);
    text.push(`${m.qualnames.length ? "" : "\n"}- **References:** ${referenceLinksOf(m, r, cfg).join(", ")}`);
    const pg = playgroundUrl(cfg, r.scan.baseSha, m.order_id);
    if (pg) text.push(`- **Interactive view:** [Inspect in DNR Playground](${pg})`);
    text.push("");
  }
  return { title, summary: summary.join("\n"), text: text.join("\n").trimEnd() };
}
function renderStatusComment(r, cfg) {
  const out = [STATUS_MARKER];
  const head = r.scan.headSha.slice(0, 10);
  const blocked = r.matches.filter((m) => !m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  if (r.scan.error) {
    out.push(
      `### DNR scan incomplete at \`${head}\``,
      "",
      "> [!CAUTION]",
      `> **Scan failed closed:** ${inert(r.scan.error)}`,
      ">",
      "> Re-run the workflow job. The `dnr` check stays failed until a scan completes."
    );
  } else if (!r.matches.length && !pathFail) {
    out.push(
      `### DNR check passed at \`${head}\``,
      "",
      `No reverted changes were re-applied across \`${r.scan.commitsChecked}\` of \`${r.scan.commitsTotal}\` commit(s) plus the whole range.`
    );
  } else if (blocked.length) {
    const noun = blocked.length === 1 ? "1 reverted change" : `${blocked.length} reverted changes`;
    out.push(
      r.scan.mode === "warn-only" ? `### DNR advisory: ${noun} re-applied (warn-only)` : `### DNR blocked merge: ${noun} re-applied`
    );
  } else if (pathFail) {
    out.push("### DNR blocked merge: protected paths changed");
  } else {
    out.push(`### DNR overrides verified at \`${head}\``);
  }
  if (pathFail) {
    out.push(
      "",
      "> [!CAUTION]",
      `> **Protected paths changed:** ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(", ")}`,
      ">",
      `> ${inert(r.protectedRejection)}. Only a write-access human maintainer may change \`.github/**\` or \`.dnr/**\`. The \`dnr\` check fails in every mode and \`/dnr allow\` cannot lift this rule.`
    );
  }
  if (r.matches.length) {
    out.push("", "| Order | Status | Matched in | Edit score |", "| :--- | :--- | :--- | ---: |");
    for (const m of r.matches) {
      out.push(
        `| \`${m.order_id}\` | ${matchStatus(m, r.scan.mode)} | ${formatWhere(m.where)} | \`${m.edit.toFixed(2)}\` |`
      );
    }
    for (const m of r.matches) {
      const state = m.grant ? "Allowed" : r.scan.mode === "warn-only" ? "Advisory" : "Blocked";
      out.push("", `#### \`${m.order_id}\` (${state})`);
      out.push("", `> ${m.order ? inert(m.order.reason) : "The order file was not found at the base ref."}`);
      const details = [];
      if (m.qualnames.length)
        details.push(`- **Symbols:** ${m.qualnames.map((q) => `\`${inert(q)}\``).join(", ")}`);
      details.push(`- **References:** ${referenceLinksOf(m, r, cfg).join(", ")}`);
      const pg = playgroundUrl(cfg, r.scan.baseSha, m.order_id);
      if (pg) details.push(`- **Interactive view:** [Inspect in DNR Playground](${pg})`);
      if (m.grant)
        details.push(`- **Override:** Allowed by @${inert(m.grant.approver)} while the order's files keep the approved content.`);
      out.push("", ...details);
    }
  }
  if (blocked.length) {
    out.push(
      "",
      "> [!NOTE]",
      `> **Approve a deliberate re-land:** A write-access human maintainer who is not the pull request author can comment \`/dnr allow ${blocked[0]?.order_id}\` (one order per comment). Comments from bots, GitHub Apps, or Crew are ignored.`
    );
  }
  if (r.scan.relanded.length) {
    out.push(
      "",
      "> [!WARNING]",
      `> Already re-landed before this pull request (warn only): ${r.scan.relanded.map((x) => `\`${x}\``).join(", ")}.`
    );
  }
  const footerMeta = `Mode: \`${r.scan.mode}\` at base \`${r.scan.baseSha.slice(0, 10)}\` (${r.scan.commitsChecked}/${r.scan.commitsTotal} commits plus whole range).`;
  const runLink = cfg.runUrl ? ` [Inspect workflow run](${cfg.runUrl})` : "";
  out.push("", `<sub>${footerMeta}${runLink}</sub>`);
  return out.join("\n");
}

// src/scan.ts
async function scanRange(git, dnr, input) {
  const res = {
    baseSha: input.baseSha,
    headSha: input.headSha,
    mergeBase: input.baseSha,
    mode: "enforce",
    commitsTotal: 0,
    commitsChecked: 0,
    crossings: [],
    relanded: [],
    changedPaths: [],
    error: null
  };
  try {
    const { baseSha: base, headSha: head } = input;
    await git.prepare(base, head, input.prNumber);
    res.mode = modeFromConfig(await git.show(base, CONFIG_FILE));
    const mb = await git.mergeBase(base, head);
    res.mergeBase = mb;
    res.changedPaths = await git.changedPaths(mb, head);
    const commits = await git.revList(mb, head);
    res.commitsTotal = commits.length;
    const checked = commits.length > input.maxCommits ? commits.slice(-input.maxCommits) : commits;
    res.commitsChecked = checked.length;
    const by = /* @__PURE__ */ new Map();
    const relanded = /* @__PURE__ */ new Set();
    const add = (f, where) => {
      if (f.relanded) relanded.add(f.order_id);
      if (!f.crossing) return;
      const c = by.get(f.order_id) ?? {
        order_id: f.order_id,
        where: [],
        edit: 0,
        qualnames: [],
        order: null,
        headBlobs: []
      };
      c.where.push(where);
      c.edit = Math.max(c.edit, f.edit);
      c.qualnames = [.../* @__PURE__ */ new Set([...c.qualnames, ...f.qualnames])];
      by.set(f.order_id, c);
    };
    for (const c of checked) for (const f of await dnr.checkCommit(c)) add(f, c.slice(0, 10));
    if (commits.length > 0) {
      const range = await git.rangeCommit(mb, head);
      for (const f of await dnr.checkCommit(range)) add(f, "range");
    }
    for (const c of by.values()) {
      c.order = parseOrder(c.order_id, await git.show(base, `${ORDERS_DIR}/${c.order_id}.json`));
      if (c.order)
        for (const f of c.order.files) c.headBlobs.push({ file: f, sha256: await git.blobSha256(head, f) });
    }
    res.crossings = [...by.values()].sort((a, b) => a.order_id.localeCompare(b.order_id));
    res.relanded = [...relanded].filter((id) => !by.has(id)).sort();
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
  }
  return res;
}

// src/bot.ts
async function evaluatePull(n, deps, cfg) {
  const pr = await deps.gh.getPull(n);
  const scan = await scanRange(deps.git, deps.dnr, {
    baseSha: pr.base.sha,
    headSha: pr.head.sha,
    prNumber: n,
    maxCommits: cfg.maxCommits
  });
  if (scan.error) deps.log(`scan error: ${scan.error}`);
  const comments = await deps.gh.listComments(n);
  const approverPermissions = {};
  for (const login of approversToCheck(comments, cfg, n))
    approverPermissions[login] = await deps.gh.getPermission(login);
  const ev = evaluate(
    scan,
    {
      number: n,
      author: pr.user,
      creatorApp: await deps.gh.getPullCreatorApp(n),
      authorPermission: notHumanFor(pr.user, cfg) ? "none" : await deps.gh.getPermission(pr.user.login),
      comments,
      approverPermissions
    },
    cfg
  );
  for (const a of ev.audit) deps.audit.append(a);
  return ev;
}
async function publish(ev, deps, cfg) {
  const check = renderCheck(ev, cfg);
  await deps.gh.createCheckRun({
    head_sha: ev.scan.headSha,
    conclusion: ev.conclusion,
    title: check.title,
    summary: check.summary,
    ...cfg.runUrl ? { details_url: cfg.runUrl } : {}
  });
  const comments = await deps.gh.listComments(ev.prNumber);
  const mine = comments.find((c) => isOwnComment(c, cfg) && c.body.startsWith(STATUS_MARKER));
  const noisy = ev.matches.length > 0 || ev.scan.error !== null || ev.protectedChanged.length > 0 && ev.protectedRejection;
  if (!mine && !noisy) return;
  const body = renderStatusComment(ev, cfg);
  if (mine) {
    if (mine.body !== body) await deps.gh.updateComment(mine.id, body);
  } else await deps.gh.createComment(ev.prNumber, body);
}
async function handlePullRequest(n, deps, cfg) {
  const ev = await evaluatePull(n, deps, cfg);
  await publish(ev, deps, cfg);
  return ev;
}
async function handleComment(event, deps, cfg) {
  const pre = overrideGate(event, null, cfg);
  if (pre.kind === "skip") {
    deps.log(`skipping comment: ${pre.reason}`);
    return { kind: "skipped", reason: pre.reason };
  }
  const comment = event.comment;
  const n = event.issue?.number;
  const reject = async (reason, orderId) => {
    deps.audit.append({
      at: cfg.now().toISOString(),
      kind: "override_rejected",
      repo: cfg.repo,
      pr: n,
      actor: comment.user.login,
      comment_id: comment.id,
      ...orderId ? { order_id: orderId } : {},
      reason
    });
    await deps.gh.createComment(n, rejectionReply(comment.id, reason));
    return { kind: "rejected", reason };
  };
  if (pre.kind === "reject") return reject(pre.reason, pre.orderId);
  const pr = await deps.gh.getPull(n);
  const gate = overrideGate(
    event,
    {
      prState: pr.state,
      prAuthor: pr.user,
      commenterPermission: notHumanFor(comment.user, cfg) ? "none" : await deps.gh.getPermission(comment.user.login)
    },
    cfg
  );
  if (gate.kind === "skip") return { kind: "skipped", reason: gate.reason };
  if (gate.kind === "reject") return reject(gate.reason, gate.orderId);
  const ev = await evaluatePull(n, deps, cfg);
  const g = grantFor(ev, gate.orderId, comment, cfg);
  if (g.kind === "reject") {
    await publish(ev, deps, cfg);
    return reject(g.reason, gate.orderId);
  }
  if (g.kind === "grant") {
    await deps.gh.createComment(n, grantCommentBody(g.grant));
    deps.audit.append({
      at: cfg.now().toISOString(),
      kind: "grant_created",
      repo: cfg.repo,
      pr: n,
      order_id: gate.orderId,
      actor: comment.user.login,
      comment_id: comment.id,
      head_sha: ev.scan.headSha
    });
  }
  const after = await evaluatePull(n, deps, cfg);
  await publish(after, deps, cfg);
  return { kind: "granted", evaluation: after };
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
  /**
   * `fetchToken` (the job's read-only GITHUB_TOKEN) is given to `git fetch` only, through
   * GIT_CONFIG_* environment variables: never written to .git/config, never on a command line.
   */
  constructor(dir, remote = "origin", fetchToken = "") {
    this.dir = dir;
    this.remote = remote;
    this.fetchToken = fetchToken;
  }
  dir;
  remote;
  fetchToken;
  fetchEnv() {
    if (!this.fetchToken) return {};
    const basic = Buffer.from(`x-access-token:${this.fetchToken}`).toString("base64");
    return {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`
    };
  }
  fetch(args) {
    return this.run(["fetch", "--no-tags", this.remote, ...args], { env: this.fetchEnv() });
  }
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
    if (!await this.has(baseSha)) await this.fetch([baseSha]);
    if (!await this.has(headSha))
      await this.fetch([`+refs/pull/${prNumber}/head:refs/dnr/pr-head`]);
    if (!await this.has(headSha)) await this.fetch([headSha]);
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
    git: new CliGit(workspace, "origin", env.DNR_CREW_FETCH_TOKEN ?? ""),
    dnr: new CliDnr(env.DNR_CREW_DNR_BIN ?? "dnr", workspace),
    audit: new FileAudit(env.DNR_CREW_AUDIT_PATH ?? join(env.RUNNER_TEMP ?? workspace, "audit.jsonl")),
    log: (l) => process.stderr.write(`dnr-crew: ${l}
`)
  };
  const name = need(env, "GITHUB_EVENT_NAME");
  const event = JSON.parse(readFileSync(need(env, "GITHUB_EVENT_PATH"), "utf8"));
  if (name === "pull_request_target") {
    const r = await handlePullRequest(Number(event.pull_request?.number), deps, cfg);
    deps.log(`PR #${r.prNumber} at ${r.scan.headSha.slice(0, 10)}: ${r.conclusion}`);
    return r.scan.error ? 1 : 0;
  }
  if (name === "issue_comment") {
    const o = await handleComment(event, deps, cfg);
    deps.log(`comment: ${o.kind}${"reason" in o ? ` (${o.reason})` : ""}`);
    return o.kind === "granted" && o.evaluation.scan.error ? 1 : 0;
  }
  deps.log(`ignoring event ${name}`);
  return 0;
}
var isEntry = process.argv[1] && /bot\.m?js$|main\.ts$/.test(process.argv[1]);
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
