# Open Meetup

**[验收工坊：用 4 个浏览器让 3 份作品互测、改版、再验](./docs/trial-lab.md)** · 不投人气票。把一个真实任务交给邻桌，发现哪里卡住，修改后请同一个人重试。主持台看覆盖缺口，作者带走自己的改进单。

**[同题再投：4 个浏览器试一场](./docs/peer-instruction.md)** · 主持人出题，大家先独立选择，再讨论、复投。比较两轮选择占比，不追踪个人改票。

Open Meetup 是一个面向线下活动（工作坊、培训、分享会）的 **LAN-first 单房间实时互动系统**。

它把“主持人讲 + 参与者看”的静态流程，升级为“主持人编排 + 参与者实时提交 + 全员同步展示”的互动流程，同时保持部署简单、可控、低运维成本。

### English Summary

**Open Meetup** is a **LAN-first, single-room real-time interaction system for offline events** — workshops,
training sessions and meetups where the venue network is unreliable or absent.

- **Share → join → interact** — LAN address, nickname or ticket, live submissions and shared-screen sync
- **Field Lab** — distribute hands-on usability missions without self-review, rescue unanswered offline tasks, and retest changes with the original tester. [Live walkthrough](./docs/trial-lab.md).
- **Peer instruction** — freeze a question across two ballots, lock votes for discussion, then compare group distributions. [Try the four-session walkthrough](./docs/peer-instruction.md).
- **Live check-in** — an optional three-button prompt with anonymous totals that tell a facilitator whether to pause
- **Workshop outcomes** — hosts can save aggregate counters as CSV before closing the room
- **LAN-first by design** — runs entirely on the local network, so it keeps working with no internet
- **Host-controlled flow** — the host drives the pacing; participants submit from their own phones
- **Single-binary deployment (Wave 4 / PocketBase Go)** — compiles React SPA (`go:embed`) + SQLite persistence + Realtime SSE into **one executable** (`./open-meetup serve`), zero Node.js/Redis runtime needed. [Migration & single-binary guide](./docs/pocketbase-migration.md).
- **Optional BYOK AI clustering + silent offline fallback** — `CoCreateAggregator` supports streaming OpenAI-compatible `/v1/chat/completions` and degrades silently to deterministic local offline grouping when unconfigured or offline.
- **One-click Co-Creation Outcome Report** — export complete workshop reports as Markdown (`GET /api/rooms/{code}/report.md`) or 100% self-contained single-file HTML (`GET /api/rooms/{code}/report.html`).
- **Stack** — Go · PocketBase (SQLite + Realtime SSE) · React · TypeScript · Vitest · Go Race Tests

> Keywords: `meetup platform` · `workshop interaction system` · `event check-in app` · `live presentation audience engagement`
> `LAN-first realtime` · `self-hosted event software` · `Socket.IO room` · `offline conference tool` ·
> `live audience participation` · `nickname check-in` · `offline workshop app`

## 主持人交付：决策、启动、交接

**现场首选 Go 单文件**。拿到和版本对应的二进制、SHA-256 校验值及启动说明后，核对校验值。若从源码预备交付机（不在会场装开发工具），先运行 `npm ci --workspace client --ignore-scripts`、`npm run build --workspace client`，再运行 `CGO_ENABLED=0 go build -o open-meetup .`。本仓库未自动发布外部可下载资产；不能把源码 CI 当成已发布版本。

1. **先试网络。** 只用可信、隔离的场地局域网。启动 `./open-meetup serve --http=0.0.0.0:8090 --dir=./event-data`，先用主持机和一台参与设备验证可达，再展示加入地址。仅本机演练则绑定 `127.0.0.1:8090`。不做公网暴露、路由器端口转发或跨实例共享数据目录。默认在启动时生成一次主持口令；不要投屏或公开保存包含口令的终端输出。主持口令只用于开房，恢复旧房间使用原浏览器身份或原票据。
2. **再开场。** 给每个作品写清任务和可观察的成功条件。冻结任务后按「初测→改动→原体验者复验」推进。低于目标、未回来的体验者和未复验的改动分别记录；汇总不是正式审计或认证。
3. **看到没确认保存先暂停。** Go 运行时先写 SQLite，再确认关键变更。出现「未能确认保存」时，保持进程和资料目录，先查磁盘空间/权限，再刷新以核对现状并重试。可能已提交但网络回执丢失时，先读状态，不盲点两次。`/health` 的 `storageDegraded` 描述最近一次持久化尝试，不代表在线体检或容量承诺。
4. **最后先导出再关房。** 主持人下载可离线打开、打印的交接报告，或保留逐作品数字 CSV；作者下载私人改进单。报告分开显示未分配、已分配未收到和原体验者复验结果，不把缺席当失败。导出可能含活动信息，不使用敏感业务数据，分享前检查。Go 使用本地 SQLite 和单独的资产目录，应用不提供静态加密。关房先确认从 SQLite 移除房间，再处理附件；系统异常可能有未引用附件残留，停服后由管理员确认活动已结束再清理自己的目录。
5. **离线排练。** 运行 `OPEN_MEETUP_BINARY=./open-meetup node scripts/smoke-lab.cjs`（已安装 Playwright Chromium，或提供 `CHROMIUM_PATH`）。脚本使用四个隔离浏览器会话，强制终止并重启原生进程后完成复验和导出。它验证软件流程，不代表现场几十台设备通过验收。

下文出现的 `npm start` 是兼容保留的 **legacy Node/Socket.IO** 入口，不能与 Go 的数据目录、身份或安全约定混用。

## 目录

- [核心定位](#核心定位)
- [为什么做 Open Meetup？（Q&A）](#为什么做-open-meetupqa)
- [功能总览](#功能总览)
- [系统约束与边界](#系统约束与边界)
- [架构与运行模型](#架构与运行模型)
- [快速开始](#快速开始)
- [环境变量](#环境变量)
- [常用命令](#常用命令)
- [接口与协议](#接口与协议)
- [压测脚本](#压测脚本)
- [发布前检查清单](#发布前检查清单)
- [故障排查](#故障排查)
- [项目结构](#项目结构)
- [安全说明](#安全说明)
- [许可证](#许可证)

## 核心定位

- 同一时刻只维护一个活动房间（single active room）
- 主持人统一控制流程与节奏
- 参与者通过昵称首次加入，后续可通过 Ticket 恢复身份
- 明确拆分 `setup`（编排）与 `live`（播放）两个阶段
- 局域网优先，适配线下同场景协作
- 默认启动流程不依赖 Docker

## 为什么做 Open Meetup？（Q&A）

**Q：现在大家都做云端 SaaS，为什么你要做 LAN-first（局域网优先）？**
**A**：因为“物理同频”的场景不需要“云端绕路”。

- **网络稳定性**：线下活动最容易崩溃的就是外网带宽。在同一可互访的局域网内，核心协作与传图不依赖外网。
- **数据隐私**：内部培训、敏捷回顾常涉及机密数据。可在本地网络运行；同房间成员可查看展示内容，打开外部链接则会访问第三方站点。
- **消除注册阻力**：公网 SaaS 往往需要扫码或邮箱注册。我们希望参与者的体验是：输入局域网 IP -> 取个昵称 -> 马上开始互动。

**Q：为什么不用 MySQL/Redis，而是把房间状态全部放在内存里？**
**A**：为了追求极致的“部署成本”和“心智模型匹配”。

- **局域网断线恢复**：生产入口默认保存受保护的一份活动房间快照，重启后用原 Ticket 继续。[恢复规则与隐私边界](./docs/trial-lab.md#重启恢复与保留)
- **零部署门槛**：装好依赖后，运行 `npm start` 即可构建并启动。不需要配置数据库，小白也能当主持人。
- **符合线下活动的心智**：线下的会议室，开完会白板就要被擦掉。服务一旦关闭，状态自然销毁。ZIP 模板用于复用编排；另可在结束前导出匿名统计，两者均不包含学员提交的作品。

**Q：为什么只支持“单房间（Single Active Room）”，不支持多房间并发？**
**A**：这是产品的刻意克制（Opinionated Design）。
Open Meetup 的假想用户是**“一位正在主持活动的引导者”**，而不是提供公共服务的平台方。单房间设计让代码架构极其简单、优雅，同时完全满足了一个主持人在自己电脑上开一场活动的真实诉求。

**Q：既然数据在内存里，那怎么解决复用和备份的问题？**
**A**：我们用类似 PPT 的“文件模型”代替了“数据库模型”。
我们开发了**自包含的 ZIP 模板引擎**。你可以提前在家里编排好你的活动流程，导出为 `.zip`。到了活动现场，无论换了哪台电脑，只要导入这个 ZIP，所有的流程、画布和素材都会瞬间恢复。**就像是用 U 盘拷贝了一份互动的 PPT。**

**Q：如果我想把这个工具部署到公网上让异地的人用，可以吗？**
**A**：完全可以。
不建议。默认生产入口和恢复功能仅适用于可信局域网；不要将房间端口或恢复目录暴露到公网。单房间和主持人口令不提供多租户隔离。

## 功能总览

### 1) 页面类型

- `canvas`（自由画布）
  - 主持人使用 Excalidraw 编辑
  - 播放态只读展示
- `showcase`（互动页）
  - 参与者提交 `url` 或 `image`
  - 支持可选“排名皇冠”展示（按入场顺序标记已提交者中的前三位，非评分）
  - 同一参与者同一页面可反复提交，后一次覆盖前一次

### 2) 身份与会话

- 主持人与参与者均绑定 Ticket
- Ticket 有效性统一由后端判定
- 断线重连基于 `(userId, sessionId)` 与 socket 侧身份映射校验
- 首次加入/建房后前端会提示用户保存 Ticket

### 3) 编排模板（ZIP 格式）

- 支持导出 ZIP 模板（包含页面定义 + 画布内容 + 引用的图片资源）
- 支持在 `setup` 阶段导入 ZIP 模板，自动还原图片资源到当前房间
- 模板文件可跨会话、跨机器复用

### 4) 图片上传链路

- 图片通过 HTTP 二进制上传（`POST /api/uploads/image`）
- Socket 侧仅传作品 URL + 描述，避免 base64 大包推送

### 进度检查：判断要不要等一等

1. 主持人进入播放，点顶部的 **进度检查**（清单图标），再点 **发起进度检查**。
2. 参与者可选“可以继续 / 还需要时间 / 需要帮助”，也可以不答。不需要另外扫码、注册或填写身份。主持人点 **刷新汇总** 查看最新数字；点 **结束本轮** 查看本轮最终汇总。
3. 播放时或在结束确认框点 **下载进度检查 CSV**。每轮一行，只含轮次、状态和选项计数；房间清空后不能补导。

这是给现场主持人的节奏提示，不是考勤、测验或课程成效证明。同一参与会话每轮只计一次，重连不会重复计数；重建身份是新会话。主持人拿不到个人选项，不宜在小组公开猜测谁选了什么。返回编排会自动结束当前轮；关闭统计面板不会结束当前轮。每场最多 20 轮，不在服务器持久保存。

试用准备和验收见 [现场试用指南](./docs/workshop-pilot.md)。

### 主持人如何保留活动统计

在编排页或播放页点 **结束房间** 或 **退出**，再点 **导出匿名统计 CSV**。确认下载后再结束，或取消并继续互动。导出是当时的快照，结束、超时关房或重启后不能补导。

- 参与会话数不含主持人；同一身份重连不重复计数，重新注册则另算。会话不是实名人数。
- 会话提交率 = 至少成功提交一次的参与会话数 / 参与会话总数，无人加入时留空。链接与图片按成功提交次数统计，含更新，不是最终作品数。
- 离场、移出、断线清理或删页不扣减历史计数。服务端只为房间保留四个累计数字，为当前参与会话保存一个是否提交过的标记；不会为此另存作品。CSV 不带标题、姓名、凭证、图片、链接或描述。
- 浏览器验收步骤见 [贡献指南](./CONTRIBUTING.md#browser-smoke-test)。

## 系统约束与边界

- 仅支持单房间运行，不支持并发多房间
- 房间状态存储在内存（服务重启后房间状态丢失）
- 上传文件落地在本地文件系统（`server/uploads`）
- 适用于中小规模线下活动（不是公网大规模 SaaS 场景）

## 架构与运行模型

### 技术栈

- 前端：React + Vite + TypeScript
- 后端：Node.js + Express + Socket.IO + TypeScript
- 测试：Node Test Runner + Vitest

### 状态模型

- 房间状态：`MemoryStore`
- 核心编排：`RoomManager`
- 输入校验：`roomManager.validation.ts`
- 状态快照：`roomManager.state.ts`
- 上传清理：`roomManager.uploads.ts`

### 生命周期

1. 主持人创建房间（`setup`）
2. 主持人编排页面（增删改、排序、模板导入导出）
3. 主持人开始播放（进入 `live`）
4. 参与者按当前互动页提交内容
5. 主持人翻页/回编排/结束房间

## 快速开始

### 单二进制极速启动（PocketBase Go，推荐）

仅需构建一次即可产出零运行时依赖的单可执行文件（内嵌 React 前端 + SQLite 自动恢复 + Realtime SSE）：

```bash
npm install --workspace client --ignore-scripts
npm run build --workspace client
go build -o open-meetup .
./open-meetup serve --http=0.0.0.0:8080 --host-password=my-secret-1
```

更多单二进制参数、可选 BYOK AI 流式聚类（离线自动降级）及 Markdown / 独立 HTML 成果报告导出说明，详见 [docs/pocketbase-migration.md](./docs/pocketbase-migration.md)。

### 传统 Node.js 开发启动（保留兼容）

#### 环境要求

- Node.js 20+
- npm 10+

### 安装依赖

```bash
npm ci
```

### 启动

```bash
npm start
```

`npm start` 默认以**生产模式**运行：自动构建（首次或代码更新后）→ 单进程单端口托管前端与服务端。启动后会输出局域网访问地址（例如 `http://192.168.x.x:8080`）并尝试复制到剪贴板；若未通过 `--host-password` 指定口令，会自动生成强口令并打印在终端。

开发者模式（Vite 热更新 + ts-node-dev，仅限本机调试，不要用于现场活动）：

```bash
npm start -- --dev
```

### 停止与日志

```bash
npm stop
npm run logs
```

### 可选启动参数

```bash
npm start -- --host-password <口令> --port <访问端口> [--force-build] [--dev]
```

- `--host-password`：主持人口令，至少 6 位；不传则自动生成
- `--port`：访问端口（默认 8080，生产模式下同时是服务端端口）
- `--force-build`：忽略已有构建产物强制重新构建
- `--dev`：开发者模式

示例：

```bash
npm start -- --host-password my-secret-1 --port 8080
```

## 环境变量

### 常用

| 变量名          | 默认值     | 说明                                       |
| --------------- | ---------- | ------------------------------------------ |
| `HOST_PASSWORD` | `12345678` | 主持人口令（生产环境必填，至少 6 位）      |
| `LAN_PORT`      | `8080`     | CLI 启动时访问端口（生产模式即服务端端口） |

### 后端运行时

| 变量名                                 | 默认值      | 说明                                                                 |
| -------------------------------------- | ----------- | -------------------------------------------------------------------- |
| `HOST`                                 | `0.0.0.0`   | 后端绑定地址                                                         |
| `PORT`                                 | `3001`      | 后端端口                                                             |
| `MAX_PARTICIPANTS_PER_ROOM`            | `50`        | 新建房间默认人数上限（不含主持人）                                   |
| `DISCONNECT_GRACE_MS`                  | `300000`    | 断线保留窗口（ms）                                                   |
| `ROOM_CLEANUP_INTERVAL_MS`             | `30000`     | 断线清理轮询间隔（ms）                                               |
| `SOCKET_PING_INTERVAL_MS`              | `10000`     | Socket.IO ping 周期（ms）                                            |
| `SOCKET_PING_TIMEOUT_MS`               | `10000`     | Socket.IO ping 超时（ms）                                            |
| `TICKET_CHECK_RATE_LIMIT_MAX_REQUESTS` | `300`       | Ticket 校验接口限流阈值（每分钟，按 NAT 规模放宽）                   |
| `IMAGE_UPLOAD_RATE_LIMIT_MAX_REQUESTS` | `30`        | 图片上传接口限流阈值（每分钟/每票据）                                |
| `CORS_ALLOW_ORIGIN`                    | 见说明      | 允许的 CORS 来源；单端口自托管默认放行同源，公网反代部署必须显式配置 |
| `TRUST_PROXY`                          | `false`     | Express trust proxy 设置                                             |
| `SOCKET_MAX_HTTP_BUFFER_SIZE`          | `10000000`  | Socket 单包上限（字节）                                              |
| `MAX_PAGE_CONTENT_CANVAS_BYTES`        | `8000000`   | 单页画布内容上限（字节）                                             |
| `MAX_PAGE_CONTENT_TEXT_BYTES`          | `64000`     | 单页文本类内容上限（字节）                                           |
| `IMAGE_UPLOAD_MAX_BYTES`               | `4000000`   | 单张图片上传上限（字节）                                             |
| `MAX_ROOM_ASSETS_BYTES`                | `268435456` | 单房间上传资产总配额（字节）                                         |
| `SOCKET_EVENT_RATE_LIMIT_MAX`          | `180`       | 单连接事件限流（每 10 秒窗口）                                       |
| `CREATE_PASSWORD_MAX_FAILURES`         | `10`        | 口令连续错误锁定阈值（按 IP，5 分钟窗口）                            |
| `CREATE_PASSWORD_LOCKOUT_MS`           | `300000`    | 口令爆破锁定时长（ms）                                               |
| `HOST_PASSWORD_MIN_LENGTH`             | `6`         | 口令最小长度                                                         |
| `ALLOW_SVG_UPLOAD`                     | 关闭        | 设为 `1` 允许上传 SVG（有脚本风险，已加 CSP 沙箱）                   |

说明：

- 人数上限硬边界是 `1 ~ 500`
- 生产环境必须显式配置安全项（尤其 `HOST_PASSWORD`、`CORS_ALLOW_ORIGIN`）

## 常用命令

| 命令                    | 说明                                 |
| ----------------------- | ------------------------------------ |
| `npm start`             | 启动后端和前端（局域网友好模式）     |
| `npm stop`              | 停止 `npm start` 启动的进程          |
| `npm run logs`          | 持续查看 server/client 日志          |
| `npm run build`         | 构建 server/client                   |
| `npm test`              | 执行构建 + server 测试 + client 测试 |
| `npm run lint`          | ESLint 检查                          |
| `npm run format`        | Prettier 格式检查                    |
| `npm run sim:bulk-join` | 批量加入模拟（压测辅助）             |

## 接口与协议

详细文档：

- [docs/API.md](./docs/API.md)
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)

核心 HTTP 接口：

- `GET /health`
- `GET /api/room/current`
- `POST /api/room/ticket-check`（body: `{ "ticket": "TKT-..." }`）
- `POST /api/uploads/image`
- `POST /api/uploads/template-asset`
- `GET /uploads/:roomId/:fileName`（响应带 `CSP: sandbox`，SVG 强制下载）

核心 Socket 事件：

- 房间生命周期：`room:create` / `room:join` / `room:reconnect` / `room:leave` / `room:end` / `room:kick`（主持人移出参与者）
- 主持控制：`control:start-live` / `control:return-setup` / `control:next` / `control:prev`
- 编排相关：`pages:update` / `page:update` / `layout:import`
- 进度检查：`check-in:open/list/close`（仅主持人）和 `check-in:answer`（仅参与者）
- 匿名统计：`room:outcomes`（仅主持人，私有回执，不广播）
- 互动提交：`work:submit` / `upload:revert`
- 服务端推送：`state:sync`（不含页面内容）/ `content:update`（内容增量）/ `content:reset`（内容全量重置）/ `room:closed` / `room:kicked` / `rate:limited`

## 压测脚本

工程内置批量加入模拟器：

```bash
npm run sim:bulk-join -- --count 40 --server http://localhost:3001
```

常见参数：

- `--count <n>`：模拟人数
- `--spread-ms <ms>`：错峰启动间隔
- `--timeout-ms <ms>`：单连接超时
- `--auto-create-room`：无房间时自动建房
- `--end-room-on-exit`：结束时自动关闭模拟房间

## 发布前检查清单

建议每次发版执行：

```bash
npm run lint
npm run format
npm test
```

并额外做一次人工验收：

1. 主持人建房 -> 编排 -> 开始播放 -> 翻页 -> 回编排 -> 结束
2. 参与者首次加入、Ticket 重入、断网重连
3. `showcase` 的 URL 提交与图片提交都可正常展示
4. 结束房间后参与端收到 `room:closed` 并回到入口页
5. 多端同时在线时成员列表与当前页同步正常

## 故障排查

### 启动失败

- 先看 `npm run logs`
- 检查端口占用：前端端口（默认 8080）和后端端口（默认 3001）
- 检查 `HOST_PASSWORD` 是否为空（生产环境会阻止启动）

### 参与者无法加入

- 确认主持端与参与端在同一局域网
- 确认访问地址为主持机 LAN IP（非 `localhost`）
- 用 `GET /api/room/current` 检查是否存在活动房间

### Ticket 不可用

- 用 `GET /api/room/ticket-check?ticket=...` 验证
- 房间关闭、服务重启或超时清理后，旧 Ticket 会失效

### 图片无法上传

- 检查请求头 `X-Open-Meetup-Ticket`
- 检查请求头 `X-Open-Meetup-Page-Id`
- 检查 `content-type` 是否为 `image/*`
- 检查图片大小（前后端限制均为 4MB）

## 项目结构

```text
open-meetup/
├── client/                         # React 前端
├── server/                         # Express + Socket.IO 后端
├── scripts/                        # 启停/日志/模拟脚本
├── docs/                           # API 与开发文档
├── .env.example
├── README.md
└── README.zh-CN.md
```

## 安全说明

- Ticket 与 session 均由后端判定，前端不信任本地身份状态
- 上传路径在 HTTP 与存储层双重白名单校验
- 存储层做路径边界检查，防止路径遍历
- 非法图片类型与空 payload 会被拒绝

---

## 🧩 Hank 的 AI 工具矩阵

Open Meetup 是 Hank 个人 / 小团队工作流中**实时协作与分享**这一环。完整矩阵：

| 项目                                                           | 角色              | 状态              |
| -------------------------------------------------------------- | ----------------- | ----------------- |
| 🎬 [**video-studio**](https://github.com/HankGuo/video-studio) | AI 视频创作工作流 | v0.2.x · 持续迭代 |
| 🧠 [**agent-matrix**](https://github.com/HankGuo/agent-matrix) | Agent 注册与派单  | v0.x · 内测中     |
| 🤝 **open-meetup**（本仓库）                                   | 实时协作与分享    | v0.x · 稳定       |
| 🌐 [**webppt**](https://github.com/HankGuo/webppt)             | 内容展示与沉淀    | 在线运行          |

> 公众号「**算力白肉**」会同步更新实战案例与产品决策记录。

---

## 📄 License

本项目以 [MIT License](LICENSE) 开源。

**商业使用完全自由**，保留版权与许可声明即可。如需定制开发、长期支持、API 接入、商务合作，请联系：`superai@agent.qq.com`

<details>
<summary><sub>微信公众号 · 扫码关注「算力白肉」</sub></summary>

<img src="./assets/wechat_qr.jpg" alt="公众号「算力白肉」二维码" width="120"/>

</details>


---

## Author & Links

- **HANK**（五花肉 / 算力白肉）· Chengdu AI & FDE practitioner · [aichi.food](https://aichi.food/)
- **RAYDA-TECH · 睿达技术 · 成都** · [rayda-tech.com](https://rayda-tech.com/)
