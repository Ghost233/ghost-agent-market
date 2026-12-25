---
"mattpocock-skills": patch
---

移除 **`setup-pre-commit`** skill。它一直冻结在 `misc/` 中，最后一步会暂存并提交每个改动文件，把无关的在途改动也卷进提交。感谢 @kashman001 报告（[#1597](https://github.com/mattpocock/skills/issues/1597)）。没有替代项。可以直接让代理配置 Husky 和 lint-staged，或保留已安装的副本。
