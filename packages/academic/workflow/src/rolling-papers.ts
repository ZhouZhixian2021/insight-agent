/** Start the next paper as soon as text capacity frees up, while publishing in approved selection order. */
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
      (reason) => { entry.outcome = { status: 'rejected', reason } },
    ).finally(() => { release(); this.notification.resolve() })
  }

  async advance(collect: (paper: P, value: R) => void) {
    await this.notification.promise
    this.notification = Promise.withResolvers<void>()
    for (let entry; (entry = this.entries[0])?.outcome;) {
      const outcome = entry.outcome
      this.entries.shift()
      if (outcome.status === 'rejected') throw outcome.reason
      collect(entry.paper, outcome.value)
    }
  }

  async drain() { await Promise.all(this.entries.map(e => e.done)) }
}
