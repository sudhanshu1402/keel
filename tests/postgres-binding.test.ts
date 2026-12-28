import { expect, it } from 'vitest';
import { PostgresStore } from '../src/store/postgres.js';

it('binds interleaving execution contexts to their own lease and passes user data separately', async () => {
  const calls: unknown[][] = [];
  const store = new PostgresStore({
    async query(text: string, values: unknown[] = []) {
      expect(text).not.toContain("sample'job");
      calls.push(values);
      return { rows: [], rowCount: 1 };
    },
  });
  await Promise.all(['first', 'second'].map(owner => store.withLease("sample'job", owner, async () => {
    await Promise.resolve();
    await store.saveStep({
      name: owner, runId: "sample'job", status: 'completed', attempts: 1, startedAt: 0,
    });
    await store.updateRun("sample'job", { output: owner });
  })));
  for (const values of calls) {
    const doc = JSON.parse(String(values[2]));
    expect(values.at(-1)).toBe(doc.name ?? doc.output);
  }
  await store.updateRun("sample'job", { status: 'cancelled' });
  expect(calls.at(-1)?.at(-1)).toBeNull();
});

it('rejects invalid lease durations and unsafe outputs before querying', async () => {
  const store = new PostgresStore({ async query() { throw new Error('unexpected query'); } });
  for (const duration of [0, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    await expect(store.claimRun('r', 'w', duration, 10)).rejects.toThrow('Invalid lease');
  }
  await expect(store.updateRun('r', { output: 2n })).rejects.toThrow(/JSON/);
});

it('reports stale writes and lost claims', async () => {
  const store = new PostgresStore({ async query() { return { rows: [], rowCount: 0 }; } });
  await expect(store.updateRun('r', { output: true })).rejects.toThrow(/lost lease/);
  expect(await store.renewClaim('r', 'w', 100, 20)).toBe(false);
  expect(await store.updateRunCAS('r', {}, 1)).toBe(false);
});
