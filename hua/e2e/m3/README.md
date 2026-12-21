# E2E-M3a 一句话成片离线验收脚本与数据

[E2E-M3b 双入口实测与桌面复现](ACCEPTANCE.md)

对应任务：[Issue #356](https://github.com/HUAHUAI23/hua/issues/356)（`E2E-M3a`），依据以下模块规格的 §1、§10 编排：
- `hua/docs/modules/CHN.md`
- `hua/docs/modules/DIRECTOR.md`
- `hua/docs/modules/CMP.md`
- `hua/docs/modules/PLY.md`
- `hua/docs/modules/REF.md`

## 1. 复用的现有桌面夹具

本目录不重复实现桌面驱动或伪造网络传输，直接复用现有夹具：
- `hua/e2e/fixtures/three-shot-llm.ts`：`createScriptedLlmServer` 本地回环 Anthropic Messages SSE 回放服务
- `hua/e2e/fixtures/async-providers.ts`：`startAsyncProviderReplay` 异步视频生成回放服务（含 `x-hua-submission-token` 幂等去重对账）
- `hua/e2e/fixtures/three-shot-media.ts`：`SAMPLE_SHOT_MP4_PATH`（2 秒 H.264 样本，用于参考片路线绑定）
- `hua/e2e/compose-fixtures/`：`DISSOLVE_8S_CHECKPOINTS` 与 `@hua/compose` `EditListSchema`（校验三镜头 8 秒 EDL v1）
- `hua/profiles/hua/mock.patch.yml`：桌面 mock profile 补丁校验

## 2. 三条路线预期版本与计费次数矩阵

| 路线 | 入口 | 最终文档版本 | 画布收敛节点身份 | 最终选版 | 合成时长 | LLM 链计费 | 视觉分析计费 | 视频生成计费 | 合成 / 拒批 / 重启重复计费 | 计费总计 |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|
| 导演（`director`） | `preset:hua-director` | `doc:script@v2`、`style:profile@v1`、`doc:storyboard@v2` | `doc:storyboard:s01..s03`（3 节点） | `s01=v1, s02=v2, s03=v1` | `8000 ms` | `8` | `0` | `4` | `0 / 0 / 0` | `12` |
| 剧本工作台（`playbook`） | `panel:playbooks` | `doc:source@v1`、`doc:ep1-outline@v1`、`doc:ep1-script@v2`、`doc:ep2-outline@v2`、`doc:ep2-script@v4`、`doc:ep3-script@v2` | 不插画布（仅 `handoff` 交接确切版本） | — | 不合成 | `7` | `0` | `0` | `0 / 0 / 0` | `7` |
| 参考片（`reference`） | `panel:reference-video` | `doc:ref-storyboard@v2` | `doc:ref-storyboard:r01..r03`（3 节点） | `r01=v1, r02=v2, r03=v1` | `8000 ms` | `1` | `1` | `4` | `0 / 0 / 0` | `6` |

关键阶段约束（由 `runner.ts` 强制断言）：
- **审批**：`approval: 'rejected'` 步骤计费次数必须为 `0`，且禁止写文档或写画布；计费操作必须先获批准。
- **改稿与过期**：文档版本严格单调递增；改稿后下游标记过期（如工作台第 2 集大纲 `v1 -> v2` 令第 2、3 集过期，第 1 集保持可交接），重做对齐后过期集合清零。
- **插入**：`canvas.insertPlan` 与 `playbooks.handoff` 均禁止自动启动生成（`autoStartedGenerations === 0`）；重编收敛插入保持原有镜头身份数量不变并保留手改项。
- **选版与合成**：合成 EDL 必须与当前选定版本完全一致，符合 `@hua/compose` `EditListSchema` v1，本地合成计费恒为 `0`。
- **重启**：重启检查点核对恢复任务数、投递回执与未知状态冻结，且 `duplicateBillingCalls === 0`；同时通过 `startAsyncProviderReplay` 验证相同 `x-hua-submission-token` 重放返回原任务 ID 且不增加底层计费任务。

## 3. 无密钥读取验证

`m3.test.ts` 通过 `withClearedSecretEnv` 清空全部真实密钥环境变量（`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`ARK_API_KEY`、`VOLCENGINE_API_KEY`、`GOOGLE_API_KEY`、`GEMINI_API_KEY`、`HUA_API_KEY`），并结合 `assertNoSecretLeakage` 校验：
1. 三条路线固定输入、脚本化 SSE 响应与 `hua/profiles/hua/mock.patch.yml` 不含真实密钥、私钥或 Bearer 凭据。
2. 所有回放端点仅监听 `127.0.0.1` 回环地址，仅接受本次测试动态生成的随机 UUID 占位 key。

## 4. 聚焦验证与验收记录

运行命令（在隔离环境内）：

```sh
source hua/scripts/engineer-env.sh E5 >/dev/null && pnpm --filter @hua/e2e run test:m3
source hua/scripts/engineer-env.sh E5 >/dev/null && pnpm exec tsc -p hua/e2e/m3/tsconfig.json --noEmit
source hua/scripts/engineer-env.sh E5 >/dev/null && pnpm exec tsc -p hua/e2e/tsconfig.json --noEmit
```

验收结论：
- `pnpm --filter @hua/e2e run test:m3`：6/6 用例通过（三条路线全阶段账本、三镜头 8 秒 EDL v1 对齐、负例拒批/自动启动拦截、mina 动作块解析修复回归、确定性编译槽位/时长/环检测/指纹、回环服务与无密钥读取）。
- `tsc -p hua/e2e/m3/tsconfig.json --noEmit` 与 `tsc -p hua/e2e/tsconfig.json --noEmit`：0 错误通过。

## 5. mina 移植对照说明

- `hua/e2e/m3/replay-regression.ts` 移植自：
  - `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay-cases.ts`（动作块标题粘连、反斜杠续行、裸数组与空块解析修复回归用例）
  - `reference/mina/apps/api/src/modules/agent/compiler/compiler.test.ts`（确定性单镜编译的 `@ref` 首次出现去重槽位、中英文槽位渲染、时长回退 `adjustments`、缺失引用 `blockedRefs`、接续环检测与同输入同指纹断言）
- 未复制 mina 的服务端数据库存储、HTTP 路由或 zustand 画布 store；三条路线全部沿用 hua 的 Host 服务、Session 回放、本地合成 EDL v1 与回环 mock 夹具。
