---
name: domain-modeling
description: 构建并打磨项目领域模型。适用于讨论代码库术语、编写或编辑 `GLOSSARY.md`，或记录或编辑 ADR 时。
---

> **DSH 平台适配：** 保留仓库中文原版流程；技能名表示当前 DSH 技能目录中的同名项，用户通过界面的技能选择器显式调用，模型仅在该项允许模型调用时使用 `skill({ name })`。手动调用策略保持不变。子代理使用当前 DSH 实际提供的委派工具及其参数，继承宿主已配置的模型；不要求 Codex/Claude 工具或硬编码模型，不自动更换 provider。若必须的委派能力不可用，说明具体限制，不伪造执行。

# 领域建模

在设计过程中主动构建并打磨项目领域模型。这是一项_主动_纪律——质疑术语、构造边缘场景，并在术语与决策成形的当下写入术语表和决策记录。（仅为读取词汇而查看 `GLOSSARY.md` 不属于本 skill——那是任何 skill 都能做到的一行习惯。本 skill 用于改变模型，而不只是使用模型。）

## 文件结构

大多数仓库只有一个[限界上下文](https://martinfowler.com/bliki/BoundedContext.html)，即 DDD 意义上的 bounded context：

```
/
├── GLOSSARY.md
├── docs/
│   └── adr/
│       ├── 0001-event-sourced-orders.md
│       └── 0002-postgres-for-write-model.md
└── src/
```

如果根目录存在 `GLOSSARY-MAP.md`，仓库就拥有多个上下文。该 map 会指向每个上下文所在的位置：

```
/
├── GLOSSARY-MAP.md
├── docs/
│   └── adr/                          ← 系统级决策
├── src/
│   ├── ordering/
│   │   ├── GLOSSARY.md
│   │   └── docs/adr/                 ← 上下文特定决策
│   └── billing/
│       ├── GLOSSARY.md
│       └── docs/adr/
```

按需创建文件——只有真正有内容要写时才创建。若不存在 `GLOSSARY.md`，就在第一个术语确定时创建；若不存在 `docs/adr/`，就在需要第一项 ADR 时创建。

## 会话中

### 对照术语表质疑

用户使用的术语与 `GLOSSARY.md` 既有语言冲突时，立即指出。“术语表把 cancellation 定义为 X，但你似乎在表达 Y——到底是哪一个？”

### 收紧模糊语言

用户使用模糊或过载的词时，提出精确的规范术语。“你说 account——指 Customer 还是 User？它们是不同概念。”

### 限定泛称

当泛称（action、event、status、type）在同一个上下文中可能指两种事物时，用所属概念**限定**它：说 **Message Action**，而不是 **Action**。跨上下文时保留简称：上下文已经**限定**了它。

### 讨论具体场景

讨论领域关系时，用具体场景对其做压力测试。构造能够探测边缘情形的场景，迫使用户精确说明概念之间的边界。

### 与代码交叉核对

用户说明某项机制如何工作时，检查代码是否一致。发现矛盾就明确提出：“代码会取消整个 Order，但你刚才说支持部分取消——哪一个正确？”

### 就地更新 GLOSSARY.md

术语一经确定就立即更新 `GLOSSARY.md`。不要批量延后——在发生的当下捕获。使用 [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md) 中的格式。

`GLOSSARY.md` 必须完全不含实现细节。不要把 `GLOSSARY.md` 当作规格、草稿本或实现决策仓库。它只是术语表，仅此而已。

### 谨慎建议 ADR

仅在以下三项全部成立时建议创建 ADR：

1. **难以逆转**——以后改变主意的成本显著；
2. **缺少背景会令人意外**——未来读者会疑惑“他们为什么这样做？”；
3. **源于真实取舍**——确实存在替代方案，并因具体理由选择了其中一个。

缺少任何一项都跳过 ADR。使用 [ADR-FORMAT.md](./ADR-FORMAT.md) 中的格式。
