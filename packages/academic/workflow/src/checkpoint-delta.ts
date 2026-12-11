/** Academic recovery updates relative to a full checkpoint in the same Session. */
import { isDeepStrictEqual } from 'node:util'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AcademicCandidateRankingResult } from '@deepseek-ai/dsh-academic-model'
import type { AcademicRecoveryCheckpointObserver, AcademicResearchRecoveryCheckpoint as Checkpoint } from './recovery-checkpoint.ts'

/** Upserts replace individual rows; an explicit ID list also describes additions, removals or a new order. */
interface RowChanges<T> {
  readonly upserts: readonly T[]
  readonly order?: readonly string[]
}

type PoolFields = 'works' | 'versions' | 'assessments' | 'readingReserve' | 'ranking' | 'candidates'
type Progress = Omit<Checkpoint, PoolFields | 'schemaVersion' | 'retrievalRunId'>
type Ranking = Checkpoint['ranking']
type Baseline = Pick<SessionEvent<'academic/recovery-checkpoint'>, 'seq' | 'data'>

/** Independently restores one boundary from its exact full baseline; intervening updates are unnecessary. */
export interface AcademicRecoveryCheckpointDelta {
  readonly schemaVersion: 1
  readonly retrievalRunId: Checkpoint['retrievalRunId']
  readonly baseCheckpointSeq: SessionSeq
  readonly progress: Partial<Progress>
  readonly removed?: readonly ('coverageRepairState' | 'publicationDateContext')[]
  readonly works?: RowChanges<Checkpoint['works'][number]>
  readonly versions?: RowChanges<Checkpoint['versions'][number]>
  readonly candidates?: RowChanges<Checkpoint['candidates'][number]>
  readonly readingReserve?: RowChanges<NonNullable<Checkpoint['readingReserve']>[number]> | null
  readonly assessments?: RowChanges<Checkpoint['assessments'][number]>
  readonly evaluations?: RowChanges<Ranking['evaluations'][number]>
  readonly queues?: Ranking['queues']
  readonly rankingLimitations?: Ranking['limitations']
}

const workKey = (row: { readonly academicWorkId: string }) => row.academicWorkId
const versionKey = (row: { readonly workVersionId: string }) => row.workVersionId
const poolFields = new Set<string>(['schemaVersion', 'retrievalRunId', 'works', 'versions', 'candidates', 'readingReserve', 'assessments', 'ranking'])

function progressChanges(base: Checkpoint, next: Checkpoint): Partial<Progress> {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    !poolFields.has(key) && value !== undefined && !isDeepStrictEqual(value, base[key as keyof Checkpoint])))
}

// Index the baseline only if a collection changes. The scheduler reuses the same pool between paper outcomes.
function rowEncoder<T>(base: readonly T[], key: (row: T) => string) {
  let previous = base
  let changes: RowChanges<T> | undefined
  let indexed: Map<string, T> | undefined
  return (rows: readonly T[]): RowChanges<T> | undefined => {
    if (rows === previous) return changes
    const originals = indexed ??= new Map(base.map(row => [key(row), row]))
    const upserts = rows.filter(row => !isDeepStrictEqual(originals.get(key(row)), row))
    const reordered = rows.length !== base.length || rows.some((row, i) => {
      const original = base[i]
      return original === undefined || key(row) !== key(original)
    })
    changes = upserts.length || reordered ? { upserts, ...(reordered && { order: rows.map(key) }) } : undefined
    previous = rows
    return changes
  }
}

function deltaEncoder(anchor: Baseline, initial: Checkpoint) {
  const works = rowEncoder(initial.works, workKey), versions = rowEncoder(initial.versions, versionKey)
  const candidates = rowEncoder(initial.candidates, versionKey), assessments = rowEncoder(initial.assessments, workKey)
  const evaluations = rowEncoder(initial.ranking.evaluations, versionKey)
  const reserve = rowEncoder(initial.readingReserve ?? [], versionKey)
  return (next: Checkpoint): AcademicRecoveryCheckpointDelta => {
    if (next.retrievalRunId !== anchor.data.retrievalRunId) throw new Error('Academic checkpoint belongs to a different run.')
    const removed = (['coverageRepairState', 'publicationDateContext'] as const)
      .filter(k => anchor.data[k] !== undefined && next[k] === undefined)
    const readingReserve = next.readingReserve === undefined ? initial.readingReserve === undefined ? undefined : null
      : reserve(next.readingReserve) ?? (initial.readingReserve === undefined ? { upserts: [] } : undefined)
    const changed = { works: works(next.works), versions: versions(next.versions), candidates: candidates(next.candidates),
      assessments: assessments(next.assessments), evaluations: evaluations(next.ranking.evaluations), readingReserve }
    return { schemaVersion: 1, retrievalRunId: next.retrievalRunId, baseCheckpointSeq: anchor.seq,
      progress: progressChanges(anchor.data, next), ...(removed.length && { removed }),
      ...Object.fromEntries(Object.entries(changed).filter(([, value]) => value !== undefined)),
      ...(!isDeepStrictEqual(initial.ranking.queues, next.ranking.queues) && { queues: next.ranking.queues }),
      ...(!isDeepStrictEqual(initial.ranking.limitations, next.ranking.limitations) && { rankingLimitations: next.ranking.limitations }) }
  }
}

/**
 * Append one full baseline per run and compact updates at subsequent paper boundaries.
 * @param session Owning Session, whose append snapshots and returns the committed event.
 * @param base Existing full checkpoint when resuming this run.
 * @returns Workflow checkpoint observer; append failure leaves its baseline unchanged.
 */
export function createAcademicCheckpointWriter(session: Pick<Session, 'append'>, base?: Baseline): AcademicRecoveryCheckpointObserver {
  let encode = base && deltaEncoder(base, base.data)
  return (next) => {
    if (!encode) {
      const anchor = session.append('academic/recovery-checkpoint', next)
      encode = deltaEncoder(anchor, next)
    } else {
      session.append('academic/recovery-checkpoint-delta-v1', encode(next))
    }
  }
}

function restoreRows<T>(base: readonly T[], change: RowChanges<T> | undefined, key: (row: T) => string): readonly T[] | null {
  if (!change) return base
  const rows = new Map(base.map(row => [key(row), row]))
  const upserted = new Set<string>()
  for (const row of change.upserts) {
    const id = key(row)
    if (upserted.has(id)) return null
    upserted.add(id)
    rows.set(id, row)
  }
  const order = change.order ?? base.map(key)
  const result: T[] = []
  for (const id of order) {
    const item = rows.get(id)
    if (item === undefined) return null
    rows.delete(id)
    upserted.delete(id)
    result.push(item)
  }
  return upserted.size ? null : result
}

function isVersionOne(record: { readonly schemaVersion: number }): boolean {
  return record.schemaVersion === 1
}

/**
 * Join a persisted update with its full baseline. Missing or mismatched references prevent continuation.
 * @param anchor Preceding full checkpoint of the requested run.
 * @param delta Compact state of the new boundary.
 * @returns Complete executable checkpoint, or null if the referenced state is unavailable.
 */
export function restoreAcademicCheckpointDelta(anchor: Baseline | undefined, delta: AcademicRecoveryCheckpointDelta): Checkpoint | null {
  if (!anchor || anchor.seq !== delta.baseCheckpointSeq || anchor.data.retrievalRunId !== delta.retrievalRunId
    || !isVersionOne(anchor.data) || !isVersionOne(delta)) return null
  const base = anchor.data
  const works = restoreRows(base.works, delta.works, workKey), versions = restoreRows(base.versions, delta.versions, versionKey)
  const candidates = restoreRows(base.candidates, delta.candidates, versionKey)
  const assessments = restoreRows(base.assessments, delta.assessments, workKey)
  const evaluations = restoreRows(base.ranking.evaluations, delta.evaluations, versionKey)
  const readingReserve = delta.readingReserve === null ? undefined : delta.readingReserve === undefined ? base.readingReserve
    : restoreRows(base.readingReserve ?? [], delta.readingReserve, versionKey)
  if (!works || !versions || !candidates || !assessments || !evaluations || readingReserve === null) return null
  const ranking: AcademicCandidateRankingResult = { ...base.ranking, evaluations, queues: delta.queues ?? base.ranking.queues,
    limitations: delta.rankingLimitations ?? base.ranking.limitations }
  const { readingReserve: _reserve, ...data } = base
  const state = { ...data, ...delta.progress, works, versions, candidates, assessments, ranking,
    ...(readingReserve !== undefined && { readingReserve }) }
  if (delta.removed?.includes('coverageRepairState')) delete state.coverageRepairState
  if (delta.removed?.includes('publicationDateContext')) delete state.publicationDateContext
  return state
}
