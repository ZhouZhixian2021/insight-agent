---
description: "Add a selectable insight preset to the DSH Web profile."
kind: "package-bundle"
---

# @deepseek-ai/dsh-product-insight-bundle

New plans use optional `sourceCriteria` only for page declarations that sources are expected to publish. Broad market or release-period prose stays in the scope and questions; it is not an exact-match page metadata label.

English | [中文](README.zh.md)

## Summary

For a post-conference report, name the meeting and edition (for example, WWDC 2024). You can supply an official agenda or a topic of interest. To restrict the report to a track, ask to cover only that track. The approval card shows the edition, scope and agenda. An edition-wide review starts from the programme, identifies representative sessions and gives readers a research question and original material to open next. A request about a particular product, technology or set of papers follows the method for that subject.

Select **Insight** in DSH and describe the question. The planner proposes a web investigation for current information or a paper review for published methods and experiments. The approval card shows the method; approval starts one background task with its own progress, sources and report. Requests requiring both methods are split by asking which part to do first.

The web plan records priorities, questions and sources. The writer receives the planning conversation and follows the requested report format or order. If you cancel while a draft is being saved, the task card keeps the saved content. Follow-up explanations use the last delivered report.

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

The web plan records reader priorities, 2–10 research questions and the sources needed. After you choose the focus, the assistant submits the plan directly for review. If it sends prose or invalid plan data, the system requests one correction. A second failure appears in the conversation. Approval starts the investigation. The writer uses the original request, follow-up messages and any requested format or order.

For a broad paper review, choose suggested search terms or enter your own before reviewing the plan. When you already supplied terms or delegated their choice, the plan goes directly to approval. Approved queries run against the academic databases in one round. The academic workflow deduplicates the candidates, selects up to 12 papers and writes from the full texts it could read and review. The academic task card provides progress, original figures and the saved report.

For a web investigation, the plan takes the subject and focus from the conversation and asks once about missing details where needed. It treats unchecked figures and release claims as questions. The approval card shows the official starting URL saved in the web plan, or that the investigation will use public search. A named product or product family's starting URL may be its maker’s known homepage. The user approves the scope, questions, search intents, optional named sites and reading limit before discovery begins. Focus directions come from the fixed vocabulary (performance, comparison, commercial information, availability, ecosystem, usage conditions, support, risk) and the user may add their own wording. The plan constrains directions, not websites: the official site is the only fixed domain through `product.officialUrl`, other pages are discovered by search and read by direction relevance, and `additionalSites` takes only sites the user names in conversation. The user can approve or request revisions. After approval, the transcript shows an Insight card for page acquisition, reviewed page summaries, and report generation. It also shows counts and blockers, and exposes the saved report for reading or Markdown download. Approval concludes the planning turn. The host starts the saved plan once, and the transcript displays its progress and canonical report without a completion-triggered chat response. If that task is interrupted, another explicit call for the same approved plan resumes committed work, including completed full-page reviews; a later investigation request starts with a new plan. Search and fetch use the configured DSH Web providers.

When a user selects a focus option, the plan treats that selection and any directions stated in the original request as the confirmed scope. A compound option keeps its named parts together; unselected suggestions and geographic preferences do not become additional research directions. The readable plan, structured focus, questions, and searches follow the same selection.

After a run settles, its transcript card lists questions with no admitted conclusion. Each question can fill an editable follow-up in the empty composer; an existing draft stays intact. Sending that follow-up begins a new plan review and, after approval, a separate investigation. Historical runs without structured unanswered questions keep their saved report without follow-up controls.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[The preset patch](presets/product.patch.yml) gives the planner the question and plan tools. Product web discovery and page reading belong to the isolated background workflow, which checks durable approval before using the providers. [The Web patch](web.patch.yml) injects the feature-owned transcript projection. It folds durable product workflow events through the Conversation Definition/slot boundary, so live updates and replayed sessions render the same card without changing a shared framework prompt or UI component.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Product source](../source/README.md) provides a separate programmatic candidate discovery interface.
- [DSH Web](../../web/web/README.md) documents provider selection.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the product preset plugins that supply planning instructions and tools.

#### KV Cache effect

The preset changes the persona and available tools; later turns in the same conversation retain that composition.

## Known Limitations and Deferred Work

- The background job remains process-local and belongs to the Agent. A process restart leaves its saved state readable as interrupted; an explicit new call resumes the latest complete checkpoint for that plan. Automatic continuation remains separate work. The transcript card is a Session projection rather than an independent task-control page. Final status does not require independent corroboration and does not establish publisher independence or product behavior. Historical comparison records remain readable.
- Open direction-based discovery means external sites are no longer reviewed one by one: the report cites unregistered sites under the confirmed directions and discloses their count per question, so readers still judge site credibility themselves. Sites the user types into the question card enter the reading range through `additionalSites`; there is no pickable site list, and an approved plan cannot gain a site without cancelling and planning again.
- The preset requires the Web and base bundles and a configured search provider.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Keep product transcript presentation in this bundle and durable investigation state in the workflow package. Add fields through Session events and the projection instead of coupling the card to an Agent response.

</details>

Product mode owns its job controller and does not mount the generic job-completion notifier. New approved plans start after the planning turn becomes idle; rejected or dismissed plans do not start. Restart the service and open a new product session to test the updated preset. Historical saved reports remain readable; unfinished historical plans are not silently restarted.

From plan approval, new investigations show page capture, page summaries with full-text review, and report writing. While capture and review overlap, both stages show as active. Until the candidate batch settles, the page counter shows the observed minimum from the pages that have started reading. Historical excerpt checkpoints and events display their recorded stages.

Sentence-end superscripts in the preview and downloaded HTML open the cited webpage in a new tab. The contents links navigate within the report. Sources are numbered on first citation. Each sentence lists its distinct source numbers in ascending order. The Markdown download links the numbers to the same webpages, including source footnotes recovered from older reports.

The synthesis trace in the chat card records the writing call and any validation or local repair diagnostics. Older entries retain their recorded diagnostics.

The chat card initially collapses the report and offers both downloads. The isolated preview displays the saved HTML, including its typography, scrollable tables and embedded original images. Progress, timing and delivery reasons stay on the card.

Markdown-only records from older investigations remain readable and downloadable.
