type Branch = 'text' | 'image'

/** Share a fixed number of slots equally when both branches have ready work. */
export class MaterialWorkQueue {
  private readonly running = { text: 0, image: 0 }
  private readonly waiting: Record<Branch, (() => void)[]> = { text: [], image: [] }

  constructor(private readonly limit: number, private readonly signal: AbortSignal) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Material work concurrency must be a positive integer')
  }

  private acquire(branch: Branch, resume = false, signal?: AbortSignal): Promise<void> | undefined {
    signal?.throwIfAborted()
    if (this.running.text + this.running.image < this.limit) {
      this.running[branch]++
      return
    }
    return new Promise<boolean>((resolve) => {
      const waiting = this.waiting[branch]
      const wake = () => { signal?.removeEventListener('abort', cancel); resolve(true) }
      const cancel = () => {
        const i = waiting.indexOf(wake)
        if (i >= 0) { waiting.splice(i, 1); resolve(false) }
      }
      if (resume) waiting.unshift(wake)
      else waiting.push(wake)
      signal?.addEventListener('abort', cancel, { once: true })
    }).then((acquired) => { if (!acquired) signal?.throwIfAborted() })
  }

  private release(branch: Branch): void {
    this.running[branch]--
    const other = branch === 'text' ? 'image' : 'text'
    const nextBranch = this.waiting[other].length && (!this.waiting[branch].length || this.running[other] <= this.running[branch])
      ? other : branch
    const next = this.waiting[nextBranch].shift()
    if (next) {
      // Reserve synchronously so a new arrival cannot claim this same slot before the waiter wakes.
      this.running[nextBranch]++
      next()
    }
  }

  /** Reserve one request attempt until its caller finishes dispatch.
   * @param branch Source of the pending request.
   * @param signal Optional cancellation for the individual attempt.
   * @returns An idempotent callback that releases the acquired slot.
   */
  async reserve(branch: Branch, signal?: AbortSignal): Promise<() => void> {
    const active = signal && signal !== this.signal ? AbortSignal.any([this.signal, signal]) : this.signal
    await this.acquire(branch, false, active)
    let held = true
    const release = () => {
      if (held) { held = false; this.release(branch) }
    }
    if (active.aborted) { release(); active.throwIfAborted() }
    return release
  }

  /** Run a task that can return a borrowed slot between model requests.
   * @param branch Queue that owns the task.
   * @param work Task receiving a callback to yield capacity before its next request.
   * @returns The result of the task once it finishes.
   */
  async run<T>(branch: Branch, work: (beforeNextRequest: () => Promise<void>) => Promise<T>): Promise<T> {
    this.signal.throwIfAborted()
    await this.acquire(branch)
    try {
      this.signal.throwIfAborted()
      return await work(async () => {
        this.signal.throwIfAborted()
        const other = branch === 'text' ? 'image' : 'text'
        if (this.waiting[other].length && this.running[branch] > this.limit / 2) {
          this.release(branch)
          await this.acquire(branch, true)
          this.signal.throwIfAborted()
        }
      })
    } finally {
      this.release(branch)
    }
  }
}
