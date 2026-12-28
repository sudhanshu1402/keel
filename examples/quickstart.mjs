import assert from 'node:assert/strict';
import { Keel, defineWorkflow } from '@sudhanshu1402/keel';

let renders = 0;
const report = defineWorkflow('report', async ctx => {
  const csv = await ctx.step('render', () => {
    renders++;
    return 'item,quantity\npencil,3';
  });
  const approved = await ctx.waitForSignal('approved');
  return approved ? csv : 'discarded';
});

const engine = new Keel();
const waiting = await engine.run(report, {});
assert.equal(waiting.status, 'paused');
const finished = await engine.sendSignal(waiting.runId, 'approved', true);
assert.equal(finished.status, 'completed');
assert.equal(finished.output, 'item,quantity\npencil,3');
assert.equal(renders, 1);
console.log('Paused -> approved -> completed. Render calls:', renders);
