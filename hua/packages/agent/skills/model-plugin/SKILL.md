---
name: model-plugin
description: 用户要按接口文档接入生图、生视频模型或中转站，配置认证，或修改、排查生成插件时使用。
---

## 要做成什么

先用 `list_models` 和 `list_vendors` 确认用户需要的是新模型还是已有模型的新渠道。装好后，厂商出现在「设置 → 生成模型 → 新增连接」，模型可在画布和助手中使用。用户自己填密钥，进度、入库、用量、花费确认和重启后继续都由 Hua 处理。

暂不支持音频和对话模型，遇到时直接告诉用户。

## 先从接口文档找出这些

- 服务地址、获取密钥的网页，以及认证方式。核对密钥个数、认证头名称和前缀、签名原文和编码、时间戳、区域或项目等必填项。
- 提交生成的路径、请求体和模型名，提示词、画幅、参考图或首尾帧分别是哪个字段。
- 提交后直接返回结果，还是返回任务号再查询。查询的路径、各个状态的写法和结果地址在哪里。
- 有没有不花钱的接口可以检查密钥，例如模型列表。

文档缺了请求体或查询方式时向用户要，不猜。用户只给了网址时先读网页。

**不要向用户要密钥。** 用户把密钥发到对话里时，不使用、不写进文件，提醒用户到厂商处换一个新密钥，再填到设置里。

## 步骤

1. **写文件。** 在当前工作目录新建文件夹，照下方模板写 `package.json`、`cordis.patch.yml`、`index.js`。模板含两个模型：`image` 同步返回，`video` 提交后轮询。图片接口也要轮询时，照 `video` 写它的 `start` 和 `poll`，`getTaskMode` 返回 `'async'`。只保留用得到的模型和 `offers` 条目。
2. **安装。** 用 `plugin_manager` 的 `install_bundle`，`target` 写文件夹的绝对路径。返回 `applied` 才算生效。返回 `failed` 时按 `error` 改好文件，用 `remove_bundle` 卸载后重新安装。
3. **核对。** 用 `list_models` 确认新模型已列出。此时还没有连接，显示不可用是正常的。
4. **请用户填密钥。** 告诉用户打开「设置 → 生成模型 → 新增连接」，选用途和这个厂商，填入密钥并保存，保存后会自动测试连接。图片和视频要各建一个连接。浏览器版提示确认凭据保护方式时，请用户先在本站 `/auth` 页面确认再保存。然后停下，等用户回复。
5. **试生成一次。** 先说明会产生费用，用户同意后再做。用 `canvas_add_nodes` 建一个填好 `model` 和提示词的节点，再用 `generate_image` 或 `generate_video` 提交。失败时用 `check_task` 看原因，不自动重试。
6. **收尾。** 告诉用户模型名、在哪里选用，以及哪些参数或用途没有接、没有试。

## 模板里要改什么

| 位置 | 怎么改 |
|---|---|
| 包名、补丁的 `id` 和 `name` | 换成自己的。包名在 `package.json` 和 `cordis.patch.yml` 中要一致 |
| `id`、`name`、`keyUrl` | 厂商 ID 用小写字母和数字。ID 和名称不能与已有厂商重复，`keyUrl` 用 HTTPS |
| `icon` | PNG，不超过 72 KB。可把图标存成 `icon.png` 并加进 `files`，写 `'data:image/png;base64,' + readFileSync(new URL('./icon.png', import.meta.url), 'base64')`，从 `node:fs` 引入 `readFileSync` |
| `baseUrl` | HTTPS 地址。本机服务可用 `http://127.0.0.1`、`http://localhost`。请求只能发往这个地址下的路径 |
| `format` | 自己起的接口名，`offers`、`apiFormats` 和 `callers` 三处一致 |
| 模型 `key` | `image/厂商ID/模型ID` 或 `video/厂商ID/模型ID`，`spec` 与 `callers` 一致。每个模型一项 |
| `capabilities` | 只写厂商真正支持的参考图、首帧、尾帧和张数 |
| `paramsSchema` | 提示词之外的参数写成枚举或带范围的数字，并给默认值 |
| `requestBody`、`start`、`poll` | 按厂商文档改请求体和返回字段。`usage` 图片写张数，视频写秒数，都必须是大于 0 的数字，厂商给字符串时用 `videoSeconds` 那样转换。厂商直接返回 base64 时写 `inlineOutput(Buffer.from(内容, 'base64'))`，不自己拼 data URL |
| `probe` | 只调用免费接口。没有就删掉函数和注册项，界面会显示「此厂商不支持测试」 |

## 给已有模型增加渠道

先确认原厂商插件已启用，用 `list_models` 核对完整模型键、参数和素材能力。中转站使用自己的厂商 ID 和全新的格式名。仍在模板的 `registerGenerationVendor` 中注册，保留厂商元数据和对应的 `offers`。例如，把模板的 `models` 替换为以下字段，`start` 和 `poll` 按中转接口编写。

```js
models: [],
offers: { video: { format: 'studio-video', families: 'Seedance', baseUrl } },
channels: [{ key: 'video/volcengine/doubao-seedance-2-0-260128', format: 'studio-video', start, poll }],
```

`channels` 中每个已有模型和格式对应一个调用器。模型参数、能力和参考价沿用原定义。用 `task.config` 里的参数构造报文，厂商另有命名时先读 `context.modelAliases?.[task.model]`。不支持的参数或素材在提交前明确拒绝。安装后用 `list_vendors` 确认新渠道提供原模型，画布模型不会增加。提醒用户中转站实际收费可能不同。

## 认证与配置

默认由 Hua 发送 `Authorization: Bearer 密钥`。单个原样密钥放在其他请求头时只加 `keyHeader: 'Api-Key'`。需要多个密钥或其他参数时，在厂商声明中用 `settings` 写表单。每项必填，字段名唯一，选项值唯一，标签同时写中英文。至少声明一个 `secret`。不写界面代码。

```js
settings: [
  { key: 'client', type: 'secret', label: { zh: '客户密钥', en: 'Client key' } },
  { key: 'token', type: 'secret', label: { zh: '令牌', en: 'Token' } },
  { key: 'project', type: 'text', label: { zh: '项目', en: 'Project' }, default: 'default' },
  { key: 'region', type: 'select', label: { zh: '区域', en: 'Region' }, default: 'east',
    options: [{ value: 'east', label: { zh: '东区', en: 'East' } }] },
],
authHeaders: { 'X-Client': 'client', 'Api-Key': 'token', 'X-Region': 'region' },
```

`authHeaders` 把请求头名映射到字段名，须覆盖全部密钥。需要签名时改用 `sign`，其写法为 `async sign({ request, settings, signal })`，根据文档用请求副本、普通配置和密钥计算并返回请求头对象。签名器不发请求，不记录参数，只在这次调用内使用密钥。两种方式只能选一种，都不与 `keyHeader` 混用。调用器从 `context.settings` 读取普通字段，例如项目名。密钥由用户在设置页一次填齐，不传给助手。连接测试同样经过认证。

## 不能改的约定

- `apiVersion` 写 `1`，表示插件按哪一版接口编写。与当前 Hua 不一致时插件不会加载，「插件」页会写明原因。
- 只用 `context.transport` 访问厂商，不自己读取、保存或打印密钥，不用 `fetch` 绕开。
- 插件只用 Node 自带的模块，不引入 `@hua/*` 或其他依赖，这样安装包和浏览器版都能加载。
- `start` 每次只提交一次，不在里面重试。结果不明时抛出错误，Hua 会标明并避免重复扣费。厂商支持幂等键时传 `context.submissionToken`。
- `poll` 只查询，不提交。暂时查不到就抛出错误，Hua 稍后再查。只有厂商明确说失败时才返回 `failed`。
- 错误信息里不带密钥和厂商返回的原文。
- 不写 `pricingProfile` 时界面显示「价格未知」，仍按用户的花费设置确认。

## 停用和卸载

用 `set_bundle` 停用或启用，用 `remove_bundle` 卸载，用户也可以在「插件」页操作。已生成的内容、连接和密钥都会保留。没做完的任务会暂停，重新启用后按原任务号继续，不重复提交。用户可在「设置 → 生成模型」删除连接和密钥。

安装别人提供的模型插件前，先告诉用户：插件可访问本机文件和已保存的密钥，只安装信任的来源。得到确认后再安装。
