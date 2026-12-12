# Vendored Scalar API reference bundle

`standalone.js` is the browser build of `@scalar/api-reference`, served by the API
at `/docs/standalone.js`.

It is committed instead of installed. Scalar's reference UI is a Vue application:
taking it as a dependency pulls in 300+ packages and a second copy of zod, which
conflicts with the workspace catalog version and breaks `@mina/web`'s typecheck.
The only thing we need from that package is this one static file.

Serving it from our own origin is deliberate. Scalar's Hono helper otherwise loads
the bundle from `cdn.jsdelivr.net`, which leaves `/docs` blank on a slow or
restricted network.

## Refreshing

Bump `version` in `scripts/vendor-scalar-bundle.ts`, then:

```bash
bun run vendor:scalar
```

Commit the updated bundle. Current version: **1.67.0**
(sha256 `d150e6d9ec333062cb15870704bb9eb6ec6fa99ce3fe5b164a53bc0470e838ee`).
