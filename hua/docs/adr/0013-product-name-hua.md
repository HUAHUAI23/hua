# ADR-0013：产品名 hua 及其标识

- 状态：已接受（2026-12-12）
- 日期：2026-12-12

## 决定

产品名为 **hua**，界面显示 `Hua`。所有标识统一从这个名字派生：

| 项 | 取值 |
|---|---|
| 仓库与代码目录 | 私有仓库 `hua`；桌面端代码在顶层 `hua/`，云端在 `cloud/` |
| 包名前缀 | `@hua/*` |
| harness profile 与 bundle | `hua`、`hua-base` |
| appId | `ai.hua.desktop`（暂定；第一个对外安装包之前定死，买好域名后改为反写域名） |
| URL 协议 | `hua://` |
| 数据目录 | `~/.hua`（环境变量 `HUA_HOME`） |
| 本地数据库 | `hua.db` |
| 错误码与 Session 事件 | `HUA_<DOMAIN>_<REASON>`、`hua/<domain>/<event>` |
| 项目包扩展名 | `.hua` |

此前文档中的临时名 `Studio`（`@studio/*`、`studio.db`、`studio://` 等）已全部替换。还没有写代码，所以没有迁移成本。

## 约束

- 遵守 harness 品牌规范：产品名中不使用 DeepSeek Harness 商标；可以说明「基于 DeepSeek Harness 构建」；保留 MIT 许可声明。
- appId 在 M5 内测之前必须定死。
