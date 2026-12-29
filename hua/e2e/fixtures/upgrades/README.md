# 桌面测试包升级样本

| 主干提交 | 已交付的测试包 | 画布版本 | 生成任务版本 |
| --- | --- | --- | --- |
| `24d0b4c84` | [2026-12-27](https://github.com/HUAHUAI23/hua/actions/runs/52136151288) | 7 | 6 |
| `2fc622f49` | [2026-12-27](https://github.com/HUAHUAI23/hua/actions/runs/52161871608) | 7 | 8 |
| `56b5875a0` | [2026-12-28](https://github.com/HUAHUAI23/hua/actions/runs/52325616906) | 10 | 8 |

每份库由对应提交的 `upgradeHuaDatabase` 建表，使用该提交的画布、媒体、故事资产、文档、工作台、知识库、模板、连接与生成任务服务写入。前两份以画布为归属，最后一份已登记工作区。写作样本按旧版 `playbooks/tests/catalog.spec.ts` 的恢复用例写入首集采纳记录，两集完成一集，封面应显示 2/4。生成任务由本地回放返回一张 PNG。测试连接只在内存里接收随机密钥，保留库里的凭据引用，不保存密钥或凭据文件。

固定库只含一张画布和一份作品。工作区路径统一替换为 `/default-workspace` 后用 SQLite `VACUUM` 和 gzip 压缩。用旧提交生成新样本时保留既有样本，以免当前建表代码掩盖不兼容的迁移。

`hua/bundle/hua-base/tests/release-upgrade.spec.ts` 使用当前桌面启动迁移清单检查备份、重启与回退。回退用例按每份旧库的迁移记录限制各模块的最高版本。中断用例在知识库表增加导出目录字段后、事务提交前退出子进程。

同名的 `.workspace.json` 由旧版工作区服务登记默认工作区并绑定会话后写出。`.jsonl` 来自旧提交的 Agent 循环和 JSONL 会话存储，使用本地模型回放一轮问答，画布绑定该会话 ID。日志只替换了工作目录并解除压缩。桌面用例 `hua/e2e/release-upgrade.electron.ts` 在独立目录恢复工作区路径和压缩日志，按内容散列放回共用的 `map.png` 和 `../sample-shot.mp4`，由真实 Host 完成升级。最早的样本另预置同名知识库目录，核对用户文件和导出的资料都能保留。
