---
description: "依托 Session 执行一轮有界 Academic 研究的 Remote 入口。"
kind: "package-reference"
---
# Academic Research Controller

[English](README.md) | 中文

`academicResearch.traceList(query, signal)` 和 `traceDetail(query, signal)` 通过只读 Session 观察读取指定会话及检索运行的安全诊断。适配器保存 `academic/trace-v1` 快照，标准化后交给不依赖基座的分页和统计。可按阶段、状态筛选，详情必须提供 spanId。游标绑定范围、筛选条件和不可变来源水位，单页为 1—100 条（默认 50）；无效游标报错，不混合运行。旧研究没有观察记录时返回 not_found 与明确缺口，未结算操作保留最后状态并提示中断。恢复运行不会把单个进程区间当作整轮耗时，跨进程计时保持未知。查询和当前页导出不包含提示词、响应流、URL 或原始错误。Trace 成功仅表示操作结算，不表示报告通过审核。新增的版本化 Session 事件要求读取程序认识此类型，不覆写已发布日志代际。

版本 6 计划要求 `publicationDatePolicy`：`endMode` 为 `fixed`、`run_start` 或 `unbounded`，`timeZone` 为 IANA 名称，规则类别数组逐项标记已批准规则。Controller 在构建检索适配器前确定截止日，恢复时复用保存的上下文。固定模式必须提供上限，其他模式必须为空。旧计划仍可读取，但启动含歧义空上限的计划需重新审核；历史日志和报告保持原样。

版本 8 计划要求 `scopeDecision` 记录声明的原请求广度，以及互不重复的深入研究、仅作概览和不作系统覆盖方向。审核前校验可读计划是否在对应小节逐项列出这些方向，并要求每个深入方向的标签出现在一条获批查询的用途说明中。领域级请求必须列出至少一个不作系统覆盖的已知方向，并把标题和执行主题标为选定方向的专题；未覆盖列表不表示完整领域分类。校验器不能独立比对用户原话，声明的请求广度仍由用户审核。旧获批计划缺少此字段时继续可读。

## 概述

逐篇提要模式下，`paperConcurrency` 默认为 12，同时限制处理中论文数和共用的模型请求数。范围检查、整篇图文阅读和独立审核共用名额，一个请求完成就释放一个名额。历史片段模式继续使用配置的论文并发上限。选文数量服从获批计划，综合时使用已完成论文的材料。

## 目录

- [使用方式](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用方式

领域与专题请求都使用一份研究计划，批准后直接检索论文、阅读全文并生成报告。`stopConditions.maximumElapsedMinutes` 省略或为 `null` 时不限整轮耗时，明确填写的正整数表示本轮获批的分钟数。`getDomainSurvey()` 可读取历史方向图谱，旧版 `runDomainSurvey()` 入口只返回已保存的图谱。此前获批的版本 9 研究计划继续按原记录核对方向。

新调查只查询每条检索词获批的学术数据库。沿用旧混合计划启动时，执行其中的学术数据库查询，跳过仅有普通网页搜索的方向。如果旧计划只有普通网页搜索，需要重新确认一份包含学术数据库的计划。已执行的检索与诊断继续保存在 Session 中。

第 10 版计划合并一轮获批检索结果并去重。首批候审包括初排靠前、靠近入选边界和匹配获批研究对象及机制的论文。依据题名和摘要判断论文对各方向的直接贡献，确定阅读顺序时优先补充材料较少的方向。

目标为最多 12 篇不同论文的可读全文。获取失败时，按排序递补下一篇合格论文。已审核备选用尽后，可在获批候选范围内继续核对同一检索池中的候选。首个恢复检查点保存候选池，后续检查点引用它并记录选文和阅读进度的变化。恢复时还原排序、未结算的尝试和已结算的结果。全文取得后，提要或审核失败不会释放全文名额。

原生计划结果与 `tool/ptc-dispatch` 结算必须具有明确的 `approved: true` 结果元数据才视为批准。放弃评审不授权研究。缺少该元数据的历史结果需要重新评审，原存储记录保持不变。PTC 批准身份直接使用记录中的 `subCallId`，不作改写。读取器消费标准格式迁移后的当前逻辑事件，不接受已退役的 `tool/code-dispatch` 标签。Web 默认使用原生工具，其既有进程级 `DSH_TOOLS_MODE=ptc` 设置也会作用于学术预设。候选模型请求声明 `academic-candidate-review` 消息来源。

控制器从 `academicResearch` Session 投影读取已批准计划身份、恢复事实、补充选择和后台运行状态。投影从持久化检查点恢复，并随已提交的 Session 事件增量更新；恢复数据只保留学术运行事实及每轮运行开始前的搜索计划。

即使证据卡缺失，逐篇结果仍会显示提取状态、有效证据数和被拒绝的草稿。记录了审核段落列表时才显示段落数，空列表记为 0。

`@deepseek-ai/dsh-api-academic-research-controller` 负责 `ctx.remote.academicResearch.run` 与 `runStream`。一次调用解析既有 Session Agent，从计划审批记录重建 ResearchBrief，复用 Session 选择的模型，执行已批准的检索方向，执行确定性的元数据筛选，获取全文，使用模型复核自然语言范围规则，抽取证据并返回已评测报告，由交付检查选择正式报告或草稿。

正式研究默认使用 `extractionDepth: summary`。论文通过范围筛选后，所选模型阅读全文并撰写中文提要，随后单独调用模型对照同一版本原文逐段核对。这两类调用使用模型线路的流式空闲超时，并响应本轮取消。审核可以修订有原文依据的表述，缺少支持的段落单独留下记录。写作模型按论文接收有序提要、书目信息和原文位置。成稿按这些实际取得的材料组织。

研究运行完成后，调用方可通过 `academicResearch.enhanceEvidence({ sessionId, retrievalRunId, workVersionId })` 选择一篇有证据的论文，单独执行二级补充。Controller 重新获取该论文已选的全文候选，并在调用模型前拒绝内容哈希变化，随后持久记录选择。默认整次最多 180 秒、单次模型尝试最多 60 秒、输出上限 8,192 token；这些数值可配置。返回值只说明新增证据数与未完成范围数，原报告和评测保持不变。同一轮第二次选择会被拒绝，包括此前失败或取消的情况；已提交的片段仍保留在 Session 中。

在历史自适应选文流程中，Controller 先应用已批准的确定性元数据排除规则并检查全文地址，再请求 Session 已选模型审核去重候选的规范学术标题和摘要。已排除或全文地址不可解析的候选保留词项评估、排序记录与原因，不调用模型。纯选择器在跨轮共用的 `candidateReviewMaximumWorks` 额度（默认 24 篇）内先分配问题覆盖名额，再按词项初排补齐；该额度独立于 Plan 候选上限，候选截断在最终排序后执行。审核预算外的合格论文保留词项初筛与明确未审核状态。每个初轮学术查询保留至多 `initialSearchMaximumAcademicResultsPerQuery` 条原始记录（默认 100），有效候选上限更大时使用后者；来源截断仍可能遗漏后续记录。精简提示词要求范围判断和问题匹配，只在能原样复制时附带引文；解析器核对每段实际提供的引文是否出现在准确的学术标题或摘要原文中，无法核验的排除保持待审。发现查询只用于路由。选择、准确请求、结算结果和已验证判断均在参与评分前持久保存。模型、超时与非法输出失败保留该论文的词项初筛；存储失败或取消停止派发并等待在途调用结束。初轮和证据缺口轮共用审核预算，实际派发即占用额度，调用失败也计入。`candidateReviewMaxTokens` 默认 8,192，`candidateReviewAttemptTimeoutMs` 默认 150,000 毫秒，两者均为部署配置。

本包导出实时进度接入使用的第 1 版 `AcademicResearchProgressView` 与 `AcademicResearchRunFrame` 浏览器接口。每个进度帧都是完整且序号单调递增的快照，固定包含检索、筛选、全文、证据抽取、洞察分析和报告六个阶段；全文与证据并发时通过 `activeStages` 同时表达。接口只包含观察到的数量、检索操作活动、论文／版本身份和已运行时间，不估算完成百分比。学术 Provider 直接搜索、Web 发现、引用识别和每一条引用核验使用不同操作名；核验事实还携带从一开始的条目位置。工作流生产共用的运行内字段；候选选择期间还报告有上限的审核完成／计划数量、失败和跳过数量；模型适配器尚未报告的分段与重试字段可以缺席或为 `null`。`academicResearch.runStream` 现在通过同一个 Remote 操作传输这些快照和唯一最终结果；原有一元 `academicResearch.run` 在 Web 切换到流之前保留为兼容入口。

同一条流还发送包含完整 `AcademicQ6Projection` 快照的 `q6` 帧。快照绑定 Session、检索运行和准确 Brief 版本，把每项权威候选评估与论文、版本及审核过的评估输入关联，并原样提供轮次、批次决定与结算、逐题覆盖、停止决定和限制，不重新计算业务事实。`sequence` 在同一检索运行内单调递增。分区状态区分尚未产生、已完成的空值、截断和失败。终态 `AcademicResearchRunValue.q6` 重复最后一份快照；只有没有产生排序工作流的旧选择器返回 `null`。客户端不从 Session 事件重建这些事实，也不为读取数据启动第二次研究。可选的 `assessment.screening` 在 B 产出后承载元数据原文片段、表面关键词命中、不确定项和相对 Plan 的范围判断；旧评估不包含此字段。

需要关闭页面后仍继续研究时，在 `plan(sessionId)` 后调用 `startBackgroundRun(request)`，立即取得归属该 Session 的 `backgroundRunId`。`getBackgroundRun({ sessionId, backgroundRunId })` 读取最新状态，`listBackgroundRuns(sessionId)` 供刷新页面后找回近期运行，`watchBackgroundRun(key, signal)` 发送当前状态及后续更新。计划预览、近期运行列表、历史运行详情和 Trace 查询从只读 Session 观察还原，即使另一个 Web 进程持有 Session 写入句柄，也能重新打开已保存的结果。断开订阅不会取消研究；只有 `cancelBackgroundRun({ ...key, reason: 'user_requested' })` 才请求取消。

自动启动时随获批计划 ID 传入 `reuseApprovedRun: true`。宿主和对话卡同时提交同一份批准，或任务完成后重新打开对话卡，都会取得同一个任务。显式恢复检索继续使用原有的恢复入口。

每个订阅者只保留一份尚未消费的最新视图。消费较慢时，新的实时更新替换待消费视图，因此中间实时帧可能被合并；持久化进度事件不会因此丢失。订阅结束前会交付待消费的终态视图；中止订阅会释放观察者及待消费视图，不会取消研究。

普通进度继续使用必读的 `academic/background-run-progress` 事件，保持原有身份、时间、检索运行 ID 和进度载荷。Q6 的 Session／运行／Brief 绑定相同且候选内容相等时，包括重新创建但内容相等的候选对象，必读的 `academic/background-run-q6-update` 事件保存进度以及除 `candidates` 外的完整 Q6 元数据。读取器从匹配的完整基底继承候选。完整的 `academic/background-run-state` 检查点保留原有 `schemaVersion: 1` 载荷，在初始化、候选内容变化、绑定或检索运行 ID 变化、取消意图和终态结算时写入。

读取器将三类事件折叠为完整的 Remote 视图。`/types` 入口提供载荷类型和 `SessionEventMap` 声明。投影在取得目标篇数或候选耗尽并结束该阶段时记录全文获取完成时间。固定名单调查期间，查看端可从同一次调查最新的恢复检查点读取逐篇结果。历史会话通过已保存的事件还原这些信息。两类轻量事件见[兼容记录](../../../docs/persistence-changes/2026-10-26-academic-background-progress.zh.md)。

Host 正常释放时记录 `service_stopped` 并等待任务停止；异常停止后重新打开未结算日志时返回 `interrupted`，不编造取消来源。两种情形都保留最后进度和检索运行 ID。原有基于检查点的 `resumeRetrievalRunId` 是独立的显式操作，可能重试未结算批次。旧 `run` 和 `runStream` 继续保留调用方断开即取消的语义，直至 Web 页面迁移。

检索适配器通过 `@deepseek-ai/dsh-academic-ingestion` 保留获批检索中的规范论文与版本身份。Controller 将该包声明为运行时 peer 和开发依赖，并维护对应的 TypeScript 项目引用；构建后的消费方通过工作区包入口解析它。

存在工具运行时时，控制器挂载随自身释放的 `tools/execute` 校验。携带 Academic Brief 围栏的 `exit_plan_mode` 调用在审核工具执行前完成解析与可执行要求检查，也覆盖 PTC 子调用；普通计划继续执行。校验不会从无关文本推断学术计划。Remote 接收运行请求时再次检查已批准 Brief，因此已有不兼容计划会在检索前返回具体字段提示，需要修正计划并重新批准，不会被静默改写。

返回值还包含 `synthesis: { status, reasons }`，状态为 `not_run`、`blocked`、`failed`、`completed` 或 `partial_success`，与检索及审核独立。洞察部分成功保留已评测报告，并列出被拒候选段落序号与原因；交付检查决定正式报告或草稿模式。没有合格段落或整份响应无效时不返回报告，但保留论文。洞察调用沿用解析后的会话模型、输出预算与尝试上限。

论文抽取结果返回 `extracted`、`partially_extracted` 或 `extraction_failed`，以及合格 `evidenceCount` 和 `rejectedDrafts`；后者包含从零开始的草稿/片段序号、稳定拒绝代码和原因。部分抽取结果同时向 `stages.extraction` 提供成功与失败观察，全部被拒的论文只贡献失败。即使没有合格证据，响应仍保留这些诊断，不会把被拒的模型陈述作为证据返回。

将控制器与 `academicSource`、`agents`、`sessionController`、`sessionProjections`、`typert` 和 `web` 一起挂载。各主题的新计划默认在 OpenAlex、arXiv、DBLP 和 USENIX 直接检索。执行或恢复时遵循计划中明确批准的来源。对于所选版本，全文获取先访问优先来源，再尝试该版本其他来源记录提供的不同网址，成功取得的正文归属实际提供该网址的来源。Web 应用还挂载 CVF、ACL Anthology 与 PMLR 以核验引用。`fulltextFetchProvider` 默认为 `http`，只为 Academic 全文选择 Web 抓取 Provider，不改变部署中的普通 Web 抓取默认值。所选 Provider 必须保留有界的原始 HTML 或 PDF，因为证据包会拒绝转换后的文本和截断文档。`extractionMaxTokens` 默认为 16,384，用于证据抽取；`synthesisMaxTokens` 默认为 32,768，用于最终报告合成。只有 Session 模型选择未提供 `maxTokens` 时才使用这些预留值；Session 的明确值对两阶段均优先。`extractionMaxAttempts` 默认为 2，且只允许 1 或 2；输出 token 用尽和配置的瞬时故障可以消耗同一批次的第二次尝试。`extractionRetryInitialDelayMs` 默认为 10,000。长论文抽取使用 `extractionBatchMaxInputTokens` 12,000、`extractionBatchOverlapCharacters` 512 和 `extractionAttemptTimeoutMs` 150,000，在多批请求间保留原始片段定位。`extractionMaxAttempts` 为 2 时，本地计时超时的证据输入会拆成两个较小输入各尝试一次；模型提供方报告的瞬时超时仍按配置的重试策略处理。`synthesisMaxAttempts` 默认为 3，`synthesisRetryInitialDelayMs` 默认为 1,000；最终报告合成只重试连接和超时错误，每次失败后的等待时间加倍。先调用 `academicResearch.plan(sessionId)` 预览，再向 `academicResearch.runStream` 传入返回的 `researchBriefId`、Session ID、可选全局结果上限和合成数据声明。消费每个 `progress` 帧时，以同一 `retrievalRunId` 下的新快照替换旧快照；唯一 `result` 帧携带既有终态结果。调用方必须只打开一次这个一次性流，不能把它放进自动重连订阅。关闭流、切换 Session 或调用方取消会中止同一个维护任务，不会重新启动研究。客户端迁移期间，一元 `academicResearch.run` 接受相同请求。两个入口都会拒绝预览后已经变化的批准身份。查询只来自已批准计划，调用者不能替换；去除首尾空白后完全重复的查询只执行一次，其余获批查询在同一轮运行。控制器读取该 Session 最近一次成功的 `exit_plan_mode` 审批，校验其中唯一的 `academic-research-brief-json` 区块，并补充稳定身份、版本 1 和审批元数据，因此调用方不能替换成未经审批的 Brief。模型选择仍归 Session 所有。开始运行前，控制器从 Agent 上下文解析 Academic 来源与 Web 服务；任一服务缺失时返回可用性错误。

使用 `schemaVersion: 5` 的历史计划支持自适应调度，必须包含 `searchPlan` 和 `candidateScreening`；每项有 `query`、中文 `purpose`、与 Brief 完全一致的 `questions`，以及与查询一同审核的 `retrieval` 策略，覆盖所有研究问题。审核过的初筛字段为各研究问题提供元数据词项，并提供方法与证据线索；贡献信号可为空。提交审核前，使用空格或括号拼接的中英文别名注释（如 `planning 规划`）会被拒绝，并返回准确字段与修正说明。同义译名分别放在同一组的独立字符串中，完整英文短语保持不拆分。读取已批准的 Session 时保留原别名，不自动拆词或改写。`targetIncludedWorks` 与证据充足最低值和强制停止上限分别审核，三者必须保持顺序。策略选择 `academic` 和／或 `web_discovery`，直接检索使用计划批准的来源，引用核验只允许 OpenAlex/arXiv/ACL/PMLR/CVF，Web 发现与核验上限均不得超过 8。依赖渠道的 Provider 列表和数量必须相符；重复值、不支持的值、未知字段、负数与超限值都会在审核前被拒绝。Controller 将交接投影为第 1 版领域 Brief 与独立流水线查询。旧第 1 至第 4 版计划仍可读取；第 1 至第 3 版保留最大数量兼作目标的行为；缺少检索方案时不能预览或运行，提示用户让系统补齐并重新审核。运行时不额外调用模型生成查询。

控制器通过 `searchProviders()` 按审批时记录的来源执行数据库查询。未指定渠道策略的早期查询使用学术来源的 `searchAll()`。历史 `hybridRetrieval` 结果保留原有渠道状态、核验记录和去重统计。

第 3 至第 5 版选文让审核过的“查询—研究问题”关联贯穿 ingestion，依据已核验元数据和当前全文解析状态形成保守候选评估，调用 Academic Retrieval 排序器，再把权威 P0/P1/P2 队列交给 Q5 分批执行。Controller 从获批 Brief 派生主题词项。第 5 版计划提供审核过的研究问题、方法、证据和贡献信号；旧计划从已审核查询表达式派生问题词项。摘要和关键词只读取学术 Provider 保留的元数据，Web 摘要不进入初筛证据。已批准计划没有提供对应词汇时，方法、证据和贡献分项均保持零分。只有完整的已审核发表年份范围才产生时效分，否则为零。缺失的学术摘要和关键词保持明确未知，自然语言范围规则延期到既有全文模型检查；证据缺口补检后也复用同一评估路径。只有具备可解析全文交接的候选才占用配置的候选上限。`initialCandidateBatchSize` 默认为 8，`evidenceGapCandidateBatchSize` 与 `replenishmentCandidateBatchSize` 默认为 4，`minimumQuestionSupportingWorks` 默认为 1。当证据缺口决定仍有检索轮次余量时，Controller 会执行一轮缺口补检——`gapRoundMaximumQueriesPerRound` 默认为 4，`gapRoundMaximumAcademicResultsPerQuery` 默认为 20——合并新发现论文、重新排序并继续调度；没有轮次余量时本轮把缺口作为运行限制报告。Controller 会追加 `academic/search-plan`、`academic/candidate-batch-decision`、`academic/candidate-batch-settlement` 与 `academic/run-settlement` 四类 Session 事件；依据这些事件恢复运行仍留待后续。

操作通过 `runMaintenance()` 占用 Agent 的空闲阶段。Academic 预设在计划获批后结束当前轮次，客户端等待 Session 空闲后再启动该操作。正在执行的聊天或其他维护操作返回 `session/agent-busy`。Remote 取消与 Agent 取消合并为同一个信号。查询按顺序执行；每条初轮 Academic 查询使用独立的原始结果上限，已完成批次按轮转顺序合并、去重，再应用硬筛选和全局候选上限。整轮完成或观察到取消后，响应返回工作流结果、Session ID 和 JSON 安全的 `retrievalRun`。该运行记录包含实际调用的 Provider、实际开始执行的查询、去重与纳入成果身份、覆盖统计、截断原因以及清理后的来源或论文操作失败；该接口不提供断线恢复。

元数据选择使用规范版本、批准的论文类型、预印本策略、发表时间范围、撤稿状态和候选数量上限。每个来源 Provider 提供自己的有序全文候选。全文解析后，模型返回明确的纳入或排除决定及原因；被排除论文保留在论文结果中，但不向分析提供证据。顶层 `status` 表示调用已完成或取消；由生产方确定的 `stages.search`、`stages.fulltext` 与 `stages.extraction` 分别表达三个阶段，客户端不必根据计数猜测。`retrievalRun.status` 保留为整轮研究处理结论，`report.evaluation.status` 表示交付质量，不表示独立语义审核通过。

-----

每轮按核验 Provider 和来源记录身份保留权威核验返回的全文候选。选文复用这些结果，包括明确无全文；仅核验的来源无需开启目录搜索，已失败的地址解析不会再次执行。其他来源记录使用来源运行时解析器。全文地址解析失败保留引用核验成功，在引用说明和 `retrievalRun.failures` 中以 `resolve_fulltext` 披露，并影响 `stages.fulltext`，不计入核验失败数。报告标记 `retrievalDisclosureIncluded: true` 表示已含后端检索附录。

历史自适应计划使用元数据分数安排候选顺序，不设低分排除门槛。首批审核使用 `initialCandidateBatchSize`，后续批次使用 `replenishmentCandidateBatchSize`，优先处理未覆盖问题。`candidateReviewGapReserve` 为缺口检索的新候选预留四次调用，第二轮起释放。`scopeReviewMaximumBatches` 默认允许读取三个有序来源批次，仍无法判断范围的论文暂停待审。新运行改为读取定向片段：`scopeScreeningMaximumFragments` 默认 6 段，每段 `scopeScreeningFragmentCharacters`（1,500）字，`scopeScreeningMaximumDispatches`（3）次模型调用由首读、补读与重试共用。发表时间窗口仍要求已核验日期，已有批准别名保持原值。

历史自适应流程先准入已审核相关候选，同时为不确定探索保留名额，使待审论文在存在已审核候选时仍能进入全文。`maximumFulltextWorks` 默认调度 24 篇全文；`maximumUncertainFulltextWorks` 默认为 15，由未审核、判断未知和审核失败的候选共享。失败和缓存命中均占论文名额。候审论文保留排序，在停止或补检之前还可接受更多元数据审核。预算低于获批纳入目标时明确披露，不改变该目标。恢复时沿用保存的调度限制；没有这些字段的历史策略保留原行为。

文字分支先写逐篇提要，再发起独立审核。完整文本可放入模型上下文时整篇读取，超出时按相邻章节、段落或页分开处理。局部审核最多追加两次，每次只送仍有问题的段落。补读继续使用计划批准的原文范围与调用预算。`extractionDepth: complete` 和 `minimal` 可使用旧版片段抽取及其派发额度。范围筛选与原文缓存继续生效，见[缓存说明](../../../docs/cookbook/academic-fulltext-budget-cache.zh.md)。

<a id="model-experience"></a>
## Model Experience

### Academic 研究运行

#### What the model sees

候选审核只发送规范学术标题、明确的摘要可用状态、批准主题、去重后的研究问题及范围规则。模型返回范围判断和问题匹配，只在排除或能原样复制时附引文，词项线索由代码计算。`selectCandidateReviews()` 先分配问题覆盖名额，再按词项初排补齐。`candidateReviewMaximumWorks` 默认在初轮和缺口轮之间共用 24 篇审核额度，独立于 Plan 候选上限；`candidateReviewConcurrency` 可设为 1 至 12，默认 12。每次请求审核一篇，乱序返回时按论文本身的标识保存判断。Controller 在判断参与计分前，以版本化 Session 事件持久保存选择、准确请求、结果和已验证判断。Q6 的 `assessment.semanticReview` 区分有效范围判断、模型未知、失败代码和未送审原因；历史评估可以缺少此字段。逐篇证据请求使用批准的范围规则和同一个 Session 已选模型。

#### Token effect

仅选中的合格候选消耗审核调用额度。实际派发后失败计入，派发前取消和输入超限不计入。每篇题名与摘要审核仅尝试一次，受 `candidateReviewMaxTokens` 与 `candidateReviewAttemptTimeoutMs` 限制。固定名单锁定前，候选审核失败时可在剩余额度内核对下一篇。名单锁定后，有全文的论文直接进入逐篇提要和原文审核。写作模型根据审核后的材料组织报告。

#### KV Cache effect

各论文独立请求，不重放 Session 对话。

## Known Limitations and Deferred Work

- 重新评审会建立新的 Brief 身份，不授权继续执行绑定其他 Brief ID 或版本的运行。历史格式 2 的学术日志包含[已发布迁移分类](../../session/session-format-v2-to-v3/src/payload.ts)之外的必需扩展事件。完整导入需要审计这些事件及序号引用的迁移；仅通过批准读取检查不能证明导入兼容。不得从文本推断批准、丢弃必需事件或替换历史 Brief 身份来绕过失败。

<a id="known-limitations-and-deferred-work"></a>

- **已有大体量历史保持不变**——轻量更新避免重复内容相等的候选，包括 Q6 重建为新对象的情况。它们不会压缩历史日志，也不约束频繁候选内容变化的成本。重新打开超大历史时的内存峰值和真实 Web 长时运行验收仍未验证。

- CVF、ACL Anthology 与 PMLR 只搜索 Web 组合配置的目录页；新增会议或论文集只需修改配置。
- 现有 `runStream` 仍是调用方拥有的一次性操作。正式 Web 页面使用归属 Session 的独立后台任务。服务重启后未结算后台任务标为 `interrupted`；从 Q5 检查点恢复是一次显式新操作。跨服务重启自动续跑和检索级重试仍留待后续。
- 混合计数累加已完成查询；中断查询不计入，并在 RetrievalRun 限制中披露。没有已完成混合查询时省略投影。`mergedDuplicates` 为整轮上限应用前的 ingestion 记录数减去不同论文数，不包含重复引用或被截断的记录。核验成功不代表保留为候选或纳入证据。持久化的发现与论文关联仍属于 B-H3。
- 当前每份获批计划都会建立版本 1，其身份由 Session 和获批计划调用共同确定；对已批准 Brief 进行后续版本修订留待后续。

-----

本控制器不发布 invariant 伴随模块，因为投影只是权威 Session 日志的只读派生视图；响应仍来自 Session 与工作流结果，调用时校验检查获批 Plan 和响应关联。

<a id="dev-note"></a>
### 开发备注

参见 [Academic Remote 执行决策](../../../.agents/notes/implemented/architecture/2026-09-16-academic-remote-execution.zh.md)、[明确查询编排决策](../../../.agents/notes/implemented/architecture/2026-09-18-academic-explicit-query-orchestration.zh.md)、[单次调用全文抓取决策](../../../.agents/notes/implemented/architecture/2026-09-20-call-scoped-web-fetch-provider.zh.md)和[证据抽取恢复决策](../../../.agents/notes/implemented/architecture/2026-09-20-academic-evidence-extraction-recovery.zh.md)。
