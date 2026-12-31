# 上游适配都是插件

产品负责人 2026-12-30 定：所有上游适配都是插件，用户以后可以自己写。任务为 UPA-1、UPA-2，素材备案见 [media-review.md](media-review.md)。

## 1. 规则

1. 生成厂商、中转站和素材备案的适配，内置的与用户写的用同一个公开注册接口。内置适配只是随安装包附带并默认启用的插件，没有专用入口。
2. Hua 核心只认声明出来的能力，不按厂商名或模型名分支。需要分支时，说明接口缺一项声明，应补接口。
3. 插件负责怎么发请求、怎么读结果。任务、重试、停止、预算、密钥保存、界面由 Hua 负责。
4. 接口带版本号。内置适配与用户插件跑同一套一致性测试。

## 2. 复用火山协议

先启用内置火山生成和素材备案插件。中转站兼容火山方舟时，只需在 Host 插件里声明自己的编号、名称、协议和 HTTPS 服务地址。以下示例可直接作为插件入口。

```js
export const inject = ['connections', 'generation']

export function apply(ctx) {
  ctx.effect(() => ctx.connections.registerGenerationVendor({
    apiVersion: 1,
    id: 'mirror',
    name: 'Mirror',
    protocol: 'volcengine',
    baseUrl: 'https://mirror.example.test/api/v3',
  }), 'mirror')
}
```

`protocol` 填内置厂商编号，目前支持 `volcengine`。可选填 `icon` 和 `keyUrl`。不要同时声明 `models`、`channels`、`offers`、认证或探测函数。地址可带路径，不能包含用户信息、密钥、查询字符串或片段。为该中转站添加服务时由用户填写密钥。图片和视频沿用 Seedream、Seedance 的模型键、参数、价格与请求实现，免费检查沿用原厂的探测声明。

支持虚拟人像库的中转站可以在该服务上启用备案。默认复用服务密钥，也可单独提供备案密钥。备案路径相对于服务地址，默认追加 `/`。请按服务要求配置可供上游读取的临时存储。停用中转插件会暂停对应服务，保留用户安装的插件、连接、凭据引用和已备案记录。重启或更新后，使用相同的模块名和厂商编号重新加载即可继续使用。

## 3. 单独提供备案

只增加备案时，按 [备案插件模板](../../packages/agent/skills/model-plugin/template/review.js) 实现 `ReviewAdapter`，在 `ctx.effect(() => ctx.mediaReview.register(adapter), adapter.id)` 中注册，并声明 `inject = ['mediaReview']`。不用另建生成厂商或服务。用 `appliesTo` 限定已有的官方或中转连接，核对厂商、格式和地址。连接的 `vendor` 是服务所属厂商，`protocol` 是它复用的内置厂商编号。用 `supports` 声明模型键，按[素材备案](media-review.md)声明支持的素材、认证和传输方式。停用该插件只撤下它的备案能力。

安装包在 Host 配置中按模块预留厂商和备案适配器的编号、名称。编号使用小写字母、数字、下划线或短横线，以字母或数字开头。重名检查忽略首尾空格、大小写和全半角差异。请使用独立的模块、编号和名称，内置插件停用期间也不能占用。

## 4. 自定义协议

报文格式不同时按 [model-plugin](../../packages/agent/skills/model-plugin/SKILL.md) 编写调用器。已有模型使用 `channels` 和原模型键，新增模型使用 `models`。认证可声明请求头、多个密钥或签名函数。配置项与备案适配器共用表单声明。

## 5. 不在范围

对话模型沿用底座自己的提供方插件机制。音频生成不在第一版。
