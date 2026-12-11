/** Recover an executable product plan from one explicit Session approval. */
import { createHash } from 'node:crypto'

import { brandString } from '@deepseek-ai/dsh-brand'
import { insightPlanRoute, isProductFocusCategoryId } from '@deepseek-ai/dsh-product-insight-model'
import { readProductPlanBlock } from '@deepseek-ai/dsh-product-insight-model/plan'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { ConferenceEdition, Product, ProductFocusCategoryId, ProductId, ProductPlan, ProductPlanFocus, ProductPlanId,
  ProductPlanLimits, ProductQuestionId, ProductSourceCriteria, ProductSourcePublisher,
  ProductTopicQueries, ProductTopicQuery } from '@deepseek-ai/dsh-product-insight-model'


/** Durable approval identity, reviewed Markdown, and owning Session. */
export interface ApprovedProductPlanInput {
  readonly sessionId: string
  readonly identity: string
  readonly markdown: string
  readonly reviewedAt: string
  readonly userRequest?: string
}

/** Stable product and executable plan reconstructed from one approval. */
export interface ApprovedProductPlan {
  readonly product: Product
  readonly plan: ProductPlan
  readonly approvalIdentity: string
}

/** Reviewed plan content that has not been approved yet. */
export interface ReviewedProductPlan {
  readonly product: Pick<Product, 'name' | 'developer' | 'officialUrl' | 'aliases'>
  readonly scope: string
  readonly conference?: ConferenceEdition
  readonly questions: readonly string[]
  /** Per-question search words, aligned with `questions`; absent when the plan gave none. */
  readonly searchTerms?: readonly (readonly string[])[]
  /** Standalone post-approval search queries, grouped by approved question. */
  readonly searchQueries?: readonly (readonly string[])[]
  /** One headline phrase per question in a named product investigation. */
  readonly newsSearchPhrases?: readonly string[]
  /** Source-specific queries for a topic without an official site. */
  readonly sourceQueries?: readonly ProductTopicQueries[]
  readonly limits: ProductPlanLimits
  readonly focus?: ProductPlanFocus
  readonly sourcePublishers?: readonly ProductSourcePublisher[]
  readonly additionalSites?: readonly ProductSourcePublisher[]
  readonly sourceCriteria?: ProductSourceCriteria
}

/**
 * Find the latest native or PTC plan with an explicit, durable user approval.
 * @param events - Session events in log order.
 * @returns The reviewed plan content and identity, or undefined when none was approved.
 */
export function latestApprovedProductPlan(events: readonly SessionEvent[]):
Omit<ApprovedProductPlanInput, 'sessionId'> | undefined {
  const calls = new Map<string, Pick<ApprovedProductPlanInput, 'markdown' | 'userRequest'>>()
  const readerMessages: string[] = []
  const clarificationCalls = new Set<string>()
  let planning = false
  let latest: Omit<ApprovedProductPlanInput, 'sessionId'> | undefined
  const proposal = (markdown: string) => ({ markdown,
    ...(readerMessages.length && { userRequest: readerMessages.join('\n\n') }) })
  const clearRequest = () => {
    readerMessages.length = 0
    clarificationCalls.clear()
  }
  for (const event of events) {
    const mode = planModeSelection(event)
    if (mode !== undefined) {
      planning = mode
      if (!mode) clearRequest()
    } else if (event.type === 'turn/start' && !planning) clearRequest()
    else if (event.type === 'user/message') {
      const source: { readonly kind: string; readonly callId?: string } = event.data.source
      if (source.kind === 'user') {
        const text = event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
        if (text.trim()) readerMessages.push(text)
      } else if (source.kind === 'user-question-reply' && source.callId !== undefined && clarificationCalls.has(source.callId)) {
        readerMessages.push(...selectedAnswers(event.data.content))
      }
    } else if (event.type === 'tool/call' && event.data.name === 'ask_user_question') {
      clarificationCalls.add(String(event.data.callId))
    } else if (event.type === 'tool/ptc-dispatch' && event.data.name === 'ask_user_question' && !event.data.isError) {
      clarificationCalls.add(String(event.data.subCallId))
      readerMessages.push(...selectedAnswers(event.data.content))
    } else if (event.type === 'tool/call' && event.data.name === 'exit_plan_mode') {
      planning = true
      try {
        const args: unknown = JSON.parse(event.data.arguments)
        if (isRecord(args) && typeof args.plan === 'string') calls.set(String(event.data.callId), proposal(args.plan))
      } catch { /* Invalid arguments cannot approve a plan. */ }
    } else if (event.type === 'tool/result') {
      const identity = String(event.data.message.toolCallId)
      if (clarificationCalls.has(identity) && !event.data.message.isError) {
        readerMessages.push(...selectedAnswers(event.data.message.content))
      }
      const call = calls.get(identity)
      if (call !== undefined && !event.data.message.isError
        && isRecord(event.data.meta) && event.data.meta.approved === true) {
        latest = { identity, ...call, reviewedAt: eventTime(event.time) }
        planning = false
        clearRequest()
      }
    } else if (event.type === 'tool/ptc-dispatch' && event.data.name === 'exit_plan_mode'
      && !event.data.isError && isRecord(event.data.meta) && event.data.meta.approved === true
      && isRecord(event.data.arguments) && typeof event.data.arguments.plan === 'string') {
      latest = { identity: String(event.data.subCallId), ...proposal(event.data.arguments.plan),
        reviewedAt: eventTime(event.time) }
      planning = false
      clearRequest()
    }
  }
  // A later academic approval supersedes the previous plan for product start/resume tools.
  const route = latest && insightPlanRoute(latest.markdown)
  return route === undefined || route === 'web' ? latest : undefined
}

/** Retain only the submitted choices and free text from the clarification tool. */
function selectedAnswers(content: SessionEvent<'user/message'>['data']['content']): string[] {
  const text = content.find(block => block.type === 'text')?.text
  if (!text) return []
  let value: unknown
  try { value = JSON.parse(text) } catch { return [] }
  if (!isRecord(value) || !Array.isArray(value.answers)) return []
  return value.answers.filter(isRecord).flatMap((answer) => {
    const selected: readonly unknown[] = Array.isArray(answer.selected) ? answer.selected : []
    return [...selected, answer.custom].filter((item): item is string => typeof item === 'string' && !!item.trim())
  })
}

/** Optional plan-mode records span clarification turns; older logs may only contain the approval calls. */
function planModeSelection(event: { readonly type: string; readonly data: unknown }): boolean | undefined {
  return event.type === 'plan/mode' && isRecord(event.data) && typeof event.data.active === 'boolean'
    ? event.data.active : undefined
}

function eventTime(time: number): string {
  const value = new Date(time)
  if (!Number.isFinite(value.valueOf())) throw new RangeError('Product plan review time is invalid')
  return value.toISOString()
}

/**
 * Rebuild exact, stable identities from the reviewed Markdown. A controller must
 * supply the identity and timestamp of an explicit approved `exit_plan_mode` result.
 * @param input - Approved Session handoff, including exact plan Markdown.
 * @returns Product and current-version approved plan with stable identities.
 */
export function productPlanFromApproval(input: ApprovedProductPlanInput): ApprovedProductPlan {
  const payload = parseProductPlanMarkdown(input.markdown)
  if (!input.sessionId.trim() || !input.identity.trim()) throw new RangeError('Approved plan identity is required')
  if (!Number.isFinite(Date.parse(input.reviewedAt))) throw new RangeError('Approved plan review time is invalid')
  const identityFields = [payload.product.name, payload.product.developer, payload.product.officialUrl ?? '']
  if (payload.conference) identityFields.push('conference', payload.conference.edition)
  const productKey = identityFields.join('\n')
  const productId = brandString<ProductId>(`product:${createHash('sha256').update(productKey).digest('hex')}`)
  const planId = brandString<ProductPlanId>(`${input.sessionId}:approved-product-plan:${input.identity}`)
  return {
    product: { schemaVersion: 1, productId, ...payload.product },
    plan: { schemaVersion: 1, planId, productId, version: 1,
      scope: payload.scope,
      ...(payload.conference && { conference: payload.conference }),
      ...(input.userRequest && { userRequest: input.userRequest }),
      questions: payload.questions.map((text, index) => ({
        questionId: brandString<ProductQuestionId>(`${planId}:question:${index + 1}`), text,
        ...payload.searchTerms?.[index]?.length ? { searchTerms: payload.searchTerms[index] } : {},
        ...payload.searchQueries?.[index] ? { searchQueries: payload.searchQueries[index] } : {},
        ...payload.newsSearchPhrases?.[index] ? { newsSearchPhrase: payload.newsSearchPhrases[index] } : {},
        ...payload.sourceQueries?.[index] ? { sourceQueries: payload.sourceQueries[index] } : {},
      })),
      limits: payload.limits,
      ...payload.focus === undefined ? {} : { focus: payload.focus },
      ...payload.sourcePublishers === undefined ? {} : { sourcePublishers: payload.sourcePublishers },
      ...payload.additionalSites === undefined ? {} : { additionalSites: payload.additionalSites },
      ...payload.sourceCriteria === undefined ? {} : { sourceCriteria: payload.sourceCriteria },
      approval: { status: 'approved', approvedPlanVersion: 1,
        reviewedBy: 'session-user', reviewedAt: input.reviewedAt, comment: null } },
    approvalIdentity: input.identity,
  }
}

/**
 * Validate one structured block before review without granting approval.
 * Schema version 1 keeps the reviewed publisher allowlist and its overlap rules.
 * Schema version 2 requires a confirmed focus or a specific conference edition.
 * It rejects the legacy allowlist and accepts additional named sites.
 * @param markdown - Proposed plan text containing one structured JSON block.
 * @returns Validated product, questions, scope, limits, focus, named sites, and source criteria.
 */
export function parseProductPlanMarkdown(markdown: string): ReviewedProductPlan {
  let value: unknown
  try { value = JSON.parse(readProductPlanBlock(markdown)) }
  catch (error: unknown) {
    if (error instanceof RangeError && error.message.startsWith('Plan must')) throw error
    throw new RangeError('Product plan block must contain valid JSON')
  }
  if (!isRecord(value)) throw new RangeError('Product plan must be an object')
  if (value.schemaVersion === 1) return parseLegacyPlan(value)
  if (value.schemaVersion === 2) return parseFocusPlan(value)
  throw new RangeError('Product plan schemaVersion must be 1 or 2')
}

/**
 * Check the proposed investigation method and required web searches before opening review.
 * @param markdown - Complete Markdown supplied to the approval tool.
 * @returns The controller that owns the proposal. The academic controller validates its own brief.
 */
export function validateInsightPlanSubmission(markdown: string): 'web' | 'academic' {
  const route = insightPlanRoute(markdown)
  if (route === 'ambiguous' || route === 'survey') {
    throw new Error('每份计划只执行一种调查方式。请提交一个网页调查或论文精读执行块，再交给用户确认。')
  }
  if (route === 'academic') return route
  const proposal = parseProductPlanMarkdown(markdown)
  if (proposal.focus && !proposal.searchQueries) {
    throw new Error('请在 searchQueries 中为每个问题列出独立的简短查询，分别查证不同内容，再提交审批。')
  }
  if (proposal.focus && !proposal.conference && proposal.product.officialUrl === undefined && !proposal.sourceQueries) {
    throw new Error('请在 sourceQueries 中为每个问题分别给 arxiv、github、hackerNews 提供短查询或明确的跳过理由。')
  }
  return 'web'
}

function parseIdentity(value: Record<string, unknown>, conference?: ConferenceEdition): ReviewedProductPlan['product'] & { official?: URL } {
  if (!isRecord(value.product)) throw new RangeError('Product identity must be an object')
  exactKeys(value.product, ['name', 'developer', 'officialUrl', ...(conference ? ['aliases'] : [])], 'Product identity')
  const name = nonEmpty(value.product.name, 'Product name')
  const developer = nonEmpty(value.product.developer, 'Product developer')
  const aliases = value.product.aliases === undefined ? [] : conferenceAliases(value.product.aliases, name)
  const product = { name, developer, ...(aliases.length > 0 && { aliases }) }
  // A trend or a topic has no site of its own; discovery then runs on search and news alone.
  if (value.product.officialUrl === undefined) return product
  const official = parseHttpUrl(value.product.officialUrl, 'Product officialUrl')
  return { ...product, officialUrl: official.href, official }
}

function conferenceAliases(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new RangeError('Conference aliases must be an array of names')
  const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  const known = new Set([normalize(name).toLowerCase()])
  const aliases: string[] = []
  for (const entry of value) {
    const alias = normalize(nonEmpty(entry, 'Conference alias'))
    const key = alias.toLowerCase()
    if (known.has(key)) continue
    known.add(key)
    aliases.push(alias)
  }
  return aliases
}

function parseHttpUrl(value: unknown, label: string): URL {
  const text = nonEmpty(value, label)
  let url: URL
  try { url = new URL(text) }
  catch { throw new RangeError(`${label} must be an HTTP(S) URL`) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new RangeError(`${label} must be an HTTP(S) URL without credentials`)
  }
  return url
}

function parseConference(value: unknown): ConferenceEdition {
  if (!isRecord(value)) throw new RangeError('Conference must name a specific edition')
  exactKeys(value, ['edition', 'track', 'agendaUrl'], 'Conference')
  const edition = nonEmpty(value.edition, 'Conference edition')
  const calendarYears = edition.match(/(?<!\d)[1-9]\d{3}(?!\d)/gu) ?? []
  const numbered = /^(?:[1-9]\d*(?:st|nd|rd|th)?(?:\s+edition)?|edition\s+[1-9]\d*)$/iu.test(edition)
    || /^第(?:[1-9]\d*|[一二三四五六七八九十百千零〇两]+)届$/u.test(edition)
    || /^[\p{L}][\p{L}-]*\d{2}$/u.test(edition)
  if (new Set(calendarYears).size !== 1 && !numbered) {
    throw new RangeError('Conference edition must identify a specific year or numbered edition (for example Spring 2024, WWDC24, or 第三届)')
  }
  return { edition,
    ...(value.track !== undefined && { track: nonEmpty(value.track, 'Conference track') }),
    ...(value.agendaUrl !== undefined && { agendaUrl: parseHttpUrl(value.agendaUrl, 'Conference agendaUrl').href }) }
}

function parseQuestions(value: Record<string, unknown>): string[] {
  if (!Array.isArray(value.questions) || value.questions.length < 2 || value.questions.length > 10) {
    throw new RangeError('产品洞察计划需要 2 至 10 个调查问题。')
  }
  const questions: string[] = []
  for (const question of value.questions) questions.push(nonEmpty(question, 'Product question'))
  if (new Set(questions).size !== questions.length) throw new RangeError('Product plan questions must be distinct')
  return questions
}

/**
 * Read the optional per-question search words.
 * @param value - Plan object that may carry `searchTerms`.
 * @param questionCount - Question count the list must align with.
 * @returns One term list per question, or undefined when the plan omitted them.
 */
function parseSearchTerms(value: Record<string, unknown>, questionCount: number): readonly (readonly string[])[] | undefined {
  if (value.searchTerms === undefined) return undefined
  if (!Array.isArray(value.searchTerms) || value.searchTerms.length !== questionCount) {
    throw new RangeError('Product plan searchTerms must list one entry per question')
  }
  return value.searchTerms.map((entry: unknown) => {
    if (!Array.isArray(entry) || entry.length > 4) {
      throw new RangeError('Product plan searchTerms entries must be arrays of at most four terms')
    }
    const terms = entry.map((term: unknown) => nonEmpty(term, 'Product search term'))
    if (terms.some(term => term.length > 40)) throw new RangeError('Product search term is too long')
    return terms
  })
}

function parseSearchQueries(value: Record<string, unknown>, questionCount: number): string[][] | undefined {
  if (value.searchQueries === undefined) return undefined
  if (value.searchTerms !== undefined) throw new RangeError('Use searchQueries or legacy searchTerms, not both')
  if (!Array.isArray(value.searchQueries) || value.searchQueries.length !== questionCount) {
    throw new RangeError('Product plan searchQueries must list one entry per question')
  }
  return value.searchQueries.map((entry: unknown) => {
    if (!Array.isArray(entry) || !entry.length || entry.length > 4) {
      throw new RangeError('Each question requires one to four standalone search queries')
    }
    return entry.map((item: unknown) => {
      const query = nonEmpty(item, 'Product search query').replace(/\s+/gu, ' ')
      if (query.length > 60) throw new RangeError('Product search query exceeds 60 characters')
      return query
    })
  })
}

function parseTopicQuery(value: unknown, source: string): ProductTopicQuery {
  if (isRecord(value)) {
    exactKeys(value, ['skipReason'], `${source} source query`)
    const skipReason = nonEmpty(value.skipReason, `${source} skipReason`)
    if (skipReason.length > 120) throw new RangeError(`${source} skipReason exceeds 120 characters`)
    return { skipReason }
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    throw new RangeError(`${source} requires one or two short queries or an explicit skipReason`)
  }
  return value.map((item: unknown) => {
    const query = nonEmpty(item, `${source} query`).replace(/\s+/gu, ' ')
    if (query.length > 60 || query.split(' ').length > 4 || /[^\x20-\x7e]/u.test(query)) {
      throw new RangeError(`${source} query must use at most four short ASCII terms`)
    }
    return query
  })
}

function parseSourceQueries(value: Record<string, unknown>, questionCount: number): ProductTopicQueries[] | undefined {
  if (value.sourceQueries === undefined) return undefined
  if (!Array.isArray(value.sourceQueries) || value.sourceQueries.length !== questionCount) {
    throw new RangeError('Source queries must list one entry per question')
  }
  return value.sourceQueries.map((entry: unknown) => {
    if (!isRecord(entry)) throw new RangeError('Source queries require one object per question')
    exactKeys(entry, ['arxiv', 'github', 'hackerNews'], 'Source queries')
    return { arxiv: parseTopicQuery(entry.arxiv, 'arxiv'),
      github: parseTopicQuery(entry.github, 'github'),
      hackerNews: parseTopicQuery(entry.hackerNews, 'hackerNews') }
  })
}

function parseLimits(value: Record<string, unknown>, questionCount: number, legacyGapLimits: boolean):
ProductPlanLimits & { readonly maximumCandidatePages: number } {
  const requested = value.limits === undefined && !legacyGapLimits ? {} : value.limits
  if (!isRecord(requested)) throw new RangeError('Product plan limits must be an object')
  exactKeys(requested, ['maximumCandidatePages', 'maximumElapsedMinutes',
    'maximumPageCharacters', ...(legacyGapLimits ? ['maximumGapSearches', 'maximumGapReads'] : [])], 'Product plan limits')
  const limits: ProductPlanLimits & { readonly maximumCandidatePages: number } = {
    maximumCandidatePages: requested.maximumCandidatePages === undefined && !legacyGapLimits
      ? 30 : positiveInteger(requested.maximumCandidatePages, 'maximumCandidatePages'),
    ...requested.maximumElapsedMinutes === undefined ? {} : {
      maximumElapsedMinutes: positiveNumber(requested.maximumElapsedMinutes, 'maximumElapsedMinutes'),
    },
    ...requested.maximumPageCharacters === undefined ? {} : {
      maximumPageCharacters: positiveInteger(requested.maximumPageCharacters, 'maximumPageCharacters'),
    },
    ...requested.maximumGapSearches === undefined ? {} : {
      maximumGapSearches: positiveInteger(requested.maximumGapSearches, 'maximumGapSearches'),
    },
    ...requested.maximumGapReads === undefined ? {} : {
      maximumGapReads: positiveInteger(requested.maximumGapReads, 'maximumGapReads'),
    },
  }
  if (limits.maximumCandidatePages > 30) {
    throw new RangeError('maximumCandidatePages must be at most 30')
  }
  if (limits.maximumGapSearches !== undefined && limits.maximumGapSearches > questionCount) {
    throw new RangeError('maximumGapSearches must not exceed the number of approved questions')
  }
  if (limits.maximumGapReads !== undefined && limits.maximumGapReads > questionCount) {
    throw new RangeError('maximumGapReads must not exceed the number of approved questions')
  }
  return limits
}

function parseLegacyPlan(value: Record<string, unknown>): ReviewedProductPlan {
  exactKeys(value, ['schemaVersion', 'product', 'scope', 'questions', 'limits',
    'sourcePublishers', 'sourceCriteria', 'searchTerms'], 'Product plan')
  const { official, ...product } = parseIdentity(value)
  const scope = nonEmpty(value.scope, 'Product scope')
  const questions = parseQuestions(value)
  const limits = parseLimits(value, questions.length, true)
  let sourcePublishers: ProductSourcePublisher[] | undefined
  if (value.sourcePublishers !== undefined) {
    sourcePublishers = parseNamedHosts(value.sourcePublishers, limits.maximumCandidatePages,
      official, product.developer, 'Source publisher')
  }
  const sourceCriteria = parseSourceCriteria(value)
  const searchTerms = parseSearchTerms(value, questions.length)
  return { product, scope, questions, limits,
    ...searchTerms === undefined ? {} : { searchTerms },
    ...sourcePublishers === undefined ? {} : { sourcePublishers },
    ...sourceCriteria === undefined ? {} : { sourceCriteria } }
}

function parseFocusPlan(value: Record<string, unknown>): ReviewedProductPlan {
  exactKeys(value, ['schemaVersion', 'product', 'scope', 'focus', 'conference', 'questions', 'limits',
    'additionalSites', 'sourceCriteria', 'searchTerms', 'searchQueries', 'newsSearchPhrases', 'sourceQueries'], 'Product plan')
  const conference = value.conference === undefined ? undefined : parseConference(value.conference)
  const { official, ...product } = parseIdentity(value, conference)
  const scope = nonEmpty(value.scope, 'Product scope')
  const focus = conference && value.focus === undefined ? undefined : parseFocus(value.focus)
  const questions = parseQuestions(value)
  const limits = parseLimits(value, questions.length, false)
  let additionalSites: ProductSourcePublisher[] | undefined
  if (value.additionalSites !== undefined) {
    additionalSites = parseNamedHosts(value.additionalSites, limits.maximumCandidatePages,
      official, product.developer, 'Additional site')
  }
  const sourceCriteria = parseSourceCriteria(value)
  const searchTerms = parseSearchTerms(value, questions.length)
  const searchQueries = parseSearchQueries(value, questions.length)
  let newsSearchPhrases: string[] | undefined
  if (value.newsSearchPhrases !== undefined) {
    if (!Array.isArray(value.newsSearchPhrases) || value.newsSearchPhrases.length !== questions.length) {
      throw new RangeError('Product plan newsSearchPhrases must list one phrase per question')
    }
    newsSearchPhrases = value.newsSearchPhrases.map((item: unknown) => {
      const phrase = nonEmpty(item, 'News search phrase').replace(/\s+/gu, ' ')
      if (phrase.length > 40) throw new RangeError('News search phrase exceeds 40 characters')
      return phrase
    })
  }
  if (conference && !searchQueries) throw new RangeError('Conference plan requires searchQueries for each question')
  if (conference && value.sourceQueries !== undefined) throw new RangeError('Use searchQueries for conference materials and omit sourceQueries')
  const sourceQueries = parseSourceQueries(value, questions.length)
  return { product, scope, questions, limits, ...(focus && { focus }), ...(conference && { conference }),
    ...newsSearchPhrases === undefined ? {} : { newsSearchPhrases },
    ...searchQueries === undefined ? {} : { searchQueries },
    ...sourceQueries === undefined ? {} : { sourceQueries },
    ...searchTerms === undefined ? {} : { searchTerms },
    ...additionalSites === undefined ? {} : { additionalSites },
    ...sourceCriteria === undefined ? {} : { sourceCriteria } }
}

function parseFocus(value: unknown): ProductPlanFocus {
  if (!isRecord(value)) throw new RangeError('Product plan focus must be an object')
  exactKeys(value, ['categories', 'custom'], 'Product plan focus')
  if (!Array.isArray(value.categories) || value.categories.length > 8) {
    throw new RangeError('Product plan focus requires zero to eight categories')
  }
  const categories: ProductFocusCategoryId[] = []
  for (const category of value.categories) {
    if (!isProductFocusCategoryId(category)) {
      throw new RangeError(`Product plan focus category is not part of the vocabulary: ${String(category)}`)
    }
    categories.push(category)
  }
  if (new Set(categories).size !== categories.length) {
    throw new RangeError('Product plan focus categories must be distinct')
  }
  let custom: string[] | undefined
  if (value.custom !== undefined) {
    if (!Array.isArray(value.custom) || value.custom.length > 5) {
      throw new RangeError('Product plan focus custom must be an array of at most five entries')
    }
    custom = value.custom.map((entry: unknown) => nonEmpty(entry, 'Product focus custom entry'))
    if (custom.some(entry => entry.length > 200)) {
      throw new RangeError('Product focus custom entries must be at most 200 characters')
    }
    if (new Set(custom).size !== custom.length) throw new RangeError('Product focus custom entries must be distinct')
  }
  if (!categories.length && !custom?.length) {
    throw new RangeError('Product plan focus requires at least one category or custom direction')
  }
  return { categories, ...custom?.length ? { custom } : {} }
}

/**
 * Validate user-named hosts: bare hostnames, distinct names and domains, no
 * overlap with the official host, and no more entries than the page limit.
 */
function parseNamedHosts(value: unknown, maximumPages: number, official: URL | undefined, developer: string,
  label: string): ProductSourcePublisher[] {
  if (!Array.isArray(value) || value.length > maximumPages) {
    throw new RangeError(`${label} entries must fit the approved candidate-page limit`)
  }
  const hosts = value.map((entry: unknown): ProductSourcePublisher => {
    if (!isRecord(entry)) throw new RangeError(`${label} entries must be objects`)
    exactKeys(entry, ['name', 'domain'], label)
    const name = nonEmpty(entry.name, `${label} name`)
    const domain = nonEmpty(entry.domain, `${label} domain`).toLowerCase()
    let normalizedHost: string | undefined
    try { normalizedHost = new URL(`https://${domain}`).hostname }
    catch { /* A malformed hostname is rejected below. */ }
    if (official !== undefined && (domain === official.hostname || domain.endsWith(`.${official.hostname}`)
      || official.hostname.endsWith(`.${domain}`))) {
      throw new RangeError(`${label} domain overlaps product.officialUrl; list other hosts only`)
    }
    if (name.length > 200 || name.toLocaleLowerCase() === developer.toLocaleLowerCase()
      || domain.length > 253 || !/^[a-z0-9.-]+$/u.test(domain)
      || domain.startsWith('.') || domain.endsWith('.') || !domain.includes('.')
      || normalizedHost !== domain) {
      throw new RangeError(`${label} domain must be a distinct bare hostname`)
    }
    return { name, domain }
  })
  if (new Set(hosts.map(item => item.domain)).size !== hosts.length
    || new Set(hosts.map(item => item.name.toLowerCase())).size !== hosts.length
    || hosts.some((host, index) => hosts.some((other, otherIndex) =>
      index !== otherIndex && host.domain.endsWith(`.${other.domain}`)))) {
    throw new RangeError(`${label} entries must have distinct domains and names`)
  }
  return hosts
}

function parseSourceCriteria(value: Record<string, unknown>): ProductSourceCriteria | undefined {
  if (value.sourceCriteria === undefined) return undefined
  if (!isRecord(value.sourceCriteria)) throw new RangeError('sourceCriteria must be an object')
  exactKeys(value.sourceCriteria, ['region', 'productVersion', 'minimumSourceDate'], 'Source criteria')
  const region = value.sourceCriteria.region === undefined ? undefined : nonEmpty(value.sourceCriteria.region, 'Source region')
  const productVersion = value.sourceCriteria.productVersion === undefined ? undefined
    : nonEmpty(value.sourceCriteria.productVersion, 'Source productVersion')
  const minimumSourceDate = value.sourceCriteria.minimumSourceDate === undefined ? undefined
    : nonEmpty(value.sourceCriteria.minimumSourceDate, 'minimumSourceDate')
  if (region !== undefined && region.length > 120 || productVersion !== undefined && productVersion.length > 120) {
    throw new RangeError('Source region and productVersion must be at most 300 characters')
  }
  if (minimumSourceDate !== undefined && (!/^\d{4}-\d{2}-\d{2}$/u.test(minimumSourceDate)
    || !Number.isFinite(Date.parse(minimumSourceDate))
    || new Date(minimumSourceDate).toISOString().slice(0, 10) !== minimumSourceDate)) {
    throw new RangeError('minimumSourceDate must be a valid YYYY-MM-DD date')
  }
  return { ...region === undefined ? {} : { region },
    ...productVersion === undefined ? {} : { productVersion },
    ...minimumSourceDate === undefined ? {} : { minimumSourceDate } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const extra = Object.keys(value).filter(key => !allowed.includes(key))
  if (extra.length) throw new RangeError(`${label} has unsupported field(s): ${extra.join(', ')}`)
}

function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new RangeError(`${label} must be non-empty`)
  return value.trim()
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 1) {
    throw new RangeError(`${label} must be a positive integer`)
  }
  return value
}

function positiveNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be positive`)
  }
  return value
}
