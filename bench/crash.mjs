import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keel, FileStore, defineWorkflow } from '../dist/index.js';

const cases = ['before-request', 'before-save', 'after-save', 'no-dedupe'];
const [arg = '1000', dir, phase] = process.argv.slice(2);

async function run(folder, point, crash) {
  const engine = new Keel({ store: new FileStore(join(folder, 'run.json')), idFactory: () => 'export' });
  const workflow = defineWorkflow('export', async ctx => {
    const stop = () => process.kill(process.pid, 'SIGKILL');
    const report = await ctx.step('deliver', ({ idempotencyKey }) => {
      if (crash && point === 'before-request') stop();
      appendFileSync(join(folder, 'attempts'), idempotencyKey + '\n');
      const ledger = join(folder, 'ledger');
      if (point === 'no-dedupe' || !existsSync(ledger) || !readFileSync(ledger, 'utf8').split('\n').includes(idempotencyKey)) {
        appendFileSync(ledger, idempotencyKey + '\n');
      }
      if (crash && point !== 'after-save') stop();
      return 'report.csv';
    });
    if (crash && point === 'after-save') stop();
    return report;
  });
  if (crash) {
    await engine.run(workflow, {});
    throw Error('Worker unexpectedly survived');
  }
  engine.register(workflow);
  const result = await engine.resume('export');
  assert.equal(result.status, 'completed');
  assert.equal(result.output, 'report.csv');
}

async function trial(index) {
  const point = cases[index % cases.length];
  const folder = mkdtempSync(join(tmpdir(), 'keel-trial-'));
  const child = spawn(process.execPath, [process.argv[1], '--worker', folder, point], { stdio: ['ignore', 'ignore', 'inherit'] });
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  await run(folder, point, false);
  const keys = name => readFileSync(join(folder, name), 'utf8').trim().split('\n');
  const attempts = keys('attempts');
  const deliveries = keys('ledger');
  assert.equal(attempts.length, ['before-save', 'no-dedupe'].includes(point) ? 2 : 1);
  assert.equal(new Set(attempts).size, 1);
  assert.equal(deliveries.length, point === 'no-dedupe' ? 2 : 1);
  for (const file of ['attempts', 'ledger', 'run.json']) unlinkSync(join(folder, file));
  rmdirSync(folder);
  return [index + 1, point, signal, 'completed', attempts.length, deliveries.length].join(',');
}

if (arg === '--worker' && dir && cases.includes(phase)) {
  await run(dir, phase, true);
} else {
  const count = Number(arg);
  assert(Number.isSafeInteger(count) && count >= 4 && count <= 10000 && count % 4 === 0,
    'Choose a multiple of 4 between 4 and 10000');
  console.log('trial,scenario,signal,status,attempts,deliveries');
  for (let i = 0; i < count; i += 4) {
    const batch = await Promise.all(cases.map((_, offset) => trial(i + offset)));
    console.log(batch.join('\n'));
  }
}
