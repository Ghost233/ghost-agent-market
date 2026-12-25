## 它的作用

`implement` 实施已经决定的工作。你指向[工单](https://www.aihero.dev/ai-coding-dictionary/ticket)、[规格](https://www.aihero.dev/ai-coding-dictionary/spec)，或刚在对话中达成的计划。它用 [tdd](https://aihero.dev/skills-tdd) 在接缝处实现并检查类型，把改动提交到当前分支，再用 [code-review](https://aihero.dev/skills-code-review) 审查。后续修复另行提交。

它不重开计划讨论，没有采访、澄清回合或另提方案。上游确定的内容就是输入，全部职责是转成提交。这与向新[代理](https://www.aihero.dev/ai-coding-dictionary/agent)说“构建这个”不同，后者常边构建边重设计。

## 何时使用

自己输入 `/implement`，代理不会自行使用。它设置 `disable-model-invocation: true`，因此其他 skill 也不能调用。[ask-matt](https://aihero.dev/skills-ask-matt) 或 [to-tickets](https://aihero.dev/skills-to-tickets) 写“随后逐工单 `/implement`”时，是给你的指示，不是代理会擅自执行的动作。

工作当前在哪里，决定是否适合：

| 工作状态 | 使用什么 |
| --- | --- |
| 跟踪器中的工单 | `/implement #42`，每[会话](https://www.aihero.dev/ai-coding-dictionary/session)一张，中间[清空](https://www.aihero.dev/ai-coding-dictionary/clearing) |
| 尚未拆分、构建跨会话的规格 | 先 [to-tickets](https://aihero.dev/skills-to-tickets)，再逐张 `/implement` |
| 小规模规格 | 直接对规格 `/implement` |
| 仅在刚才对话中，规模仍小 | 在同一窗口立即 `/implement` |
| 尚未写在任何地方 | [grill-with-docs](https://aihero.dev/skills-grill-with-docs)，无代码库则 [grill-me](https://aihero.dev/skills-grill-me) |
| 无规格，想测试先行实现一个具体行为 | 直接 [tdd](https://aihero.dev/skills-tdd) |
| 已构建，想检查 | 直接 [code-review](https://aihero.dev/skills-code-review) |

同会话情况值得单独说明，因为 skill 首行没覆盖。`SKILL.md` 写“规格或工单”，使[模型](https://www.aihero.dev/ai-coding-dictionary/model)寻找不存在的文件。计划只在对话时，调用中明确说明。

## 前提条件

`implement` 提交到当前分支，不创建分支，也不询问。开始前确认你位于希望接收工作的分支。

工单来自 [to-tickets](https://aihero.dev/skills-to-tickets) 时，[setup-matt-pocock-skills](https://aihero.dev/skills-setup-matt-pocock-skills) 已配置所在跟踪器。结束时 `code-review` 读取同一配置寻找来源规格。

## 一次运行做什么

按顺序五步：

1. 读取工单及其规格（如有），确定接缝。
2. 在预先约定接缝驱动 [tdd](https://aihero.dev/skills-tdd)，逐切片红绿循环。
3. 经常检查类型，途中运行单个测试文件。
4. 最后运行一次完整测试套件。
5. 将工作提交到当前分支。运行 [code-review](https://aihero.dev/skills-code-review) 审查，把后续修复另行提交。

一次覆盖一张工单。[to-tickets](https://aihero.dev/skills-to-tickets) 产物是 tracer-bullet 纵向切片，大小适合一个新的[上下文窗口](https://www.aihero.dev/ai-coding-dictionary/context-window)，预期节奏为清空、实施一张、提交、再次清空。每次运行只需要自己的工单和规格，因此可以丢弃上一张工单的上下文。

## 预先约定的接缝

核心概念是**接缝**：无需深入内部就能观察行为的公共边界。测试位于接缝。代码出现前就约定接缝，测试才能长久，底层实现可重写而不改测试。

“预先约定”重要，也是最弱之处。`implement` 内没有确认接缝的过程。`tdd` 会询问，且拒绝在未确认接缝写测试。因此实际约定在上游规格或首轮交互中发生。都没有发生时，运行会变成“只写代码”，没有警告。在规格命名接缝可阻止这一点。

## 常见问题

**它结束了，但工单仍开着，验收条件没勾。**

`implement` 处理实现、审查和后续修复提交。工单仍由你关闭，来源 issue 的 `- [ ]` 仍由你核对。`to-tickets` 以阻塞项关闭来判断前沿，关闭已完成的工单会释放其下游工单。

**能一次指向全部工单，或并行多张吗？**

`/implement` 不行，一次调用一张。完整规格一次运行用 [implement-spec](https://aihero.dev/skills-implement-spec)，它把就绪前沿每张交给独立 worktree [子代理](https://www.aihero.dev/ai-coding-dictionary/subagent)，汇入一个集成分支。单 checkout 并行多个 `/implement` 会话，问题比不支持更严重。一个实地报告中，同一下午三个 issues 出现一会话 `git commit --amend` 改到另一会话提交、stash 从 `refs/stash` 消失、提交落错分支。会话共用目录、索引、HEAD。用户用 worktree 绕过，但 `refs/stash` 在 worktrees 之间也共享，因此仍不解决 stash 问题。

**能开 PR 而不是直接提交吗？**

没有内置支持。它直接提交到当前分支。有人觉得太急，因为验证能运行之前代码已落地。没有配置开关或 PR 模式。可在调用里覆盖（“提交到分支并开 PR”），或修改本地副本。代理写 PR 时由 [pr](https://aihero.dev/skills-pr) 塑造正文。

**可以把审查放在本次运行之外吗？**

可以。有些人希望由另一个会话审查，因为刚写完代码的代理会偏向自己的方案。可以在新会话里对指定固定点运行 [code-review](https://aihero.dev/skills-code-review)。同样的原因也解释了该 skill 为何用两个独立子代理审查两个维度。

**一张工单用了十五万 tokens，是我用错了吗？**

大概没有，工单更可能太大。运行包括探索、每接缝红绿循环、完整套件、审查；非平凡工单超过十万 [tokens](https://www.aihero.dev/ai-coding-dictionary/token) 并不罕见，不代表损坏。修复在上游：[to-tickets](https://aihero.dev/skills-to-tickets) 适当定大小，确保每张适合一个新窗口。一张反复超出时拆分，而非提高[思考力度](https://www.aihero.dev/ai-coding-dictionary/effort)。

**新会话 `/implement #2` 做了完全无关的事。**

代理对照上下文的其他编号列表（todo 或清单）解析 `#2`，而非配置跟踪器。现在会从跟踪器获取传入的引用及其规格（如有），开始前说明工单标题，引用有歧义时询问。核对标题是否对应你要的工单；传 issue URL 或 `owner/repo#2` 可完全消除歧义。

## 正常工作的表现

- 开始时读取工单或规格、复述要构建什么，而不是问你构建什么。
- 记录中能看到真实 `tdd` Skill 工具调用，而不只是差异里有测试。
- 过程重复类型检查与单测试文件，尾部完整套件一次。
- 不需你催促继续，最终在当前分支产生提交。
- 差异是一张工单的规模：贯穿所有层的纵向切片，而非多张合在一起。

## 它在流程中的位置

`implement` 是主链构建步骤：

```txt
grill-with-docs → to-spec → to-tickets → implement → code-review → retro
```

[to-tickets](https://aihero.dev/skills-to-tickets) 生成工单并声明阻塞顺序，[tdd](https://aihero.dev/skills-tdd) 驱动接缝内的实现，[code-review](https://aihero.dev/skills-code-review) 在实现提交后执行。`implement` 接收规划阶段的产物，按工单描述实施。

这种信任使 [wayfinder](https://aihero.dev/skills-wayfinder) 从 [to-spec](https://aihero.dev/skills-to-spec) 汇入主链，而不把地图直接交给 `implement`。只有工作最终很小时，才从地图直达 `implement`。

不确定流程时，[ask-matt](https://aihero.dev/skills-ask-matt) 路由。
