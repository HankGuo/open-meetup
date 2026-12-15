# 现场验收工坊 / Field Lab

**Question:** Can someone other than the builder do the task? Move from presentations to a testable deliverable during the workshop. Each participant registers a physical station, a task and an observable outcome. A randomized rotation gives every project one to three testers. A blocked run becomes a private change request; only the original tester can report a successful repeat. This is a human report, not instrumented usability telemetry, a vote, an exam, or QA certification.

## 四个浏览器试一轮

1. 按 README 启动。主持人创建房间、加一页、开始播放，点「验收工坊」。填写挑战，选择每份由一人体验，点「开放登记」。
2. 三个参与者用隔离浏览器会话加入。点「验收工坊」，给自己的作品登记**现场位置、别人要做什么、看到什么算成功**。例如：窗边 3 号桌 / 用样例小票做报销单 / PDF 里日期与 26 元金额正确。作品不必上网，测试者到桌边操作。
3. 主持人确认在线数，点「冻结任务并分配」。每人看「我要体验」，去对应展位，不听作者提示，独立尝试，再记录成功或卡住的具体一步。所有人都须留在房间里。未提交结果之前，关闭面板或刷新会丢草稿。
4. 如果有人断线，先留时间重连。仍未回来，旁听者可「加入候补」，主持人点「给离线任务补位」。只转派离线且没有初测结果的任务，不抢在线者的任务。找不到替补则保留缺口。
5. 主持人点「发回反馈，开始复验」并确认。作者只看自己收到的记录。修好后写清改动，点「请原体验者复验」。**作者写了已改，不等于复验通过**。原体验者用原任务再做一次，可反馈仍卡住。已交记录锁定，每条卡点最多一次复验。
6. 主持人「结束互测」后下载数字汇总 CSV；作者「保存个人改进单」得到文本（包含自己作品的评语，分享前请检查）。正式结束房间或覆盖上一轮之前务必保存。提前结束也会把已交反馈交给作者，不能继续初测或复验。

## 计数和限制

- 设作品数为 n，目标体验者为 k，要求 1 ≤ k ≤ 3 且 n > k。冻结时所有登记用户都要在线；打乱后沿环给每人分配随后的 k 份，恰好 n × k 个任务。排除**同一会话**自评，不验证真实身份或团队利益冲突。
- 补位是尽力分配，不保证所有缺口都能填满。优先照顾有效任务较少的作品，选未体验过同一作品且负载低的在线者。每人总任务不超过 k + 1。不会把已交反馈对应的复验转给别人。
- 总缺口 = n × k − 已收初测。首测卡住 − 原体验者复验通过 = 仍未证实解决，含未改、未验、复验仍失败、提前离场。不能当作正式验收通过率。展位号用于定位，别将数字汇总当成无法反推身份的匿名数据。
- 短时掉线可凭 Ticket 在宽限期内恢复。永久离开、被移出或超时清理后，不再保留其展位文本和本人所写评语。已发放展位的计数保留，退出不缩减分母；结束后冻结汇总。小组和现场位置可能让人推断身份；服务端进程持有明文，仅适合可信局域网与非敏感样例。
- 只有一个活动房间。一轮工坊期间不同时开放进度检查、同题再投或返回编排。进入新一轮需要主持人确认清除上一轮。关房或重启后不恢复。无云端任务、账号校验、自动埋点或自动打开外链。

## Verify

Run `npm ci`, `npm test`, `npm run lint` and `npm run format`. With Playwright and Chromium available, run `node scripts/smoke-lab.cjs` (optional `CHROMIUM_PATH`, `LAB_SHOTS`). It launches the built app on loopback and uses one host and three independent mobile browser contexts. The separate real Socket.IO test exercises an offline volunteer replacement, access boundaries and stale requests. The 500 × 3 unit fixture checks assignment invariants, not simultaneous venue throughput.

Related designs: [FeedbackFruits peer allocation](https://help.feedbackfruits.com/hc/en-us/articles/37317127429010-Peer-Review-For-Teachers-Setting-up-NEW-UI), [Canvas late allocations](https://community.instructure.com/en/instructure/kb/articles/660698-unknown), [Maze task outcomes](https://help.maze.co/articles/6580904349-prototype-test-understanding-your-prototype-test-results). This implementation focuses on in-room remediation rather than LMS grades or instrumented click-path analysis.
