# 现场验收工坊 / Field Lab

**Question:** Can someone other than the builder do the task? Move from presentations to a testable deliverable during the workshop. Each participant registers a physical station, a task and an observable outcome. A randomized rotation gives every project one to three testers. A blocked run becomes a private change request; only the original tester can report a successful repeat. This is a human report, not instrumented usability telemetry, a vote, an exam, or QA certification.

## 四个浏览器试一轮

1. 按 README 启动。主持人创建房间、加一页、开始播放，点「验收工坊」。填写挑战，选择每份由一人体验，点「开放登记」。
2. 三个参与者用隔离浏览器会话加入。点「验收工坊」，给自己的作品登记**现场位置、别人要做什么、看到什么算成功**。例如：窗边 3 号桌 / 用样例小票做报销单 / PDF 里日期与 26 元金额正确。作品不必上网，测试者到桌边操作。
3. 主持人确认在线数，点「冻结任务并分配」。每人看「我要体验」，去对应展位，不听作者提示，独立尝试，再记录成功或卡住的具体一步。所有人都须留在房间里。未提交的登记、初测、修改和复验草稿会按当前用户、轮次、阶段和任务保存在本机浏览器，关闭面板或刷新后可恢复；主动清理本房间凭证会一并清除这些草稿。
4. 如果有人断线，先留时间重连。仍未回来，旁听者可「加入候补」，主持人点「给离线任务补位」。只转派离线且没有初测结果的任务，不抢在线者的任务。找不到替补则保留缺口。
5. 主持人点「发回反馈，开始复验」并确认。作者只看自己收到的记录。修好后写清改动，点「请原体验者复验」。**作者写了已改，不等于复验通过**。原体验者用原任务再做一次，可反馈仍卡住。已交记录锁定，每条卡点最多一次复验。
6. 主持人「结束互测」后可下载不含私人评语的离线交接 HTML 和数字汇总 CSV；作者「保存个人改进单」得到文本（包含自己作品的评语，分享前请检查）。正式结束房间或覆盖上一轮之前务必保存。提前结束也会把已交反馈交给作者，不能继续初测或复验。

## 计数和限制

- 设作品数为 n，目标体验者为 k，要求 1 ≤ k ≤ 3 且 n > k。冻结时所有登记用户都要在线；打乱后沿环给每人分配随后的 k 份，恰好 n × k 个任务。排除**同一会话**自评，不验证真实身份或团队利益冲突。
- 补位是尽力分配，不保证所有缺口都能填满。优先照顾有效任务较少的作品，选未体验过同一作品且负载低的在线者。每人总任务不超过 k + 1。不会把已交反馈对应的复验转给别人。
- 总缺口 = n × k − 已收初测。首测卡住 − 原体验者复验通过 = 仍未证实解决，含未改、未验、复验仍失败、提前离场。不能当作正式验收通过率。展位号用于定位，别将数字汇总当成无法反推身份的匿名数据。
- 短时掉线可凭 Ticket 在宽限期内恢复。永久离开、被移出或超时清理后，不再保留其展位文本和本人所写评语。已发放展位的计数保留，退出不缩减分母；结束后冻结汇总。小组和现场位置可能让人推断身份；服务端进程持有明文，仅适合可信局域网与非敏感样例。
- 只有一个活动房间。一轮工坊期间不同时开放进度检查、同题再投或返回编排。进入新一轮需要主持人确认清除上一轮。主动关房后不恢复；意外退出或重启可按下文恢复。无云端任务、账号校验、自动埋点或自动打开外链。

## 重启恢复与保留

- 默认 `npm start` 使用当前用户目录中的 `~/.open-meetup`；直接运行二进制时默认使用 `./pb_data`，也可用 `OPEN_MEETUP_DATA_DIR` 或 `--dir` 指定。在同一台电脑、同一目录重新启动，已提交的房间及互测状态会从 PocketBase SQLite 恢复。原浏览器会尝试重连，也可用原 Ticket 重进。新启动设置的主持人口令只用于创建新房，不能接管恢复中的房间。
- 已恢复的房间中，主持人和参与者从离线状态重新接入；默认在 5 分钟内重连，主持人超时会结束房间。超过 8 小时未更新的房间在下次启动时清理；运行期间主动关房会删除活动记录。机器关机时不会自动删除数据。未提交草稿只保存在对应浏览器的 localStorage，不能换设备恢复。已导出的文件由下载者管理；此功能不是归档、跨机器灾备或零数据丢失保证。
- SQLite 和上传附件保存在同一数据目录中，**不是加密归档**。请用操作系统权限保护该目录，不要复制或分享整个目录；能够读取目录的系统账号也能读取房间内容。快照损坏时启动会报错，不会把旧房间误认作新房间。
- 仅适合单进程、可信局域网。打开终端打印的私网 IP 地址；不支持几个进程共用同一数据目录。局域网传输仍是 HTTP，不输入敏感信息。需要完全新房时请使用一个全新的空数据目录；旧目录由管理员按保留策略处理。

## Verify

Run `npm ci`, `npm test`, `npm run lint` and `npm run format`. With Playwright and Chromium available, run `node scripts/smoke-lab.cjs` (optional `CHROMIUM_PATH`, `LAB_SHOTS`). It launches the real Go single binary on loopback and uses one host and three independent mobile browser contexts. It also kills and restarts the actual server during remediation, verifies the original tester can complete the pending retest, and opens the downloaded aggregate debrief in a browser with networking disabled. The Go integration suite separately exercises an offline volunteer replacement, access boundaries and stale requests. The 500 × 3 unit fixture checks assignment invariants, not simultaneous venue throughput.

Related designs: [FeedbackFruits peer allocation](https://help.feedbackfruits.com/hc/en-us/articles/37317127429010-Peer-Review-For-Teachers-Setting-up-NEW-UI), [Canvas late allocations](https://community.instructure.com/en/instructure/kb/articles/660698-unknown), [Maze task outcomes](https://help.maze.co/articles/6580904349-prototype-test-understanding-your-prototype-test-results). This implementation focuses on in-room remediation rather than LMS grades or instrumented click-path analysis.
