/** Wake the scheduler when a worker is released or a paper outcome becomes available. */
export class RollingPapers<P, R> {
  private entries: { paper: P; done?: Promise<void>; outcome?: PromiseSettledResult<R> }[] = []
  private notification = Promise.withResolvers<void>()
  private activeText = 0

  constructor(private readonly mayInclude: (value: R) => boolean) {}

  get size() { return this.entries.length }
  get active() { return this.activeText }
  get reserved() { return this.entries.filter(e => !e.outcome || (e.outcome.status === 'fulfilled' && this.mayInclude(e.outcome.value))).length }

  start(paper: P, process: (releaseText: () => void) => Promise<R>) {
    const entry: (typeof this.entries)[number] = { paper }
    this.entries.push(entry)
    this.activeText++
    let released = false
    const release = () => {
      if (released) return
      released = true
      this.activeText--
      this.notification.resolve()
    }
    entry.done = Promise.resolve().then(() => process(release)).then(
      (value) => { entry.outcome = { status: 'fulfilled', value } },
      (reason: unknown) => { entry.outcome = { status: 'rejected', reason } },
    ).finally(() => { release(); this.notification.resolve() })
  }

  async advance(collect: (paper: P, value: R) => void, order: 'scheduled' | 'ready' = 'scheduled') {
    await this.notification.promise
    this.notification = Promise.withResolvers<void>()
    for (let index = 0;;) {
      const entry = this.entries[index]
      if (!entry) break
      const outcome = entry.outcome
      if (!outcome) {
        if (order === 'scheduled') break
        index++
        continue
      }
      this.entries.splice(index, 1)
      if (outcome.status === 'rejected') throw outcome.reason
      collect(entry.paper, outcome.value)
    }
  }

  async drain() { await Promise.all(this.entries.map(entry => entry.done).filter(done => done !== undefined)) }
}
