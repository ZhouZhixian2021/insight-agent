[跳至报告正文](<#findings>) 

芯片验证 · 形式化方法

2026 年 12 月 1 日资料截至本轮检索

RISC-V Formal Verification · 2026

# RISC-V 形式化验证 2026证明变大了，边界在哪里？

2026 年公开材料里，最硬的数字集中在三条线：Chisel 参考模型加有界模型检查，在三个处理器上找到 7 个此前未知的 ISA 缺陷；ALU 多项式形式验证把位宽推到 128 位，37 条指令总计 3,683 秒；向量密码实现借助模块化与手工不变量，把 1 小时超时的证明做成无界，整体提速 2.7 倍[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。 但三者证明的对象、义务和口径不同，不能合成一个“验证能力”排名。

调查范围：2026 年公开发表的 RISC-V 形式化验证研究、基准与工程报告；覆盖 ISA 模型、处理器 RTL、工具链与工程集成，不限定具体核心实现。2017–2025 年材料仅作历史对照，不用于证明 2026 年现状。

三条线，三种证明义务

7 

**个未知 ISA 缺陷**

3 个处理器；BMC ≤40 步，24 小时超时[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)

128 

**位 ALU 形式验证**

37 条 RV32I ALU 相关指令；总计 3,683.16 秒[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)

2.7× 

**向量密码证明提速**

模块化加不变量；单模块最高 6.25×[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)

三个数字不能相加：它们分别来自完整度不同的处理器 BMC、单周期组合 ALU，以及一个向量密码单元的无界等价证明。

报告目录

 [先看结论](<#findings>) [三条硬数据](<#evidence>) [口径为什么对不上](<#metrics>) [路线怎么选](<#routes>) [2026 年的进步](<#change>) [还缺什么](<#gaps>) [资料来源](<#sources>)  

## 先看结论：三种“证明”不能合成一个分数

把 2026 年的材料放在一起，最值得记住的不是某一个工具的排名，而是三条互相不可替代的证据线：处理器级的有界模型检查、ALU 级的多项式形式验证、以及密码单元的无界等价证明。它们分别回答了不同的问题，也分别留下了不同的缺口。

- **处理器级：**χRVFormal 在 riscv-mini、NutShell、BOOM 上找到 7 个未知 ISA 缺陷，15 个注入缺陷全部发现；但主实验是 BMC，最大 40 步、24 小时超时，乱序加虚拟内存不在覆盖范围[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。
 - **ALU 级：**PFV 把 MicroRV32 ALU 推到 64/128 位，37 条 RV32I ALU 相关指令在 128 位下总计 3,683.16 秒；但这是单周期组合 ALU，不是完整处理器，复杂度表述还有内部冲突[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)。
 - **单元级：**Marian 向量密码通过模块化加手工不变量拿到无界证明，整体 2.7 倍、最高 6.25 倍；代价是 38 个候选不变量、63 次实验、约 64 小时，且只覆盖 crypto unit[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。
 - **证据层：**覆盖率、TAR、proof convergence、无界证明经常被混用；Sail/Isla、Kami、Isabelle 在本次 2026 材料中没有可比的实测规模，第三方复现也稀少[\[4\]](<https://arxiv.org/abs/2609.10057v1>)[\[5\]](<https://formalverification.online/guides/formal-verification-risc-v.html>)[\[6\]](<https://adam.chlipala.net/papers/KamiICFP17/>)[\[7\]](<https://arxiv.org/abs/2605.04933v2>)。

这四条合起来，构成了 2026 年最值得读者带走的一句话：**形式化验证的进步是真实的，但它是分层的；问“能不能证明”之前，先问“证明的是哪一层、在什么界内、依赖什么假设”。**

## 三条硬数据，三种证明义务

先看四条可核对的工作线。表中并列事实，不把不同证明义务合成一个分数；每一行的“不能据此推出”与数字同样重要。

表 1：2026 年三条硬件/单元数据线，加一条 AI 辅助线。对象不同，时间与覆盖不可直接横比[1][2][3][4]。

| 工作 | 对象与抽象 | 公开覆盖 / 规模 | 时间与环境 | 不能据此推出 |
| --- | --- | --- | --- | --- |
| χRVFormal JSA 175 (2026) | Chisel 参考模型 + BMC；riscv-mini、NutShell、BOOM | 3 个 DUT；7 个未知 ISA 缺陷；15/15 注入缺陷；约 20% 官方 ISA 指令；4,609 行 Chisel | BMC ≤40 步、24 小时超时；24 核 i9-13980HX、64GB；Boolector/Pono/SMTBMC | 不是无界证明；乱序加虚拟内存未覆盖；参考模型与同步机制未形式证明；无第三方复现[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>) |
| PFV ALU 2026 论文 PDF | 单周期组合 ALU；MicroRV32；32/64/128 位 | 37 条 RV32I ALU 相关指令；逐指令组合等价检查；无属性数或覆盖率百分比 | 总 611.97 / 1,263.10 / 3,683.16 秒；单条最大 511.80 秒；Ryzen 7 PRO 5850U、42GB；Yosys/CaDiCaL/htd | 不是完整 CPU；无流水线、时序、异常；64/128 位是扩展 ALU，不是原生核；复杂度表述有冲突[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>) |
| Marian DAC’26 | RTL 对 Spike C++ 的顺序等价；向量密码单元 | 2 个实现；主性质；38 个候选不变量；无覆盖率百分比 | 全 crypto unit 1 小时超时；模块化后 1,273 / 1,516 / 12 秒；Xeon 60 核、1.25TB；Jasper 24.09 | 只覆盖 crypto unit；Ara 未验证；手工不变量；输入与公平性假设；无第三方复现[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>) |
| AutoTrans arXiv 2026 | LLM 翻译安全断言 + JasperGold FPV 门禁；NS31A→IBEX | 78% 自动 TAR；人工精炼后 100%；断言总数未报告 | 未报告耗时、硬件、JasperGold 版本 | TAR 不是覆盖率；100% 依赖人工；无 raw LLM 基线或失败率；摘要页信息有限[\[4\]](<https://arxiv.org/abs/2609.10057v1>) |

### 处理器级：χRVFormal 的 7 个 bug，价值在“验证点”

JSA 2026 的 χRVFormal 用 Chisel 参考模型和 BMC 检查三个处理器：riscv-mini（RV32I，3 级顺序）、NutShell（RV64IMACZicsr，9 级顺序，支持 M/S/U、Sv39）、BOOM（RV64IMACZicsr，双发射乱序，7 级）。参考模型覆盖官方 20250508 手册约 20% 指令，全部 4,609 行 Chisel；主实验 BMC 最大 40 步、24 小时超时，硬件为 24 核 i9-13980HX、64GB，求解器为 Boolector、Pono、SMTBMC[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。

最值得看的是它找到的 bug 类型。R:E1 是 riscv-mini 对 BLTU 条件分支不做目标地址非对齐检查，只检查 JAL 等跳转；BMC 第 4 步、0.52 秒给出反例。R:E2 是 store 非对齐异常后，后续 store 仍部分执行并向内存发写请求；因为 riscv-formal 只在指令提交时查一致性，被冲刷的指令没有提交，所以漏掉；χRVFormal 在内存读写请求发生时检查，才看见它[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。

NutShell 的 5 个 bug 则落在特权与虚拟内存：连续两条 SRET 缺少特权检查、Sv39 物理地址位宽只有 32 位、super-page 检查缺失、PTE 的 X/W/R/V 组合遗漏；其中 N:E4/N:E5 的 BMC 时间分别达到 97 分 31 秒和 67 分 11 秒[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。 这说明“覆盖”不只是指令条数：验证点放在提交级还是内存请求级，决定了能否看见被冲刷指令的副作用；有没有特权/VM 模型，决定了能否看见 SRET 和页表角落。

表 2：注入缺陷的平均首次报告时间，取自作者表 8 的均值。是“到发现 bug 的时间”，不是完整证明时间[1]。

| 处理器 | χRVFormal ActionCheck | riscv-formal | 读法 |
| --- | --- | --- | --- |
| riscv-mini | 13.65 秒 / 4 步 | 3.10 秒 / 4 步 | χRVFormal 约慢 4.4 倍 |
| NutShell | 98.61 秒 / 10 步 | 96.89 秒 / 10 步 | 基本相当 |
| BOOM | 1,953.08 秒 / 20 步 | 22,855.13 秒 / 20 步 | χRVFormal 约快 11.7 倍 |

这张表解释了为什么“三个数量级”不能直接当结论：χRVFormal 在 riscv-mini 上比 riscv-formal 慢，在 NutShell 上基本相当，在 BOOM 上才明显更快。作者在选定 bug 上与 KLEE 符号执行比较：R:E1 为 58 分 39 秒对 0.52 秒，注入 #3/#4 为 85 分 59 秒、1356 分 10 秒对 10.58、10.95 秒；这些是特定案例，不是所有任务的恒定倍率[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。 博客公告写“三个数量级”，全文数据则要求读者把对象、案例和基线一起读[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[8\]](<https://versys.ios.ac.cn/blog/JSA26/>)。

边界同样明确：参考模型本身没有形式证明，只用 114 个 riscv-tests 用例和人工审计验证；同步机制只靠人工检查不匹配；BOOM 的乱序加虚拟内存不在当前同步范围；商业 FormalISA 和 OneSpin 因不公开未比较；BMC 只到 40 步，PDR/k-induction 在 24 小时内没有完成[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。 因此，7 个 bug 是真实工程价值，但不能外推为“处理器已被完整证明”。

### ALU 级：PFV 把位宽推到 128 位，但没有把处理器一起推过去

P2 的路线相反：不追求处理器级，而是把 ALU 的功能等价做成可扩展的多项式验证。对象是 MicroRV32 的单周期组合 ALU，只覆盖 RV32I 中 37 条与 ALU 相关的指令；每条指令用三元模拟提取 AIG，与 Ariths-Gen 参考 AIG 做 miter，再经 Tseitin 转 CNF，用 CaDiCaL 做组合等价检查；treewidth 分解用 htd，数据存 PostgreSQL，工具用 Python 串起来。硬件是 Ryzen 7 PRO 5850U、42GB[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)。

结果：32/64/128 位总时间分别为 611.97、1,263.10、3,683.16 秒；128 位下单条最慢是 BGE 的 511.80 秒，整组实验峰值内存 4,328MB（JAL128）。按指令组拆，成本主要不在“算术”，而在比较和移位：

表 3：128 位 MicroRV32 ALU 的时间分布，按作者表 V 的指令组总和计算。占比为本文换算，条件相同才可比[2]。

| 指令组 | 128 位总时间（秒） | 占比 |
| --- | --- | --- |
| 比较 | 1,930.69 | 约 52.4% |
| 移位 | 1,294.68 | 约 35.1% |
| 算术 | 453.86 | 约 12.3% |
| 逻辑 | 3.93 | 约 0.1% |
| 合计 | 3,683.16 | 100% |

作者说所有指令在 128 位下仍低于 10 分钟，这是指单条；表 V 的总和是 3,683.16 秒，约 61.4 分钟。这个区分很重要，否则会把“单条低于 10 分钟”误读成“整组低于 10 分钟[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)”。

复杂度也有内部张力：论文把算术、比较、移位写成 O(n²)，但表 I 的 cutwidth 在 32/64/128 位为 12/14/16；若严格套 O(n·2CW)，2CW 随 n 呈二次增长，整体会更快，而不是 O(n²)。表 III 的 treewidth 也不单调，SLTIU32 的 TW=9 高于 SLTIU64 的 8[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)。 这不是说实验数字无效，而是说“多项式”是作者的分析上界，不能被表里的三个点独立证明。

另一个限制：MicroRV32 原生只有 32 位；64/128 位版本是作者扩展操作数、输出和内部寄存器导出的，不是原生 RV64/RV128 核；验证范围不含流水线、控制、存储层级、异常/中断[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)。 因此，它回答的是“ALU 功能等价能否随位宽扩展”，不是“128 位处理器是否被证明正确”。换到 Ibex ALU，算术组 32/64/128 位总时间为 7.88/15.33/30.42 秒，CW 恒为 5，呈线性；作者明确警告这只是算术组的初步扩展，不能推广到 Ibex 其余指令或一般 ALU[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)。 同一套 PFV 方法的效果高度依赖 ALU 结构，而不是只看位宽。

把时间轴拉长，P18（文件名指向 DATE 2024，正文未直接标注会议年份）曾对 32 位、非流水、单指令在途的 MicroRV32 做作者所称的“完整处理器”PFV：RV32I，覆盖 Fetch/Decode/Extension/Execute/Control，32 位下 ALU PFV 14.99ms、DEU 3.51ms、Fetch 0.44ms、Control 2.6ms[\[9\]](<https://agra.informatik.uni-bremen.de/doc/konf/DATE2024_LW.pdf>)。 2026 年的 P2 把位宽推到 128 位，但对象缩到 ALU；这是“宽度换范围”的进步，不是同一对象的全面升级。把两者放在一张表里比毫秒和秒，会得出错误结论。

### 单元级：Marian 的无界证明，不是免费的

P23 是 DAC 2026 的论文，验证对象是 RISC-V 向量密码扩展的开源实现 Marian。它用 Jasper C2RTL 把 Marian RTL 与 Spike 的 C++ 模型做顺序等价，主性质是：给两者相同输入，当 Marian 指示计算完成时，crypto unit 输出与 Spike 相等；再用 SVA、模块化和手工不变量把证明推到无界[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。

结果：整个 crypto unit 一起证时，1 小时超时，最多到 8 个周期；加不变量到 16 个周期；按阶段拆成 operand collection、execution、writeback 后，三个阶段都无界，时间分别为 1,273/6,350/12 秒；再把 execution 拆细，为 1,273/4,676/12 秒；再加不变量，为 1,273/1,516/12 秒。整体从约 7,635 秒降到约 2,801 秒，约 2.7 倍；单模块最高是 SM4 的 3,168→507 秒，约 6.25 倍[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。

不变量不是越多越好。作者手工找 38 个候选不变量、分 6 组，做 63 个实验、每实验 1 小时超时，总运行约 64 小时；计数器和握手类不变量影响最大，而不是位宽最大的数据类信号；FSM 自身证明最快，但对其他不变量证明界的帮助不是最大；Pipeline 组几乎没有成功[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。 表 2 里 DC 组还有一处口径不一致：M2 为 1%，M3 却为 ∞；原文没有解释，引用时不能把它当成干净的排序。

证明过程中还发现 Marian 与 Spike 在 SM4 指令上不匹配；作者先怀疑 Spike，最终认定是已批准的向量密码规范对 SM4 端序定义不清，并给出 RISC-V ISA manual issue 2615、Spike issue 1994；材料中没有 RISC-V 国际组织的独立确认[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。 这说明形式化不仅能抓 RTL bug，也能把“规范歧义”暴露出来，但后者需要标准社区的确认，不能直接算设计缺陷。

限制：只验证 crypto unit，Ara 本身不在范围；输入合法性、10 周期公平性、从复位开始等假设；手工不变量有工程成本；没有覆盖率百分比；只覆盖两个实现（Marian 和 VCRYPTU 的 SHA-256 子扩展）；没有第三方复现或 CI[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。

### AI 辅助：三个数字，三种层级

AI 辅助是 2026 年新增变量，但当前数字更像“工程吞吐”而不是“验证覆盖”。AutoTrans 用 Deepseek V4 把 NS31A 的安全断言迁移到 IBEX，78% 自动接受率、人工精炼后 100%；但 TAR 不是覆盖率，摘要没有给断言总数、耗时、JasperGold 版本或 raw LLM 基线[\[4\]](<https://arxiv.org/abs/2609.10057v1>)。 SER 的 micro-update models 在 RISC-V 处理器上报告 2–21× 验证加速，但没有基线、处理器型号、工具版本、覆盖率或是否计入求解器时间[\[10\]](<https://www2.eecs.berkeley.edu/Pubs/TechRpts/2026/EECS-2026-170.html>)。 LLM4Ind 在索引页称比 SOTA SMT/CHC 多解决约 25% 的证明任务，但没有绝对任务数、超时和求解器版本[\[11\]](<https://github.com/iscas-tis/chisel-formal-verification>)。

Anthropic/Theorem 的 239 个入口、123 个库是软件二进制证明，不是处理器 RTL；公开仓库 90 个入口、32 个库，Rocq 9.2.0 检查，179 个已证明 halts 陈述，说明规模，但不证明硬件[\[12\]](<https://alpinumconsulting.com/blogs/verification/ai-formal-verification-riscv-software-anthropic-theorem/>)。 这些数字可以用来评估“AI 是否能减少人工”，不能用来回答“处理器是否被完整验证”。

## 口径为什么对不上：四个词，四种东西

把三条线放在一起，最容易犯的错是拿“覆盖率”当统一货币。2026 年材料里的覆盖率、时间、抽象层次和复现条件，至少存在四层差异。

表 4：同一个词，不同口径。表中只列含义差异，不评价哪条路线“更强[1][2][3][4][12]”。

| 口径 | 材料里的实际含义 | 不能怎么用 |
| --- | --- | --- |
| 覆盖率 | P2：每条指令 AIG 对所有输入做 CEC，称 complete design coverage，但无属性数或覆盖率百分比；P13：约 20% 官方 ISA 指令，是参考模型的指令覆盖；P23：主性质加不变量，无覆盖率百分比；P3：TAR 是翻译接受率，不是覆盖率。 | 不能把 TAR、指令覆盖、代码覆盖、证明完成率混为一个百分比。 |
| 时间 | P2：含 BDD 构建、参考 BDD、等价检查，PSIM 另列；P13：到发现 bug 的 BMC 时间，受 40 步界和 24 小时超时影响；P23：无界证明时间，经过模块化，1 小时与 3 分钟超时不同；P5/P10：厂商时间，缺硬件与版本。 | 不能直接横比秒数；不能把“到 bug 时间”当“完整证明时间”。 |
| 抽象层次 | P2：单周期组合 ALU；P18：32 位非流水完整处理器；P13：三个真实处理器但 BMC 有界；P23：crypto unit 的无界等价；P20：RISC-V 二进制在 LPS 模型中的软件证明。 | 不能排“谁更强”；不同层承担不同证明义务。 |
| 复现 | P13：riscv-mini 的 bug 报 GitHub issues 71/72，NutShell 的 bug 由设计者确认（作者陈述）；P23：脚本开源但无第三方复现；P2/P3/P9：无第三方或 CI；P20：90/32 是公开子集，不是 239 项的独立复现。 | 没有第三方复现，就不能称“独立验证”或“行业基准”。 |

这张表解释了一个常见误读：P13 的 7 个 bug、P2 的 3,683 秒、P23 的 2.7 倍，经常被放在同一张“形式化能力”图里，但它们不是同一种证明。P13 是 BMC 在 40 步内找到反例；P2 是单条指令的组合等价；P23 是模块化后的无界证明。把它们相加或取平均，等于把“找到反例”“证明一条 ALU 指令”和“证明一个 crypto unit”混为一谈[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。

统计口径的不一致还体现在细节：P2 的 ADD opcode 在正文写 011011，Listing 2 写 0110011；论文把算术复杂度写成 O(n²)，但 CW 随位宽从 12/14/16 增长，严格套公式会得到更快的增长；表 V 总和 3,683.16 秒，而“所有指令低于 10 分钟”只对单条成立。P23 表 2 的 DC 组 M2=1%、M3=∞，原文没有解释。P13 的“三个数量级”是博客/选定案例口径，全文表 8 对 riscv-formal 并非普遍成立[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)[\[8\]](<https://versys.ios.ac.cn/blog/JSA26/>)。 这些不是吹毛求疵：它们直接影响读者能否把数字写进采购或立项材料。

**判断规则：**看到“覆盖率”先问定义；看到“小时/秒”先问边界；看到“完整证明”先问有界还是无界；看到“AI 提升”先问验收口径和人工介入。四项缺一项，数字就只能当线索，不能当结论。

## 路线怎么选：先定证明义务，再选工具

如果把“形式化”当成一种工具，路线选择会变成参数比较；更有用的问法是：你要证明的是 ISA 合规、微架构性质、密码单元等价，还是软件二进制在模型中的行为？对象不同，路线和代价完全不同。

表 5：2026 年材料能确认的路线差异。空白处表示本轮材料没有可核实的 2026 实测，不是“该路线没有能力[1][3][4][5][6][7][10][13][14][15]”。

| 路线 | 2026 材料能确认的强项 | 主要代价 / 边界 | 适合场景 |
| --- | --- | --- | --- |
| riscv-formal / SymbiYosys | 开源、RVFI 接口清楚；指令、PC、寄存器、因果、活性、唯一性、故障、总线、CSR 等检查；默认 BMC，可切 prove；支持 RV32/64I、C、M、B、Zicsr 等模块。 | 要写 wrapper、RVFI 连接、checks.cfg；默认 ISA 组合有限，新组合要改 generate.py；项目仍标 work in progress，不支持 out-of-tree 生成；无特权/VM；会漏掉被冲刷指令的副作用。 | 开源 RV32/64I 核的 ISA 合规回归、CI 门禁、教学与快速原型。 |
| Chisel 参考模型 + BMC（χRVFormal） | 在 Chisel 高层构造参考模型、同步与断言；支持 M/S/U、Sv39；三个真实 DUT 上找到 7 个未知 bug；与 riscv-formal、KLEE 有对照。 | BMC ≤40 步；参考模型和同步机制未形式证明；乱序加虚拟内存未覆盖；4,609 行参考模型、3 名研究生、约 200 commits；无第三方复现。 | Rocket Chip / Chisel 生态；需要特权或虚拟内存；能接受有界证明的 bug hunting。 |
| Sail / Isla | Sail 是 RISC-V 官方可执行 ISA 规范与“黄金参考”，可生成模拟器和定理证明器定义；P13 把 riscv-sail 列为参考模型。 | 不是开箱即用的 RTL 验证器；Isla 在本次 2026 材料中没有实测规模或耗时；Sail 尚不支持向量密码，P23 因此改用 Spike；仍需与 RTL 做同步/等价。 | ISA 语义、测试 oracle、编译器与软件证明、跨工具共享规范。 |
| Kami / Coq / Rocq / Isabelle | Kami 是 Coq 库，2017 年案例覆盖缓存一致多核与 RISC-V 基本整数流水线；P1 用 Rocq ITree 做 ISA 语义与编译器—硬件跨层验证；P20 展示 Rocq 在软件二进制证明上的规模。 | 表达力强但自动化低、证明工程重；Kami 没有 2026 实测数字；P1 摘要页没有覆盖/耗时/工具版本；P20 不是处理器 RTL；本次材料没有 2026 年 Isabelle 实测。 | 架构级性质、跨层契约、高保障组件；不适合作为快速 bug hunting 的唯一手段。 |
| Jasper C2RTL + SVA / 不变量 | Marian 上把 1 小时超时的 crypto unit 证明推到无界；整体 2.7×、单模块最高 6.25×；ST 的 STRV2.4 案例用 riscv-formal/JasperGold 找到 x0 旁路和活性反例。 | 手工不变量；1.25TB RAM、60 核；许可证与工具版本绑定；ST 案例没有日期、版本、耗时、覆盖率；只覆盖 crypto unit 或特定核。 | 密码、总线、CSR 等高风险块的签核级证明；有正式验证专家的团队。 |
| 轻量 z3 / pypcode + AI 辅助 | Knuckledragger 对 RV32 memcpy 做有界检查与双模拟，能给出具体反例；AutoTrans 78%/100% TAR；SER 2–21×；LLM4Ind 约 25% 更多证明任务。 | 用户要写高层状态机；BMC 有界；TAR/接受率不是覆盖率；SER/LLM4Ind 缺基线、绝对任务数、硬件与复现；AI 输出仍需门禁与人工审查。 | 代码片段、编译器输出、断言迁移、引理/不变量建议；不能替代整核合规。 |

**开源基线：**riscv-formal 的优点是接口清楚、可进 CI；缺点是覆盖有限和集成成本。P16 列出指令、PC、寄存器、因果、活性、唯一性、故障、总线、CSR 等检查，默认 BMC，可切 prove；支持 rv32i/rv64i 2.1、c 2.0、m 2.0、Zicsr 2.0、b 1.0 等，但默认组合有限，新组合要改 generate.py；页面仍标 work in progress，且不支持 out-of-tree 生成[\[13\]](<https://github.com/YosysHQ/riscv-formal>)[\[14\]](<https://yosyshq.readthedocs.io/projects/riscv-formal/en/latest/procedure.html>)[\[16\]](<https://github.com/Michael-YG/riscv-formal?search=1>)。 对想快速做 RV32/64I 合规回归的团队，这是最低门槛的起点；对需要特权/VM 的核，必须外挂块级 FPV 或换路线[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。

**Chisel 路线：**χRVFormal 把参考模型、同步、断言都放在 Chisel 生态，支持 M/S/U/Sv39，三个 DUT 的实测最完整；代价是 4,609 行参考模型、3 名研究生、约 200 commits、BMC 40 步、乱序加虚拟内存未覆盖[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[11\]](<https://github.com/iscas-tis/chisel-formal-verification>)。 它适合 Rocket Chip/Chisel 团队，尤其是需要特权/VM 的核；但不要把“找到 7 个 bug”当成“完整证明”。

**规范与定理证明：**Sail 是官方可执行 ISA 规范与黄金参考，能生成模拟器和定理证明器定义；P13 只把 riscv-sail 当参考模型，没有用 Isla；P23 明确说 Sail 尚不支持向量密码，所以改用 Spike[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)[\[5\]](<https://formalverification.online/guides/formal-verification-risc-v.html>)[\[17\]](<https://github.com/riscvarchive/ISA_Formal_Spec_Public_Review>)。 Kami 是 Coq 库，2017 年的案例覆盖缓存一致多核加 RISC-V 基本整数流水线，但没有 2026 实测；P1 的 Rocq ITree 语义试图连接编译器和硬件，有三个案例，但没有覆盖/耗时数字；P20 的 Rocq 证明是软件二进制层，不是处理器 RTL[\[6\]](<https://adam.chlipala.net/papers/KamiICFP17/>)[\[7\]](<https://arxiv.org/abs/2605.04933v2>)[\[12\]](<https://alpinumconsulting.com/blogs/verification/ai-formal-verification-riscv-software-anthropic-theorem/>)。 这条线的强项是表达力和跨层契约，弱项是自动化和工程投入；本次材料没有 2026 年 Isabelle 的实测。

**切换代价：**从 riscv-formal 换到 Chisel 路线，不是换一个命令：要重建参考模型、同步机制和断言生成；χRVFormal 的参考模型本身 4,609 行 Chisel，团队 3 名研究生、约 200 commits，且参考模型/同步未形式证明[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。 从 RTL 验证换到 Coq/Rocq，表达力上升，但自动化下降；2019 年厂商文章就指出，让习惯 Verilog/VHDL 的设计者使用 Coq/Bluespec 需要大量投入和基本 Coq 理解[\[18\]](<https://www.axiomise.com/risc-v-formal-verification/>)。 从开源换到商用 C2RTL，则要接受许可证、1.25TB 级内存和手工不变量[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。 这些代价在选型时比“支持多少条指令”更决定项目能否落地。

## 2026 年比过去多了什么，旧说法还缺什么

### 可核实的进步

- **处理器级：**2026 年的公开表比 2019 年厂商“2 小时完整证明”的声明多了对象、条件和对照：3 个 DUT、7 个未知 bug、15/15 注入、与 riscv-formal/KLEE 的并排数据；bug 类型覆盖被冲刷 store、SRET 特权、Sv39 页表角落[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[19\]](<https://crvf2019.github.io/pdf/13.pdf>)。
 - **位宽：**从 32 位非流水完整处理器 PFV（P18）走到 128 位 ALU、37 条指令、逐条时间；但范围从整机缩到 ALU，不能算同一对象的全面升级[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[9\]](<https://agra.informatik.uni-bremen.de/doc/konf/DATE2024_LW.pdf>)。
 - **无界：**从“1 小时超时”到模块化加不变量后的无界证明，2.7× 整体、6.25× 单模块；同时暴露 SM4 规范歧义[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)。
 - **AI 与跨层：**AutoTrans 78%/100% TAR；SER 2–21×；Anthropic/Theorem 239/123 软件入口、90/32 公开、Rocq 9.2.0、179 个 halts；P1 的 Rocq ITree 把编译器 IR 与硬件放进同一框架，但无规模/耗时[\[4\]](<https://arxiv.org/abs/2609.10057v1>)[\[7\]](<https://arxiv.org/abs/2605.04933v2>)[\[10\]](<https://www2.eecs.berkeley.edu/Pubs/TechRpts/2026/EECS-2026-170.html>)[\[12\]](<https://alpinumconsulting.com/blogs/verification/ai-formal-verification-riscv-software-anthropic-theorem/>)。

### 仍被引用，但缺少公开数据的旧说法

- **OneSpin，2019：**称设置少于 1 周、完整核心 2 小时、共报告 13 个问题；没有硬件、OneSpin 360 版本、属性数或覆盖率定义，也没有第三方复现[\[19\]](<https://crvf2019.github.io/pdf/13.pdf>)。
 - **Axiomise，2019/2023：**称在 PULP RV32IC 核上发现 66 个 bug、部分工具约 72 小时、超过 99% proof convergence；没有覆盖率数值、属性总数、工具版本或主机硬件[\[18\]](<https://www.axiomise.com/risc-v-formal-verification/>)。
 - **LUBIS EDA，2025：**RISC-V International 网站上的案例博客称基于 IBEX 的 32 位 I 核、4 种形式化工具、捕获 2 个新 bug，并出现“100% 无 bug”表述；没有工具名称、属性数量、运行平台、求解时间或 CI 日志[\[20\]](<https://riscv.org/blog/from-simulation-bottlenecks-to-formal-confidence-leveraging-formal-for-exhaustive-risc-v-verification/>)。

这些数字不是不能用，而是只能当历史厂商声明。它们说明工程界早就在做形式化，但不能当作 2026 年的基准；更不能把“2 小时”“72 小时”“100% 无 bug”“>99% convergence”直接拼成一张跨年代能力曲线[\[18\]](<https://www.axiomise.com/risc-v-formal-verification/>)[\[19\]](<https://crvf2019.github.io/pdf/13.pdf>)[\[20\]](<https://riscv.org/blog/from-simulation-bottlenecks-to-formal-confidence-leveraging-formal-for-exhaustive-risc-v-verification/>)。

**最容易被过度引用的一个说法：**“三个数量级”。在 χRVFormal 的材料里，它主要出现在与 KLEE 符号执行的选定 bug 对照中；对 riscv-formal，riscv-mini 上 χRVFormal 反而更慢，NutShell 上相当，BOOM 上才明显更快[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[8\]](<https://versys.ios.ac.cn/blog/JSA26/>)。 读到这类标题，先找基线和对象。

## 还缺什么：覆盖率、复现与路线数据

**第一，覆盖率定义仍未统一。**P2 的“完整覆盖”是逐指令 AIG 的全输入等价检查，没有属性数或覆盖率百分比；P13 的 20% 是参考模型的 ISA 指令覆盖；P23 只有主性质和不变量；P3 的 TAR 是翻译接受率[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)[\[4\]](<https://arxiv.org/abs/2609.10057v1>)。 读者若拿不到“覆盖了什么、没覆盖什么”的清单，就无法判断 7 个 bug 或 2.7× 对自己意味着什么。

**第二，第三方复现和 CI 仍然稀少。**P13 把 riscv-mini 的 bug 报到 GitHub issues 71/72，NutShell 的 bug 由设计者确认（作者陈述）；P23 开源脚本但没有第三方复现；P2、P3、P9 没有第三方或 CI；P20 的 90/32 是 Theorem 的公开子集，不是 239 项的独立复现[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)[\[2\]](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)[\[3\]](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)[\[4\]](<https://arxiv.org/abs/2609.10057v1>)[\[10\]](<https://www2.eecs.berkeley.edu/Pubs/TechRpts/2026/EECS-2026-170.html>)[\[12\]](<https://alpinumconsulting.com/blogs/verification/ai-formal-verification-riscv-software-anthropic-theorem/>)。 没有独立复现，就不能把作者实测升级为“行业基准”。

**第三，路线数据不完整。**Sail 在本次材料中主要作为规范/参考模型出现，没有 Isla 的 2026 实测；Kami 的量化案例停在 2017 年；P1 的 Rocq 跨层工作没有覆盖/耗时；本次材料没有 2026 年 Isabelle 的实测[\[5\]](<https://formalverification.online/guides/formal-verification-risc-v.html>)[\[6\]](<https://adam.chlipala.net/papers/KamiICFP17/>)[\[7\]](<https://arxiv.org/abs/2605.04933v2>)。 这意味着 Q3 所问的“各路线可扩展规模与工程投入”只能部分回答：riscv-formal 与 Chisel BMC 有较具体的对照，Sail/Coq/Kami/Isabelle 仍主要是定位与案例，而不是可比的性能表。

本轮检索覆盖 30 个候选页面，实际读到 23 个，7 个未读；未读项集中在 χRVFormal 的 Chisel 设计页、控制路径可扩展验证、覆盖率指标、完整高效验证、综述与 Hypervisor Sail 形式化。它们因正文获取失败或 403 未能核对，本文没有把它们当作证据，也因此无法补齐控制路径规模、覆盖率定义和 χRVFormal 的更多复现细节[\[1\]](<https://songfu1983.github.io/publications/JSA26.pdf>)。

### 给团队的六问清单

- **证明义务是什么？**ISA 合规、微架构性质、单元等价，还是软件二进制在模型中的行为？
 - **有界还是无界？**BMC 的最大步数、超时是多少？PDR/k-induction 是否真的完成？
 - **覆盖哪些指令、模块、特权与 VM？**参考模型本身是否经过形式证明？同步机制是否可信？
 - **时间边界是什么？**是到发现 bug、到完成证明，还是含求解器/分解/参考模型构建？
 - **依赖哪些假设？**手工不变量、输入合法性、公平性、内存预算，分别由谁维护？
 - **有第三方复现或 CI 吗？**公开反例、issue、脚本和日志能否独立重跑？

这六问没有一个是“工具支持多少条指令”能替代的。2026 年的材料已经足够说明：RISC-V 形式化验证的竞争点，正在从“能不能做”转向“能不能把条件、覆盖和反例讲清楚”。

## 资料来源

本文只把 2026 年公开发表的材料当作现状证据；2017–2025 年的论文、厂商页和博客仅用于历史对照，并在正文中标注。正文中的角标对应本轮材料编号；系统会在此列出实际引用的来源。资料核对至 2026 年 12 月 1 日。

## 未读来源与报告边界

本轮入选 30 页，成功读取正文 23 页，未读到 7 页。以下页面未作为正文证据，相关结论可能因此缺少来源。

- Scalability Matters: Future-Proof Formal Verification of a RISC-V ...：正文获取失败
- χRVFormal: Formal verification of RISC-V processor Chisel designs：HTTP 403，访问受限
- PDF Scalable Formal Verification Strategies for RISC-V Based Control Paths ...：正文获取失败
- Coverage Metrics and Reporting | riscv-non-isa/riscv-arch-test | DeepWiki：正文获取失败
- Complete and Efficient Verification for a RISC-V Processor Using Formal ...：正文获取失败
- (PDF) Survey of Verification of RISC-V Processors - ResearchGate：HTTP 403，访问受限
- Formalizing the RISC-V Hypervisor Extension in Sail：HTTP 403，访问受限

1. [PDF \[formula omitted\]RVFormal: Formal verification of RISC-V processor ...](<https://songfu1983.github.io/publications/JSA26.pdf>)
2. [PDF Scalability Matters: Future-Proof Formal Verification of a RISC-V ...](<https://agra.informatik.uni-bremen.de/doc/konf/DSD2026_LM.pdf>)
3. [PDF Leveraging Invariants for Scalable Verification of RISC-V Cryptography ...](<https://comsec-files.ethz.ch/papers/invariants_dac26.pdf>)
4. [AutoTrans: AI-Assisted Automatic Translation of Security Assertions for RISC-V Processors](<https://arxiv.org/abs/2609.10057v1>)
5. [Formal Verification of RISC-V Cores: ISA Compliance, riscv-formal, Sail ...](<https://formalverification.online/guides/formal-verification-risc-v.html>)
6. [Kami: A Platform for High-Level Parametric Hardware Specification and ...](<https://adam.chlipala.net/papers/KamiICFP17/>)
7. [Interaction Tree Semantics for RISC-V: Bridging Compiler and Hardware Verification](<https://arxiv.org/abs/2605.04933v2>)
8. [Paper on RISC-V ISA Conformance Model Checking Accepted at JSA'26](<https://versys.ios.ac.cn/blog/JSA26/>)
9. [PDF Complete and Efficient Verification for a RISC-V Processor using Formal ...](<https://agra.informatik.uni-bremen.de/doc/konf/DATE2024_LW.pdf>)
10. [Synthesis-Enabled Reasoning: Scalable Automated Formal Verification for ...](<https://www2.eecs.berkeley.edu/Pubs/TechRpts/2026/EECS-2026-170.html>)
11. [Formal verification tools for Chisel and RISC-V. - GitHub](<https://github.com/iscas-tis/chisel-formal-verification>)
12. [Anthropic & Theorem: RISC-V Formal Verification Explained](<https://alpinumconsulting.com/blogs/verification/ai-formal-verification-riscv-software-anthropic-theorem/>)
13. [RISC-V Formal Verification Framework - GitHub](<https://github.com/YosysHQ/riscv-formal>)
14. [Verification procedure - RISC-V Formal documentation](<https://yosyshq.readthedocs.io/projects/riscv-formal/en/latest/procedure.html>)
15. [Refinement Modeling and Verification of RISC-V Assembly Using Knuckledragger](<https://www.philipzucker.com/refine_assembly/>)
16. [RISC-V Formal Verification Framework - GitHub](<https://github.com/Michael-YG/riscv-formal?search=1>)
17. [ISA Formal Spec Public Review - GitHub](<https://github.com/riscvarchive/ISA_Formal_Spec_Public_Review>)
18. [RISC-V Formal Verification - axiomise](<https://www.axiomise.com/risc-v-formal-verification/>)
19. [PDF RISC-V Verification App - GitHub Pages](<https://crvf2019.github.io/pdf/13.pdf>)
20. [From Simulation Bottlenecks to Formal Confidence: Leveraging Formal for ...](<https://riscv.org/blog/from-simulation-bottlenecks-to-formal-confidence-leveraging-formal-for-exhaustive-risc-v-verification/>)

RISC-V 形式化验证 2026 洞察报告[返回顶部 ↑](<#top>)
