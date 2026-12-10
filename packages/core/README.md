# @dhobi/core

Shared by `UserWeb` (PWA) and the mobile app.

Rules for this package:

- No browser APIs (`window`, `document`, `localStorage`, `import.meta`) and no React.
- No native APIs. Anything platform specific goes behind an interface in `packages/platform`.
- No product rule may exist only in a client. The server stays the authority; these are hints and formatting.
- Files keep the folder layout they had in `UserWeb/src`, so `UserWeb/src/<file>.ts` is a one-line forwarding file for each moved file.

`moved.json` lists what has moved. `node packages/core/check-pure.mjs` fails if a moved file starts using a browser API.
