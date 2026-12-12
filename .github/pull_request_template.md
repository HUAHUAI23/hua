<!-- 标题格式：[任务ID] type(scope): 概要，例如 [MED-1] feat(media): 导入时按 sha256 去重 -->

## 任务

Closes #<Issue 编号>

## 变更内容

-

## 验证方式

- [ ] 单元测试 / 契约测试：
- [ ] 手动验证步骤：
- [ ] UI 变更已附截图或录屏

## DoD（见 05-definition-of-done.md）

- [ ] 类型检查、lint、测试全部通过
- [ ] 公开接口变更已通知消费方并更新文档
- [ ] 数据库迁移可重复执行（如有）
- [ ] 新增的数据实体已在 09 数据归属中登记（如有）
- [ ] 修改了核心层基线代码（cordis、core、session、Session 格式）时，已有对应的 ADR

## 审查

审查人请评论 `/approve <工程师ID>` 或 `/changes <工程师ID>`。

<!-- 以下 trailer 会进入 squash 后的提交信息，请保持格式 -->
Task: <任务ID>
Engineer: <执行人工程师ID>
Reviewed-by: <审查人工程师ID>
