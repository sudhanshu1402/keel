import { expect, it, vi } from 'vitest';

it('gives the first worker in each independent module instance its own identity', async () => {
  async function firstOwner() {
    vi.resetModules();
    const { Worker, Keel, MemoryStore, defineWorkflow } = await import('../src/index.js');
    const store = new MemoryStore();
    const keel = new Keel({ store });
    const claim = vi.spyOn(store, 'claimRun');
    await keel.enqueue(defineWorkflow('sample', async () => 'ok'), {});
    await new Worker(keel, store).tick();
    return claim.mock.calls[0]![1];
  }
  expect(await firstOwner()).not.toBe(await firstOwner());
});

it('keeps run IDs distinct when independent producers enqueue in the same millisecond', async () => {
  async function firstId() {
    vi.resetModules();
    const { Keel, defineWorkflow } = await import('../src/index.js');
    return new Keel().enqueue(defineWorkflow('sample', async () => 'ok'), {});
  }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(12345);
  try {
    expect(await firstId()).not.toBe(await firstId());
  } finally {
    clock.mockRestore();
  }
});
