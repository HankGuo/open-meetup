# 同题再投：用两次独立选择，决定下一段讲什么

一次进度检查能问“跟得上吗”，但不能区分“大家都跟上了”和“大家以为自己跟上了”。让同一批听众在讨论前后看同一道选择题。复投后如果分歧还在，讲师可以当场补一次演示，或者请两方各给一个反例。系统不判谁对，主持人也不需要导出姓名。

## 用四个浏览器会话试一遍

1. 按 [README](../README.md) 安装依赖并运行 `npm start`。在可信局域网内建房，新增一个互动页并开始播放。另用三个浏览器配置文件或手机加入。
2. 主持人点 **同题再投 → 填入工作坊示例**，或写自己的问题（最多 140 个 UTF-16 单元）和 2–4 个不同选项（各最多 60）。开始后锁定题目及顺序。进度检查和同题再投不能同时开启。
3. 首轮让三位参与者分别点 A、B、C。选择可跳过，点击即提交，不可改票。主持人只看答复数，点 **锁票，开始讨论**。建议每人先讲一个理由，不提前公布分布。
4. **开启复投**，让三位参与者都选 B，点 **公布对照**。B 从 1/3 变成 3/3，变化为 +66.7 个百分点。这个例子是演练，不是现场学习效果数据。
5. 点 **结束本题**。主持人可回看已公布的对照，在结束房间前下载 CSV。CSV 只含题次、选项字母、各轮计数和占比差，不含题干、选项文字、昵称、工号或票据。若要将它与教案对应，保留自己的原题顺序。

## 设计与约束

- 服务端执行 **独立作答 → 交换理由 → 再次选择 → 全场对照**。每次推进都校验题次和阶段。每轮限一个会话一票，重连保持去重；这不是一人一票的选举系统。每场最多 12 题。停止本题或返回编辑会中断未公布的题。主动关房会清空；意外重启后从 SQLite 恢复。
- 投票使用单独的 JSON RPC 回执，不推送全房成员列表。仅主持人打开面板且正在投票时才会周期性查询总数。票数分布在公布前不会进入客户端快照或主持人统计。任一轮不足 3 票则两轮均隐藏、不导出。阈值是产品保护措施，不是数学匿名保证；信任本机服务的操作者，勿收集敏感话题。
- 只按每轮的实际票数计算占比。不保存选项与会话的对应表，不声称有个人轨迹、出勤证明或培训增益。用户自行加载的链接、图片可能访问外网；默认界面不再请求 Google Fonts。

## 依据

- [Polling Pops](https://github.com/riojung/pollingpops) 提供课堂反馈、介入、复查的参考；[Particify 议题 1456](https://gitlab.com/particify/dev/foss/arsnova-webclient/-/issues/1456) 涉及结果公开控制。两者均非付费客户证据。
- [Peer Instruction 实施研究综述](https://pmc.ncbi.nlm.nih.gov/articles/PMC4353089/) 中提前展示首轮分布的影响并不一致，因此这里选择延迟公布，两轮完成再解释差异。教学研究并未验证这个应用。

## Reproduce locally

Use Go 1.27.5, Node 22+, npm 10+ and a Chromium installation. Playwright is a development dependency, not a runtime dependency.

```bash
npm ci
npx playwright install chromium
npm test
npm run lint
node scripts/profile-peer.cjs
node scripts/smoke-peer.cjs
node scripts/smoke-outcomes.cjs
```

Set `CHROMIUM_PATH` when using an existing compatible Chromium executable.

The microbenchmark validates 2,400 accepted votes (100 synthetic sessions × 12 questions × 2 ballots), in process only. It excludes the browser, network, admission and rendering. The browser smoke uses a real compiled client and server, one host and three separate mobile-sized sessions. It checks keyboard input, distribution suppression, reveal math, CSV contents and external HTTP requests. It does not substitute for testing actual venue Wi-Fi.
