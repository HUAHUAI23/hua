# @hua/ui-account

Registers the Hua account page in the shared Settings shell through the `./client` entry. The package root is a Host-safe no-op entry, so Host startup does not load React. The page displays the Host-owned login phase, account display name, and membership tier. Account tokens never reach the Client. English and Chinese labels, loading feedback, offline/error recovery, and browser-login controls are owned by this package.

The page opens the verification URL through the Desktop web view's external-navigation handler. Sign-in, retry, cancellation, and sign-out use `ctx.remote.huaAccount` and receive snapshots from its Remote stream.
