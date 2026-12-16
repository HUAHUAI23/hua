# @hua/credentials-keychain

Desktop Host 侧的 `ctx.credentials` provider。Electron 主进程通过私有 Desktop Host IPC 加密和解密完整的 credential 文档，Host 只在 `$HUA_HOME/credentials.enc` 保存密文。

## 使用

在 Desktop Host composition 中加载 `@hua/credentials-keychain`。默认文件路径为 `$HUA_HOME/credentials.enc`，默认数据目录为 `$HOME/.hua`。测试或特殊部署可以指定 `path` 或 `huaHome`。provider 需要 Desktop Host 私有 IPC。系统钥匙串不可用时，credential 操作返回稳定的 `HuaKeychainError`，不会回退到明文存储。

`resolve`、`set`、`unset` 与记录操作实现 `ctx.credentials` 服务。`describe` 只返回掩码预览。只有操作需要读取值时，Host 才会请求主进程解密。

## 存储与错误

provider 通过主进程的 `safeStorage` API 加密一个带版本号的 JSON 文档。密文文件权限为 `0600`，其父目录以 `0700` 创建。写入使用仓库的原子替换与跨进程文件锁，读取者只会看到完整的旧文档或新文档，并发修改会保留其他 credentials。

主进程解密失败返回 `HUA_KEYCHAIN_CIPHERTEXT_INVALID`，加密失败返回 `HUA_KEYCHAIN_OPERATION_FAILED`，IPC 不可用返回 `HUA_KEYCHAIN_STORAGE_UNAVAILABLE`。错误消息不包含 credentials、明文或 safeStorage 原生异常文本。provider 不会把值复制到环境变量或日志。
