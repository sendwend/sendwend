---
'sendwend': patch
---

Keep the package root free of `node:` imports so Studio renders again: the env checks added in 13.0 pulled `node:buffer` (through the APNs, FCM and Web Push signers) into the modules the studio loads in the browser, which left every studio page blank. The byte helpers now use `btoa` / `atob` / `TextEncoder`, and a test keeps the root's import graph free of Node builtins. The package README now covers all three hosts and links the docs.
