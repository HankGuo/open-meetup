# Changelog

## [Unreleased]

### Changed

- 默认生产入口与 `npm start` 统一为 PocketBase Go 单二进制；开发模式统一为 Go API + Vite 热更新，旧 Node 服务仅保留兼容测试。
- 浏览器 E2E 全面迁移到真实 Go 内嵌 SPA，覆盖入口异常、匿名导出、同题再投、验收工坊与真实崩溃重启。
- 重写中英文 README、API、开发、架构与贡献文档，明确可信局域网单房间边界与 SQLite 恢复行为。

### Added

- 新增九张真实操作截图和主持端 / 手机端同步全链路 MP4；`npm run demo:record` 可离线复现。
- 新增 Go 覆盖率门禁（总语句至少 75%）与前端覆盖率防回退门槛；补充模板 ZIP、SSE、状态层、房间生命周期和上传边界测试。
- 新增本地 `demo-work.html` 示例作品，URL 展示与视频录制不再依赖外部站点。

### Fixed

- 第三方许可清单改为跨平台并集生成：Go 依赖覆盖 Linux / macOS / Windows，npm 忽略仅在特定系统安装的可选包（如 `fsevents`），避免 macOS 本地生成与 Linux CI 校验互相打架。
- 修复断网、限流或服务异常时误删本地 Ticket 的问题；仅服务端确认 Ticket 无效时才清除。
- 修复矮屏入口页内容裁切，表单支持回车提交、行内错误播报与整数人数边界。
- 修复标准 `npm test` 缺少测试依赖、旧浏览器验收与实际 SSE 前端不匹配的问题。
- 哈希静态资源启用一年 immutable 缓存，重复加载不再重复传输约 588KB 的入口 JS/CSS；入口 HTML 保持 `no-cache`。
- 新增 Lobby / JoinPage 组件行为测试与真实 DevTools 性能、交互、可访问性审计。
- 新增图片与 ZIP 模板生产 E2E；修复移动端提交按钮被作品区遮挡、上传重复点击竞态，以及作品预览与上传错误的可访问性缺口。
- 新增 ShowcasePage 组件状态测试，覆盖 URL 规范化、预览清理、上传去重、失败回滚和弹层关闭。
- 新增同题再投与进度检查组件测试，覆盖阶段推进、阈值前隐藏、独立分母对照、私有答复和聚合导出。
- 升级生产 npm 依赖并固定 KaTeX `0.18.2`，消除审计发现的 critical/high 依赖漏洞；CI 新增生产依赖审计门禁。
- Go 工具链升级至 `1.27.5`，同步升级 `x/crypto`、`x/net`；CI 新增 OSV 扫描，TIFF 不可达漏洞以到期例外和回归测试记录。
- 阻止跨源 RPC 与 PocketBase 管理面访问；非 loopback 监听强制显式主持人口令，SSE 不再从 URL 接收身份。
- 修复 SQLite 假成功、保存后读取失败时的状态泄漏、主持人离开清库失败无法重试，以及保存失败提前删除旧图片的问题。所有变更先持久化再确认，并用独立提交快照回滚。
- 修复上传/关房锁顺序、SSE 新旧连接竞态、队列溢出后离线补偿、绑定断开竞态和上传完成后的二次授权校验；参与者图片所有权改为默认拒绝。
- 房间元数据与页面内容分表存储，未变化画布跳过重复读写；旧单快照自动迁移。页面共享 32 MiB 预算，元数据独立限制 4 MiB。
- 上传改为临时文件原子落盘，启动时清理无引用残留；页面、Excalidraw 文件与作品引用统一纳入清理保护。
- Field Lab 按用户/轮次/阶段/任务保留本机未提交草稿；关闭工坊后仍可领取个人改进单。关键弹窗支持原生焦点管理与 Escape，删除页面和关房增加成果确认。
- 模板库改用 `idb@8.0.4`，修复同毫秒 LRU 顺序与存储假成功；JSZip 升至 `3.10.2`，新增 64 MiB 压缩包、128 文件项与 128 MiB 解压预算。
- 新增生产运维、竞品与价值评估、组件复用 ADR、持久化故障注入和上传/关房并发测试；大画布并发投票纳入性能回归。
- 新增可离线打开的主持人交接 HTML；`/health.storageDegraded` 报告最近一次持久化结果，存储失败返回 `STORAGE_UNAVAILABLE`，直接启动二进制也会生成独立主持口令。

- 新增验收工坊：线下原型交叉体验、离线缺口补位、私密反馈、同人复验、数字汇总与个人改进单。
- 修复超时清理断线成员后，房间同步缺失当前投票或进度检查状态。

- 局域网工作坊新增主持人主动发起的三选一进度检查，可选答复、按会话去重、仅导出分轮汇总；不记录选项和姓名的对应关系。

- 受限环境无法读取网卡列表时，服务和 CLI 继续启动，提示主持人手动确认局域网地址。
- 主持人可在结束或退出确认框导出匿名统计 CSV。提前离场不丢累计数字；模板 ZIP 仍只带编排与素材。
- 新增房间生命周期、Socket.IO 权限、CSV 格式与可选双浏览器验收用例。

## [2.1.0] - 2026-08-30

### Security

- **口令爆破防护**：`room:create` 口令连续输错按 IP 锁定（默认 10 次 / 5 分钟窗口）；口令比较改为常数时间（`timingSafeEqual`）；生产环境强制 `HOST_PASSWORD`，长度下限可配
- **上传内容安全**：图片上传按魔数核实真实类型，不再信任 Content-Type 头；SVG 默认拒绝上传（`ALLOW_SVG_UPLOAD=1` 可显式开启）；`/uploads` 响应统一加 `Content-Security-Policy: sandbox` + `nosniff`，SVG 强制下载，杜绝存储型 XSS
- **Socket 层限流**：新增连接级事件限流（默认 180 事件/10 秒/连接），超限丢弃并推送 `rate:limited`
- **身份抢占防护**：同一 Ticket 在其他在线连接上使用时拒绝加入（`SESSION_ACTIVE`），修复"第二个标签页静默顶掉第一个页面会话"导致的幽灵页面问题
- **HTTP 加固**：全局 `nosniff` / `X-Frame-Options` / `Referrer-Policy`；Ticket 校验改为 POST 避免凭证进入访问日志；限流 Key 移除可伪造的 User-Agent 维度；生产依赖漏洞清零（含 ws 高危 CVE）

### Performance

- **页面内容增量同步**：`state:sync` 不再携带 `pageContents`，翻页/编辑只广播 `content:update`（单页增量），结构变更才广播 `content:reset`；50 人房间翻页带宽从"全量画布×人数"降为 KB 级
- **内容尺寸上限**：画布单页 8MB / 文本类 64KB（可配），Socket 单包上限 10MB（可配），防止内存 DoS
- **房间资产配额**：单房间上传总配额默认 256MB（可配），超配拒绝上传

### Features

- **主持人移出参与者**：新增 `room:kick` 事件与成员名单"移出"按钮，被移出者收到 `room:kicked` 提示后退出，其提交与上传一并清理
- **昵称去重**：重名（忽略大小写）加入被拒绝，避免展示混淆
- **优雅停机**：`SIGINT/SIGTERM` 先广播 `room:closed (SERVER_SHUTDOWN)` 再退出；CLI stop 由 SIGKILL 改为 SIGTERM 优雅退出
- **失败加入不再破坏现有会话**：`room:join` 校验失败不再剥离当前 socket 的身份绑定

### Template UX Redesign（模板功能重设计）

- **模板库**：导出的模板自动存入浏览器 IndexedDB（最多 12 份 / 160MB LRU），编排台新增"模板库"面板，支持应用 / 下载 / 删除，无需反复翻找文件
- **导入预览**：导入前展示模板名称、页数构成、素材数与导出时间，所见即所导
- **合并模式**：新增"合并到当前编排"（默认推荐），模板页面重新映射 ID 后追加到现有页面之后；原"覆盖导入"保留为"替换当前编排"并给出红色警示
- **上传进度**：模板素材并行上传（并发 4）+ 进度条 + 失败明确报错（含限流场景的等待提示）
- **导出命名**：导出时可为模板命名（默认"房间标题 · 时间"），元数据写入 template.json 并随模板库展示

### Deployment

- **CLI 生产模式**：`npm start` 默认自动构建并以单进程单端口托管（`NODE_ENV=production` + `CLIENT_DIST_PATH`），不再把 Vite dev server / ts-node-dev 暴露给现场参与者；`--dev` 保留开发者模式；未提供口令时自动生成强口令
- **服务端启动信息**：直接打印局域网访问地址；单端口自托管模式下 CORS 默认放行同源（公网反代部署仍强制显式配置）
- **开发代理**：Vite dev 代理 `/api` `/uploads` `/socket.io`，开发环境与生产同源行为一致

### Fixed

- 参与者输错昵称/重名时不再被踢下线（`joinRoom` 校验顺序修复）
- GIF 等短头图片魔数识别修正

## [2.0.0] - 2026-04-15

### Features

- **ZIP 模板导出/导入**：编排模板从 JSON 格式升级为 ZIP 打包格式，导出时自动打包画布内容引用的所有本地图片资源到 `assets/` 目录，导入时自动解压并上传图片到服务端，确保模板跨会话完整复用
- **模板图片上传接口**：新增 `POST /api/uploads/template-asset` 接口，支持主持人在 setup 阶段上传模板关联图片

### Breaking Changes

- 模板格式从 `.json` 改为 `.zip`，不兼容旧版 JSON 模板文件

## [1.0.1] - 2026-04-15

### Security

- **iframe sandbox 加固**：移除 `allow-same-origin`，防止参与者提交的 URL 页面逃逸沙箱访问主页面 DOM/Cookie（ShowcasePage.tsx）

### Refactor

- **提取 Excalidraw 公共工具模块**：`ContentViewer.tsx` 和 `PageEditor.tsx` 中重复的 4 个工具函数提取到 `client/src/utils/excalidrawHelpers.ts`
- **错误信息统一中文**：`roomManager.ts` 中所有英文错误信息替换为中文
- **Magic number 常量化**：`generateParticipantTicket` 中的硬编码重试次数提取为 `TICKET_GENERATION_MAX_ATTEMPTS` 常量

### Chore

- **移除未使用依赖**：从 `client/package.json` 中移除 `dompurify` 和 `marked`
