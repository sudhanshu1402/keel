import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { service } from './export-service.mjs';

test('two tenants, one worker crash and one export per tenant', { timeout: 12000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'export-demo-'));
  const server = service(root).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    for (const name of readdirSync(root)) unlinkSync(join(root, name));
    rmdirSync(root);
  });
  async function request(session, method, key, status) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/exports/' + key,
      { method, headers: { 'x-demo-session': session } });
    assert.equal(response.status, status);
    return response.json();
  }
  async function drain(crash = false) {
    const args = [fileURLToPath(new URL('./export-service.mjs', import.meta.url)), '--drain', root];
    if (crash) args.push('--crash');
    const child = spawn(process.execPath, args, { stdio: 'inherit' });
    assert.deepEqual(await once(child, 'exit'), crash ? [null, 'SIGKILL'] : [0, null]);
  }
  await drain();
  await request('unknown', 'POST', 'items', 401);
  for (const bad of ['', 'a'.repeat(49), 'one/two', '%2F']) await request('blue-demo', 'POST', bad, 404);
  const [blue, retry] = await Promise.all([1, 2].map(() => request('blue-demo', 'POST', 'items', 202)));
  assert.deepEqual(blue, retry);
  const amber = await request('amber-demo', 'POST', 'items', 202);
  assert.notEqual(blue.id, amber.id);
  await request('blue-demo', 'GET', blue.id, 202);
  await drain(true);
  await drain();
  await drain();
  assert.deepEqual(await request('amber-demo', 'GET', blue.id, 404), {});
  assert.deepEqual(await request('blue-demo', 'GET', amber.id, 404), {});
  assert.deepEqual(await request('blue-demo', 'GET', blue.id, 200), { csv: 'item\nB01\nB02' });
  assert.deepEqual(await request('amber-demo', 'GET', amber.id, 200), { csv: 'item\nA01' });
  const spans = readFileSync(join(root, 'trace.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const events = job => spans.filter(row => row.trace === job.id).map(row => row.event);
  assert.deepEqual(events(blue), ['queued', 'rendered', 'published', 'resumed', 'reused', 'completed']);
  assert.deepEqual(events(amber), ['queued', 'rendered', 'published', 'completed']);
  for (const job of [blue, amber]) console.log(job.id, events(job).join(' → '));
});
