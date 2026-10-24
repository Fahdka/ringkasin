import { describe, expect, it } from 'vitest';
import { TaskPool } from './pool';

describe('TaskPool concurrency & lifecycle', () => {
  it.each([1, 2, 3])('never exceeds concurrency limit (%i)', async (limit) => {
    const pool = new TaskPool(limit);
    let currentActive = 0;
    let maxObservedActive = 0;

    const tasks = Array.from({ length: 18 }, (_, idx) =>
      pool.schedule(async () => {
        currentActive += 1;
        maxObservedActive = Math.max(maxObservedActive, currentActive);
        expect(pool.activeCount).toBeLessThanOrEqual(limit);
        await new Promise((r) => setTimeout(r, 5));
        currentActive -= 1;
        return idx;
      }),
    );

    const results = await Promise.all(tasks);
    expect(results).toHaveLength(18);
    expect(maxObservedActive).toBe(limit);
    expect(pool.activeCount).toBe(0);
  });

  it('supports pause() and resume() without losing queued work', async () => {
    const pool = new TaskPool(2);
    const completed: number[] = [];

    pool.pause();
    expect(pool.isPaused).toBe(true);

    const p1 = pool.schedule(async () => {
      completed.push(1);
      return 1;
    });
    const p2 = pool.schedule(async () => {
      completed.push(2);
      return 2;
    });
    const p3 = pool.schedule(async () => {
      completed.push(3);
      return 3;
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(completed).toEqual([]);

    pool.resume();
    expect(pool.isPaused).toBe(false);

    const res = await Promise.all([p1, p2, p3]);
    expect(res).toEqual([1, 2, 3]);
    expect(completed).toEqual([1, 2, 3]);
  });

  it('supports cancel() via AbortController and rejects queued tasks', async () => {
    const pool = new TaskPool(1);

    const runningTask = pool.schedule(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('Signal aborted'));
          });
        }),
    );

    const queuedTask = pool.schedule(async () => 'never');

    await new Promise((r) => setTimeout(r, 10));
    pool.cancel();

    await expect(runningTask).rejects.toThrow('Signal aborted');
    await expect(queuedTask).rejects.toMatchObject({ kind: 'aborted' });
  });
});

