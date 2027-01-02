# cf-hysteria-realm

用于 Hysteria Realms 的单 realm Cloudflare Workers rendezvous server。

[English](README.md) | [技术文档](docs/technical.md)

这个项目把 Hysteria Realm 的 rendezvous API 部署到 Cloudflare Workers 上。它只负责协调 rendezvous 和 UDP 打洞所需的元数据。

每个 Worker 部署只对应一个 `REALM_ID`。如果需要多个 realm，请部署多个 Worker。

Cloudflare 单个账户 Durable Objects 的免费配额只够支撑一个 Worker 部署。

## 部署

点击下面的按钮即可通过 Cloudflare 部署：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/dev4u/cf-realm)

点击后，Cloudflare 会克隆仓库、创建 Worker、要求填写必要的变量和 secret，并部署到 `workers.dev`。

## 配置

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `REALM_ID` | Variable | 是 | 这个 Worker 接受的唯一 realm ID。 |
| `REALM_TOKEN` | Variable | 是 | Hysteria realm server 和 client 共用的 token。 |
| `DEBUG` | Variable | 否 | 正常使用保持 `false`，排查问题时再改成 `true`。 |

`wrangler.jsonc` 故意不声明这些值，这样每次部署都不会覆盖控制台里已设置的配置。使用 `pnpm run deploy`（或 `npm run deploy`）部署：首次部署时，`scripts/deploy.mjs` 会在 `REALM_ID` 或 `REALM_TOKEN` 缺失时生成随机值，以普通文本变量保存这两个值，并在部署输出里打印一次生成结果。之后可在 Worker Settings → Variables and Secrets 查看或修改。本地开发使用 `.dev.vars`；排查问题时可加 `DEBUG=true`。

使用 Cloudflare Workers Builds 时，在 **Settings → Build** 里把 **Deploy command** 一次性设为 `pnpm run deploy`（或 `npm run deploy`），这样才会执行生成脚本；**Build command** 可以留空，根目录为 `/`。这个 Deploy command 属于 Workers Builds 项目配置，已有连接的 Workers Builds 项目不会从 `wrangler.jsonc` 或 `package.json` 读取它，因此需要在 Cloudflare 控制台（或通过 Builds API）手动改一次。通过 Deploy to Cloudflare 新建的项目会自动从 `package.json` 的 deploy 脚本预填该命令。如果 `REALM_TOKEN` 或 `REALM_ID` 目前是 Secret，部署脚本会原样复用；需要先在控制台删除它再重新部署，才能改为普通文本变量。缺少 `REALM_ID` 或 `REALM_TOKEN` 时，Worker 会返回带有明确提示的 `500 internal_error`。

## 注意

- 一个 Worker 部署只支持一个 realm。
- 这个 Worker 需要 Durable Objects，相关配置已经写在 `wrangler.jsonc`。
- 不建议只把 `src/index.ts` 复制到 Cloudflare 在线编辑器，因为还需要手动创建 Durable Object binding 和 migration。
- `/events` 的 SSE 长连接常驻会让 Durable Object 持续活跃，24 小时约消耗 Cloudflare 免费套餐每账号 Durable Objects 单日时长额度的 83%，请避免同账号再运行其他 Durable Objects。
- `REALM_TOKEN` 由部署脚本保存为普通文本变量，任何拥有 Worker 读取权限的人都能查看，且首次部署日志会打印一次；轮换后需要重启或重新注册 realm 服务端来让旧 session 失效。
- API 行为、本地开发和运行时细节见 [技术文档](docs/technical.md)。

## License

MIT
