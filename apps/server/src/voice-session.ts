import { spawn, type ChildProcess } from 'node:child_process';
import { freemem } from 'node:os';

interface Job {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  fields: string[];
  timeout: number;
  maxConcurrency?: number | undefined;
  owner: { child: ChildProcess | null };
  cancelled: () => boolean;
}

interface WorkerSlot {
  key: string;
  child: ChildProcess | null;
  completed: number;
  busy: boolean;
  idle?: NodeJS.Timeout | undefined;
}

// Bounded persistent worker pool owned by the local task supervisor.
export class VoiceSession {
  readonly #slots: WorkerSlot[] = [];
  readonly #waiters: Array<() => void> = [];

  #activeCount(): number {
    let n = 0;
    for (const slot of this.#slots) {
      if (slot.busy) n += 1;
    }
    return n;
  }

  #wakeWaiters() {
    while (this.#waiters.length > 0) {
      this.#waiters.shift()?.();
    }
  }

  #disposeSlot(slot: WorkerSlot) {
    clearInterval(slot.idle);
    slot.idle = undefined;
    slot.child?.kill('SIGKILL');
    slot.child = null;
    slot.completed = 0;
    const idx = this.#slots.indexOf(slot);
    if (idx >= 0) this.#slots.splice(idx, 1);
  }

  /**
   * Stops idle workers started from `bin` and waits for them to exit, so Windows releases the file.
   * Returns false when one of them is generating.
   */
  async releaseExecutable(bin: string): Promise<boolean> {
    const slots = this.#slots.filter(
      (slot) => slot.key !== '' && (JSON.parse(slot.key) as [string])[0] === bin,
    );
    if (slots.some((slot) => slot.busy)) return false;
    await Promise.all(
      slots.map((slot) => {
        const child = slot.child;
        const exited =
          child && child.exitCode === null && child.signalCode === null
            ? new Promise<void>((resolve) => child.once('close', () => resolve()))
            : undefined;
        this.#disposeSlot(slot);
        return exited;
      }),
    );
    this.#wakeWaiters();
    return true;
  }

  release() {
    for (const slot of [...this.#slots]) {
      this.#disposeSlot(slot);
    }
    this.#wakeWaiters();
  }

  async #acquireSlot(
    key: string,
    limit: number,
    cancelled: () => boolean,
  ): Promise<WorkerSlot | null> {
    while (true) {
      if (cancelled()) return null;
      const active = this.#activeCount();
      // Exclusive jobs (limit === 1, e.g. long cues or CPU) wait for all active slots to drain
      // so two heavy jobs never contend for VRAM.
      const canRun = limit === 1 ? active === 0 : active < limit;
      if (canRun) {
        if (limit === 1) {
          // Release any extra idle slots so VRAM is freed before an exclusive/long job runs.
          const idleSlots = this.#slots.filter((s) => !s.busy);
          for (let i = 1; i < idleSlots.length; i++) {
            this.#disposeSlot(idleSlots[i]!);
          }
        }
        // Prefer an idle slot already warm with the exact same key
        let slot = this.#slots.find((s) => !s.busy && s.key === key);
        if (!slot && this.#slots.length < limit) {
          slot = { key, child: null, completed: 0, busy: false };
          this.#slots.push(slot);
        }
        if (!slot) {
          slot = this.#slots.find((s) => !s.busy);
        }
        if (slot) {
          clearInterval(slot.idle);
          slot.idle = undefined;
          slot.busy = true;
          return slot;
        }
      }
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }

  async #runOnceOnSlot(slot: WorkerSlot, job: Job, key: string): Promise<number> {
    if (slot.key !== key || !slot.child || slot.child.killed || slot.child.exitCode !== null) {
      slot.child?.kill('SIGKILL');
      slot.child = null;
      slot.completed = 0;
      slot.key = key;
    }
    if (job.cancelled()) return 1;
    if (!slot.child) {
      const child = spawn(job.bin, job.args, {
        env: { ...job.env, KATOR_PERSISTENT: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      slot.child = child;
      slot.completed = 0;
      child.on('error', () => child.kill('SIGKILL'));
      child.stdin.on('error', () => child.kill('SIGKILL'));
      child.once('close', () => {
        if (slot.child === child) {
          slot.child = null;
          slot.completed = 0;
        }
      });
    }
    const child = slot.child;
    job.owner.child = child;
    const result = await new Promise<number>((resolve) => {
      let buffer = '';
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, job.timeout);
      let timedOut = false;
      const finish = (code: number) => {
        clearTimeout(timer);
        child.off('close', closed);
        child.stdout?.off('data', data);
        resolve(code);
      };
      const closed = (code: number | null) => finish(timedOut ? -1 : code === 12 ? 12 : 1);
      const data = (chunk: Buffer) => {
        buffer += chunk.toString('ascii');
        if (buffer.includes('KATOR_DONE\n') || buffer.includes('KATOR_DONE\r\n')) finish(0);
        else buffer = buffer.slice(-16);
      };
      child.once('close', closed);
      child.stdout?.on('data', data);
      child.stdin?.write(
        job.fields.map((value) => Buffer.from(value).toString('hex') + '\n').join(''),
      );
    });
    job.owner.child = null;
    if (result !== 0 || job.cancelled()) {
      child.kill('SIGKILL');
      if (slot.child === child) {
        slot.child = null;
        slot.completed = 0;
      }
    } else if (slot.child === child) {
      slot.completed += 1;
    }
    return result;
  }

  async run(job: Job) {
    const key = JSON.stringify([
      job.bin,
      job.args,
      job.env['GGML_VK_VISIBLE_DEVICES'],
      job.env['KATOR_REFERENCE_ONLY'],
    ]);
    const limit = Math.max(1, job.maxConcurrency ?? 1);
    const slot = await this.#acquireSlot(key, limit, job.cancelled);
    if (!slot) return 1;
    try {
      const wasWarm = Boolean(
        slot.key === key &&
        slot.completed > 0 &&
        slot.child &&
        !slot.child.killed &&
        slot.child.exitCode === null,
      );
      let result = await this.#runOnceOnSlot(slot, job, key);
      if (wasWarm && result !== 0 && result !== 12 && result !== -1 && !job.cancelled()) {
        // Mid-batch exit on a previously healthy persistent worker: restart fresh once before
        // falling back to a slower backend.
        result = await this.#runOnceOnSlot(slot, job, key);
      }
      return result;
    } finally {
      slot.busy = false;
      if (slot.child && !slot.child.killed && slot.child.exitCode === null) {
        const until = Date.now() + 60000;
        slot.idle = setInterval(() => {
          if (Date.now() >= until || freemem() < 1024 ** 3) this.#disposeSlot(slot);
        }, 1000);
        slot.idle.unref();
      } else {
        this.#disposeSlot(slot);
      }
      this.#wakeWaiters();
    }
  }
}
