# 本地渲染器

DSH 和 Codex 都通过本目录的 `archify-runtime.mjs` 运行技能内置的渲染器。[归档](../vendor/archify.zip)是确认过的本机 Archify 3.2.0 安装快照，保留了完整技能内容、许可证与第三方声明。运行时按归档内容解压到本地缓存。 [Archify 上游](https://github.com/tt-a1i/archify)

出图需要 Node.js 18 或更新版本。首次解压内置包需要 `unzip`。查看最终 HTML 只需要浏览器。

1. 从出图工作目录运行，替换示例中的 `<技能目录>`。

   ```sh
   node "<技能目录>/templates/archify-runtime.mjs" --path
   ```

2. 根据返回的入口路径读取同一份 Archify 的 `SKILL.md`、图型 schema 和相关参考。准备候选 JSON 后仍使用该脚本。

   ```sh
   node "<技能目录>/templates/archify-runtime.mjs" finalize workflow candidate.json output.html --quality showcase --json
   ```

   代码图追加 `--repo-root`。根据所用 Archify 的检查结果修订候选，并在打包后检查单文件的浏览器互动。

默认缓存放在系统临时目录。也可以用 `ARCHIFY_CACHE_DIR` 指定可写目录。内置包的内容变更时会使用新的缓存目录。
