import assert from 'node:assert/strict';
import { Keel, defineWorkflow } from '../dist/index.js';

const engine = new Keel();
let builds = 0;
const review = defineWorkflow('review', async ctx => {
  const report = await ctx.step('prepare', () => {
    builds++;
    return 'sample.csv';
  });
  const approved = await ctx.waitForSignal('review');
  return approved ? report : 'discarded';
});

const first = await engine.run(review, {});
assert.equal(first.status, 'paused');
const result = await engine.sendSignal(first.runId, 'review', true);
assert.equal(result.status, 'completed');
assert.equal(result.output, 'sample.csv');
assert.equal(builds, 1);
console.log(first.status, '->', result.status, '| prepare calls:', builds);
