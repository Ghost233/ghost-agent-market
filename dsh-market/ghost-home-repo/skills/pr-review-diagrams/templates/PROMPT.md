# PR 审查图提示词

配合 `pr-review-diagrams` 使用。把以下提示词交给同一工作区的 DSH 或 Codex，并补充已有的规格、工单和 PR。

模板文件：[总览 HTML](index.html)、[工作流详图 JSON](review.workflow.json)和[单文件打包脚本](pack-review.mjs)。生成使用[本地渲染器](ARCHIFY.md)。

```text
用 pr-review-diagrams 给「目标仓库与 PR／分支」制作审查图，参照「规格或 Issue 链接」。
重点展开「我指定的模块、入口或风险路径」。如果只有规格，生成开工前预览。

1. 固定规格来源、基准提交和候选提交。分别追踪现状、目标和实际的入口、校验条件、开关、失败回退、跨模块调用和写入位置。以确认过的规格判定差异，用实际代码定位和验证结果支撑结论。
2. 复制 templates/index.html 做总览，保持样式和阅读顺序。标题下写规格来源、基准和候选。先列实际差异，再按模块放可展开的「现状／目标／实际」视图。开工前只放现状和目标。每项差异包含触发条件、目标、实际和结果，标记规格外、未完成、待确认或待验证。
3. 每张流程详图从 templates/review.workflow.json 复制。保留 schema_version、diagram_type，以及 meta 中的 locale、visual_preset、quality_profile 和 legend 这组样式设置。换成真实标题、输出名、角色泳道、节点与连线。标题用「模块 · 现状／目标／实际」。同一模块的对应节点、分支和泳道沿用相同名称、相对顺序与 ID。用其他图型补充机制时，沿用经典风格、标题和证据顺序，字段以该图型的 Archify schema 为准。
4. 主路径从左向右，使用 mainPath 与 emphasis。拒绝、回退和兼容逻辑放在对应泳道，以条件标注边。差异在发生处加文字标记，下方先给「改动对照」，再给「证据」。规格外或未完成用玫红，待确认或待验证用琥珀，证据卡用灰蓝。沿用 Archify 的深浅主题和默认字号。
5. 每张图的画布按内容自动展开。按真实调用边界拆详图，保留会改变结果的分支。同一模块的 details 共享 name，不同模块的 name 和各视图 id 保持唯一。差异卡使用页内锚点指向相关视图。
6. 根据 Archify 仓库证据规范引用已检查的基准或候选源码。替换示例和占位符，有证据缺口时明示。通过 templates/archify-runtime.mjs 使用技能内置的 Archify 运行 finalize。每个 iframe 的 data-archify 填对应原生图的文件名。
7. 运行单文件打包脚本，交付一份自包含 HTML。在浏览器核对页内跳转、模块展开及节点交互。随 PR 发布时，用同一个 HTML 作为预览和归档，并在正文「证据」附关键差异和提交链接。
```

在技能目录运行打包脚本，传入填好的总览和已经校验的原生图目录。

```sh
node templates/pack-review.mjs filled-overview.html ./native-diagrams pr-review.html
```
