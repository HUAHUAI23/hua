# F5 第一轮瘦身记录

按计划估算的 78 个包不作为验收数字，删除范围以可复现的闭包清单为准。清单在删包前的 `adbf23c2e` 基础上生成，使用 F5 的 closure 脚本将官方 bundle 与安装目录列出的包纳入根节点。工作区共 483 个包，其中 450 个可达、22 个可移除，保留并待后续复核的实验与测试包有 81 个。生成命令为 `node hua/scripts/closure.mjs`，清单记录于 `hua/scripts/closure.json`。

## 根节点

| 根节点 | 依赖范围 | 原因 |
| --- | --- | --- |
| `@deepseek-ai/cordis` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/cordis-plugin-http` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/cordis-plugin-include` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/cordis-plugin-loader` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/cordis-plugin-timer` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/cosmokit` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 桌面运行时根节点；`apps/cli` 的依赖与开发依赖；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-acp-app` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/acp-app`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-agent` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-agent-loop` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-agent-loop-testkit` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/agent-loop-testkit`；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-agent-team` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-app-boot` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-attachment` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-base` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/base`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-bash-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-brand` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-browser-use` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-client-modules` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-client-test-runtime` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/client-runtime` |
| `@deepseek-ai/dsh-client-ui-connectors` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-client-ui-environment` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-client-ui-slots` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-cordis-host-runner` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-cua` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-cua-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-cua-mcp` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-deepseek-auth` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-deepseek-chat-import` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-desktop` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | `apps/desktop` 的依赖与开发依赖 |
| `@deepseek-ai/dsh-desktop-host` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 桌面 Host 运行时根节点；`apps/desktop-host` 的依赖与开发依赖 |
| `@deepseek-ai/dsh-desktop-publisher` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | M0 明确保留的桌面发布器 |
| `@deepseek-ai/dsh-dingtalk` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-environment` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-auto-review` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-badge-skill-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-browser-use-stagehand-native` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-claude-code-mods` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-cot-translation-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-forge-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-inspector-profile` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-liveshare` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-plugin-market-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-ralph-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-session-search` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-session-titles-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-terminal-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-experimental-tool-subagent-oar` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-tool-worktree` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-experimental-voice-input-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-feishu` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-fs` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-fs-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-fs-sandbox` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-goal` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-headless` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/headless`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-hmr` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-im` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-jobs-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-lazy-require` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-linear` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-llm` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-llm-mock-server` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/llm-mock-server` |
| `@deepseek-ai/dsh-llm-replay` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/llm-replay`；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-loader-smoke` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/loader-smoke`；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-lsp` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-mcp-client` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-mcp-resources` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-notion` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-office-frame-forwarding-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-office-kit` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-official-bundles` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-package-manifest` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-plan-mode` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-plugin-manager` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-plugin-market` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-ptc-runtime-node` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-pwsh-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-read-aloud-bundle` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-remote-mock` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/remote-mock` |
| `@deepseek-ai/dsh-sandbox` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-sandbox-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-sandbox-policy` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-schedule` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-scope` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-sdk-app` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/sdk-app`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-sdk-client` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-sdk-minimal` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/sdk-minimal`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-session` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-auto-resume` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-session-data-persisted` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format-catalog` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format-v0-to-v1` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format-v1-to-v2` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format-v2-to-v3` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-format-v3-to-v4` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-persistence` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-persistence-jsonl` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-projection` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-query-sqlite` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-snapshot` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/session-snapshot`；由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-store` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-session-title-llm` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-shell` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-shell-env` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-skill` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-skill-filesystem` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-spill` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-spill-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-storage-domain` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-subagent` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-subagent-claude-code` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-subagent-codex` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-subagent-spawn-in-process` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-subprocess-local` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-system-prompt` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tencent-docs` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-tencent-meeting` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-terminal` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-terminal-panel` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-timeline` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-tool-agent-team` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-ask-user` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-bash` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-bash-persistent` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-cordis` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-document` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-environment` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-fs` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-fs-search` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-goal` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-jobs` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-lsp` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-present` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-pwsh` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-pwsh-persistent` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-ralph` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-registry-native` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-registry-ptc` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-schedule` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-session-control` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-session-list` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-session-query` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-skill` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-str-replace-editor` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-subagent` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-subagent-control` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-terminal` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-testkit` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 保留测试使用的支持包 `packages/test-support/tool-testkit` |
| `@deepseek-ai/dsh-tool-todo` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-web` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-workflow` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tool-workspace-dependencies` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-tools` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-typert-generator` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-user-questions` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-web` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-web-app` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 随包分发的 profile bundle `packages/bundle/web-app`；列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-web-deepseek-api` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-web-fetch-http` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-wecom` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 列在官方 bundle 或安装目录中 |
| `@deepseek-ai/dsh-workflow` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-working-directory` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/dsh-workspace` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@deepseek-ai/schemastery` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | 由保留的脚本或快照源码导入 |
| `@hua/canvas` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/canvas/canvas` |
| `@hua/canvas-yjs` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/canvas/canvas-yjs` |
| `@hua/contracts` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/foundation/contracts` |
| `@hua/db` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/foundation/db` |
| `@hua/hello` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/foundation/hello` |
| `@hua/hua-base` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/bundle/hua-base` |
| `@hua/sample-notes` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua Agent 样板工作区包 |
| `@hua/ui-canvas` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 画布界面工作区包 |
| `@hua/ui-layout` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 布局界面工作区包 |
| `@hua/ui-layout-host` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 布局 Host 工作区包 |
| `@hua/ids` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/foundation/ids` |
| `@hua/media-store` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/media/media-store` |
| `@hua/test-support` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/test-support/test-support` |
| `@hua/ui-hello` | `dependencies`, `optionalDependencies`, `peerDependencies`, `devDependencies` | Hua 工作区包 `hua/packages/client/ui-hello` |

## 单独评估的目录

| 路径 | 动作 | 原因 |
| --- | --- | --- |
| `python` | 移除 | Hua 桌面产品不包含 Python SDK 运行时。 |
| `website` | 移除 | 本阶段交付目标为桌面应用。 |
| `apps/plugin-market-generator` | 移除 | M0 范围不包含插件市场生成器。 |
| `apps/desktop-publisher` | 保留 | M0 明确保留，供后续重新评估。 |

## 已删除包

| 包路径 | 原因 |
| --- | --- |
| `packages/experimental/client-ui-claude-code-mods` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/client-ui-im-connector` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/client-ui-sidechat` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/computer-use-cua-driver-mcp` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-bundle` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-connector` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-connector-lark` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-connector-qq` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-session-commands` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/im-telegram-store` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/llm-mock` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/subagent-oar` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/webworker-packer` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/experimental/webworker-runtime` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/ssh/fs-ssh` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/ssh/sandbox-ssh` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/ssh/ssh` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/ssh/ssh-helper-runtime` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/ssh/subprocess-ssh` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/storage/storage-sqlite` | 不在保留的桌面、Hua、profile、测试或脚本依赖闭包内。 |
| `packages/subagent/subagent-acp` | 可选外部 Agent 集成，未由保留的桌面 profile 挂载。 |
| `packages/subagent/subagent-dsh-sdk` | 可选外部 Agent 集成，未由保留的桌面 profile 挂载。 |

## 保留但看起来可疑的包

| 包路径 | 保留原因 |
| --- | --- |
| `packages/experimental/api-speech-to-text` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-api-speech-to-text |
| `packages/experimental/auto-review` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-auto-review |
| `packages/experimental/badge-skill-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-badge-skill-bundle |
| `packages/experimental/browser-use-chrome-devtools-mcp` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp |
| `packages/experimental/browser-use-playwright-mcp` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-browser-use-playwright-mcp |
| `packages/experimental/browser-use-runtime` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp → @deepseek-ai/dsh-experimental-browser-use-runtime |
| `packages/experimental/browser-use-stagehand-native` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-browser-use-stagehand-native |
| `packages/experimental/claude-code-mods` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-claude-code-mods |
| `packages/experimental/client-ui-connectors` | 通过工作区依赖链保留：@deepseek-ai/dsh-client-ui-connectors |
| `packages/experimental/client-ui-cot-translation` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-cot-translation-bundle → @deepseek-ai/dsh-experimental-client-ui-cot-translation |
| `packages/experimental/client-ui-environment` | 通过工作区依赖链保留：@deepseek-ai/dsh-client-ui-environment |
| `packages/experimental/client-ui-forge` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-client-ui-forge |
| `packages/experimental/client-ui-office-frame-forwarding` | 通过工作区依赖链保留：@deepseek-ai/dsh-office-frame-forwarding-bundle → @deepseek-ai/dsh-client-ui-office-frame-forwarding |
| `packages/experimental/client-ui-read-aloud` | 通过工作区依赖链保留：@deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-client-ui-read-aloud |
| `packages/experimental/client-ui-stats` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-client-ui-stats |
| `packages/experimental/client-ui-voice-input` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-client-ui-voice-input |
| `packages/experimental/computer-use-cua-driver-native` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-computer-use-cua-driver-native |
| `packages/experimental/cot-translation-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-cot-translation-bundle |
| `packages/experimental/cua` | 通过工作区依赖链保留：@deepseek-ai/dsh-cua |
| `packages/experimental/cua-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-cua-bundle |
| `packages/experimental/cua-macos` | 通过工作区依赖链保留：@deepseek-ai/dsh-cua-bundle → @deepseek-ai/dsh-cua-macos |
| `packages/experimental/cua-mcp` | 通过工作区依赖链保留：@deepseek-ai/dsh-cua-mcp |
| `packages/experimental/cua-windows` | 通过工作区依赖链保留：@deepseek-ai/dsh-cua-bundle → @deepseek-ai/dsh-cua-windows |
| `packages/experimental/deepseek-chat-import` | 通过工作区依赖链保留：@deepseek-ai/dsh-deepseek-chat-import |
| `packages/experimental/environment` | 通过工作区依赖链保留：@deepseek-ai/dsh-environment |
| `packages/experimental/environment-local` | 通过工作区依赖链保留：@deepseek-ai/dsh-environment → @deepseek-ai/dsh-environment-local |
| `packages/experimental/environment-ssh` | 通过工作区依赖链保留：@deepseek-ai/dsh-client-ui-environment → @deepseek-ai/dsh-environment-ssh |
| `packages/experimental/environment-ssh-config` | 通过工作区依赖链保留：@deepseek-ai/dsh-client-ui-environment → @deepseek-ai/dsh-environment-ssh-config |
| `packages/experimental/forge` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge |
| `packages/experimental/forge-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle |
| `packages/experimental/forge-github` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge-github |
| `packages/experimental/forge-gitlab` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-forge-gitlab |
| `packages/experimental/forge-session` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-forge-bundle → @deepseek-ai/dsh-experimental-forge-session |
| `packages/experimental/frame-forwarding` | 通过工作区依赖链保留：@deepseek-ai/dsh-office-frame-forwarding-bundle → @deepseek-ai/dsh-frame-forwarding |
| `packages/experimental/hook-protocol` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-hooks-claude-code → @deepseek-ai/dsh-hook-protocol |
| `packages/experimental/hooks-claude-code` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-hooks-claude-code |
| `packages/experimental/hooks-codex` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-hooks-codex |
| `packages/experimental/im` | 通过工作区依赖链保留：@deepseek-ai/dsh-im |
| `packages/experimental/inspector` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-inspector |
| `packages/experimental/inspector-profile` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-inspector-profile |
| `packages/experimental/liveshare` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-liveshare |
| `packages/experimental/liveshare-protocol` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-liveshare → @deepseek-ai/dsh-experimental-liveshare-protocol |
| `packages/experimental/office-frame-forwarding-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-office-frame-forwarding-bundle |
| `packages/experimental/plugin-market-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-plugin-market-bundle |
| `packages/experimental/ralph-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-ralph-bundle |
| `packages/experimental/read-aloud` | 通过工作区依赖链保留：@deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-read-aloud |
| `packages/experimental/read-aloud-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-read-aloud-bundle |
| `packages/experimental/sandbox-policy-git` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-tool-worktree → @deepseek-ai/dsh-experimental-worktree → @deepseek-ai/dsh-sandbox-policy-git |
| `packages/experimental/session-auto-resume` | 通过工作区依赖链保留：@deepseek-ai/dsh-session-auto-resume |
| `packages/experimental/session-inspector` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-inspector-profile → @deepseek-ai/dsh-experimental-session-inspector |
| `packages/experimental/session-search` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-session-search |
| `packages/experimental/session-title-all-prompts-llm` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-session-titles-bundle → @deepseek-ai/dsh-session-title-all-prompts-llm |
| `packages/experimental/session-titles-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-session-titles-bundle |
| `packages/experimental/skill-badge` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-skill-badge |
| `packages/experimental/speech-to-text` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-speech-to-text |
| `packages/experimental/speech-to-text-deepseek` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-speech-to-text-deepseek |
| `packages/experimental/speech-to-text-sensevoice` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle → @deepseek-ai/dsh-experimental-speech-to-text-sensevoice |
| `packages/experimental/terminal-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-terminal-bundle |
| `packages/experimental/terminal-panel` | 通过工作区依赖链保留：@deepseek-ai/dsh-terminal-panel |
| `packages/experimental/text-to-speech` | 通过工作区依赖链保留：@deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-text-to-speech |
| `packages/experimental/text-to-speech-deepseek` | 通过工作区依赖链保留：@deepseek-ai/dsh-read-aloud-bundle → @deepseek-ai/dsh-text-to-speech-deepseek |
| `packages/experimental/timeline` | 通过工作区依赖链保留：@deepseek-ai/dsh-timeline |
| `packages/experimental/tool-environment` | 通过工作区依赖链保留：@deepseek-ai/dsh-tool-environment |
| `packages/experimental/tool-ralph` | 通过工作区依赖链保留：@deepseek-ai/dsh-tool-ralph |
| `packages/experimental/tool-session-query` | 通过工作区依赖链保留：@deepseek-ai/dsh-tool-session-query |
| `packages/experimental/tool-subagent-oar` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-tool-subagent-oar |
| `packages/experimental/tool-terminal` | 通过工作区依赖链保留：@deepseek-ai/dsh-tool-terminal |
| `packages/experimental/tool-worktree` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-tool-worktree |
| `packages/experimental/translator` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-cot-translation-bundle → @deepseek-ai/dsh-experimental-translator |
| `packages/experimental/voice-input-bundle` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-voice-input-bundle |
| `packages/experimental/webhook` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-webhook |
| `packages/experimental/webhook-github` | 通过工作区依赖链保留：@deepseek-ai/dsh → @deepseek-ai/dsh-webhook-github |
| `packages/experimental/worktree` | 通过工作区依赖链保留：@deepseek-ai/dsh-experimental-tool-worktree → @deepseek-ai/dsh-experimental-worktree |
| `packages/test-support/agent-loop-testkit` | 通过工作区依赖链保留：@deepseek-ai/dsh-agent-loop-testkit |
| `packages/test-support/client-runtime` | 通过工作区依赖链保留：@deepseek-ai/dsh-client-test-runtime |
| `packages/test-support/llm-mock-server` | 通过工作区依赖链保留：@deepseek-ai/dsh-llm-mock-server |
| `packages/test-support/llm-replay` | 通过工作区依赖链保留：@deepseek-ai/dsh-llm-replay |
| `packages/test-support/loader-smoke` | 通过工作区依赖链保留：@deepseek-ai/dsh-loader-smoke |
| `packages/test-support/remote-mock` | 通过工作区依赖链保留：@deepseek-ai/dsh-remote-mock |
| `packages/test-support/session-snapshot` | 通过工作区依赖链保留：@deepseek-ai/dsh-session-snapshot |
| `packages/test-support/tool-testkit` | 通过工作区依赖链保留：@deepseek-ai/dsh-tool-testkit |

## 处理顺序

- 在包含完整 workspace 和安装目录清单的基线上生成 `closure.json`，再按该清单删除包与目录。
- 删除后同步更新 workspace、锁文件、tsconfig、产品包策略、工作流、Vitest 配置与文档引用。
- Python SDK 已删除。PR 中提醒 B0 在 `hua/AGENTS.md` 说明根目录关于 TypeScript 与 Python SDK 同步更新的规则不适用于 Hua。

## 第二轮候选（M1 之后再处理）

这里只登记候选项，不在 F5 中删除。它们仍被当前基线的 bundle、快照或门禁脚本引用，删除前需替换对应入口并重新生成闭包。

| 候选范围 | 当前保留原因 | 后续前置工作 |
| --- | --- | --- |
| 非 Hua 的 profile bundle：`acp-app`、`sdk-app`、`sdk-minimal`，及仅供这些 bundle 使用的快照用例 | 当前保留的 profile 与快照位于闭包根节点 | 删除或替换非 Hua profile 与快照入口，再复核发布 profile 依赖 |
| DeepSeek 账号、授权与遥测包 | 当前基线 bundle 或脚本仍引用这些能力，`hua-base` 已停用 | 替换 Hua 账号、凭据与诊断入口，确认品牌检查和 profile 不再引用它们 |
| 仅由基线门禁脚本或快照源码导入而保留的包 | 这些引用来自基线检查，非 Hua 产品运行时 | 为 Hua 实现相应门禁或快照，迁移引用后按依赖组删除 |

第二轮工作由 B0 在 M1 后排入 backlog。每组删除前重新运行闭包生成器，并执行 `build:artifacts` 与相关聚焦测试。

## 2026-12-14 · F6 工作流与发布残留（#84）

移除只读取上游 CI、预览、桌面分发与自托管工作流的测试和 ci-compatible-toolcache.mjs。保留桌面闭包内的 desktop-publisher、发布预检、rollout 及 CUA 载荷测试，仅移除其中依赖已删除 YAML 的用例。客户端构建变量检查覆盖 Hua 三个工作流。
