---
description: "Run an approved product investigation and evaluate cited report delivery."
kind: "package-reference"
---

# @deepseek-ai/dsh-product-insight-workflow

English | [中文](README.zh.md)

## Summary

Approve a product investigation to get a cited report based on the pages the workflow can read. The workflow summarizes each page and checks the summary against the full text, so both steps use model context. If the investigation stops, you can resume the same approved plan with completed reviews saved in the Session. Conference reports require a verified agenda and original material from the requested edition.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Conference reviews distinguish agenda listings from reviewed original material. For a whole meeting, a reviewed track index can lead to another level of session materials within the shared follow-up budget. Final delivery requires an agenda covering the approved scope, original material from the selected edition, and coverage of the approved questions. Partial coverage yields a cited draft naming the gaps. Without a verified agenda or original material from that edition the investigation ends without a report. The report links further questions to their starting material. Change claims require a comparison source.

The product preset sets `sourceHistoryDirectory` to `cache/product-source-history` under the current profile. Omit this setting to disable history. A final report adds eligible public URLs that the run read and cited. Separate workspaces and products have separate indexes. The next approved investigation screens and fetches those URLs again. The cache holds no old report text or claims. Removing the index leaves saved reports intact. To import selected completed local Sessions, run `node --import tsx/esm scripts/product-insight/import-source-history.mjs <profile> <session.v4.jsonl.zstd> ...` from the repository root.

Publisher requests and history lookups record the counts returned, matched, selected, read and cited. Two routes can find the same original. Each route gets credit, and the shared reading list counts the article once.

For technical topics without an official site, the Session-owned page reader limits each hostname to `technicalPageHostConcurrency` acquisitions (default 2). Transient connection errors, timeouts and HTTP 408/429/500/502/503/504 permit `technicalPageRetries` additional attempts (default 2, range 0–2), waiting `technicalPageRetryDelayMs` (default 500 milliseconds, range 1–10,000) then twice that delay. Cancellation interrupts queued reads and backoff. HTTP 403/404, challenges, permanent permission/certificate failures, parsing and storage failures are not retried by this layer; the existing provider's blocked-page User-Agent retry remains in place. Default-enabled `technical-page-read` logs identify the plan, URL, attempt, final URL/status or nested transport error codes and whether recovery continues. Terminal transport errors retain their causes and attempt count. Reading and retrying add no model calls; a persistently unavailable source remains unavailable. These controls apply to initial and follow-up page acquisition, not to discovery searches or image downloads.

When a Windows technical search falls back to a different engine, discovery saves the failed engine and its error code alongside the next result or failure.

The web writer receives the reader’s recorded request and confirmed focus alongside the research questions. It chooses the narrative order. First-round pages can lead to original papers, rules, experiments, datasets and repositories. The writer can cite a followed document using its own reviewed summary and source ID. A secondary account remains the source for a claim only that account describes. The report includes further-reading links selected by the writer, with their reading status. Snapshots retain the observed links for investigation.

The writer receives the complete default reference report, writing instructions and the current investigation materials. When selected pages could not be read, the final HTML and Markdown reports automatically state the selected, read and unread counts and list the unread page titles with concise failure reasons; unread pages are not cited as evidence. It writes the title, scope, narrative, tables, optional illustrations and bibliography layout in a static HTML document. When the writer wraps one complete HTML document in a Markdown fence or introductory prose, the workflow extracts the document and validates its citations and original images. Local corrections retain valid paragraphs. Factual claims cite the current investigation. Progress, follow-up questions and review records are available in the DSH conversation. For subjects without an official site, the experimental `topicReviewEnabled` setting (off by default) reviews structured-source links and shortlisted web results before page reading. The review receives the approved overall scope alongside the current question and query; the local terms cannot widen the task used for a `direct` judgment. Ordinary links are reviewed in pairs, with single-link recovery after a failed pair. The bounded low-star GitHub candidate is reviewed alone; only a direct judgment admits it, while an unreadable source or failed review excludes it. arXiv non-success HTTP responses are recorded with their status code rather than passed to the Atom parser; HTTP 403 permits one public search-page fallback. Requests and raw responses are logged. An individual failed ordinary review retains lexical screening and does not halt discovery.


The `exaFallbackEnabled` setting is off by default. When Exa is explicitly enabled, the workflow resolves the existing `WEB_TOOLS_EXA` credential for each fallback request; missing credentials are recorded as a search failure. Discovery limits the fallback to two queries with five results each after free results miss the planned topic words. It does not increase the reading allowance.

Set `writingReferenceFile` on the product preset’s `product-plan-validation` workflow plugin to select another file. Use an absolute path or a filename relative to the package’s `references` directory. UTF-8 HTML retains its markup and CSS. For PDF, and for DOC/DOCX through the Host’s `office-to-pdf` service, the writer receives selectable text in page order with line positions and sizes. Image-only scans need OCR first. The complete example counts toward each writing request’s context budget.

Read the latest explicitly approved native or PTC plan result from durable Session events with `latestApprovedProductPlan()`, then use `productPlanFromApproval()` to reconstruct the exact identity and reviewed plan. Parsing alone does not approve execution. The structured block accepts version 1, the legacy publisher allowlist that historical plans keep using, and version 2, which requires `focus` with at least one confirmed fixed category or custom direction; a custom-only selection uses an empty `categories` array. Omitted and empty `focus.custom` both mean the user added no custom directions. The planner incorporates each explicit addition into a research question and its search queries. Version 2 rejects `sourcePublishers` and accepts `additionalSites` only as sites the user named. For new product plans with an official URL, `limits.maximumCandidatePages` defaults to `"auto"` in the planner. For 2–3, 4–5, 6–7, 8–9 and 10 questions the approval card and execution use 30, 40, 50, 65 and 80 pages respectively. An explicit product limit may be 1–80. Omitted limits in earlier plans still mean 30, and conferences and technical topics keep the 30-page ceiling. Each dedicated manufacturer query records its matching and selected pages. The final source record joins them to page reads and citations, even when several searches found the same page. Explicit limits in historical plans remain enforced.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

The [full-page reader and reviewer](src/page-summary.ts) share the captured source metadata and text. The first review covers every draft paragraph. Each edit gives a replacement, a reason and short verbatim anchors paired with numbered passages or named metadata values. The runner resolves each anchor against the complete passage from this capture and requests a local correction if the phrase is missing or ambiguous. A replacement may draw on a heading, table and footnote together. The reviewer may delete a paragraph with no supported content. The runner keeps validated decisions and requests up to two repairs for the outstanding paragraph numbers, with the full page available each time. If some paragraphs still lack a valid decision, the writer receives the retained paragraphs in order. The retained notes record which positions were omitted and how many passed.

For legacy excerpt checkpoints, the original workflow applies. [The approval handoff](src/approved-plan.ts) finds an explicit approval in Session events and validates the structured block; parsing a proposed plan alone never grants approval. [The runner](src/index.ts) rechecks approval, discovers candidates, fetches selected pages, uses complete saved text for new plans and retains bounded overlapping windows for historical plans with explicit page limits, verifies proposals at their full-page offsets, suppresses identical proposals from adjacent windows, and checkpoints accepted evidence after each fragment before review. A transport failure or per-request timeout can retry the same window once after 500 milliseconds. An eligible model-output failure can split a window once into two smaller overlapping ranges. Each window uses one recovery path within the approved elapsed time. Cancellation ends a pending retry and records active elapsed time at the existing checkpoint cursor. Successful children preserve their evidence; an unrecovered range is disclosed; valid remaining material can still be delivered. Legacy windowed runs rank each page's first-pass windows by matches to approved questions. Questions with no verified excerpt take the first turn, and unmatched windows follow in source order. Version 3 checkpoints record the dispatch order for an unfinished page. Versions 1 and 2 resume in source order with their original window layouts. [The review decision](src/claim-review.ts) requires one judgment per excerpt and admits a source-bound claim only for an explicit `supported` verdict. A failed review batch may split once into two smaller batches; valid half-batch judgments and claims are retained, while an unrecovered half leaves delivery as a draft. The runner proceeds from original-source support review directly to synthesis; unanswered questions remain available for a new user-approved investigation. It does not invoke independent comparison or search for corroboration; historical comparisons remain readable on resume. [Report evaluation](src/report.ts) requires eligible sources, valid citations, current source hashes, and no conflicting or uncertain comparison. Failed operations, limited searches, unanswered questions, and missing independent corroboration are disclosures rather than standalone draft reasons. It also renders actual query outcomes, candidate and fetch counts, and truncation without promoting search metadata to evidence or exposing provider error text. External sources require a user-approved publisher domain and matching page declaration. Explicit region, version, and date criteria must match captured declarations; missing values remain unknown. A report with evidence but unmet checks remains a cited draft.

The [Session tool](src/session-tool.ts) records the model route, complete requests, responses and page identity. Checkpoints pin reviewed paragraphs to a saved snapshot and hash. Explicit resume verifies stored canonical text and reuses exact completed model responses. Current source changes are disclosed when the report relies on a saved snapshot. Versions 1–3 continue excerpt processing. Version 4 continues page summaries.

Incomplete model responses record their finish kind. Missing independent support is disclosed without extra comparison calls or searches; original-source eligibility still applies. The delivery-reason list omits duplicate unanswered-claim checks and keeps the general cross-site limitation in report limitations.

Missing or mismatched page publisher declarations are disclosed per question, without rejecting evidence from an approved domain. Historical uncertain or conflicting comparisons are also disclosures: source-supported statements remain available to synthesis with their differing conditions. Original-source support, citation integrity, freshness, approved domains and explicit scope checks remain enforced.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Product insight model](../model/README.md) defines approved plans, evidence, runs, and report delivery.
- [Product source](../source/README.md) owns Web acquisition and exact excerpt verification.

-----

<a id="model-experience"></a>
## Model Experience

### Search recognition

#### What the model sees

When ordinary search parsing fails, the current session model receives a bounded rendered search-page observation and selects only displayed link IDs through `product/search-recognize`. Search snippets and selected links remain discovery material, never evidence.

#### Token effect

Each recognition request has at most 1,024 output tokens per engine. A failed or uncheckpointed discovery can repeat recognition; ordinary parsed results need no recognition request.

#### KV Cache effect

Recognition is a separate model request using the selected route and does not replay the conversation.

### Product evidence extraction and writing

#### What the model sees

For each source the reader receives its title, URL, observed metadata, the complete captured text, scope and all research questions. A separate request checks every draft paragraph, including ordinary descriptions, attribution, qualifications and material omissions. The writer receives the corrected summaries with page-level citation IDs and image observations checked against the originals. Source texts and review drafts remain in the Session. The first draft and each targeted repair receive the complete [M6 style example](references/m6-report.html) in a separate `styleReference` field. The writer studies the language, narrative and layout. Every factual claim and citation must come from the current investigation, including reports on the same product.

#### Token effect

Reading and each review attempt send the full page. Only the initial review includes every draft paragraph. A repair includes the outstanding paragraphs, their original numbers and the validation feedback. Summary length follows the material within the selected model’s capacity. A whole input that exceeds context is reported for that page. The [HTML report handler](src/html-report.ts) sends the summary pool once per writing request and keeps accepted sections during repairs. It checks linked material numbers against the captured page, recognizes Bing News redirects and tracking parameters, and renders the recorded source URL.

#### KV Cache effect

First-round pages and one-hop original materials share the same reading and review slots (12 by default). A free slot can start another page. Each task reads its page and reviews the summary against the capture. Exact saved inputs, model settings, phase and request sequence identify responses that can be reused on resume. For a web investigation without an official site, at most 20 new one-hop pages enter that queue. References to an already selected page remain attached even after the limit is reached. Investigations of a product with an official site retain their existing follow-up behavior.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Process-local jobs** — The task continues after its starting tool call ends while the owning Agent remains active. After a process restart, the live job is gone and its saved task record is reported as interrupted. A new explicit call can resume committed work for the same approved plan. An uncommitted model response may need another call; automatic continuation and an independent progress page are not implemented.
- **Revalidation scope** — Resumption re-fetches selected URLs but retains saved snapshots, evidence and reviews even when a source changes or cannot be fetched. Reports disclose that they describe captured content, not necessarily the current page. Cancellation still interrupts resumption.
- **Source limitations** — A focus plan no longer ties source eligibility to a registered domain: pages outside the official site are read and cited without an automatic unregistered-site notice. Missing independent corroboration also produces no boilerplate notice; synthesis explains concrete limitations from the material itself. For legacy plans, domain approval, region, version, date and snapshot mismatches remain report disclosures rather than standalone draft reasons. Discovery still screens candidates before fetching. Statements without semantic support or a matching saved snapshot do not enter confirmed prose; a report with no supported statements explicitly leaves questions unanswered. No evidence still blocks report creation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The caller must persist run events and model requests so a resumed investigation can reconstruct its decisions.

</details>

Product mode owns its job controller and does not mount the generic job-completion notifier. New approved plans start after the planning turn becomes idle; rejected or dismissed plans do not start. Restart the service and open a new product session to test the updated preset. Historical saved reports remain readable; unfinished historical plans are not silently restarted.

On legacy excerpt checkpoints, review judgments are admitted individually; missing or invalid judgments do not discard valid siblings or independently block delivery. Missing records are disclosed per question. Reviews may associate evidence with another approved question while preserving extraction-time associations. Synthesis places evidence markers after supported sentences. In chat and HTML, each superscript opens the corresponding source webpage. Markdown links point to the same URL and retain a PDF page number when recorded. Existing paragraph-end citations are not relocated automatically; regenerate those reports.

The stock planner works from the conversation. Approval enables the separate queries listed under each question. Older or customized sessions that already recorded planning-search links can still pass them to the common screening pool. Saved discovery checkpoints retain the original selection.

On legacy excerpt checkpoints, full-page extraction processes up to three pages concurrently. Each completed page frees its slot immediately, even if an earlier page still runs. Results and checkpoints commit in source order. Retries occupy the current page slot. Cancellation stops new dispatch and waits for outstanding requests. Historical plans with explicit page character limits retain sequential fragment extraction. On restart, uncommitted look-ahead pages are revisited; the Session adapter reuses matching completed model responses when available.

`materialModelConcurrency` defaults to 12 webpages. Each slot reads the complete saved text, captions and original article figures together, then checks the summary and each report-bound visual observation in a single review using the saved text, captions and relevant original image attachments. The reader can locate small labels in normalized original coordinates. The review includes an enlarged crop alongside that original and drops the crop first if capacity is limited. Review corrections target individual statements, including unreadable dates or units. The next page starts when a slot opens. At most three image downloads run simultaneously. Each joint request includes the image attachments saved by DSH. If the model route cannot accept images or an original cannot be prepared, the session records the affected images and the reader continues with the text and available originals. A route that cannot admit all images in one request reads smaller groups sequentially with the same page text. Figure observations keep their source page. Checkpoints and report image IDs follow candidate order. The HTML embeds the originals selected by the writer.

The writer chooses how to present prices in prose or a table and how to arrange any table. Each quoted amount carries a source citation and preserves the currency, market, configuration and any starting-price or discount terms documented by its source.
