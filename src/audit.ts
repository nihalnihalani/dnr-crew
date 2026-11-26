/** `audit.jsonl` (plan §12.5 Audit trail): one line per override decision, uploaded as a run artifact. */
import { appendFileSync } from 'node:fs';

export interface AuditRecord {
  at: string;
  kind: 'grant_created' | 'grant_applied' | 'override_rejected' | 'grant_ignored';
  repo: string;
  pr: number;
  order_id?: string;
  actor?: string;
  comment_id?: number;
  head_sha?: string;
  reason?: string;
}

export interface AuditLog {
  append(r: AuditRecord): void;
}

export class FileAudit implements AuditLog {
  constructor(private readonly path: string) {}
  append(r: AuditRecord): void {
    appendFileSync(this.path, `${JSON.stringify(r)}\n`);
  }
}

export class MemoryAudit implements AuditLog {
  readonly records: AuditRecord[] = [];
  append(r: AuditRecord): void {
    this.records.push(r);
  }
}
