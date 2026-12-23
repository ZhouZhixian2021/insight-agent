---
description: "Discover and verify product pages from an approved investigation plan while retaining partial outcomes."
kind: "package-library"
---

# @deepseek-ai/dsh-product-insight-source

English | [中文](README.zh.md)

## Summary

The product insight workflow calls `discoverCandidatePages()` to find and screen sources for an approved plan. You can fetch the selected pages and verify excerpts against the full text. Search snippets serve only as leads. If a search or page read fails, results from other sources remain available. The preset supplies search and page providers, while callers manage storage and model requests.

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

For a conference retrospective, discovery reserves the approved agenda or searches for the named edition’s programme, preferring the organiser’s known host. Web candidates require the conference name and requested edition; a calendar year or generic question terms alone cannot admit a page. A generic organiser programme returned by the edition-specific agenda search can be inspected to verify its edition. An explicitly requested earlier edition is retained only for its comparison question. The approved organiser address remains an entry point for locating the programme, not an edition agenda. Searches for the approved questions prioritize the current edition and any explicitly requested track. Programme captures retain labelled track menus and keep section headings with session links. Linked conference materials retain the full main region, including a transcript published beside other articles.

For winning-solution questions, candidate ranking considers editions named in titles and prioritizes relevant papers, winning implementations and official pages. These signals rank discovered leads; the page itself supplies attribution and technical details.

Full-page review decodes HTML character references once when a page has no usable article region. Revalidation can still match the text and hash of older snapshots with encoded characters.

On Windows, technical searches use PowerShell 7 from the standard installation or the service process’s PATH. If only Windows PowerShell 5.1 is installed, the investigation immediately continues with the configured web search provider.

Article images are selected within the reading region, including uncaptioned author illustrations. Recommendation cards, app promotions and repository badges are skipped. Known GitHub file links can be read through the public Contents or media endpoints. Standalone SVG figures are stored as PNG with the original source URL. Images retain the candidate ID and final URL so resumed reads can pair them with redirected pages.

After approval, `discoverCandidatePages()` collects the official address, available feeds and web results with their titles and snippets. The reader combines relevant child links from the product page with accepted feed or sitemap entries. Child links differing only by a locale parameter share one lead. The public workflow collects up to 60 links per query or feed and applies the plan’s separate reading allowance after screening all returned leads. A failed source leaves other sources available. `fetchProductPages()` reads up to eight selected pages concurrently and saves the complete canonical text before publishing its snapshot. Without an explicit plan character bound, cleaned HTML and PDF text are not rejected at 12000/48000 characters, 16 MiB or 200 pages. Legacy explicit character bounds remain enforceable. `splitProductPageText()` remains a legacy fixed-window helper; new unbounded-plan execution uses model context capacity in the workflow. Excerpts are verified against complete saved text with physical PDF page numbers. Transport resource protection remains configurable: default response 64 MiB and body 16,777,216 characters; exceeding transport capacity is recorded, never silently treated as complete. Browser request and timeout protections remain. A signed conference redirect can supply a follow-up homepage when its destination matches the domain printed in the link. OpenReview browser verification pages stop the read before rendering.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

Each approved question can carry separate queries in `searchQueries`. Identical queries shared by several questions run once. Earlier plans still use their original `searchTerms` or the question-derived query.

For an approved product, the manufacturer and official host must match the same entry in [the catalog](src/official-sites.json). Product-line keywords narrow the entries. The workflow reads relevant sections directly while normal web and news searches continue. The primary site has a separate allowance of 16 feed and sitemap probes. Once the results are available, the workflow submits deduplicated `site:` searches for missing material to the ordinary web provider. Neither the catalog entry count nor the number of these searches has a fixed ceiling. Cancellation and the approved deadline still apply.

Dedicated searches accept a document in another verified section on the requested host when it matches the product. A manufacturer catalog can lead through a matching model page to a specification sheet. The catalog itself consumes no reading slot. Relevant manufacturer documents receive priority for the questions they address. Community posts remain external accounts. Localized copies of a release can share a reading slot unless the investigation needs regional details. To recheck the catalog from the repository root, run `node --import tsx/esm scripts/product-insight/check-official-sites.mjs`. A successful read records availability at check time. Review ownership before adding a site.

The [review catalog](src/review-sites.json) groups specialist publications, benchmark databases and media by category, product family and brand. Discovery reads raw directory links, RSS entries and public WordPress posts alongside search. It checks the publisher origin and product model before pooling links. For performance questions, an article that shows signs of testing gets priority over a comparable general mention. For selected WordPress permalinks the reader checks the public post URL and protection status before extracting rendered text. If that fails, it requests the original page. Only fresh captures enter evidence review. Run `node --import tsx/esm scripts/product-insight/check-review-sites.mjs` to check the endpoints. A working endpoint can still return no relevant articles.

Bing News RSS searches the product name and pairs it with one approved headline phrase per question, such as `Nano Banana 3 SVG export`. A focus plan for a product with an official site can omit the phrase. Discovery then shortens the first approved web query or derives terms from the question. Identical news queries share a request. Product news and ordinary web searches run concurrently, one request at a time per channel. If the remaining time in a bounded plan cannot cover another news attempt as long as the last failed one, discovery skips that request. Screening and slot allocation combine the results in source order.

A numbered product must appear in the news title, snippet or publisher URL. The query and screening both retain generation codes such as the M6 in `MacBook Pro (M6)`. A rejected news item leaves an independently approved official page eligible for reading. The checkpoint records each news query, question IDs, status, parsed count and number of distinct accepted destinations. Article metadata determines which questions the article covers.

For a new subject without an official site, arXiv, GitHub and Hacker News each use their own short approved query. A second query runs after a successful empty response or when every GitHub candidate received a review and none was admitted; a source can be skipped only with an explicit reason. Earlier approved plans retain their two shared queries per question. Each structured query retains all planned topic words after removing generic search wording and calendar years; arXiv ranks Atom submissions by relevance inside the requested date window. If the Atom endpoint returns HTTP 403, one public search-page request supplies dated titles and abstracts; the workflow ranks its readable results by query-word coverage and reviews at most four links. The failed API request and successful or failed fallback are recorded separately. A repeated phrase with the same requested year is fetched once across questions; different years keep separate time windows. Each result is screened against the query that produced it. Without a requested year, arXiv uses a rolling two-year submission window, while GitHub and Hacker News use one year of repository pushes or stories. GitHub excludes forks and archives and alternates between recent activity and star ranking across topic phrases. Links retain source IDs and bounded abstracts, descriptions or post text for screening. arXiv Atom HTTP abstract IDs become HTTPS links before page acquisition. Topic screening counts distinct technical signals in titles, snippets and paths, excluding years and generic query modifiers; common word forms count as one signal. The discovery result records each phrase, source request status, raw and parsed counts, accepted and pooled links, selected pages and errors. Accepted link metadata remains in the durable checkpoint. Optional topic-neutral model review compares structured links and shortlisted web results with the approved question. Direct matches receive reading priority; within each review tier, a source published in a year named by its approved question precedes known later-year sources; possible matches use remaining slots; unrelated results are excluded and web reading slots are refilled from other candidates. Failed reviews fall back to lexical screening. Judgments remain in discovery. A failed structured source leaves the others available and appears in discovery failures.

Each GitHub source scan records returned repositories in response order, with public name, URL, stars, push time and the parser decision; earlier checkpoints may omit this diagnostic. When topic model review is enabled, ordinary repositories still need five stars, while at most one lower-star repository with a description per query can receive a bounded content check. The source reads its README and at most one linked Markdown result or evaluation record, with a five-second limit and 100,000-character bound for each read, then submits at most 2,000 characters to an individual relevance review. Only a direct judgment retains the detailed document as a candidate page; uncertain, unrelated, unreadable and failed-review cases are excluded. The ordinary GitHub path and subjects with an official site keep their existing behavior.

Windows investigations without an official site try DuckDuckGo Lite and then Yahoo before the configured web provider. For products with an official site, the configured provider runs first. If the Windows free provider returns only Bing links for an approved query and ordinary searches leave its question uncovered, discovery retries one original query for that question using the other enabled public engines. Up to four queries receive 20 seconds each and up to ten results each. Each attempt records its actual engines and uses the usual candidate screening and page budget.

Metadata screening requires up to three distinct planned terms and, for queries of at least four terms, evidence from both ends of the direction. It never combines unrelated hits from separate planned queries. Shortlisted web results receive metadata review before final reading slots are allocated. When review is available, at most two valid web results that each match two distinct terms of one planned query but miss the third can use the existing review allowance. Fallback results take those review opportunities before earlier free results, with distinct questions considered first. Only a direct judgment admits such a result; a possible judgment leaves it excluded.

When free web results match no complete planned query, discovery can invoke a separately supplied fallback. For a named product, a matching free result must also name the product terms beyond its developer name. The fallback tries at most two questions per discovery and requests at most five results each. Among approved queries for a question, it prefers one containing Latin letters and no Han characters when available, then the first planned query. Results enter the same candidate pool and metadata review; failures leave free results available. The ordinary search provider and reading allowance remain unchanged.

[Discovery](src/index.ts) records each query outcome. The [candidate pool](src/candidate-pool.ts) combines metadata by destination, removes login and redundant index pages, and ranks eligible pages for each topic. arXiv abstract and PDF links for the same explicit version share one candidate; a versionless link shares that reading slot only when one explicit version has the same title and review tier. Different explicit versions remain separate. Questions take turns choosing a page. Within a question, a product page whose title, snippet or URL path names material missing from the reading list gets priority. Shared query words and the query that returned a URL cannot establish this match. A page can represent several material needs. Remaining slots follow the relevance ranking without per-material quotas. Product-wide material can compete without being marked as covering all questions. Excluded URLs may occupy remaining diagnostic positions and are never fetched. Explicit programmatic gap searches keep their approved limits and can replace an excluded candidate. Promoted result containers keep the organic markup, so [search parsing](src/multi-search.ts) drops Bing and Yahoo ad slots by container class before reading any card. An engine that fails its threshold in a row is skipped for a configured cooldown, and the full rotation is used again when every engine is cooling so a run never loses its only source. Search snippets and generated answers are never evidence. [Page preparation](src/page-content.ts) rejects partial and unsupported bodies, saves normalized text under a SHA-256 identity, partitions long text without changing its offsets, ranks windows across approved questions for first-pass extraction, captures bounded HTML publisher, publication, update, region and version declarations, and verifies each proposed excerpt against the complete saved content. Absent or malformed declarations stay unknown. Ambiguous repeated excerpts require an exact offset. [Acquisition](src/page-fetch.ts) fetches up to eight selected pages at a time within the approved candidate batch. A page answered with 403, 405, 429 or 503, or with a response that carries no usable content type, is retried once with a browser-like agent through the same guarded transport. A retry that stays blocked keeps the original status, and a retry that still has no usable body surfaces the original failure. Each completed capture saves its text and frees a slot for the next page. The returned snapshots, failures and image occurrences follow candidate order. For full-page review, HTML table cells are kept together in their row. Revalidation also recognizes the exact text layout of earlier snapshots. Cancellation stops dispatch and waits for active fetches before returning. For complete text PDFs, acquisition uses PDF.js and stores page breaks in the canonical text. Verified excerpts retain exact offsets and the physical page number. Explicit PDF publisher, product version, region and source dates pass through the same checks as HTML declarations. When the initial HTML text exceeds the approved bound, acquisition reads the complete article or main region in document order and skips navigation, hidden elements, and media controls. For oversized Markdown returned as text, it removes inline link and image destinations while preserving their visible labels. If converted text still exceeds the bound, an optional raw fetch can read the same approved URL once. Acquisition saves the resulting canonical text only if it fits and verifies excerpt offsets against that exact saved string. Pages that still exceed the bound fail; `sameProductPageFacts()` compares a fresh fetch with saved content and declared scope while ignoring observation identity and time.

For a product with an official site, discovery retains the official-page, feed and sitemap probe URLs and outcomes, parsed and accepted link counts, and the number of links observed and selected in the shared candidate pool. The Bing News RSS record retains its request URL and parsed, accepted and selected counts. Each web query also records its provider's bounded per-engine status, returned counts by attributed channel, and URLs newly seen across that discovery pass, so a successful but repeated result set is visible. The search provider logs each engine's requested and final host, redirect, response status, result count and lexical title overlap with the query. Its compact per-engine summary is also retained in each query's checkpointed `providerStatus`, so a completed session can be inspected without the server console. At least three results with no two-term title overlap raise a diagnostic warning; this signal does not screen pages. These diagnostics explain an empty source without changing candidate ranking; earlier checkpoints may omit them.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Product insight model](../model/README.md) defines the plan, candidate, and batch records.
- [DSH Web](../../web/web/README.md) supplies interchangeable search providers.

-----

<a id="model-experience"></a>
## Model Experience

None, as this library returns caller-owned source records and verified excerpts without rendering model-visible text.

#### KV Cache effect

The workflow may send fetched page text to a model, but this library itself does not construct a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Document extraction limits** — PDF acquisition requires an extractable text layer and accepts at most 16 MiB and 200 physical pages within the approved character limit. HTML normalization handles common semantic tags and entities; pages with complex rendered layouts need a browser or DOM extraction adapter. A page beyond its approved text bound fails acquisition. Without overlap, an excerpt crossing a model-window edge may be missed; the product workflow uses 1,499 characters of repeated context for excerpts of at most 1,500 characters.
- **Caller-owned orchestration** — The caller persists source text and records, supplies proposed excerpts, and logs any model request. A consumer must verify nonofficial publisher ownership before treating a different site as an independent publisher. This package does not run the product workflow or produce a report.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The page acquisition and excerpt verification functions implement C's source-package handoff. Product workflow and report consumers still need to call them.

</details>

Focus plans screen the title, snippets and URL path for product or topic signals. A specific approved official page, an official or requested site with sparse metadata, or a topical page on such a site can be inspected. Legacy plans keep their source allowlist.

Historical planning links enter the same pool as new results. Matching URLs are combined across feeds and web queries, including recognized Bing News publisher redirects. Locale paths and content-bearing query parameters remain distinct.

MSN links in different news sections share a reading slot when their locale and article ID match. The reader opens the first observed publisher address.

Search results also return site navigation, which discovery excludes before acquisition. Account, cart and search pages are excluded on any host. A site root, a bare locale prefix or a store index is excluded only when the same host contributes a deeper page, so a product whose home page is its only page keeps that page. A store path below its index — one configuration, for example — is kept, as is a support article below a support host. Entry points are considered last when candidate slots are assigned, so a content page takes the slot an entry point would otherwise occupy.
