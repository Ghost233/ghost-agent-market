---
"mattpocock-skills": patch
---

`wizard` 在提示符处按 Enter 时，如果已保存的 `.env` 值无法解码（例如 `"pa\$\$word"`），不再用空值覆盖它，而是警告并重新询问该值（[#1500](https://github.com/mattpocock/skills/issues/1500)）。感谢 @shuhuNB515。
