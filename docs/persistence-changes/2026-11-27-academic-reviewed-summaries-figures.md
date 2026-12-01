---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-academic-reviewed-summaries-figures

English | [中文](2026-11-27-academic-reviewed-summaries-figures.zh.md)

## Summary

Paper reading records can identify a visual model request and trace figure preparation and reading separately. Existing figure locators bind observations to the paper version and its caption.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-academic-reviewed-summaries-figures
baseline: false
changes:
  - root: "event:academic/candidate-screening-request"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "098e1db8a9c2267d78f3275832a83d2202cf8ab0724b5b04d0ecd1a32b91bc2a"
    decision: same-version
  - root: "event:academic/candidate-screening-result"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "126831e77944449e2241a8d1bf098dcec4bd5fbf785f48458dbe3cc995061da8"
    decision: same-version
  - root: "event:academic/candidate-semantic-review-request-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "4b7277c082a267d41a26c3998489d1eb86b86e04d0080d43830a8555b5db0d14"
    decision: same-version
  - root: "event:academic/candidate-semantic-review-result-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "4089a85570cc8cb53393bb8b1b6b6f3224c7aa7aab9f269c2cadcb0275fabfda"
    decision: same-version
  - root: "event:academic/coverage-request-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "b68657abef2df372157267225970b60eb5ccbb47fb1152dd37ba86fe0d72d7ef"
    decision: same-version
  - root: "event:academic/coverage-result-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "427d13b3c025a6c94fcd189f3760ad2af0a0e4cb8acb4cf78750acceb3dcdba5"
    decision: same-version
  - root: "event:academic/coverage-review-request-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "daa600ef1b368e11ac8d0da02d57226af76908d107b8d4fb7531c0a801c423bb"
    decision: same-version
  - root: "event:academic/coverage-review-result-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "cb02919ab3873d683d9f30536bf44dc941ac9552abb09da6f881dd3dccb0e3b6"
    decision: same-version
  - root: "event:academic/domain-survey-request-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "f896a6e1119b03665fb96bbc35a1f3cc3d164414cc3172f5fae35a859af29c36"
    decision: same-version
  - root: "event:academic/domain-survey-result-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "c1891b598bccaf8da8592bfc7e43d35f65bc5cfeec47847ef872a2b76e09e33a"
    decision: same-version
  - root: "event:academic/evidence-request"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "80d1d5266fff1db3a8da18a159444e373f613e494047f7eb899c194ca7e6a402"
    decision: same-version
  - root: "event:academic/evidence-result"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "37d849c0c0f02a4c217327e9b6ed390a1bb5475eae54f3802fce5c5b290cc0e8"
    decision: same-version
  - root: "event:academic/synthesis-request"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "6148c9f76eb30c7d665d98af5c0607da91eb0ef8f9d634d7eb85135f80c0aea8"
    decision: same-version
  - root: "event:academic/synthesis-result"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "c405811d119a2bce3b80ce80685ce905fddb6f36f6ec37766f4281a669bbb493"
    decision: same-version
  - root: "event:academic/trace-v1"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "7f375e0e460a8b73c75c279e41e61e8b5326e43704370b22168fc6679cc37348"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Text-only requests, prior trace labels and historical evidence remain readable. Visual requests use the existing message attachment reference. The optional phase and additional trace labels require a reader that recognizes them to display the new activity names.

<a id="verification"></a>
## Verification

An offline paper-model fixture persists the image attachment request in a JSONL Session and checks the recorded operation and figure locator. Full-text fixtures cover PDF rendering and preservation of HTML figure descriptors across a cache hit.

<a id="dev-note"></a>
## Dev Note

None.
