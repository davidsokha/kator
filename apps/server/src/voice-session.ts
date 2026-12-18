import { spawn, type ChildProcess } from 'node:child_process';
import { freemem } from 'node:os';

interface Job {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  fields: string[];
  timeout: number;
  owner: { child: ChildProcess | null };
  cancelled: () => boolean;
}

// Single-flight: the local task supervisor owns the generation slot.
export class VoiceSession {
  #live?: { key: string; child: ReturnType<typeof spawn> } | undefined;
  #idle?: NodeJS.Timeout | undefined;
  release() {
    clearInterval(this.#idle);
    this.#idle = undefined;
    this.#live?.child.kill('SIGKILL');
    this.#live = undefined;
  }
  async run(job: Job) {
    const key = JSON.stringify([job.bin, job.args, job.env['GGML_VK_VISIBLE_DEVICES']]);
    if (this.#live?.key !== key || this.#live.child.killed || this.#live.child.exitCode !== null)
      this.release();
    clearInterval(this.#idle);
    if (job.cancelled()) return 1;
    if (!this.#live) {
      const child = spawn(job.bin, job.args, {
        env: { ...job.env, KATOR_PERSISTENT: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.#live = { key, child };
      child.on('error', () => child.kill('SIGKILL'));
      child.stdin.on('error', () => child.kill('SIGKILL'));
      child.once('close', () => {
        if (this.#live?.child === child) this.release();
      });
    }
    const child = this.#live.child;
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
    if (result !== 0 || job.cancelled()) this.release();
    else {
      const until = Date.now() + 60000;
      this.#idle = setInterval(() => {
        if (Date.now() >= until || freemem() < 1024 ** 3) this.release();
      }, 1000);
      this.#idle.unref();
    }
    return result;
  }
}
