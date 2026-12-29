# @hua/account-platform

桌面版和浏览器版为 `ctx.huaAccountPlatform` 选择不同的实现。

浏览器版配置 `runtime: web`，按云端来源和持久设备 ID 从 Host 凭据服务读写专用 grant。申请短码前通过 `huaCredentialStorage.status()` 确认系统钥匙串或文件主密钥可用。该记录不作为模型连接密钥提供。

桌面版通过专用 IPC 通道委托 Electron 主进程打开已校验的授权网址、接收应用协议回跳并使用 `safeStorage` 加密读写 `$HUA_HOME` 下的刷新记录。两个版本均在 `@hua/account` 之前加载此插件，不向页面开放通用解密操作。
