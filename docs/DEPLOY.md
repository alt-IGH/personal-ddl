# Cloudflare 部署和 Access 配置

任务资料版本还需要私有 R2、`0002_task_materials.sql`、`0003_materials_sweep.sql` 和独立定时清理 Worker。发布前须按 [任务资料配置步骤](TASK_MATERIALS.md) 完成两个配置文件的 DB/R2 绑定和迁移；后文仅有原任务功能的基础部署步骤，不能替代资料配置。

以下命令只应对本项目新建的资源执行。不要使用博客或阅读网站的项目名、数据库 ID、域名路由。本文中的名称可以改为独一无二的新名称，但须在命令和配置中保持一致。部署脚本会拒绝含占位符或本地绕过开关的配置。

## 1. 本地准备

需要 Node 22.16+（推荐 24 LTS）。安装的唯一开发依赖是 Wrangler；页面不打包，无构建框架。

```sh
npm install
npm test
npm run check
npx wrangler login
```

如果是另一个账号，请先核对账号。登录和资源创建由你手动完成。

## 2. 新建独立 D1

```sh
npx wrangler d1 create ddl-personal
```

将返回的 `database_id` 写入 `wrangler.jsonc` 的 `d1_databases[0]`。名称冲突时另取新名称，避免绑定旧数据库。`DB` 是代码使用的固定 binding 名，不要更改。

初始化本地 Cloudflare 模拟库：

```sh
cp .dev.vars.example .dev.vars
npm run db:local
npm run cf:dev
```

PowerShell 复制命令可用 `Copy-Item .dev.vars.example .dev.vars`。该模拟库与 `npm run dev` 使用的 `.local/ddl.sqlite` 相互独立。

将初始迁移应用到**刚刚新建的远程 D1**：

```sh
npx wrangler d1 migrations apply ddl-personal --remote
```

SQL 在 `migrations/0001_initial.sql`，包括 records、changes、receipts 和触发器。使用 Wrangler migrations 保留迁移历史。首次初始化分类为考试、作业、个人、其他。

## 3. 新建 Pages

```sh
npx wrangler pages project create ddl-personal --production-branch main
```

项目名需与 `wrangler.jsonc` 的 `name` 一致。前端目录是 `public`；Functions 由 Wrangler 从根目录 `functions` 自动构建。不要只拖拽上传 `public`，那样不会部署本项目 Functions。

如果使用控制台 Git 集成：选择本项目独立仓库，构建命令可留空或 `npm run check`，输出目录 `public`，根目录为本项目根目录。当前配置文件作为 Pages 的绑定配置来源。预览环境请另建 D1，或先禁用预览部署，避免测试修改生产数据。

## 4. 新建 Cloudflare Access 应用（关键）

在 Cloudflare Zero Trust / Cloudflare One 中：

1. 配置自己的团队域名，例如 `your-team.cloudflareaccess.com`。可以使用邮件 One-time PIN，或已有身份提供商。
2. Access → Applications → Add an application → Self-hosted，为这个新站单独建应用。
3. 保护**整个主机**，不要只填写某个前端路径：包括 `ddl-personal.pages.dev` 及 `*.ddl-personal.pages.dev`（预览与分支域）。若添加新的独立自定义子域名，也将其作为同一应用的 destination。不要填现有博客 / 阅读网站的主机。
4. 添加 Allow 策略，Include → Emails → **你唯一允许的邮箱**。不要添加 Everyone、绕过策略或对 API 的 Bypass 策略。
5. Access Application 的 Additional settings 中复制 Application Audience (AUD) Tag。
6. 在 `wrangler.jsonc` 的 `vars` 中填写：

```json
{
  "ACCESS_TEAM_DOMAIN": "your-team.cloudflareaccess.com",
  "ACCESS_AUD": "完整的应用 AUD 字符串",
  "ALLOWED_EMAIL": "你的指定邮箱"
}
```

`ACCESS_TEAM_DOMAIN` 不带 `https://` 或路径。三者不是 API Token，不需要把 Cloudflare 账号 API 密钥放在前端或配置文件中。邮箱包含个人信息，公开仓库可改用控制台变量，但要删除同名 Wrangler 占位 vars，避免覆盖控制台值，并相应调整部署检查脚本。

生产或预览环境均**不要设置 `LOCAL_DEV_AUTH_BYPASS`**。代码即使误设置，也仅在 localhost / 127.0.0.1 / ::1 URL 上接受，部署主机依旧验签。

Cloudflare Pages 内置“Enable access policy”通常只保护预览部署，不能据此认为生产 `pages.dev` 和自定义域名都已保护。按官方已知问题说明检查生产主机、通配预览主机和自定义主机的覆盖范围，并使用同一个应用 AUD；不同应用 AUD 不能通用。

若控制台自动生成的 Pages 预览应用与新应用发生重叠，合并到专用于 DDL 的同一应用，确认实际请求使用本项目配置的 AUD。不要调整其他网站的应用。

API 另外逐请求校验 `Cf-Access-Jwt-Assertion` 的 RS256 签名、可信团队签发者、AUD、过期 / 生效时间、应用类型和邮箱白名单；不信任单独的用户邮箱头。不提供 CORS，写入还要求 JSON 与同源 Origin。Access 漏配时 API 默认拒绝服务，不会开放数据库。

## 5. 首次部署

核对新项目、新 D1 ID、Access 参数后：

```sh
npm run deploy
```

此命令经过占位符检查，再执行 `wrangler pages deploy public --project-name ddl-personal`。首次发布后打开 HTTPS 地址，在指定邮箱下登录。

可选绑定全新子域名，如 `ddl.example.com`；通过 Pages 的 Custom domains 添加，保持博客和阅读网站的 DNS 不变。首次证书 / 域名验证流程如受预先 Access 策略影响，应参考官方故障排查先完成此新域的域名验证，再开启对应主机的 Access。即使这一步短暂缺少前端保护，API 验签仍然必须保留。

## 6. 部署后验收（不要省略）

- 无痕窗口访问生产域和预览域：必须先到 Access 登录；未允许邮箱不能进入。
- 未携带 JWT 直接请求 `/api/sync`：应为 Access 登录重定向或 API 401；不能返回任务 JSON。
- 绕过边缘只伪造 `Cf-Access-Authenticated-User-Email`：后端仍拒绝。错误签名或错误 AUD 的 JWT 也应拒绝。
- 配置缺失的隔离测试环境：API 返回 503，不能默认放行。
- 指定邮箱登录后 GET `/api/sync` 200，并有 `Cache-Control: no-store`。
- 两台设备各新增不同任务；重进 / 回前台后可以看到另一台修改。
- 同一任务并发编辑：后同步设备看到冲突，选择后正确收敛。
- 设备 A 离线编辑任务，设备 B 删除同一任务；A 联网后出现冲突，不能悄悄恢复旧 ID。
- 完成重复任务，刷新 / 重试仍只存在一个下一次任务。
- 手机检查 320、375、390、600px 宽度，以及大字号、最大间距；清单不横向溢出。

完整测试与当前验证边界见 `TESTING.md`。

## 官方参考

- [Pages Wrangler 配置](https://developers.cloudflare.com/pages/functions/wrangler-configuration/)
- [Pages Functions 本地开发](https://developers.cloudflare.com/pages/functions/local-development/)
- [D1 batch 事务语义](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Access JWT 验证](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
- [Pages 预览访问控制](https://developers.cloudflare.com/pages/configuration/preview-deployments/)
- [Pages 已知问题（Access 主机覆盖）](https://developers.cloudflare.com/pages/platform/known-issues/)
