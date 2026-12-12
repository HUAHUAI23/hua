# 真人备案连接「检查可用，过一会又不可用」

> 状态：已实施（2026-11-24，分支 `fix/media-review-binding-resilience`）。需要先跑 `db:upgrade:media-review-diagnostics`（只加一列）。
> 起因：灰度上一个火山备案连接，手动「重新检查」恢复可用后，几分钟内又自动变成不可用；同一时段 6 个真人视频任务以 `MEDIA_REVIEW_UNAVAILABLE` 失败，都没有提交到视频接口。

## 0. 诊断（灰度库只读 + 用该连接的 AK/SK 只读复现）

| 时间（UTC） | 事件 |
|---|---|
| 11-22 13:22 | 一张参考图上传时被火山拒绝：「Width must be between 300px and 6000px.」，备案记录 `d511…` 没有火山 id，任务结束后进入清理 |
| 之后每 5 分钟 | 清理认为「提交过就可能有副本」，先按名字 `ListAssets` 查找 |
| 11-24 08:42:38 | 手动重新检查：`ListAssetGroups`、`GetAssetGroup` 成功，连接 `ready` |
| 11-24 08:46:45 | 清理再次查找，连接变为 `unavailable / space_unavailable` |

复现：Mina 发出的 `ListAssets` 只带 `Filter: { GroupIds, Name }`，火山返回 `400 MissingParameter.Filter.GroupType`。错误码含 "Group"，被归为 `space_unavailable`，清理路径把整条连接标为不可用。补上 `GroupType: 'AIGC'` 后同一请求成功；这把 key 有 ListAssets 权限（此前看到的 403 来自不带 `ProjectName` 的请求，落在 default 项目上）。

## 1. 修复

| # | 改动 | 位置 |
|---|---|---|
| 1 | `find` 带 `GroupType: 'AIGC'`；`Name` 是模糊过滤，精确比对名字，最多翻 5 页（每页 50） | `drivers/volcengine/driver.ts` |
| 2 | `MissingParameter.*`、`InvalidParameter.Filter.*` 是我们的请求有误，归为 `rejected`，不再算空间不可用；明确指向项目或素材组的错误仍是 `space_unavailable` | `classifyVolcengineReviewError` |
| 3 | 清理（`release`）失败只记下原因、5 分钟后重试，**从不**把连接标为不可用：新任务不依赖它 | `review-engine.ts` |
| 4 | 上游已回答且什么都没创建的提交（`CreateAsset` 的 4xx 拒绝、限流）不计入尝试次数，于是清理知道没有副本，不再去查 | `review-engine.ts` `answeredWithoutCopy` |
| 5 | 连接停用时保存上游回答：调用名、HTTP 状态、上游错误码、消息、请求 id、时间（`media_review_bindings.error_detail`）；检查通过或重新保存时清空。设置页悬停原因可见。清理失败时错误码与详情一起更新 | `review-driver.ts` `failureDetailOf`、仓储、`FailureDetail.tsx` |
| 6 | 按火山公布的图片限制在**创建任务时**检查：格式（jpeg/png/webp/tiff/gif/heic/heif）、小于 30 MB、宽高都在 300–6000 px、宽高比在 0.4–2.5 之间（不含端点）。不合格的任务直接失败，指出第几张图和限制（`MEDIA_REVIEW_IMAGE_FORMAT` / `_FILE_SIZE` / `_DIMENSIONS` / `_ASPECT_RATIO`）；不知道的事实交给火山判断。不自动缩放或裁切 | `volcengineImageRefusal`、`MediaReviewTaskPort.assertAdmissible` |
| 7 | 按 AK 与接口限速（本进程）：ListAssets、DeleteAsset、组接口 5 次/秒，GetAsset 50 次/秒，CreateAsset 3 次/秒，都低于火山公布的账号级上限（该账号可能与其他系统共用）。限流（429 / FlowLimit）不计尝试、15–30 秒后重试、从不判失败 | `ArkCallPacer`、`review-engine.ts` |

上线后：已卡住的清理记录在下一轮按修好的查询找不到副本，直接删除；那几条有火山 id 的按 id 删除。连接需要手动重新检查一次。

## 2. 没做

- 只给人像图入库（文档建议非人像不必入库）：需要知道图里有没有人，画布通用流程无法判断，留作产品决定。
- 检查视频连接的 API Key 与备案项目一致：火山要求素材项目与生成用 Key 的项目一致，目前无法从 Key 读出项目。
- 多副本共享限速：限速是进程内的；限流仍按临时故障退避，不会停用连接。

## 3. 测试

- 驱动：API 替身像真实接口一样拒绝不带 `GroupType` 的 `ListAssets`；`find` 的请求体与翻页；错误分类；失败带上游回答与限流标记；图片限制的各个边界；限速间隔与低于公布上限。
- 引擎：清理时查找失败不停用连接、详情记下、之后重试成功；上传被拒的记录清理时不查找；限流 8 次不计尝试、不失败，之后正常就绪；设置错误保存上游回答、重新检查后清空。
- 任务端口：不合格的图片在创建任务时失败并指出第几张与限制；合格的照常规划。
- PostgreSQL：`error_detail` 写入为 jsonb 对象、检查通过与重新保存清空；升级脚本可重复执行。
- 网页：悬停详情逐行显示调用、上游返回、消息、请求 id、时间。
