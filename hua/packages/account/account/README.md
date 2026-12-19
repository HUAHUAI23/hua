# @hua/account

Host account service for Hua Desktop. It performs browser authorization with PKCE, restores sessions by rotating the saved refresh token, exposes a token-free account snapshot, and signs out locally before requesting server revocation.

`apiBaseUrl` defaults to the local CLD-0 API at `http://127.0.0.1:3110`. HTTP is accepted only for loopback development addresses. Other API origins must use HTTPS. The package requires `@hua/db` for the stable device id and `@hua/account-platform` for secure storage, browser launch, and the custom-protocol callback.

The Host keeps access tokens in memory. Refresh tokens are passed only to the Desktop Main secure-storage provider and are never included in remote snapshots or logs. The generated `./remote` subpath is consumed by `@hua/ui-account`; `./types` exposes the token-free Client snapshot types.

Session restoration checks for the encrypted refresh-token file before querying system secure storage. With no saved token, startup settles to `signed-out` without opening or probing the OS keychain; unavailable storage while reading or writing a saved token is reported in the account snapshot.
