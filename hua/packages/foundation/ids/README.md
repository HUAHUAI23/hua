# @hua/ids

Hua 实体 id 的生成与品牌化类型（任务 F7a）。

- 所有实体 id 都是小写 UUIDv7。前 48 位是 Unix 毫秒时间，按字符串排序约等于按创建时间排序；同一毫秒内生成的 id 之间没有顺序保证。
- 品牌类型：`CanvasId`、`NodeId`、`AssetVariantId`、`EdgeId`、`MediaObjectId`、`GenTaskId`、`ConnectionId`、`DeviceId`、`ProjectId`、`SlotItemId`、`OrderId`。它们基于 `@deepseek-ai/dsh-brand`，在类型层面互不兼容，运行时仍是普通字符串。
- `newCanvasId()` 等函数生成新 id；`isUuidV7`、`uuidv7Timestamp` 用于判断格式与读取时间。
- 外部输入转成品牌类型前，用 `@hua/contracts` 中对应的 schema 校验，不要直接调用 `brandString`。
- 随机部分使用 `globalThis.crypto.getRandomValues`，Host 与 Client 都可以使用。

## Known Limitations and Deferred Work

无。
