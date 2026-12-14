# @hua/account-platform

Desktop Host provider for `ctx.huaAccountPlatform`. It sends a private correlated IPC protocol to Electron Main for encrypted refresh-token storage, opening a validated Cloud authorization URL, and waiting for one custom-protocol callback.

The package does not expose generic encryption operations to the Client. Electron Main owns `safeStorage` and the encrypted record under `$HUA_HOME`. The provider is installed before `@hua/account` in the Desktop profile and must not be loaded in a browser profile.
