---
key: ai-services
title: "AI services: platform AI and your own keys"
summary: Where Mina's AI comes from, how it is billed, and what happens when platform AI is off
areas: account.ai_credentials, general
---

# Two sources

AI in Mina (chat, scripts, canvas generation and more) comes from one of two sources:

- **Platform AI**: provided by the Mina platform and billed in credits. Whether it is open is up to the platform.
- **Your own key (BYOK)**: add your provider's key under Settings → AI services; calls are paid by your provider account.

When platform AI is off, only your own keys can be used.

# Adding your own key

Open Settings → AI services, add a provider connection and enter the key. Some providers accept a custom request address (for example a relay). The connection's models then appear wherever you pick a model.

# Common questions

## No AI is available

Neither platform AI nor one of your own connections is available. Add your own key, or switch to platform AI when it is open.

## Not enough credits

Platform AI is billed in credits. Top up or use your own key; see Credits and billing.

## A call on my own connection failed

The error shows what your provider returned (with secrets removed). Common causes are an expired key, used-up quota, a model not enabled on the account, or a busy relay.
