# @hua/style-profiles

Host 持有的项目或独立画布风格档案服务。档案保存在 `hua.db` 的可备份表中，每个作用域只有一个活动档案，保存使用乐观修订检查。画面正负提示词改变时，Host 在事务提交后发布 `hua/style-profiles/image-changed`，载荷为所在项目或画布的作用域。

首次保存必须传入 `expectedRev: null`。后续保存传入 `read` 返回的 `rev`。修订不匹配时服务抛出 `HUA_STYLE_PROFILE_REV_CONFLICT`，不会写入档案或 outbox。
