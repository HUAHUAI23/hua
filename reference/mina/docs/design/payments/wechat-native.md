# 微信支付 Native 接入与配置

本项目接入微信支付 API v3 的**普通商户 Native 支付**。服务端下单获取 `code_url`，网页生成二维码，用户用微信扫一扫付款；回调、用户查单、定时任务共用现有幂等结算和会员开通流程。无需新增支付表或迁移已有支付宝数据。

## 开通前准备

1. 在微信支付商户平台开通 Native 支付，准备普通商户号 `mchid`。
2. 将已认证应用的 AppID 与该商户号绑定。Native 下单仍需要 AppID，但不需要获取付款用户的 OpenID 或实现微信网页授权。
3. 申请商户 API 证书，保留 `apiclient_key.pem` 私钥与证书序列号。
4. 在商户平台设置 API v3 Key，准备 32 个 ASCII 字符的密钥；它与 API v2 Key、商户私钥不同。
5. 推荐在商户平台申请并下载微信支付公钥 `wxp_pub.pem`，记录完整的 `PUB_KEY_ID_…` ID。已有平台证书模式也可录入平台 PEM 证书和对应序列号；系统检查证书有效期与序列号匹配。
6. 确保生产 API 能接收公网 HTTPS POST 回调，并且后台定时支付核对任务已启动。

本实现不提供沙箱选项，使用真实商户的小额订单联调。服务商/子商户模式需要另一套请求参数，当前不支持。

## 后台配置

打开 **管理后台 → 支付方式 → 配置微信支付**：

| 配置项 | 填写内容 |
| --- | --- |
| AppID | 已绑定商户号的 `wx…` AppID |
| 商户号 | 微信支付分配的普通商户号 |
| 展示名称 | 默认“微信支付”，用于会员收银台 |
| 支付结果通知地址 | `https://你的公网API域名/api/payments/notify/wechat_pay`，不带查询参数 |
| 商户 API 证书私钥 | `apiclient_key.pem` 文件内容 |
| 商户证书序列号 | 商户 API 证书序列号，不是公钥 ID |
| API v3 Key | 商户平台设置的 32 字符密钥 |
| 微信支付公钥 / 平台证书 | 推荐填写 `wxp_pub.pem` 内容；旧模式可填写平台证书 PEM |
| 微信支付公钥 ID / 证书序列号 | 公钥填写完整 `PUB_KEY_ID_…`；证书填写其序列号 |
| 付款码有效期 | 默认 15 分钟，可设 1–120 分钟 |

保存后默认关闭。先执行“测试连接”，再开启。该测试发送一笔不可能存在的商户订单查询，验证商户签名和接口可达性；它不能替代 AppID 绑定、Native 权限、API v3 Key、回调可达性的真实支付验证。

已有凭据不会返回浏览器；编辑时留空保持原值，可逐项替换。更换商户私钥时同时更新商户证书序列号；更换微信公钥时同时更新公钥 ID。所有凭据使用平台 `MINA_SECRET_ENCRYPTION_KEYS` 密钥环加密存储。若支付宝已经可保存密钥，无需再增加微信专属环境变量。生产多副本需使用相同密钥环。

AppID/商户号代表收款身份，有未完成订单时应保留原支付方式，新建配置切换；原方式禁用或软删除后，已有订单仍可继续查单、接收回调与关单。平台证书到期前须手动更新；推荐新接入使用微信支付公钥，当前未实现自动下载和轮换平台证书。

## 部署与验收

- 回调地址必须指向 API 服务；前后端分域部署时填写 API 域名。反向代理需保留原始请求体及 `Wechatpay-Timestamp`、`Wechatpay-Nonce`、`Wechatpay-Serial`、`Wechatpay-Signature` 请求头，避免登录跳转或交互式验证。
- 服务器需能访问 `https://api.mch.weixin.qq.com`，并保持系统时钟同步。应答和回调验签允许最多 5 分钟偏差。
- Native 适合电脑展示二维码、手机微信扫一扫。官方不支持通过相册识别或长按识别完成 Native 支付；手机同屏付款需另接 H5/JSAPI。
- 小额购买会员后，检查微信账单、平台订单、会员生效以及支付事件流水。关闭付款页后也应通过回调或定时查单结算。
- 重复回调或查单不会重复开通会员；金额按微信 `amount.total`（订单总金额，单位分）核对，不使用扣除微信优惠后的 `payer_total`。
- 取消或过期订单由定时任务调用微信关单。关单时发现已支付会再次查询；晚到的成功结果仍按现有内核处理。
- 成功回调在本地结算提交后返回空 HTTP 200；验签、解密失败返回 400，结算失败返回 500 供微信重试。前端扫码状态不作为支付成功依据。
- 退款申请、对账单与分账不在本次接入范围，沿用当前项目的收款与会员开通范围。

## 官方参考

- [Native 开发指引](https://pay.weixin.qq.com/doc/v3/merchant/4012791891)
- [Native 下单](https://pay.weixin.qq.com/doc/v3/merchant/4012791877)
- [Native 调起支付](https://pay.weixin.qq.com/doc/v3/merchant/4012791878)
- [微信支付订单号查询](https://pay.weixin.qq.com/doc/v3/merchant/4012791879)
- [商户订单号查询](https://pay.weixin.qq.com/doc/v3/merchant/4012791880)
- [关闭订单](https://pay.weixin.qq.com/doc/v3/merchant/4012791881)
- [支付成功回调](https://pay.weixin.qq.com/doc/v3/merchant/4012791882)
- [证书密钥概览](https://pay.weixin.qq.com/doc/v3/merchant/4024350132)
- [微信支付公钥](https://pay.weixin.qq.com/doc/v3/merchant/4012153196)
- [公钥验签](https://pay.weixin.qq.com/doc/v3/merchant/4013053249)

本地自动化使用生成的 RSA 密钥、签名响应和加密回调，不会调用真实微信接口或扣款。支付集成测试使用独立 PostgreSQL schema：

```sh
MINA_POSTGRES_TEST_DATABASE_URL=postgresql://用户@localhost/测试库 \
  NODE_ENV=test MINA_OFFLINE_TEST=true MINA_STORAGE_DRIVER=s3 \
  bun test apps/api/src/modules/payments

bunx playwright test tests/growth-ui.spec.ts \
  --config playwright.settings-ui.config.ts --grep 'WeChat Native|sets up Alipay'
```
