# 任务资料：实现、配置和验收

## 开发前核实（2026-12-11）

已检查 README、部署/维护/测试文档、任务模型、编辑器、同步 Store、API、认证、迁移和本地服务。项目及上级目录未发现 AGENTS.md；当前工作目录无 Git 元数据，不能提供 Git diff/提交状态。

现有架构是原生 ES Modules/CSS、Cloudflare Pages 静态文件 + Pages Functions（Worker 运行时）、D1、Cloudflare Access RS256 JWT。`records` 保存任务/分类/设置 JSON，`changes` 支持游标增量同步，`receipts` 实现 CAS 和重试幂等。IndexedDB 保存任务快照及离线队列，前台每五分钟、恢复前台及联网时同步。倒计时本地计算。

现有系统是 **单邮箱个人任务库**：`ALLOWED_EMAIL` 控制整个任务库访问，任务没有多租户 owner 或分享权限。这次沿用这个边界，资料额外记录验签得到的小写邮箱 owner；修改资料 ID、任务 ID、请求体或邮箱头不能绕过它。未新增注册或多用户任务系统。以后若要允许多人登录，必须同时迁移任务归属并改造全部任务/同步权限，不能只放宽 Access 白名单。

仓库配置中的 D1 ID、Access 参数均为占位值；原文档说明尚未云端部署。此次未读取账户密钥、未创建或修改云端资源，也没有证据证明现有线上实例的实际配置。原项目没有对象存储；新增的是待配置的私有 R2 绑定。**本地模拟器通过不表示云端存储已可用。**

## 使用

- 保存新任务后，清单中点击「＋ 添加资料」。有资料时显示「任务资料（数量）」，默认折叠；展开状态在当前页面保留。空任务不显示空列表。
- 文件选择器支持多选，逐个上传并显示字节进度、云端保存阶段及每个失败文件的原因。失败后可重新选择文件重试；不自动重复上传已成功文件。每任务最多 100 条（含未完成上传），单文件大于 0 且不超过 **25 MiB**。
- 支持 PDF、DOC/DOCX、PPT/PPTX、XLS/XLSX、TXT/MD/CSV、PNG/JPG/JPEG/WEBP、ZIP/7Z/RAR/GZ/TAR。根据扩展名白名单确定服务端 MIME，不信任客户端 MIME。HTML/SVG/可执行文件不接受。
- 在资料弹窗中保存显示名称、用上下按钮排序、删除；文件原始名保留。链接必填名称和 HTTP/HTTPS URL，不接受凭据、控制字符或其他协议。
- 文件名点击在新标签页打开：PDF、图片、TXT/MD 用浏览器原生阅读/预览；Office、CSV、压缩包下载，所有文件另有「下载」入口。MD 以纯文本读取。没有外部在线预览服务。
- 手机使用原生系统文件选择器；资料列表限高滚动，长文件名省略，管理弹窗可滚动。
- 资料操作需要联网。新增资料前先同步对应任务，离线/冲突/服务端还不存在的任务不能挂资料；文件二进制不进入 IndexedDB、Service Worker 缓存或任务同步 JSON。其他设备同账号打开页面/回到前台/点击同步或「刷新资料」即可拉取。持续前台页面每五分钟同步后拉取一次。不存在服务器推送。
- 浏览器断线可能造成「结果未知」，先刷新检查再重试。已成功文件不会因上传响应丢失被自动删除。未完成预留自动过期，最多一小时后进入清理。

## 数据与 API

迁移 `0002_task_materials.sql` 新建 `task_materials`，字段包括 `id`、`task_id`、`owner`、`kind`、`original_name`、`display_name`、`mime`、`size`、`object_key`、`url`、`created_at`、`sort_order`、`version`、`state`、`cleanup_after`。`0003_materials_sweep.sql` 新建后台扫描游标表。文件和链接同表管理，索引覆盖任务列表和清理查询。D1 不保存文件二进制。R2 key 是 `task-materials/<随机 UUID>`，不使用用户路径或文件名。

所有 API 均先验 Access JWT、AUD、issuer、时间和邮箱。写操作要求同源 Origin，拒绝跨站请求，不开放 CORS。服务端按 owner + 活跃任务校验，错误 ID/其他 owner 返回 404；对象 key 不返回前端。下载流经已认证 Worker，桶保持私有，无 R2 访问密钥或预签名 URL 暴露给浏览器。

| API | 行为 |
| --- | --- |
| `GET /api/materials` | 当前邮箱全部活跃任务的已完成资料元数据及存储绑定状态 |
| `POST /api/materials` | 创建链接，或预留文件记录；JSON 含 kind/taskId/displayName，文件另含 originalName/size，链接另含 url |
| `PUT /api/materials/:id/content` | 单次原始文件流；必须匹配 Content-Length；上传前原子抢占 pending 状态，上传后校验大小并检查任务仍活跃 |
| `GET/HEAD /api/materials/:id/content` | 认证后的原生预览/下载，支持单段 Range；`?download=1` 强制下载 |
| `PATCH /api/materials/:id` | 显示名/顺序更新，必须传 version；旧版本返回 409 |
| `POST /api/materials/reorder` | taskId + 完整 items [{id,version}]；同一 D1 batch 验证版本/任务/owner/完整性，再原子写入全部顺序；冲突全部拒绝 |
| `DELETE /api/materials/:id` | 标记 deleting，删除对象成功后再删除元数据；cleanupPending 表示后台仍需清理 |
| `POST /api/materials/cleanup` | 已认证、同源的手动清理重试（管理员排查用） |

Worker 直接将具有已知 Content-Length 的请求 body stream 交给 R2 `put`，下载直接返回 R2 body，避免 `formData()/arrayBuffer()` 全量缓冲。25 MiB 上限低于常见上传请求上限。文件名过滤路径/控制字符，响应 filename 使用 RFC 5987 UTF-8 编码；响应设置 no-store、nosniff、sandbox CSP，不执行上传内容。文本按 UTF-8 阅读；其他编码可下载到本机软件处理。

## 删除与故障恢复

文件生命周期为 pending → uploading → ready → deleting。预留先落 D1，再写对象，最后提交 ready；崩溃残留的预留/上传记录一小时过期。上传失败进入 deleting。上传和最终提交之间任务被删时，不发布附件，并清理已写对象。

任务同步删除触发 D1 触发器，在同一事务内把所有关联资料标记 deleting；未通过 CAS 的任务删除不会触发。API 请求完成后用 `waitUntil` 尝试清理。删除 R2 失败保留元数据和对象 key，下次重试；不先丢失清理依据。未完成上传保留最长一小时租期，防止任务删除清理与在途 PUT 竞争。链接也在清理时删除元数据。

Pages 没有 Cron 入口，因此附带一个单独的 `server/materials-cleaner.js` Worker，每小时第 17 分钟执行、每次最多清理 1000 条，无公开路由。它必须绑定同一个 D1 和同一个 R2。**必须部署此清理 Worker，才能在页面无人访问时持续回收失败/中断上传。**无绑定或存储故障时保留队列，下轮重试，需监控错误日志及 remaining。

此外每轮最多扫描 1000 个 R2 对象，并在 D1 持久化分页游标；只回收超过 24 小时且已无任何资料元数据引用的对象，完成一轮后重新开始。这样即使异常长的 PUT 超出租期、D1 已清理预留、随后 R2 写入成功但 Worker 立即崩溃，也不会永久遗留对象。新对象和仍有元数据的对象受保护；失败会在下一轮完整扫描重试。对象很多时回收可能跨多个小时。

本地已用 `wrangler dev --config wrangler.materials-cleaner.jsonc --test-scheduled --port 8791 --ip 127.0.0.1 --persist-to .wrangler/state` 启动清理器，并请求 `/__scheduled?cron=17%20*%20*%20*%20*`，返回 200；日志确认 D1 清理与真实 R2 扫描执行成功。定时清理和孤立扫描没有公开的生产 HTTP 入口。

重复任务生成的下一次任务不自动复制资料，导入 JSON 创建的任务副本也不继承附件。原任务资料与原 ID 保持关联，删除原任务会清理资料。

## Cloudflare 配置步骤（用户手动完成）

先导出现有 D1 备份，核对当前账户和专用项目；不要将本地示例 ID 用到生产，也不要修改其他网站资源。

1. 按 `DEPLOY.md` 填好 Pages 的 D1 ID、Access 团队域/AUD/唯一邮箱。若已部署，只确认并保留原项目和数据库。
2. 在 Cloudflare 账户启用 R2，并新建专用私有 bucket，例如：

   ```sh
   npx wrangler r2 bucket create ddl-personal-materials
   ```

   这个名称仅示例，须换成自己专用的可用名称。关闭 Public Development URL (`r2.dev`)，不绑定公开自定义域、不设置公开访问或跨域 CORS。不需要创建 S3 API Token。
3. 修改 **两个配置文件**：`wrangler.jsonc` 与 `wrangler.materials-cleaner.jsonc` 的 `r2_buckets`，令 binding 为 `MATERIALS`，bucket_name 为上述实际桶名；两个文件中的 `DB` 必须指向同一实际 D1 ID。清理器 workers_dev 保持 false，不新增公开 routes。
4. 预览环境必须用独立 D1 和独立 R2；在 Pages 中配置相应环境绑定，或禁用预览部署。不能让测试环境连接生产数据。Access 仍覆盖生产、预览、自定义域和 `/api/*`。
5. 先本地测试，再把新增迁移应用到目标 D1（`0001` 已应用时会依次应用 `0002` 和 `0003`，不要手改旧迁移）：

   ```sh
   npm test
   npm run check
   npx wrangler d1 migrations apply ddl-personal --local
   npm run cf:dev -- --port 8790 --ip 127.0.0.1
   # 另一个终端：
   npm run test:materials:cf
   # 确认实际数据库名称后：
   npx wrangler d1 migrations apply ddl-personal --remote
   ```

6. 部署定时清理 Worker，再部署 Pages：

   ```sh
   npx wrangler deploy --config wrangler.materials-cleaner.jsonc
   npm run deploy
   ```

   部署脚本会拒绝占位值及两边不一致的 DB/R2。此静态检查不能证明桶可访问或 Cron 已运行；需在 Cloudflare 控制台查看绑定和定时调用日志。绑定修改后重新部署才能生效。不要将 `.dev.vars` 的 `LOCAL_DEV_AUTH_BYPASS` 加入生产/预览环境。
7. 按下方清单用真实设备验收后，才能确认云端存储可用。

本地 `npm run dev` 使用 `.local/materials` 作为私有磁盘存储模拟，仅供开发，不代表云端。Cloudflare 模拟器则使用 `.wrangler` 下的本地 R2，与磁盘模拟器数据分开。两者都不进仓库，均只监听回环地址。

## 测试结果与待验收

2026-12-11：新增测试直接执行真实 API、SQLite SQL、磁盘对象存储；实际 HTTP 上传后重启服务仍可读取。覆盖多文件/类型/大小/URL/ID/owner/认证/同源/重命名 CAS/原子排序/配额/下载/Range/删除/故障重试/过期上传和任务级联清理。总测试数与最终结果见 `TESTING.md`。

Wrangler Pages Functions build、本地 D1 新迁移、定时清理 Worker 的 dry-run 构建、真实 workerd + D1 + R2 模拟器资料验收脚本均通过。脚本包含 9 种文件扩展名、2 MiB 流式 PUT、读取/Range/下载、链接、旧版本拒绝、排序、附件删除和任务删除后的清理。测试文件只是小型内容夹具，验证接口和字节传输，不代表 PDF/图片在浏览器中的视觉预览已验收。前端 DOM 契约测试也已执行真实上传进度、即时列表、链接、改名和排序处理；共 54 项测试通过。

当前浏览器连接返回 `The browser access host is unavailable`；Edge DDL 窗口读取因最小化失败。没有完成真实浏览器点击、PDF/图片视觉预览、手机文件选择器/布局或真实 Access 跨设备登录。没有云端账户资源配置，未远端迁移/部署。

部署后必须逐项完成：

1. 电脑新建任务，多选真实 PDF、图片、Word、ZIP；检查上传进度、断网失败提示、成功后立即出现与数量。
2. 添加课程网页 HTTP/HTTPS 链接，验证非法协议被拒绝、新标签页打开。
3. 浏览器预览真实 PDF（包括多页/跳页）、图片放大、TXT/MD 阅读；Office/压缩包下载字节正确。
4. 修改显示名、刷新；上下排序、另一设备刷新，顺序一致；并发修改出现 409，不能部分重排。
5. 两台实际设备用同一邮箱登录，上传后都能读取原文件；未允许邮箱和匿名用户不可访问 `/api/materials` 或文件 URL。
6. 删除附件，在 R2 控制台核对对象消失；删除任务后关联对象消失。中断上传后关闭所有页面，一小时租期后等待下轮 Cron，核对记录/对象被清理。
7. 手机选择多个系统文件并上传、打开/下载；320/375/390/600px 与大字号、长文件名、100 条资料列表不溢出。
8. 回归 252 小时 34 分钟输入、截止日期双向换算、倒计时、分类、剩余时间排序、显示参数、移动适配、任务离线队列和同步冲突。

## 备份与运维

原 JSON 导出仅覆盖任务/分类/设置，不包含资料表或文件，界面已有明确提示。完整资料备份需要 D1 导出 + 私有 R2 对象副本，保持 object_key 一致；不要把附件、数据库或账户令牌加入版本控制。原有备份导入不会自动复制资料。

关注清理 Worker 的错误日志和剩余队列；存储故障期间不能宣称物理删除已完成。更改唯一登录邮箱前需安排资料 owner 迁移，避免原附件对新邮箱不可见。不要直接删除元数据后再尝试找对象，也不要用 R2 生命周期规则统一过期 `task-materials/`，那会删除正常文件。灾难恢复期间先暂停清理 Cron，完成匹配的 D1 元数据与 R2 对象恢复后再恢复 Cron，防止恢复中的对象被判定为孤立对象。

官方依据：[Pages R2 绑定](https://developers.cloudflare.com/pages/functions/bindings/)、[R2 Workers API（已知长度流、Range、delete）](https://developers.cloudflare.com/workers/runtime-apis/bindings/r2/)。

## 本次修改文件清单

| 文件 | 修改 |
| --- | --- |
| `migrations/0002_task_materials.sql` | 新资料表、索引、任务删除触发器 |
| `migrations/0003_materials_sweep.sql` | 持久化孤立对象扫描进度 |
| `server/materials.js` | 资料 API、授权、流式文件和持久清理 |
| `server/materials-cleaner.js` | 每小时清理入口 |
| `server/api.js` | 接入认证后的资料路由、同源写检查、任务删除后清理 |
| `functions/api/[[path]].js` | 传递 waitUntil 上下文 |
| `public/lib/material-types.js` | 前后端共享类型/大小/名称/URL 校验 |
| `public/lib/materials.js` | 多选上传、进度、折叠列表、管理弹窗 |
| `public/lib/store.js` | 同步完成事件，供资料跨设备刷新 |
| `public/app.js` | 任务行资料入口 |
| `public/styles.css` | 紧凑资料区域及移动布局 |
| `public/index.html` | JSON 备份范围提示 |
| `public/sw.js` | 缓存 v3、新模块，不缓存资料 API |
| `scripts/local-bucket.mjs` | 私有磁盘对象存储开发适配器 |
| `scripts/local-server.mjs` | 流式 HTTP 上传/下载和本地绑定 |
| `scripts/sqlite-adapter.mjs` | 按历史执行全部本地迁移 |
| `scripts/materials-smoke.mjs` | 真实 Cloudflare 模拟器资料验收 |
| `scripts/deploy.mjs` | DB/R2 配置一致性及占位符检查 |
| `tests/materials.test.js` | 资料后端/生命周期/HTTP 测试 |
| `tests/materials-ui.test.js` | 真实前端事件 + API/SQL 测试（不含浏览器渲染） |
| `wrangler.jsonc` | 私有 R2 binding 占位 |
| `wrangler.materials-cleaner.jsonc` | 单独 Cron Worker 配置 |
| `package.json` | 模拟器资料测试命令 |
| `README.md`、`docs/DEPLOY.md`、`docs/MAINTENANCE.md`、`docs/TESTING.md`、本文件 | 使用、配置、架构、验证和交付说明 |
