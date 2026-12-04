# Cloudflare Pages 预览

用 Cloudflare Pages Direct Upload 从本机发布已经打包的审查图。目标项目、预览分支和访问权限取自仓库已确认的部署配置。

## 凭据检查与发布

DSH 和 Codex 共用本机的 `~/.config/pr-review-diagrams/cloudflare-pages.env`。在该文件中填写以下两个值，并将文件权限设为 `600`。

- `PR_REVIEW_CF_ACCOUNT_ID` 填预览项目所属的 Cloudflare Account ID。
- `PR_REVIEW_CF_API_TOKEN` 填该账户的 Pages Edit API Token。

```dotenv
PR_REVIEW_CF_ACCOUNT_ID=
PR_REVIEW_CF_API_TOKEN=
```

脚本自动从配置文件读取这两项。进程环境中的同名非空变量优先。读取配置文件需要 Node.js 20.12 或更新版本。

可调用 `/check-pr-review-cf` 独立检查，或在技能目录执行以下命令。检查只输出状态和缺少的变量名。

```sh
node templates/pages-preview.mjs --check
```

- `ready` 表示两个变量已提供。
- `missing_credentials`（退出码 `2`）表示缺少配置。请用户选择在本机配置文件中补齐后重试，或跳过本次在线预览。
- 用户选择跳过时运行 `node templates/pages-preview.mjs --skip`，返回 `skipped`。继续随 PR 归档 HTML，在证据段注明本次跳过在线预览。

凭据齐全且已有发布授权时，使用 PATH 中的 Wrangler 上传单份 HTML。将示例项目名与分支替换为已确认的目标，分支应与 Pages 项目的生产分支不同。脚本仅把该 HTML 作为 `index.html` 上传，并仅在 Wrangler 子进程里映射凭据。

```sh
node templates/pages-preview.mjs deploy ./pr-review.html my-review-pages review-123-abcdef
```

## 自定义域名与 Zero Trust Access

在 Pages 项目中添加并验证自定义域名，再为该域名配置 Cloudflare Access，按团队身份或用户组授权。要让域名指向预览分支，将 Cloudflare 上已代理的 CNAME 指到 `<分支别名>.<项目>.pages.dev`。此域名会跟随该分支最新部署。 [Pages 自定义域名](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [绑定分支](https://developers.cloudflare.com/pages/how-to/custom-branch-aliases/)

给 `*.<项目>.pages.dev` 启用预览 Access，把默认生产域 `<项目>.pages.dev` 也纳入 Access，或重定向到已保护的自定义域名。发布前核验自定义域名、默认域名和预览链接的访问保护。 [默认域名保护](https://developers.cloudflare.com/pages/configuration/custom-domains/#disable-access-to-pagesdev-subdomain) · [预览 Access](https://developers.cloudflare.com/pages/configuration/preview-deployments/#customize-preview-deployments-access)

PR 优先使用能核对候选版本的受保护网址。若自定义域名跟随一个复用分支，可在 PR 使用该次部署的受保护独立地址。完整 HTML 仍随 PR 归档。
