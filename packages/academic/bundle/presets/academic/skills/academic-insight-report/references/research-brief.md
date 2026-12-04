# 研究计划编写模板（选定方向专题示例）

专题和领域级请求都使用这份版本 10 研究计划。宽泛请求先用 ask_user_question 展示一次可多选的检索方向，每个选项写出中文方向与实际检索短语，接受用户自填、排除的词或委托系统推荐。等用户回答后再出计划。已经给出具体检索词或明确委托推荐时直接出计划。只在批准计划后启动检索。

以下是给系统的编写要求，不要原样放进用户的计划：将用户的日常表达整理成范围明确、能够执行的研究计划。标题、各级标题、说明和正文统一使用简体中文；论文原名、必要缩写可以保留，并用中文解释。计划以具体的中文一级标题开始，例如“RAG 对大模型幻觉影响的研究计划”。将占位提示替换为具体内容或明确假设，不要求用户填写技术字段。

用户审核研究意图、范围、证据要求和检索方式。系统整理检索别名与执行参数。报告的内容、栏目、组织和排版由写作模型根据实际读到的论文决定。计划正文省略交付要求和报告提纲，执行块省略 `reportRequirements`。

用户未特别要求按论文**首次公开日期**界定时间范围时，使用所选论文版本的发表／发布日期（执行块 `publicationWindow.dateBasis: "published"`），并在中文计划中明说这一口径。OpenAlex 的版本发布日期可用于这个口径，却不能证明首次公开日期。只有用户明确要求首次公开时间时才选择 `first_public_release`；若现有学术来源无法核实该日期，先在计划中告知可能导致候选被排除，不得暗中以发表日期代替。已批准计划的时间口径不能在运行时自动改写。

日期政策必须明确：固定截止日期用 `publicationDatePolicy.endMode: "fixed"` 并填写 `publicationWindow.end`；“截至检索时点”用 `run_start` 和 `end: null`；明确不设上限用 `unbounded` 和 `end: null`。使用用户认可的 IANA 时区（中文计划通常为 `Asia/Shanghai`），在可见计划中说明。`run_start` 在研究开始时冻结本地日历日期，恢复和重试沿用原值。不要根据模型记忆填写“今天”。

逐篇日期条件由程序依据结构化窗口执行，不交给内容模型比较日期。`inclusionRuleKinds` 和 `exclusionRuleKinds` 必须与对应规则数组逐项一一对应，取值为 `content` 或 `publication_date`；日期条件与内容条件分成独立条目。新增计划使用执行块版本 10。旧计划的 `end: null` 不能自动解释为“截至今天”，应补充明确政策后重新审核。

提交到 `exit_plan_mode` 的计划由简洁的中文审核正文和完整的系统执行块组成。正文只写会影响研究范围、检索和选文的用户决策，目标为 300 至 600 个中文字符；不逐项解释执行字段。保留且仅保留一个 `academic-research-brief-json` 围栏块，字段名和类型保持不变，所有重要选择与正文一致。不要添加标识、版本或批准字段；宿主从审核记录生成这些信息。

研究问题用于整理检索词和判断候选论文是否相关。批准后合并去重，结合日期、版本和全文入口排序，复用已有的题名和摘要判断。按研究对象与具体机制组合挑选候审论文，逐方向核对摘要能提供的材料，优先补足材料较少的方向。目标默认为 12 篇可读全文，某篇所有可用入口均未取得可读正文时，用下一个空闲名额从本轮合格候选中按序递补，其余论文继续阅读和审核。候选用尽时按实际所得篇数继续。每篇可读全文直接写提要并对照原文审核。

## 研究目标

用一两句话说明研究主题、用户希望弄清的问题以及报告面向谁。必要的专业缩写用中文解释。

## 核心问题

列出通常三至五个能由论文回答的自然语言问题。不要列英文检索词或候选初筛词项。

## 研究范围

说明时间范围及使用发表日期还是首次公开日期，接受哪些论文版本（预印本、录用稿、正式发表版本），重要的纳入或排除限制，用户资料、所需证据等级和约需分析的论文数量。用户明确指定来源时说明该选择；否则说明从学术数据库检索、合并去重并精读入选论文，不列内部字段。

领域级请求须写明“原需求为领域级”，并将本轮交付明确命名为“专题”或“选定方向”，不能沿用全领域报告的承诺。根据用户请求拟定方向，把本轮深入、仅作概览和不作系统覆盖的已知方向逐项写在下面三个小节；后者是示例，不宣称穷尽领域。专题级请求也保留这三个小节，空类别写“无”。执行块 `scopeDecision` 的每个方向必须逐字出现在对应小节。一轮可以包含多组各自聚焦的搜索词。在同一份计划里说明本轮能够研究的范围，供用户确认或调整。

### 本轮深入研究

<本轮深入的方向>

### 仅作概览

无

### 不作系统覆盖

<本轮不作系统覆盖的已知方向>

## 执行方式

在可读计划列出本轮采用的搜索词，简述检索、选文、全文阅读和审核。把用户选择和自填的词落实到对应的研究问题及 searchPlan.query，保留术语和限定条件，排除用户拒绝的方向。别名可以补充，多个独立方向分别发出查询。按系统推荐执行时，将推荐词列给用户审批。

## 待确认事项

只列需要用户决定且会实质改变结果的选择。没有则写“没有必须补充的选择，可以开始”。其余合理假设由系统提出并在相应正文处说明。

## 系统执行信息

这一部分由系统根据上述计划生成。范围、预计论文数量与逐篇选文条件应与中文计划一致。

系统根据批准问题整理 `candidateScreening`：每个问题至少有一组可在论文标题、学术来源摘要或关键词中寻找的中英文同义词；方法和证据各至少有一组线索。线索用于候选优先级，不代表论文满足纳入规则或已有可引用证据。`searchPlan` 的每条查询关联其服务的问题，覆盖全部问题，聚焦一个方向，所有不同的查询在同一轮执行；每个深入方向的准确标签须出现在至少一条查询的 `purpose` 中。查询只用于发现候选，不能替代时间、版本与逐篇纳入判断。`scopeDecision` 记录原请求广度与可读计划相同的方向取舍；`domain` 必须列出至少一个不作系统覆盖的已知方向，计划标题和执行主题都需标明“专题”或“选定方向”。上述内部词项和查询关联保留在执行块，不增加用户未审核的研究方向。

`candidateScreening` 的每个内部数组表示同一个概念的备选表达，任一别名命中即可；中英文译名必须分别保存，例如 `["planning", "规划"]`，不得拼成 `"planning 规划"` 或 `"planning（规划）"`。保留 `"tool use"`、`"reinforcement learning"` 等完整英文短语，不按空格拆词。不同概念只有确需在同一标题或摘要中同时出现时才分成多个概念组；例如 `[["agent", "智能体"], ["planning", "规划"]]` 要求智能体与规划同时命中。方法和证据的不同组提供各自线索。不要把多种可选研究方向误写为问题必须同时满足的概念；不要把英文术语与中文注释拼成一个别名。这些词项由系统编写和校验，不要求用户理解或修改。

各研究主题的每个查询都使用 `academic` 渠道，默认在 OpenAlex、arXiv、DBLP 和 USENIX 检索，合并去重后选文。用户明确指定来源时，按指定范围填写。DBLP 侧重计算机科学文献，USENIX 提供其会议论文；其他学科仍会查询这两个来源，可能没有匹配结果。部署明确启用了学术站内直检时，可使用获批的站内来源。执行块将 `verificationProviders` 填为空数组，`maximumWebDiscoveryResults` 与 `maximumReferenceVerifications` 均填 0。全文按入选论文的出版方或开放获取地址读取。

`stopConditions.maximumElapsedMinutes` 默认填 `null`，也可省略。只有用户明确指定调查的运行时长时才填正整数分钟，并在可读计划中写明。论文发表时间范围只决定哪些论文符合条件。

以下约束仅供系统填写执行块，不要复制进用户计划正文：`includedWorkTypes` 只允许 `preprint`、`accepted_manuscript`、`version_of_record`，分别对应预印本、录用稿、正式发表版本，不表示会议或期刊分类。`allowPreprints: false` 优先排除预印本。选文上限 maximumIncludedWorks 默认 12，用户要求更少时按较小值。本轮合格候选均可参与排序和递补。只有用户明确另设候选预算时才填写 maximumCandidateWorks，其余计划省略该字段。不得承诺系统没有可靠字段支持的严格会议／期刊筛选，不得悄悄修改已经批准的范围。

`inclusionRules` 和 `exclusionRules` 只记录逐篇规则：每条规则必须能够根据一篇候选论文及其已核验来源独立判断，并应用于每一篇候选。需要多篇论文共同满足的组合目标，例如“至少纳入一篇指定基准论文”“整体覆盖多个领域、任务或方法路线”“兼顾实证论文与综述”，不得写入这两个数组；应将其拆成研究问题和对应检索方向，用这些方向选择相关论文。例如，“论文直接研究 RAG 幻觉或回答忠实性”可以是逐篇纳入条件；“整体覆盖 RAGTruth、HaluEval 或 GaRAGe”属于文献组合覆盖目标。

```academic-research-brief-json
{
  "schemaVersion": 10,
  "topic": "<中文研究主题：选定方向专题>",
  "aliases": ["<系统整理的检索别名>"],
  "questions": ["<中文研究问题>"],
  "scopeDecision": {
    "requestedBreadth": "domain",
    "deepDiveDirections": ["<本轮深入的方向>"],
    "overviewDirections": [],
    "notSystematicallyCovered": ["<本轮不作系统覆盖的已知方向>"]
  },
  "searchPlan": [
    {
      "query": "<系统根据研究问题整理的检索表达>",
      "purpose": "<本轮深入的方向>：<该检索方向的中文说明>",
      "questions": ["<中文研究问题>"],
      "retrieval": {
        "channels": ["academic"],
        "academicProviders": ["openalex", "arxiv", "dblp", "usenix"],
        "verificationProviders": [],
        "maximumWebDiscoveryResults": 0,
        "maximumReferenceVerifications": 0
      }
    }
  ],
  "candidateScreening": {
    "questions": [
      { "question": "<中文研究问题>", "concepts": [["<论文内容中的对应术语或同义表达>"]] }
    ],
    "methods": [["<方法线索及其同义表达>"]],
    "evidence": [["<实验或评估线索及其同义表达>"]],
    "contributions": []
  },
  "publicationWindow": {
    "start": { "iso": "2020", "precision": "year" },
    "end": null,
    "dateBasis": "published"
  },
  "publicationDatePolicy": {
    "endMode": "run_start",
    "timeZone": "Asia/Shanghai",
    "inclusionRuleKinds": ["content"],
    "exclusionRuleKinds": ["content"]
  },
  "includedWorkTypes": ["preprint", "accepted_manuscript", "version_of_record"],
  "inclusionRules": ["<每篇候选论文都必须满足、可由该论文独立判断的中文纳入条件>"],
  "exclusionRules": ["<可根据单篇候选论文独立判断的中文排除条件>"],
  "evidenceRequirements": {
    "minimumEvidenceLevel": "fulltext",
    "requireLocatableEvidence": true,
    "allowPreprints": true
  },
  "targetAudience": "<目标读者>",
  "stopConditions": {
    "maximumSearchRounds": 1,
    "maximumIncludedWorks": 12,
    "maximumElapsedMinutes": null
  },
  "assumptions": ["<已在可读计划中说明的假设>"]
}
```
