# S2 · 媒体 HTTP 路由 Range 与 ETag

- 执行人 E2-codex，2026-12-12。
- 评审人 B0-claude、E1-codex。
- 关联 B2 的 MED-2，供 `@hua/media-route` 实现。

## 结论

媒体路由注册到 Desktop Host 的 `@deepseek-ai/dsh-host-webserver`，使用 `register({ kind: 'prefix', path: '/hua/media', resource })`。`WebResourceRoute` 的 Request → Response 接口与 Range、HEAD、ETag 的处理方式一致，也能提供进程内读取。相比直接接管 Node `IncomingMessage` 与 `ServerResponse` 的 handler，它让 webserver 统一负责 HEAD 正文抑制、Response body 流转发和请求中断取消。路由只负责 URL、媒体查找和 HTTP 表示，文件内容由 `ctx.mediaStore` 提供。路由不解析本地路径，也不接受客户端传入的文件名或扩展名。

Desktop 渲染层的 `<img>`、`<video>` 请求不需要自定义 header。它们使用 `dsh-app://app/hua/media/<id>` 同源 URL，由 Electron 的 `protocol.handle` 转发给本窗口所属的 Host。主进程在转发时移除渲染层提供的 `cookie`、`host`、`origin` 和 `sec-fetch-site`，附加自己保存的 `dsh-desktop-session` Cookie。Host 的 `webserver/authorize` 监听先执行 Host/Origin 来源检查，再调用 `connection.authentication.authenticate()` 校验 Cookie。来源不可信或 Cookie 不匹配都会拒绝。Cookie 不进入 Renderer，也不放在 URL 中。凭据每次 Host 启动随机生成，有效期覆盖该 Host 进程的生命周期，停止后失效。

`mediaStore.urlFor()` 的 Desktop URL 使用 `dsh-app://app` 同源应用路径，不包含令牌或密钥。不要在 Renderer 中直接拼接 `http://127.0.0.1:<port>`，也不要把 Host Cookie 放入 query 参数。S2 原型尚未装配真实 Desktop + Host + connection，因此 MED-2 的第一个集成测试必须验证无自定义 header 的 `<video>` Range 请求经过 Electron 转发、Cookie 注入和 webserver 授权后返回 206。

原件用内容寻址 sha256 作为强 ETag，例如 `"sha256-<content-hash>"`。缩略图和海报是不同字节，不能复用原件 ETag。派生资源 ETag 加上变体与生成规则版本，例如 `"sha256-<source-hash>-thumb-v3"`、`"sha256-<source-hash>-poster-v2"`。生成规则变化时递增该变体版本。变体 URL 带有同一版本，如 `?v=thumb&rev=3`，`?v=poster&rev=2`。原件及这些版本化 URL 可使用 `Cache-Control: private, max-age=31536000, immutable`。若 URL 不带变体版本，则必须改用要求重验证的缓存头，不能标 immutable。

支持单个 `bytes` Range。`bytes=start-end`、`bytes=start-` 和 `bytes=-suffix` 返回 206，并带 `Content-Range`、准确的 `Content-Length`。不支持多段 Range，格式错误、起点超过文件大小或后缀长度为零返回 416，并带 `Content-Range: bytes */<size>`。开放结尾超过文件末尾时截断到最后一个字节。

`If-None-Match` 与当前 ETag 相同时，GET 和 HEAD 都返回 304，不发送正文。带 Range 的请求只有在 `If-Range` 缺失或与当前强 ETag 相同的情况下才使用 Range。`If-Range` 不匹配时忽略 Range，返回完整的 200。路由只支持 GET 和 HEAD，其他方法返回 405 与 `Allow: GET, HEAD`。

HEAD 与对应 GET 使用同一套状态和表示头，只省略正文。响应体通过文件流或受控的 byte range 读取，客户端断开时取消流。`mediaStore.get` 返回空值时响应 404，授权失败由 webserver 的统一授权流程处理。

## 验证

无第三方依赖的原型脚本位于 [S2/spike.mjs](S2/spike.mjs)。它使用 Node `Request`、`Response` 和内存中的 36 字节媒体，逐项断言完整响应、三种 Range、HEAD、304、If-Range 回退、416、多段 Range 拒绝，以及原件、缩略图、海报的 ETag 不同和版本化 URL。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && (
  source "$HOME/.nvm/nvm.sh"
  nvm use default >/dev/null
  node hua/docs/spikes/S2/spike.mjs
)
```

生产实现还需要在 Host 集成测试中使用临时媒体文件和真实 `@deepseek-ai/dsh-host-webserver`，验证授权 Cookie、流式发送、客户端中断、文件不存在和跨进程请求。MED-2 的首个集成测试覆盖 Desktop 无自定义 header 的 GET + Range 转发。原型没有测量磁盘吞吐，也没有实现多段 Range、压缩或转码响应。

## 实施约定

- B2 的 `mediaStore` 暴露媒体元数据和受控读取入口，`@hua/media-route` 不直接打开 `$HUA_HOME/media`。
- Desktop route 只使用 Electron 转发提供的同源 Cookie 认证；Web 页面需要由其同源 Host 机制提供授权，不在 URL 中暴露凭据。
- 原件与派生资源使用互不相同的 ETag。派生 URL 中的 `rev` 必须与生成规则版本对应，调整规则时同时换版本 URL 与 ETag。
- `Content-Type` 来自已校验的媒体元数据；缺失或非法 MIME 时使用 `application/octet-stream`。
- Range 解析在响应头生成前完成，避免已经发送 200 后才发现 416。
- 任何媒体读取失败都结束当前响应并记录结构化错误，不泄露本地路径。
- 生成结果下载完成并计算 sha256 后才注册媒体对象，因此生成任务不会暴露未完成文件。
