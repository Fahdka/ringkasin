import { ProviderError } from './provider';

interface QueuedTask<T> {
  run: (signal: AbortSignal) => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export class TaskPool {
  private readonly concurrency: number;
  private readonly queue: QueuedTask<unknown>[] = [];
  private active = 0;
  private paused = false;
  private abortController = new AbortController();
  private resumeWaiters: Array<() => void> = [];

  constructor(concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(`Konkurensi pool harus bilangan bulat >= 1 (diterima: ${concurrency})`);
    }
    this.concurrency = concurrency;
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const waiters = this.resumeWaiters.splice(0, this.resumeWaiters.length);
    for (const wake of waiters) {
      wake();
    }
    this.pump();
  }

  cancel(): void {
    this.paused = false;
    this.abortController.abort();
    const waiters = this.resumeWaiters.splice(0, this.resumeWaiters.length);
    for (const wake of waiters) {
      wake();
    }
    const cancelledError = new ProviderError('aborted', 'Pool dibatalkan oleh pengguna.');
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      item.reject(cancelledError);
    }
    this.abortController = new AbortController();
  }

  async waitIfPaused(signal?: AbortSignal): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted || this.abortController.signal.aborted) {
        reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
        return;
      }
      const onWake = () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted || this.abortController.signal.aborted) {
          reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
        } else {
          resolve();
        }
      };
      const onAbort = () => {
        const idx = this.resumeWaiters.indexOf(onWake);
        if (idx >= 0) this.resumeWaiters.splice(idx, 1);
        reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
      };
      this.resumeWaiters.push(onWake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  schedule<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.abortController.signal.aborted) {
      return Promise.reject(new ProviderError('aborted', 'Pool telah dibatalkan.'));
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        run: run as (signal: AbortSignal) => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.pump();
    });
  }

  private pump(): void {
    while (!this.paused && this.active < this.concurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.active += 1;
      const currentSignal = this.abortController.signal;

      Promise.resolve()
        .then(() => next.run(currentSignal))
        .then(
          (result) => {
            this.active -= 1;
            next.resolve(result);
            this.pump();
          },
          (err: unknown) => {
            this.active -= 1;
            next.reject(err);
            this.pump();
          },
        );
    }
  }
}

