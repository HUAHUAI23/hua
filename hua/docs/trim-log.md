# F5 第一轮瘦身清单（草稿）

生成命令：`node hua/scripts/closure.mjs`。清单来自当前 `pnpm-workspace.yaml`，不是早期估算。当前工作区 472 个包，闭包 431 个，待删包 31 个，保留但需后续复核的实验/测试包 81 个。根节点包含现有 Hua 工作区包 `@hua/db`。

## 根节点

| 根节点 | 依赖范围 | 原因 |
| --- | --- | --- |
| `@deepseek-ai/cordis` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/cordis-plugin-http` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/cordis-plugin-include` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/cordis-plugin-loader` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/cordis-plugin-timer` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/cosmokit` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh` | dependencies, optionalDependencies, peerDependencies, devDependencies | Desktop runtime root; apps/cli dependencies and devDependencies; Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-acp-app` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/acp-app is a shipped profile bundle |
| `@deepseek-ai/dsh-agent` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-agent-loop` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-agent-loop-testkit` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/agent-loop-testkit is used by retained tests; Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-agent-team` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-app-boot` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-attachment` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-base` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/base is a shipped profile bundle |
| `@deepseek-ai/dsh-bash-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-brand` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-browser-use` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-client-modules` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-client-test-runtime` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/client-runtime is used by retained tests |
| `@deepseek-ai/dsh-client-ui-slots` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-cordis-host-runner` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-cua` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-deepseek-auth` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-desktop` | dependencies, optionalDependencies, peerDependencies, devDependencies | apps/desktop dependencies and devDependencies |
| `@deepseek-ai/dsh-desktop-host` | dependencies, optionalDependencies, peerDependencies, devDependencies | Desktop Host runtime root; apps/desktop-host dependencies and devDependencies |
| `@deepseek-ai/dsh-desktop-publisher` | dependencies, optionalDependencies, peerDependencies, devDependencies | M0 explicitly retained desktop publisher |
| `@deepseek-ai/dsh-environment` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-browser-use-stagehand-native` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-claude-code-mods` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-tool-subagent-oar` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-experimental-tool-worktree` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-fs` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-fs-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-fs-sandbox` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-goal` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-headless` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/headless is a shipped profile bundle |
| `@deepseek-ai/dsh-hmr` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-im` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-jobs-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-lazy-require` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-llm` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-llm-mock-server` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/llm-mock-server is used by retained tests |
| `@deepseek-ai/dsh-llm-replay` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/llm-replay is used by retained tests; Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-loader-smoke` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/loader-smoke is used by retained tests; Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-lsp` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-mcp-client` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-mcp-resources` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-office-kit` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-official-bundles` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-package-manifest` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-plan-mode` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-plugin-manager` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-plugin-market` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-ptc-runtime-node` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-pwsh-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-remote-mock` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/remote-mock is used by retained tests |
| `@deepseek-ai/dsh-sandbox` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-sandbox-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-sandbox-policy` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-schedule` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-scope` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-sdk-app` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/sdk-app is a shipped profile bundle |
| `@deepseek-ai/dsh-sdk-client` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-sdk-minimal` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/sdk-minimal is a shipped profile bundle |
| `@deepseek-ai/dsh-session` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-data-persisted` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format-catalog` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format-v0-to-v1` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format-v1-to-v2` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format-v2-to-v3` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-format-v3-to-v4` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-persistence` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-persistence-jsonl` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-projection` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-query-sqlite` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-snapshot` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/session-snapshot is used by retained tests; Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-store` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-session-title-llm` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-shell` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-shell-env` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-skill` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-skill-filesystem` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-spill` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-spill-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-storage-domain` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-subagent` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-subagent-spawn-in-process` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-subprocess-local` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-system-prompt` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-terminal` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-terminal-panel` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-agent-team` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-ask-user` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-bash` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-bash-persistent` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-cordis` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-document` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-environment` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-fs` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-fs-search` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-goal` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-jobs` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-lsp` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-present` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-pwsh` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-pwsh-persistent` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-ralph` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-registry-native` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-registry-ptc` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-schedule` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-session-control` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-session-list` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-session-query` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-skill` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-str-replace-editor` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-subagent` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-subagent-control` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-terminal` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-testkit` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/test-support/tool-testkit is used by retained tests |
| `@deepseek-ai/dsh-tool-todo` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-web` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-workflow` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tool-workspace-dependencies` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-tools` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-typert-generator` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-user-questions` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-web` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-web-app` | dependencies, optionalDependencies, peerDependencies, devDependencies | packages/bundle/web-app is a shipped profile bundle |
| `@deepseek-ai/dsh-web-deepseek-api` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-web-fetch-http` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-workflow` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-working-directory` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/dsh-workspace` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@deepseek-ai/schemastery` | dependencies, optionalDependencies, peerDependencies, devDependencies | Imported by scripts or snapshot sources |
| `@hua/hello` | dependencies, optionalDependencies, peerDependencies, devDependencies | hua/packages/foundation/hello is a Hua workspace package |
| `@hua/hua-base` | dependencies, optionalDependencies, peerDependencies, devDependencies | hua/bundle/hua-base is a Hua workspace package |
| `@hua/ui-hello` | dependencies, optionalDependencies, peerDependencies, devDependencies | hua/packages/client/ui-hello is a Hua workspace package |

## 单独目录处理

| 路径 | 动作 | 原因 |
| --- | --- | --- |
| `python` | remove | M0 plan excludes the Python runtime from the Hua desktop fork |
| `website` | remove | M0 delivery target is the desktop application |
| `apps/plugin-market-generator` | remove | M0 plan excludes the plugin market generator |
| `apps/desktop-publisher` | retain | M0 explicitly retains the publisher for later reassessment |

## 待删包（本 PR 只登记，不删除）

| 包路径 | 原因 |
| --- | --- |
| `packages/connector/dingtalk` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/feishu` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/linear` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/notion` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/tencent-docs` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/tencent-meeting` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/connector/wecom` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/client-ui-claude-code-mods` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/client-ui-im-connector` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/client-ui-sidechat` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/computer-use-cua-driver-mcp` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-bundle` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-connector` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-connector-lark` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-connector-qq` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-session-commands` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/im-telegram-store` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/llm-mock` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/subagent-oar` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/webworker-packer` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/experimental/webworker-runtime` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/ssh/fs-ssh` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/ssh/sandbox-ssh` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/ssh/ssh` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/ssh/ssh-helper-runtime` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/ssh/subprocess-ssh` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/storage/storage-sqlite` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/subagent/subagent-acp` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/subagent/subagent-claude-code` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/subagent/subagent-codex` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |
| `packages/subagent/subagent-dsh-sdk` | 不在当前桌面、Hua、保留测试、profile bundle 或脚本导入闭包内，待第二步按组删除。 |

## 保留但看起来可疑的包

这些包目前被 profile、测试或脚本根节点保留。F3 与后续 bundle 清理完成后再逐个复核。

| 包路径 | 原因 |
| --- | --- |
| `packages/experimental/api-speech-to-text` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-api-speech-to-text |
| `packages/experimental/auto-review` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-auto-review |
| `packages/experimental/badge-skill-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-badge-skill-bundle |
| `packages/experimental/browser-use-chrome-devtools-mcp` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp |
| `packages/experimental/browser-use-playwright-mcp` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-browser-use-playwright-mcp |
| `packages/experimental/browser-use-runtime` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp → @deepseek-ai/dsh-experimental-browser-use-runtime |
| `packages/experimental/browser-use-stagehand-native` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-browser-use-stagehand-native |
| `packages/experimental/claude-code-mods` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-claude-code-mods |
| `packages/experimental/client-ui-connectors` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-client-ui-connectors |
| `packages/experimental/client-ui-cot-translation` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-cot-translation-bundle → @deepseek-ai/dsh-experimental-client-ui-cot-translation |
| `packages/experimental/client-ui-environment` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-client-ui-environment |
| `packages/experimental/client-ui-forge` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-client-ui-forge |
| `packages/experimental/client-ui-office-frame-forwarding` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-office-frame-forwarding-bundle → @deepseek-ai/dsh-client-ui-office-frame-forwarding |
| `packages/experimental/client-ui-read-aloud` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-client-ui-read-aloud |
| `packages/experimental/client-ui-stats` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-client-ui-stats |
| `packages/experimental/client-ui-voice-input` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-client-ui-voice-input |
| `packages/experimental/computer-use-cua-driver-native` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-computer-use-cua-driver-native |
| `packages/experimental/cot-translation-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-cot-translation-bundle |
| `packages/experimental/cua` | Kept through workspace dependency chain: @deepseek-ai/dsh-cua |
| `packages/experimental/cua-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-cua-bundle |
| `packages/experimental/cua-macos` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-cua-bundle → @deepseek-ai/dsh-cua-macos |
| `packages/experimental/cua-mcp` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-cua-mcp |
| `packages/experimental/cua-windows` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-cua-bundle → @deepseek-ai/dsh-cua-windows |
| `packages/experimental/deepseek-chat-import` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-deepseek-chat-import |
| `packages/experimental/environment` | Kept through workspace dependency chain: @deepseek-ai/dsh-environment |
| `packages/experimental/environment-local` | Kept through workspace dependency chain: @deepseek-ai/dsh-environment → @deepseek-ai/dsh-environment-local |
| `packages/experimental/environment-ssh` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-client-ui-environment → @deepseek-ai/dsh-environment-ssh |
| `packages/experimental/environment-ssh-config` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-client-ui-environment → @deepseek-ai/dsh-environment-ssh-config |
| `packages/experimental/forge` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge |
| `packages/experimental/forge-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle |
| `packages/experimental/forge-github` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge-github |
| `packages/experimental/forge-gitlab` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-forge-gitlab |
| `packages/experimental/forge-session` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge-session |
| `packages/experimental/frame-forwarding` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-office-frame-forwarding-bundle → @deepseek-ai/dsh-frame-forwarding |
| `packages/experimental/hook-protocol` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-hooks-claude-code → @deepseek-ai/dsh-hook-protocol |
| `packages/experimental/hooks-claude-code` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-hooks-claude-code |
| `packages/experimental/hooks-codex` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-hooks-codex |
| `packages/experimental/im` | Kept through workspace dependency chain: @deepseek-ai/dsh-im |
| `packages/experimental/inspector` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-inspector |
| `packages/experimental/inspector-profile` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-inspector-profile |
| `packages/experimental/liveshare` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-liveshare |
| `packages/experimental/liveshare-protocol` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-liveshare → @deepseek-ai/dsh-experimental-liveshare-protocol |
| `packages/experimental/office-frame-forwarding-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-office-frame-forwarding-bundle |
| `packages/experimental/plugin-market-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-plugin-market-bundle |
| `packages/experimental/ralph-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-ralph-bundle |
| `packages/experimental/read-aloud` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-read-aloud |
| `packages/experimental/read-aloud-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-read-aloud-bundle |
| `packages/experimental/sandbox-policy-git` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-tool-worktree → @deepseek-ai/dsh-experimental-worktree → @deepseek-ai/dsh-sandbox-policy-git |
| `packages/experimental/session-auto-resume` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-session-auto-resume |
| `packages/experimental/session-inspector` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-session-inspector |
| `packages/experimental/session-search` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-session-search |
| `packages/experimental/session-title-all-prompts-llm` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-session-titles-bundle → @deepseek-ai/dsh-session-title-all-prompts-llm |
| `packages/experimental/session-titles-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-session-titles-bundle |
| `packages/experimental/skill-badge` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-skill-badge |
| `packages/experimental/speech-to-text` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-speech-to-text |
| `packages/experimental/speech-to-text-deepseek` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-speech-to-text-deepseek |
| `packages/experimental/speech-to-text-sensevoice` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-speech-to-text-sensevoice |
| `packages/experimental/terminal-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-terminal-bundle |
| `packages/experimental/terminal-panel` | Kept through workspace dependency chain: @deepseek-ai/dsh-terminal-panel |
| `packages/experimental/text-to-speech` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-text-to-speech |
| `packages/experimental/text-to-speech-deepseek` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-text-to-speech-deepseek |
| `packages/experimental/timeline` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-timeline |
| `packages/experimental/tool-environment` | Kept through workspace dependency chain: @deepseek-ai/dsh-tool-environment |
| `packages/experimental/tool-ralph` | Kept through workspace dependency chain: @deepseek-ai/dsh-tool-ralph |
| `packages/experimental/tool-session-query` | Kept through workspace dependency chain: @deepseek-ai/dsh-tool-session-query |
| `packages/experimental/tool-subagent-oar` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-tool-subagent-oar |
| `packages/experimental/tool-terminal` | Kept through workspace dependency chain: @deepseek-ai/dsh-tool-terminal |
| `packages/experimental/tool-worktree` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-tool-worktree |
| `packages/experimental/translator` | Kept through workspace dependency chain: @deepseek-ai/dsh-sdk-client → @deepseek-ai/dsh-experimental-translator |
| `packages/experimental/voice-input-bundle` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-experimental-voice-input-bundle |
| `packages/experimental/webhook` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-webhook |
| `packages/experimental/webhook-github` | Kept through workspace dependency chain: @deepseek-ai/dsh → @deepseek-ai/dsh-webhook-github |
| `packages/experimental/worktree` | Kept through workspace dependency chain: @deepseek-ai/dsh-experimental-tool-worktree → @deepseek-ai/dsh-experimental-worktree |
| `packages/test-support/agent-loop-testkit` | Kept through workspace dependency chain: @deepseek-ai/dsh-agent-loop-testkit |
| `packages/test-support/client-runtime` | Kept through workspace dependency chain: @deepseek-ai/dsh-client-test-runtime |
| `packages/test-support/llm-mock-server` | Kept through workspace dependency chain: @deepseek-ai/dsh-llm-mock-server |
| `packages/test-support/llm-replay` | Kept through workspace dependency chain: @deepseek-ai/dsh-llm-replay |
| `packages/test-support/loader-smoke` | Kept through workspace dependency chain: @deepseek-ai/dsh-loader-smoke |
| `packages/test-support/remote-mock` | Kept through workspace dependency chain: @deepseek-ai/dsh-remote-mock |
| `packages/test-support/session-snapshot` | Kept through workspace dependency chain: @deepseek-ai/dsh-session-snapshot |
| `packages/test-support/tool-testkit` | Kept through workspace dependency chain: @deepseek-ai/dsh-tool-testkit |

## 处理顺序

## 第二轮候选（M1 之后再处理）

本节只登记候选，不在 F5 清单 PR 中删除。候选项仍被当前基线的 bundle、快照或门禁脚本引用，删除前要先替换对应的基线入口，并重新生成闭包清单。

| 候选范围 | 当前保留原因 | 后续前置工作 |
| --- | --- | --- |
| 非 Hua 的 profile bundle：`acp-app`、`sdk-app`、`sdk-minimal`，以及只为这些 bundle 存在的快照用例 | `packages/bundle/*` 和相关快照仍在当前闭包根节点中 | 删除或替换非 Hua profile 与快照入口，再复核发布 profile 的依赖闭包 |
| DeepSeek 账号、授权与遥测相关的包 | 当前基线 bundle 或脚本仍引用这些能力，`hua-base` 已停用，产品中不应出现 DeepSeek 品牌 | 先替换 Hua 的账号、凭据与诊断入口，确认品牌检查和 profile 组合不再引用它们 |
| `closure.json` 中仅由基线门禁脚本或 snapshot source 导入而保留的包 | 这些引用来自基线检查，而非 Hua 产品运行时 | 为 Hua 写对应门禁或快照实现，迁移引用后再按依赖组删除 |

第二轮的删除顺序由 B0 在 M1 后排入 backlog。每组变更都要重新运行 `node hua/scripts/closure.mjs`，并在删除 PR 中执行 `build:artifacts` 与受影响的聚焦测试。

第二个 PR 才删除包和目录。每组删除后运行 `pnpm run build:artifacts` 与相关聚焦测试，同步清理 workspace、tsconfig、vitest、policy、workflow 和文档引用。

Python SDK 目录删除后，Harness 根目录规则中关于两个 SDK 同步更新期望输出的要求不适用于 Hua。执行删除 PR 时提醒 B0 在 `hua/AGENTS.md` 补充说明。

## 2026-12-14 · F6 工作流与发布残留（#84）

移除只读取上游 CI、预览、桌面分发与自托管工作流的测试和 ci-compatible-toolcache.mjs。保留桌面闭包内的 desktop-publisher、发布预检、rollout 及 CUA 载荷测试，仅移除其中依赖已删除 YAML 的用例。客户端构建变量检查覆盖 Hua 三个工作流。
