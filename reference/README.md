# reference/：只读参考代码

这里的代码**只用来阅读和对照移植**，不参与构建、lint、测试，也不允许修改。

| 目录 | 内容 | 版本 | 怎么得到 |
|---|---|---|---|
| `mina/` | mina 源码，**直接存放在本仓库中**。参考基线由产品负责人确定，取自 mina 提交 `37c4f99d`（2026-12-29）中受版本管理的文件，不含 `.git`、`.github`、`.gitignore`、密钥与构建产物；与 mina 的 GitHub 没有任何关联 | 2026-12-29 的确定版本（2026-12-30 更新；上一版为 2026-12-11，基于 `8eba5577`） | 克隆本仓库即有 |
| `dsh-base/` | harness 原始基线（本仓库标签 `base/dsh-0.2.3-alpha.4` 的只读检出，不提交） | 0.2.3-alpha.4（对应官方提交 `da0d984253`） | `bash hua/scripts/setup-reference.sh` |

准备 harness 原始基线的只读检出（mina 无需准备）：

```bash
bash hua/scripts/setup-reference.sh
```

规则：

- **不要修改这里的任何文件**，也不要在子模块里提交。移植时把需要的代码复制到 `hua/` 下改写，并在提交信息中注明来源（例如 `Refs: reference/mina/apps/api/src/modules/tasks`）。
- mina 的参考版本只在产品负责人要求时更新，由 B0 整体替换并检查密钥（这个目录在 `review-rules.yml` 的敏感路径中）。
- harness 的各种检查（lint、文档、重复代码等）必须排除 `reference/`；oxlint 已排除，其余检查在 F2 中逐一确认。
- `dsh-base/` 是 harness 改动之前的样子。我们会删改 `packages/` 中的代码，想看原版时到这里看；或者用 `git diff base/dsh-0.2.3-alpha.4 main -- <路径>` 查看改动。
