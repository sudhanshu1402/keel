import { AsyncLocalStorage } from 'node:async_hooks';
import { assertJsonSafe } from './serialize.js';
import type { ConcurrentStore, ReadyStep, RunRecord, SignalRecord, StepRecord } from './types.js';

interface Connection {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

const schema = [
  `CREATE TABLE IF NOT EXISTS keel_runs (
     id text PRIMARY KEY, doc jsonb NOT NULL, version bigint NOT NULL,
     owner text, expires bigint)`,
  `CREATE TABLE IF NOT EXISTS keel_steps (
     run_id text REFERENCES keel_runs(id), name text, doc jsonb NOT NULL,
     PRIMARY KEY (run_id, name))`,
  `CREATE TABLE IF NOT EXISTS keel_signals (
     run_id text REFERENCES keel_runs(id), name text, doc jsonb NOT NULL,
     PRIMARY KEY (run_id, name))`,
  `CREATE INDEX IF NOT EXISTS keel_runnable ON keel_runs (expires)
     WHERE doc->>'status' IN ('queued','running')`,
  `CREATE INDEX IF NOT EXISTS keel_due ON keel_steps (((doc->>'wakeAt')::bigint))
     WHERE doc->>'status' = 'pending'`,
];

const runDoc = `doc || jsonb_build_object('version',version)
  || CASE WHEN owner IS NULL THEN '{}'::jsonb
          ELSE jsonb_build_object('leaseOwner',owner,'leaseExpiresAt',expires) END AS record`;

function json(value: unknown): string {
  assertJsonSafe(value, 'PostgresStore');
  return JSON.stringify(value);
}

export class PostgresStore implements ConcurrentStore {
  private readonly lease = new AsyncLocalStorage<{ id: string; owner: string }>();

  constructor(private readonly db: Connection) {}

  async initialize(): Promise<void> {
    for (const sql of schema) await this.db.query(sql);
  }

  withLease<T>(id: string, owner: string, fn: () => Promise<T>): Promise<T> {
    return this.lease.run({ id, owner }, fn);
  }

  private owner(id: string): string | null {
    const current = this.lease.getStore();
    return current?.id === id ? current.owner : null;
  }

  async createRun(run: RunRecord): Promise<void> {
    const { leaseOwner, leaseExpiresAt, version, ...doc } = run;
    await this.db.query(
      'INSERT INTO keel_runs (id,doc,version,owner,expires) VALUES ($1,$2,$3,$4,$5)',
      [run.id, json(doc), version ?? 0, leaseOwner, leaseExpiresAt],
    );
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const { rows } = await this.db.query(`SELECT ${runDoc} FROM keel_runs WHERE id=$1`, [id]);
    return rows[0]?.record as RunRecord | undefined;
  }

  async listRuns(): Promise<RunRecord[]> {
    const { rows } = await this.db.query(`SELECT ${runDoc} FROM keel_runs ORDER BY id`);
    return rows.map(row => row.record as RunRecord);
  }

  private async patch(id: string, patch: Partial<RunRecord>, expected?: number): Promise<boolean> {
    const { leaseOwner, leaseExpiresAt, version, id: key, ...doc } = patch;
    if (leaseOwner !== undefined || leaseExpiresAt !== undefined || (key !== undefined && key !== id)) {
      throw new Error('Use claimRun and releaseClaim to change ownership');
    }
    const remove = Object.keys(doc).filter(k => doc[k as keyof typeof doc] === undefined);
    const result = await this.db.query(
      `UPDATE keel_runs SET doc=(doc - $2::text[]) || $3::jsonb, version=version+1
       WHERE id=$1 AND ($4::bigint IS NULL OR version=$4)
       AND ($5::text IS NULL OR (owner=$5 AND doc->>'status' NOT IN ('cancelled','completed')))`,
      [id, remove, json(doc), expected, this.owner(id)],
    );
    return result.rowCount === 1;
  }

  async updateRun(id: string, patch: Partial<RunRecord>): Promise<void> {
    if (!(await this.patch(id, patch))) throw new Error('Missing run or lost lease: ' + id);
  }

  updateRunCAS(id: string, patch: Partial<RunRecord>, expected: number): Promise<boolean> {
    return this.patch(id, patch, expected);
  }

  async getStep(id: string, name: string): Promise<StepRecord | undefined> {
    const { rows } = await this.db.query('SELECT doc FROM keel_steps WHERE run_id=$1 AND name=$2', [id, name]);
    return rows[0]?.doc as StepRecord | undefined;
  }

  async saveStep(step: StepRecord): Promise<void> {
    const result = await this.db.query(
      `WITH held AS (
         SELECT id FROM keel_runs WHERE id=$1
         AND ($4::text IS NULL OR (owner=$4 AND doc->>'status'='running')) FOR UPDATE
       ) INSERT INTO keel_steps (run_id,name,doc) SELECT id,$2,$3::jsonb FROM held
       ON CONFLICT (run_id,name) DO UPDATE SET doc=EXCLUDED.doc`,
      [step.runId, step.name, json(step), this.owner(step.runId)],
    );
    if (!result.rowCount) throw new Error('Missing run or lost lease: ' + step.runId);
  }

  async listSteps(id: string): Promise<StepRecord[]> {
    const { rows } = await this.db.query(
      "SELECT doc FROM keel_steps WHERE run_id=$1 ORDER BY (doc->>'index')::int, name", [id],
    );
    return rows.map(row => row.doc as StepRecord);
  }

  async getReadySteps(now: number): Promise<ReadyStep[]> {
    const { rows } = await this.db.query(
      `SELECT doc FROM keel_steps WHERE doc->>'status'='pending' AND (doc->>'wakeAt')::bigint <= $1`, [now],
    );
    return rows.map(row => {
      const { runId, name, wakeAt } = row.doc as ReadyStep;
      return { runId, name, wakeAt: wakeAt! };
    });
  }

  async saveSignal(signal: SignalRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO keel_signals (run_id,name,doc) VALUES ($1,$2,$3)
       ON CONFLICT (run_id,name) DO UPDATE SET doc=EXCLUDED.doc`,
      [signal.runId, signal.name, json(signal)],
    );
  }

  async getSignal(id: string, name: string): Promise<SignalRecord | undefined> {
    const { rows } = await this.db.query('SELECT doc FROM keel_signals WHERE run_id=$1 AND name=$2', [id, name]);
    return rows[0]?.doc as SignalRecord | undefined;
  }

  async runnableIds(now: number): Promise<string[]> {
    const { rows } = await this.db.query(
      `SELECT id FROM keel_runs WHERE doc->>'status' IN ('queued','running')
       AND ((owner IS NULL AND doc->>'status'='queued') OR expires <= $1)
       UNION SELECT run_id FROM keel_steps WHERE doc->>'status'='pending'
       AND (doc->>'wakeAt')::bigint <= $1`, [now],
    );
    return rows.map(row => row.id as string);
  }

  private async claim(id: string, owner: string, ms: number, now: number, renew: boolean): Promise<boolean> {
    if (!owner || !Number.isSafeInteger(ms) || ms <= 0 || !Number.isSafeInteger(now + ms)) {
      throw new RangeError('Invalid lease');
    }
    const result = await this.db.query(
      `UPDATE keel_runs SET owner=$2, expires=$3, version=version+1
       WHERE id=$1 AND (owner=$2 OR (NOT $5::boolean AND (owner IS NULL OR expires <= $4)))`,
      [id, owner, now + ms, now, renew],
    );
    return result.rowCount === 1;
  }

  claimRun(id: string, owner: string, ms: number, now: number): Promise<boolean> {
    return this.claim(id, owner, ms, now, false);
  }

  renewClaim(id: string, owner: string, ms: number, now: number): Promise<boolean> {
    return this.claim(id, owner, ms, now, true);
  }

  async releaseClaim(id: string, owner: string): Promise<void> {
    await this.db.query(
      `UPDATE keel_runs SET owner=NULL, expires=NULL, version=version+1,
       doc=CASE WHEN doc->>'status'='running' THEN doc || '{"status":"queued"}'::jsonb ELSE doc END
       WHERE id=$1 AND owner=$2`, [id, owner],
    );
  }
}
