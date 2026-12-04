---
description: "Shared identifiers and field-state types for academic-insight packages."
kind: "package-library"
---

# @deepseek-ai/dsh-academic-model

English | [中文](README.zh.md)

Trace v1 types are also available from the type-only `@deepseek-ai/dsh-academic-model/trace` subpath. Operation and observation identities are branded; unknown timings remain null. These diagnostic records do not change evidence validity or report approval.

`PublicationDatePolicy` separates fixed, run-start and unbounded upper dates and classifies every inclusion/exclusion rule. `resolvePublicationDateContext()` freezes one calendar cutoff and IANA time zone; `evaluatePublicationDate()` compares partial-date intervals using the selected date basis. Bounded windows reject unknown dates. Legacy null upper bounds with unclassified date rules require renewed plan approval. Saved contexts remain authoritative across recovery.

## Summary

`ResearchBrief.coverageRequirements` optionally records each question's approved aspects as stable `ResearchAspectId` values, labels, approved search terms and `direct` or `quantitative` requirements. `ResearchAspectCoverage` retains reviewed status, admitted evidence IDs and a reason. `ResearchQuestionCoverageResult.basis` distinguishes historical paper-count assessments from reviewed aspects; absence retains historical meaning. These fields record scope and model judgments, not verified truth. See [workflow](../workflow/README.md) for bounded review and repair.

`dsh-academic-model` owns the provider-neutral data vocabulary shared by academic-insight packages. It is a library, not a Cordis service or plugin, and performs no retrieval, evidence extraction, cross-paper analysis, report rendering, or model call.

## Table of Contents

- [Use this package](#use-this-package)
- [API](#api)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

`ResearchBrief.domainResearchPlan` optionally binds an approved domain survey to every discovered direction. Each `DomainResearchDirection` records the exact survey identity, treatment depth, one deep-research question, a cited full-text supporting-work target, and a query cap; overview and excluded directions have zero research budgets. The Controller verifies the binding against the saved map before execution. A direction target is a requirement to check and disclose, not evidence by itself.

Optional `ResearchBrief.scopeDecision` retains the reviewed request-breadth declaration and direction choices. Deep-dive directions receive systematic retrieval; overview directions provide orientation; not-systematically-covered directions are known omissions rather than an exhaustive taxonomy. Historical Briefs without this field keep their existing interpretation.

The executable Academic workflow interprets `ResearchBrief.includedWorkTypes` as version states (`preprint`, `accepted_manuscript`, `version_of_record`), not conference/journal publication categories. `AcademicWork.venue` is a source label and does not establish a publication category; strict category filtering is not represented by this model.

Academic packages import these types instead of declaring provider-specific substitutes. Provider and workflow packages translate their own records into this model at their package boundaries.

-----

<a id="api"></a>
## API

| Export | Role |
|---|---|
| `AcademicWorkId` | Stable identity shared by every known representation of one academic work. |
| `WorkVersionId` | Immutable identity of one content version of a work. |
| `EvidenceId` | Stable identity of one evidence card. |
| `ClaimId` | Stable identity of one report claim. |
| `ResearchBriefId` | Stable identity of one approved research brief. |
| `SearchQueryId` | Stable identity of one planned query across retrieval, ranking, and progress records. |
| `Availability<T>` | Five-state result for available, unknown, inapplicable, not-extracted, and failed values. |
| `isAvailable()` | Type-narrowing predicate for the value-bearing state. |
| `PartialDate` | Date text paired with year, month, or day precision. |
| `ExternalIdentifier` | Provider observation with original and normalized values. |
| `externalIdentifierDedupKey()` | Key over identifier kind and caller-normalized value. |
| `AcademicWork` | Cross-version identity, bibliography, and canonical citation version. |
| `WorkVersion` | Immutable content version with provider records, date, hash, and validity state. |
| `createAcademicWorkId()` | Random internal work identity. |
| `createWorkVersionId()` | Random internal identity for one immutable content version. |
| `ResearchBrief` | Versioned research scope, evidence requirements, report requirements, stop conditions, and review state. |
| `createResearchBriefId()` | Random internal identity shared by all versions of one research brief. |
| `createSearchQueryId()` | Random internal identity for one planned query. |
| `isExecutableResearchBrief()` | Predicate that accepts only a brief whose current version has explicit approval. |
| `targetIncludedWorks()` | Resolves the approved desired count while retaining minimum-based behavior for released briefs without that field. |
| `EvidenceRecord` | Traceable excerpt and sourced statement bound to the exact work version and source locator. |
| `SourceLocator` | Six locator variants for provider records, abstracts, sections, paragraphs, tables, and figures. |
| `EvidenceCard` | Six evidence-backed sections extracted from one immutable work version. |
| `EvidenceSnapshot` | Immutable set of evidence, work versions, and content hashes used for one brief version. |
| `HybridSearchPlan` | Provider-neutral, reviewed queries, constraints, inclusion targets, ranking policy, and round limit. |
| `createHybridSearchConstraints()` | Shared constraints for automatic and approved-query planning, preserving resolved dates and coverage while keeping date rules out of content screening. |
| `CandidateAssessment` | Reviewed provider metadata, semantic fractions, rule decisions, and full-text resolution state for one verified work. |
| `AcademicCandidateEvaluation` | Explainable hard-filter, classification, score, priority, and question-match result for one work version. |
| `AcademicCandidateRankingResult` | Plan-bound evaluations and authoritative ordered P0/P1/P2/excluded queues. |
| `ResearchQuestionCoverageResult` | Evidence coverage and explicit gaps for every exact question in a bound brief version. |
| `HybridSearchRound` / `SearchStopDecision` | Bounded round settlement and explicit continue-or-stop result. |
| `QueryWorkflowProgressEvent` | Observed query-planning and candidate-funnel progress facts for UI consumers. |

`ACADEMIC_CANDIDATE_RANKING_POLICY_V2` retains every hard-eligible candidate by setting the P2 floor to zero. Scores still determine priority; missing metadata does not establish irrelevance. V1 remains available for callers and saved plans that require its score cutoff. Each plan stores its complete policy, so recovery uses the recorded thresholds.

`ProviderFailure` records a provider-neutral category, retry eligibility, and an optional absolute UTC retry time. `createFailureId()` creates the identity shared with failed `Availability` values. `createBatchResult()` keeps successful items and failures together: no failures means success even with zero items; items plus failures means partial success; failures without items means failure. It copies the input arrays without cloning their elements.

`CoverageSummary` contains observed counts and coverage limitations. `createCoverageSummary()` rejects counts that are not non-negative safe integers and truncated results without a non-blank limitation. It copies the limitation list and never estimates statistics. `providerBreakdown` is null because per-provider statistics are not supplied. These helpers do not execute retries, parse untrusted JSON, or authorize report publication.

`RetrievalRun` binds one run to an exact research-brief version and preserves executed queries, distinct provider names, included work IDs, coverage, and failures. `createRetrievalRunId()` creates its independent identity. `ResearchStage` has six lifecycle values. Planning, awaiting-approval, and running records have null status and completion time; completed, failed, and cancelled records carry both. Lifecycle and outcome remain separate: completion can have partial success, and cancellation retains successful items. The shared type does not enforce approval, perform transitions, or execute retrieval; those responsibilities belong to the workflow.

`ClaimRecord` retains a conclusion, its scope, explained confidence grade, and immutable evidence snapshot. `ClaimEvidenceLink` distinguishes support, contradiction, and background; `ClaimAssessment` records consumer-produced review with its method and version. Each record has its own branded identity and schema version. Consumers validate link existence and semantic support; the model does not interpret background as proof.

`checkClaimFreshness(claim, currentBrief, currentEvidence)` reads a map of current evidence keyed by EvidenceId. It returns current only when the brief identity/version, evidence identities, work versions, and non-blank content hashes all match. Known differences or a stored stale claim return stale; absent evidence, an empty snapshot, or unavailable hashes return unverifiable. Known changes take precedence while all reasons are retained. The function never rewrites history. Neither stale nor unverifiable may directly enter a final report; current is only a freshness check, not publication approval.

The Q1 query-workflow contract binds a `HybridSearchPlan` to an exact approved Brief version. Academic, Web-discovery, and site-restricted queries carry stable `SearchQueryId` values and exact Brief questions; verified citation expansion uses separate work-version seeds. `EvidenceRequirements.targetIncludedWorks` records the normal desired count between the evidence-sufficiency minimum and the hard stop maximum. `InclusionTargets` keeps minimum, desired, and absolute maximum counts distinct. `createInclusionTargets()` validates their order.

`CandidateAssessment` supplements the Q3 round instead of repeating its works, canonical versions, or discovery-query associations. Its abstract and keywords preserve `Availability` states, and its full-text fact distinguishes resolvable, unresolved, and unknown. An unresolved candidate does not establish that no full text exists. Web discovery snippets never enter the abstract or keyword fields. Natural-language rule decisions use `null` when trusted metadata cannot decide them; the full-text scope validator remains responsible for those deferred rules.

`matchedQuestions` means content-matched Brief questions; Q5 derives query-based batch routes from the existing plan and `discoveredBy` identities without awarding question-match points. New assessments may carry versioned `screening` details: question, method, evidence-type, and contribution signals cite verbatim title or scholarly-abstract text; superficial keyword hits and uncertainties remain separate. Its `scope` is `potentially_relevant`, `off_topic`, or `unknown`. An off-topic judgment requires a Plan-specific reason and a title or scholarly-abstract quote; `unknown` is not a rejection. The new B producer targets `DetailedCandidateAssessment` and must validate that every credited question, method, evidence-type, or contribution signal has a matching verbatim quote; keyword-only surface hits do not establish these scores. Missing `screening` means a legacy assessment supplied no structured details. The shared `off_topic` hard-filter reason is reserved for the retrieval ranker to apply after it validates B's judgment; this type addition does not change current ranking behavior.

For direction-aware reviews, `screening.directions` records a direct, partial, none or unclear judgment for each approved question. Each direct or partial judgment carries a verified title or abstract passage. Older assessments can omit these grades.

`CandidateSemanticReviewRequestV1` and `CandidateSemanticReviewV1` define the minimal candidate-review model exchange. The request contains the approved topic, distinct questions, topical rules, scholarly title, and scholarly abstract availability; the response contains only a three-state scope decision and quoted question matches. A potentially relevant response requires at least one match; off-topic and unknown responses contain none. The Controller and retrieval assessor must validate exact approved questions and verbatim title or abstract passages before mapping a response into `CandidateScreeningDetails`. Historical Session events remain readable; new reviews use separate versioned events and retain existing Q6 assessment fields. `CandidateReviewSelectionV1` and its per-candidate decisions record the deterministic pre-model selection: each ranked candidate's `routedQuestions`, `selected`/`not_selected_budget`/`hard_excluded`/`fulltext_unresolvable`/`already_attempted` status, zero-based `selectionOrder`, and `question_coverage` or `lexical_fill` reason, alongside the shared `maximumModelReviews`, `attemptedBefore`, and `remainingBudget`.

Candidate evaluation exposes hard-filter reasons as stable codes with optional reviewed details, plus classification, all weighted score components, priority, matched questions, current full-text resolution, diversity tags, and decision reasons. Optional `CandidateAssessment.semanticReview` records validated scope, model uncertainty, a failed attempt code or a non-selection reason; its absence means review state was not recorded, not a successful judgment. `AcademicCandidateRankingResult` binds evaluations to one Brief version; its ordered queues reference evaluations by `WorkVersionId` without copying them. `createCandidateRankingResult()` validates the Brief binding, visible score total, priority, exact reviewed questions, discovery-query associations, and queue membership. `ACADEMIC_CANDIDATE_RANKING_POLICY_V1` centralizes the first 100-point policy, while `createCandidateScoreBreakdown()` and `candidatePriorityForScore()` reject hidden ranges or inconsistent thresholds.

Question coverage, round settlement, terminal stop reasons, and `QueryWorkflowProgressEvent` use observed facts only. The model does not generate queries, classify papers, run ranking algorithms, schedule batches, estimate percentages, or persist progress. Those remain responsibilities of retrieval, workflow, and Web consumers.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through workflow and analysis consumers that render these records into model-visible context.

#### KV Cache effect

No direct invalidation; consumers own record ordering and serialization into prompts.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No hidden normalization** — providers normalize identifier values before requesting a deduplication key; the package does not guess provider-specific rules.
- **No persisted deduplication map** — the key rule is implemented, but the durable mapping record and merge-audit fields need a separate accepted design.
- **No analysis or semantic review** — consumers produce claims, links, and assessments; current evidence does not prove a conclusion.
- **No durable parser yet** — typed same-process callers need no redundant runtime validation; the persistence increment will validate untrusted JSON at ingress.
- **No query or ranking implementation** — Q1 freezes the provider-neutral handoff and default policy; B's planner and ranker, A's scheduler, and C's UI remain separate work packages.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. This pure library owns no event stream or mutable runtime data; its value algebra is enforced by focused unit tests.
