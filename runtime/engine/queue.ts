/**
 * The run-to-completion queue: one job at a time, in the order it arrived.
 *
 *   push(job) -> [ waiting ... ] -> perform(job) -> next
 *                                        |
 *                                  threw? -> rescue(job, thrown) -> next
 *
 * The queue never stops. If performing a job throws (which would be a bug
 * in the library, since all outside code is already called safely), `rescue` answers
 * that job with an error and the queue carries on with the next one.
 */

/** How many taken jobs may wait before the list is compacted. */
const COMPACT_AFTER = 64; // constant: tuning only; compaction never changes order or results

/** One machine's queue: jobs are pushed at the back and performed from the front. */
export class WorkQueue<Job> {
  readonly #waiting: Job[] = [];
  /** Where the next job is: taking from the front never shifts the array. */
  #next = 0;
  #busy = false;
  readonly #perform: (job: Job) => Promise<void>;
  readonly #rescue: (job: Job, thrown: unknown) => void;

  constructor(perform: (job: Job) => Promise<void>, rescue: (job: Job, thrown: unknown) => void) {
    this.#perform = perform;
    this.#rescue = rescue;
  }

  /** How many jobs are waiting behind the one being performed (the gauge in snapshot().waiting). */
  get waiting(): number {
    return this.#waiting.length - this.#next;
  }

  /** Whether a job is being performed right now. */
  get busy(): boolean {
    return this.#busy;
  }

  /** Adds job at the back of the queue, and starts working if idle. */
  push(job: Job): void {
    this.#waiting.push(job);
    void this.#drain();
  }

  async #drain(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      for (let job = this.#take(); job !== undefined; job = this.#take()) {
        await this.#performSafely(job);
      }
    } finally {
      this.#busy = false;
    }
  }

  /**
   * The next job, or undefined when there is none. A job already taken is
   * dropped from the list once it makes up half of it, so the list stays as long as
   * the real backlog, even while new jobs keep arriving and the queue is busy.
   */
  #take(): Job | undefined {
    if (this.#next >= this.#waiting.length) {
      this.#waiting.length = 0;
      this.#next = 0;
      return undefined;
    }
    const job = this.#waiting[this.#next++];
    if (this.#next >= COMPACT_AFTER && this.#next * 2 >= this.#waiting.length) {
      this.#waiting.splice(0, this.#next);
      this.#next = 0;
    }
    return job;
  }

  async #performSafely(job: Job): Promise<void> {
    try {
      await this.#perform(job);
    } catch (thrown) {
      try {
        this.#rescue(job, thrown);
      } catch {
        // The rescue itself failed: the job goes unanswered, but the queue lives on.
      }
    }
  }
}
