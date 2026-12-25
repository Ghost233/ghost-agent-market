---
"mattpocock-skills": patch
---

setup-ts-deep-modules：dependency-cruiser 配置现在能识别 `import type`，因此 type-only 深层导入不再绕过边界规则，type-only 循环依赖也不再被误报。验证步骤还会解释扫描到 0 个模块的运行（不受支持的 TypeScript 版本）。感谢 @trenddreamer。
