# @hua/reference-video

[REF 参考片复刻](../../../docs/modules/REF.md)的 Host 服务定义。工具和面板共用 `ctx.referenceVideo`。调用方从可信上下文取作用域、会话和作者，服务逐次核对文档、原片、绑定和运行的权限。不可访问和不存在的资源均报 `HUA_REF_NOT_FOUND`。

## 调用约定

- `attach` 将同域分镜文档与已导入的视频绑定。同源重试复用绑定，换源须先 `detach`。解除绑定保留 DOC 历史，活跃分析须先取消并等待终态。
- `read` 默认读取已存分镜，指定 `runId` 读取分析候选。游标限于本绑定的文档版本或指定运行的序号。收到 `HUA_REF_INVALID_RANGE` 时检查页大小并从首页重读。按镜号读取时省略游标和页大小。
- `sample` 使用原片上的整数毫秒半开区间。先用 `estimate` 确认外发内容和费用上限，再由 Host 提供与当前会话、请求键、指纹和预算匹配的审批。只有 `analyze` 可能产生费用。更换请求键需要重新审批。
- `analyze` 在同域内用原键重试时，改变输入报 `HUA_REF_KEY_CONFLICT`。输入相同且当前会话、审批会话、请求键、指纹、预算金额与币种均与原审批一致时，返回原运行的当前状态。审批不匹配报 `HUA_REF_APPROVAL_REQUIRED`，原运行保持不变。
- `save` 只采纳本绑定成功运行中的指定镜头，整批校验后只写一次 DOC。遇到 `HUA_DOC_VERSION_CONFLICT` 先读最新稿，写入结果不明时先核对历史。候选不自动覆盖手改稿。

## 事件

- 绑定或解除提交后，`hua/reference/changed` 发送 `ReferenceChanged`，包含作用域、绑定 ID、文档 ID、操作和修订号。按绑定的 `rev` 去重。
- 状态变化或一批结果提交后，`hua/reference/progress` 发送 `RefProgress`，包含作用域、绑定 ID、运行 ID、序号、状态、已完成批数、总批数和可选错误码。按运行的 `seq` 去重。

断线或跳号后用 `read` 重读。事件用于同步视图，不直接进入模型输入。

## 契约测试

`createFakeReferenceVideo` 接收内存 DOC、当前调用方、可读视频帧和视觉模型夹具。用 `start` 控制出队，`settle` 模拟结果提交或取消完成。单批模型夹具的报价包含输出上限。fake 只识别空正文和自身写入的镜头 JSON 数组，其他正文拒绝覆盖。请搭配 `createFakeDocuments` 使用。实际 CHN 正文解析、MED 解码、模型调用、Session 记录和持久化由后续 Host provider 负责。

`tests/contract.ts` 导出 `referenceVideoContract(setup)`。每例独立准备两个互不可见的域、空白分镜、两秒原片和可控的执行器。主域另备一支可换绑的视频。参见 [内存夹具](tests/fake.spec.ts)，真实 provider 可替换夹具复用同一套用例。
