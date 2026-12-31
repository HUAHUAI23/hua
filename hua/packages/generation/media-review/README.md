# @hua/media-review

Host 按[模块规格](../../../docs/modules/MRV.md)管理视频任务的素材备案。适配器在 Cordis effect 中调用 `ctx.mediaReview.register(adapter)`，返回的函数负责停用。适配器声明 apiVersion 1、可用模型、需审核的媒体类型、各类型的 MIME 和字节上限，可附尺寸、宽高比和毫秒时长范围（含端点）。图片必须备案。配置项支持 text、select 和 secret，标签提供 zh 和 en。text 和 select 可以通过双语 `hint` 在控件下方显示说明。secret 只允许在 own 模式中声明。

`configure` 调用 setup 得到稳定的账号空间 ID，保存非密钥值和凭据引用。省略字段复查成功时沿用原凭据引用，在途视频可继续提交和清理。独立密钥仅在插件请求上下文中出现，连接密钥由 Host 注入。适配器通过 transport 发送单次请求，使用 signal 取消，并以 ReviewError 报告六类故障。find 仅在确认名称不存在时返回 undefined，无法确认时抛出临时错误。inspect 就绪时提供厂商引用或 HTTPS 地址。支持删除时 remove 应把已不存在视为成功。

`prepare` 接受已授权的任务媒体和候选连接，返回素材引用及同空间连接判定。有图片输入时，选线与画布的 `imageStatus` 均要求适配器支持该模型和图片。已有占用的任务只使用原适配器和空间。原空间仍有配置有效、已启用的连接时，备案适配器或视频渠道尚未加载会暂停任务。插件注册或连接配置变化后重新检查，两者都可用时复用原备案。新任务只复用 pending、submitting、processing 和 ready 记录，已经失败、被拒或正在删除的记录独立清理。上传被明确拒绝或限流不计尝试次数，审核被拒的已上传副本仍需回收。任务在终态事务中调用 release。list 和 progress 提供本地状态。URL 来源优先使用 register(adapter, relay) 绑定的中转。仅该中转可以访问同一连接的适配器设置，按记录 ID 上传并在处理结束时删除，即使中途重启仍能定位原件。registerRelay 提供不含设置的通用临时地址，文件来源直接获得可读流。退出时 dispose 停止所有调度，重启由任务服务按原任务 ID 继续。

`registrations` 供资产页和助手查询账号、状态、失败类别、任务和清理时间，不返回厂商原文、引用或密钥。适配器的 `inspect` 返回 `rejected` 时可用 `failure` 提供错误类别，未说明原因时记录为 `unspecified`。审核拒绝后即使原因是临时故障也不自动重试。`retry` 只受理已释放且没有其他可用副本的失败备案。手动重试的记录保留十分钟，重启后按 `pollMs` 继续，生成任务可复用。上传结果未知时先查找原名称，被拒的副本单独清理。`remove` 和定时清理使用相同的占用检查，临时清理失败保留记录，五分钟后重试。厂商删除返回 `auth_failed` 或 `permission_denied` 时，`deletionRefusal` 标明原因，自动清理暂停，重启后仍需手动重试删除或确认仅清理本机记录。连接、配置或适配器不可用时暂停自动清理，可确认仅清理本机记录，厂商副本需到厂商控制台删除。确认后若删除范围改变，须重新确认。适配器无删除能力时只清理本机记录和中转文件。

运行 `node hua/scripts/verify-media-review.ts` 检查通用服务新增的厂商依赖。包测试也执行该检查。

`uploadTimeoutMs` 单独限制每次原件上传，默认 600000 毫秒。凭据解析和普通请求使用 `requestTimeoutMs`，默认 60000 毫秒。图片中转结束后重新计算备案请求时限。任务取消或到期会停止等待，最后一个使用者退出时中止共享上传。上传超时返回 `HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT`，不禁用连接，也不发起视频生成。尚未提交备案的中转副本也按记录 ID 回收。

同时注册中转并声明 `limits.video` 的适配器可为支持的模型提供参考视频地址。`videoRelay` 按当前连接、模型和配置选择，配置变化或插件停用后拒绝继续提交。预检事件 `hua/generation/can-relay-video` 只检查自带密钥的候选连接，不读取凭据。

`reviewedVendors` 按各适配器的 `appliesTo` 检查生成厂商插件已保存的生视频连接与声明的默认地址，供插件页标注素材备案，不要求适配器 ID 与厂商 ID 相同。启用厂商的结果记入 `media_review_vendors`，插件停用后沿用。

`mediaReview.settings` 返回适用的适配器、双语开通说明、表单声明、非密钥值和可用状态。`mediaReview.configure` 提交完整字段，省略字段时仅可复查当前连接身份下的同一适配器。复查失败会暂停这条绑定，编辑后检查失败则保留原配置。任务按不同媒体对象报告已就绪数量，错误中的图片序号从 1 开始，按输入顺序计数。

带有中转桶创建选项的适配器通过选择字段的 `createBucket` 声明确认值，用 `hint` 说明费用。仅自动查找缺桶返回 `bucket_missing`，连接设置可在用户确认后用 `configure` 的同名创建参数再检查一次，保存时恢复默认值。

仅替换生成服务密钥时，`hua/connections/key-replaced` 通知已绑定的 `credential: connection` 适配器用新密钥重新检查空间。检查失败时旧空间不可用，图片和视频仍可独立使用。独立凭据的适配器不参与自动复查。

备案配置与生成连接共用 `@hua/connections` 的 `PluginSettingsSchema` 和字段校验。连接的项目、区域等非密钥设置参与绑定与空间判定。修改后须重新配置备案，即使适配器返回同名空间，也不能跨配置复用或清理远端副本。适配器收到的空间名仍是 `setup` 返回的原值。
