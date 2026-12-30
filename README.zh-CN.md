# Open Meetup（简体中文）

**基于局域网的现场互动与 workshop / meetup 协作平台。**

主持人用一台电脑控制流程，参与者用手机或电脑浏览器加入。创建房间、提交作品、互测复验、同题再投、进度检查和成果导出都不依赖公网。

[English](./README.md) · [快速开始](#快速开始) · [全链路操作视频](./docs/media/open-meetup-walkthrough.mp4) · [贡献指南](./CONTRIBUTING.md)

![Open Meetup 主持端现场视图](./docs/media/05-host-live.png)

## 它解决什么问题

线下活动需要的不只是“主持人讲、参与者看”。Open Meetup 把现场任务、同伴体验、修改和复验串成一条可操作、可复核的流程，同时保留简单的部署模型。

- **验收工坊（Field Lab）**：参与者交叉体验作品，私密记录卡点；作者修改后请原体验者复验，缺失反馈不计通过。
- **同题再投（Peer Instruction）**：先独立投票，锁票讨论，再复投并比较两轮群体分布。
- **进度检查**：收集“可以继续 / 还需要时间 / 需要帮助”的匿名汇总，辅助主持人调节节奏。
- **自由画布与作品墙**：展示 Excalidraw 页面，收集 URL 或图片作品。
- **ZIP 编排模板**：把页面、画布和引用素材一起带到另一台主持机。
- **SQLite 重启恢复**：进程重启后恢复当前房间、Ticket、作品和互测进度。
- **成果导出**：匿名统计 CSV、互测汇总、个人改进单、自包含 Markdown / HTML 报告和可离线打开的主持人交接报告。

## 产品边界

Open Meetup 明确定位为**可信局域网内的单活动房间应用**。

- 一台主持机同时提供前端、API、实时事件和上传文件。
- 参与者设备必须能访问主持机的局域网地址。
- 没有公网账号体系、云数据库或多租户隔离。
- 默认使用确定性的本地聚类。可选 OpenAI 兼容接口可以指向同一局域网内的模型服务，核心流程不要求配置它。
- 参与者提交的外部链接会由浏览器打开第三方内容；需要完全本地演示时使用内置 `/demo-work.html`。

## 看一遍完整操作

视频使用真实的 Go 单二进制和内嵌 React 页面录制，包含桌面主持端与手机参与端：创建、加入、URL 提交、三人互测、真实进程崩溃重启、原体验者复验与导出。

**[观看 MP4 全链路视频](./docs/media/open-meetup-walkthrough.mp4)** · [查看全部截图](./docs/media/)

| 参与端提交                                          | 手机互测                                      | 主持端复验汇总                                    |
| --------------------------------------------------- | --------------------------------------------- | ------------------------------------------------- |
| ![参与端提交](./docs/media/04-participant-live.png) | ![手机互测](./docs/media/06-trial-mobile.png) | ![主持端复验汇总](./docs/media/07-trial-host.png) |

## 快速开始

### 现场运行

把构建好的 `open-meetup` 二进制复制到主持机即可。运行时不需要 Node.js、Docker、Redis 或单独安装 SQLite。

### 从源码构建

构建要求：Go `1.27.5`、Node.js `22`、npm `10` 或更高版本。

```bash
git clone https://github.com/HankGuo/open-meetup.git
cd open-meetup
npm ci
npm run build
./open-meetup serve --http=0.0.0.0:8080 --host-password='换成现场专用口令'
```

终端会打印局域网访问地址，例如 `http://192.168.1.20:8080`。把它发给同一网络内的参与者即可。

房间数据和上传资源默认写入 `./pb_data`。可以通过 `OPEN_MEETUP_DATA_DIR` 或 `--dir` 调整位置。

在源码目录中，也可以用启停工具：

```bash
npm start -- --host-password='换成现场专用口令' --port 8080
npm run logs
npm stop
```

未传口令时，`npm start` 和直接运行二进制都会生成强口令。正式活动建议显式设置，并区分主持人口令与参与者 Ticket。

## 主持人的第一场活动

1. **创建房间**：填写标题、主持人姓名、口令和人数上限。
2. **保存 Host Ticket**：换浏览器或隐私模式时用于恢复主持身份。
3. **编排页面**：新增画布、互动页，或导入 ZIP 模板。
4. **开始播放**：参与者打开局域网地址，用昵称加入。
5. **发起活动**：收集作品、进度检查、同题再投或验收工坊。
6. **修改后复验**：邀请原体验者确认卡点是否真正消失。
7. **结束前导出**：保存完整 HTML，参与者各自保存个人改进单，再勾选成果保存确认。匿名统计、互测汇总和个人改进单的隐私范围不同，分别按指引领取。

## 架构与数据

```text
主持端浏览器 ─┐
              ├─ 同源 HTTP RPC + SSE
参与端浏览器 ┘              │
                             ▼
                  Go + PocketBase 服务
                  ├─ go:embed 内嵌 React SPA
                  ├─ 单房间 RoomManager
                  ├─ SQLite 房间恢复
                  └─ 本地上传资源
```

操作通过 JSON RPC 完成，实时同步使用 Server-Sent Events。名单和步骤变化不重复广播大画布；页面内容优先使用增量更新。

生产入口为 `main.go` 与 `internal/meetup/`，前端为 `client/`。旧 `server/` Node.js 实现仅作为兼容测试目标，不参与单二进制或 `npm start` 的运行。

## 测试与质量门禁

```bash
npm test                     # 构建、单元/集成/竞态测试、五条浏览器全链路、大画布性能回归
npm run test:client:coverage  # 前端 V8 覆盖率与防回退门槛
npm run test:go:coverage      # Go 竞态测试与 75% 总语句覆盖门禁
npm run test:e2e:load         # 真实二进制的 50 客户端并发验收
npm run lint
npm run format
```

浏览器验收覆盖入口边界、Ticket 离线保留与恢复、进度检查、匿名导出、图片与模板链路及回滚、同题再投，以及验收工坊的真实崩溃重启。50 人验收同时检查重连、本地聚类、报告导出和干净停机。

当前覆盖率快照和分层说明见 [开发与测试指南](./docs/DEVELOPMENT.md)。

## 常用配置

| 变量                        | 默认值      | 用途                                                         |
| --------------------------- | ----------- | ------------------------------------------------------------ |
| `HOST_PASSWORD`             | 开发回退值  | 创建房间的主持人口令；正式活动使用显式值或 `--host-password` |
| `OPEN_MEETUP_DATA_DIR`      | `./pb_data` | SQLite 与上传资源目录                                        |
| `MAX_PARTICIPANTS_PER_ROOM` | `50`        | 默认人数上限，允许 `1–500`                                   |
| `DISCONNECT_GRACE_MS`       | `300000`    | 断线座位保留时长                                             |
| `IMAGE_UPLOAD_MAX_BYTES`    | `4000000`   | 单张图片大小上限                                             |
| `MAX_ROOM_ASSETS_BYTES`     | `268435456` | 单房间上传资源总配额                                         |
| `ALLOW_SVG_UPLOAD`          | 关闭        | 仅在明确需要时设为 `1`                                       |

完整配置见 [.env.example](./.env.example) 与 [单二进制架构指南](./docs/pocketbase-migration.md)。

## 文档导航

- [API 与实时协议](./docs/API.md)
- [开发、测试与覆盖率](./docs/DEVELOPMENT.md)
- [性能与交互审计](./docs/PERFORMANCE.md)
- [生产运维与容量预算](./docs/PRODUCTION.md)
- [产品、竞品与价值评估](./docs/PRODUCT-REVIEW.md)
- [运行时与组件复用 ADR](./docs/adr/0001-lan-runtime-and-component-reuse.md)
- [PocketBase 单二进制架构](./docs/pocketbase-migration.md)
- [验收工坊指南](./docs/trial-lab.md)
- [同题再投指南](./docs/peer-instruction.md)
- [现场试用检查单](./docs/workshop-pilot.md)
- [安全模型](./SECURITY.md)
- [更新日志](./CHANGELOG.md)

## 重新生成演示素材

安装 Playwright Chromium 与 FFmpeg 后运行：

```bash
npx playwright install chromium
npm run demo:record
```

脚本会启动隔离的回环地址服务，执行真实流程，保存九张截图并生成 `docs/media/open-meetup-walkthrough.mp4`，不会连接已有活动房间。

## 许可证

[MIT](./LICENSE) © Open Meetup contributors。捆绑依赖的许可证全文见[第三方许可说明](./THIRD_PARTY_NOTICES.md)。
