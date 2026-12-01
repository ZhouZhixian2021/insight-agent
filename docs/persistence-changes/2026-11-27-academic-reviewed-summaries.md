---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-academic-reviewed-summaries

English | [中文](2026-11-27-academic-reviewed-summaries.zh.md)

## Summary

Academic research can persist an ordered full-paper summary, its independently reviewed source passages, per-paper paragraph counts, and distinct reading and review operations. Empty PDF text pages can be recorded with saved source material.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-academic-reviewed-summaries
baseline: false
changes:
  - root: "event:academic/background-run-progress"
    previous: "2026-10-26-academic-background-progress"
    after: "86caa51e4526e9e5252ac633488b454eced8ac6190f83a9860cc83bd1388837f"
    decision: same-version
  - root: "event:academic/background-run-q6-update"
    previous: "2026-10-30-academic-aspect-coverage"
    after: "61b5f69fa848599804e0fcfc907ca9f10d40456309e692e0f4aafd4437f6256f"
    decision: same-version
  - root: "event:academic/background-run-state"
    previous: "2026-10-30-academic-aspect-coverage"
    after: "cd90e3edcf2fbba5282fe099c467f5e015c67b7faab185adf00c747ddb19fb11"
    decision: same-version
  - root: "event:academic/candidate-screening-request"
    previous: "2026-11-02-academic-domain-survey"
    after: "3bc3140af5cc05dc81605dc1082743985855abfc310c58af2b467cf2a2c35c4e"
    decision: same-version
  - root: "event:academic/candidate-screening-result"
    previous: "2026-10-21-academic-u0-events"
    after: "87c48a2efa7da85d524571aeba4ccb5b009421620ce9e8eb9f50c1caf1d9ff80"
    decision: same-version
  - root: "event:academic/candidate-semantic-review-request-v1"
    previous: "2026-11-02-academic-domain-survey"
    after: "47fb342d16755d24732058577380ea9cef734c596198d086fa36fdef8708e58b"
    decision: same-version
  - root: "event:academic/candidate-semantic-review-result-v1"
    previous: "2026-10-21-academic-u0-events"
    after: "012994730d8173147b5fcf6ee6e98552423d4e28e8c7f6676ef747697d8204bd"
    decision: same-version
  - root: "event:academic/coverage-repair-paper-v1"
    previous: "2026-10-30-academic-aspect-coverage"
    after: "23f01376e7b554ce768b86dc15da62245baa8529d600965b1a59ebcf0854bfa8"
    decision: same-version
  - root: "event:academic/coverage-request-v1"
    previous: "2026-11-02-academic-domain-survey"
    after: "251d0f05fb4ab46d38a2283e46356e2c37008dc60778f4b2d36aabe1f306e1c9"
    decision: same-version
  - root: "event:academic/coverage-result-v1"
    previous: "2026-10-30-academic-question-coverage"
    after: "b7240d1b35d9f98c3820511f58be2bd7759b681cad4d647e0176def7bc54a1df"
    decision: same-version
  - root: "event:academic/coverage-review-request-v1"
    previous: "2026-11-02-academic-domain-survey"
    after: "2c75ee24a2228da14c54db04b4a1bc68d2503791213e4a66d71315960594cacd"
    decision: same-version
  - root: "event:academic/coverage-review-result-v1"
    previous: "2026-10-30-academic-aspect-coverage"
    after: "5d8f3f6cb722b7dad4e5309401b7c4ed68d1a57a8521f91345d31289e99ab2b7"
    decision: same-version
  - root: "event:academic/domain-survey-request-v1"
    previous: "2026-11-02-academic-domain-survey"
    after: "5e3efbb68dab950d8aa0c4f373846b0b3b664207c5ffc0e631b10fd716c824fe"
    decision: same-version
  - root: "event:academic/domain-survey-result-v1"
    previous: "2026-11-02-academic-domain-survey"
    after: "dc789731bdc38d5cd4a8f377d7b940ee0c1a7b7f2e518439e9d8e750ca5d3b14"
    decision: same-version
  - root: "event:academic/evidence-fragment-verified"
    previous: "2026-10-30-academic-aspect-coverage"
    after: "e2ce4c0f9acc1386c7f823e5d7b60228e2579cf4214fefbd2e1ffe56f8dbd710"
    decision: same-version
  - root: "event:academic/evidence-request"
    previous: "2026-11-02-academic-domain-survey"
    after: "62fe2edf750e88d992b30ec3c998f054bfc1145ad1133392bcd2476e3c72fd35"
    decision: same-version
  - root: "event:academic/evidence-result"
    previous: "2026-10-21-academic-u0-events"
    after: "9776c1880766e7c5022eb581d52586ee1fa9469760edd52d241d5f1085aa7b5d"
    decision: same-version
  - root: "event:academic/recovery-checkpoint"
    previous: "2026-10-30-academic-targeted-coverage"
    after: "19060002df3e97e84dcaa5a2035bee0083c83233655672351ad91806d8909cfa"
    decision: same-version
  - root: "event:academic/synthesis-request"
    previous: "2026-11-02-academic-domain-survey"
    after: "f3e7ba81d0873f318a702bab0ae2416a37c0feb6b9aea49c6944bbfda5e81964"
    decision: same-version
  - root: "event:academic/synthesis-result"
    previous: "2026-10-21-academic-u0-events"
    after: "e6b2b07d68471bebfff6d3bcb845b6f30fcf9964e1920107f2309b206f960b77"
    decision: same-version
  - root: "event:academic/trace-v1"
    previous: "2026-10-27-academic-trace-auto-delivery"
    after: "69dca7dc4cf242604847ca6f92718299a693391093f9d087721bb014df206696"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing cards, requests and checkpoints can omit the new summary fields. The current reader retains historical fragment evidence with its original version and identifiers. Summary anchors reuse existing full-text records and locators. Older readers can display those original records, but do not expose paragraph groupings or the new activity and failure labels. Resuming a summary-mode investigation with an older writer is outside the supported workflow.

<a id="verification"></a>
## Verification

The offline formal-entry test writes and restores model calls from a real JSONL Session, admits a corrected paragraph without a producer question link, and generates a cited report. Paper-summary fixtures cover multi-location revisions, two local repairs, failure isolation and reading every section of an oversized paper.

<a id="dev-note"></a>
## Dev Note

None.
