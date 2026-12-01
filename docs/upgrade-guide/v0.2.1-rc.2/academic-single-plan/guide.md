---
kind: upgrade-guide
description: "Academic investigations now start from one Research Brief, and the former survey execution endpoint only reads saved maps."
---

# One plan for academic research

English | [中文](guide.zh.md)

## Change

The Academic preset accepts one standalone Research Brief for field-wide and focused requests. Approval starts paper discovery and full-text research. Existing survey cards and `getDomainSurvey()` can read saved results. Calling `runDomainSurvey()` for an unexecuted survey returns an error.

## Migration

1. Submit a version-10 `academic-research-brief-json` plan with the research questions and their search terms. Put all searches in round 1 and set `maximumIncludedWorks` to at most 12. Omit `stopConditions.maximumElapsedMinutes` or use `null` for unlimited duration.
2. Use `channels: ["academic"]`, list the approved academic databases, set `verificationProviders` to `[]` and both Web limits to `0`. Start a new plan if the old one authorized Web search only.
3. Approve the plan and check that the research card starts paper retrieval. Use `getDomainSurvey()` to open an older saved map.
