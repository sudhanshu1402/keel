import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keel, FileStore, defineWorkflow } from '../dist/index.js';

function trace(root, job, event) {
  appendFileSync(join(root, 'trace.jsonl'), JSON.stringify({ trace: job.id, event }) + '\n');
}

// Loopback fixture. A real service would obtain the tenant from a verified session.
const sessions = new Map([['blue-demo', 'blue'], ['amber-demo', 'amber']]);
const rows = { blue: ['B01', 'B02'], amber: ['A01'] };

export function service(root) {
  const queue = join(root, 'queue.jsonl');
  return createServer((req, res) => {
    const tenant = sessions.get(req.headers['x-demo-session']);
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!tenant) return reply(401, {});
    const match = /^\/exports\/([a-zA-Z0-9_-]{1,48})$/.exec(req.url);
    if (!match) return reply(404, {});
    const key = match[1];
    const jobs = existsSync(queue) ? readFileSync(queue, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    if (req.method === 'POST') {
      const existing = jobs.find(j => j.tenant === tenant && j.key === key);
      if (existing) return reply(202, { id: existing.id });
      const job = { id: randomUUID(), tenant, key };
      appendFileSync(queue, JSON.stringify(job) + '\n');
      trace(root, job, 'queued');
      return reply(202, { id: job.id });
    }
    if (req.method !== 'GET') return reply(405, {});
    const job = jobs.find(j => j.tenant === tenant && j.id === key);
    if (!job) return reply(404, {});
    const file = join(root, job.id + '.json');
    if (!existsSync(file)) return reply(202, {});
    const { csv } = JSON.parse(readFileSync(file, 'utf8'));
    return reply(200, { csv });
  });
}

async function drain(root, crash) {
  const queue = join(root, 'queue.jsonl');
  if (!existsSync(queue)) return;
  for (const line of readFileSync(queue, 'utf8').trim().split('\n')) {
    const job = JSON.parse(line);
    const store = new FileStore(join(root, job.id + '.state'));
    const previous = await store.getRun(job.id);
    if (previous?.status === 'completed') continue;
    const engine = new Keel({ store, idFactory: () => job.id });
    const workflow = defineWorkflow('export', async ctx => {
      const csv = await ctx.step('render', () => {
        trace(root, job, 'rendered');
        return ['item', ...rows[job.tenant]].join('\n');
      });
      return ctx.step('deliver', ({ idempotencyKey }) => {
        const file = join(root, job.id + '.json');
        const draft = join(root, randomUUID() + '.draft');
        writeFileSync(draft, JSON.stringify({ idempotencyKey, csv }));
        try {
          linkSync(draft, file);
          trace(root, job, 'published');
        } catch (error) {
          if (error.code !== 'EEXIST' || readFileSync(file, 'utf8') !== readFileSync(draft, 'utf8')) throw error;
          trace(root, job, 'reused');
        } finally {
          unlinkSync(draft);
        }
        if (crash) process.kill(process.pid, 'SIGKILL');
        return job.id;
      });
    });
    engine.register(workflow);
    if (previous) trace(root, job, 'resumed');
    const result = previous ? await engine.resume(job.id) : await engine.run(workflow, {});
    if (result.status !== 'completed') throw Error('Export failed');
    trace(root, job, 'completed');
  }
}

if (process.argv[2] === '--drain') await drain(process.argv[3], process.argv[4] === '--crash');
