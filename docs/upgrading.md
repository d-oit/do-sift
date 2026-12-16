# Node.js Version & Upgrade Guide

This guide documents the Node.js runtime floor for **do-sift**, the technical justification for requiring Node >= 24, and practical upgrade instructions for developers and deployment environments transitioning from an older Node line.

---

## 1. Node.js Version Support Policy

do-sift adheres to the [Node.js Long-Term Support (LTS) release schedule](https://nodejs.org/en/about/previous-releases):

| Node Release | Status                                                                  | Role in do-sift                                                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Node 20**  | End-of-life (April 2026)                                                | **Unsupported**: missing key built-in modules and runtime features required by do-sift                                                                                            |
| **Node 22**  | Maintenance LTS (end-of-life April 2027)                                | **Unsupported**: below the shipped floor; use it only to inspect the historical justification                                                                                     |
| **Node 24**  | Maintenance LTS since 2026-10-20 (EOL 2028-04-30)                       | **Unsupported**: below the shipped floor; use it only to inspect the historical justification ([ADR 0012](decisions/0012-node-24-floor.md))                                       |
| **Node 25**  | Non-LTS; never supported                                                | **Unsupported**: below the shipped floor; odd-numbered lines are never tested                                                                                                     |
| **Node 26**  | Active LTS since 2026-10-28 (first LTS release 26.13.0; EOL 2029-04-30) | **Minimum Supported Version and deployed runtime**: all packages and tools must run without polyfills; keep the Volta pin on the newest 26.x security patch (26.15.0, 2026-12-07) |

All first-party packages, apps, tests, and scripts declare `"engines": { "node": ">=26" }` in `package.json`.

---

## 2. Technical Justification: Why Node >= 26?

The floor is Node 26. Node 26 is the line that is actually deployed (ADR 0011's
2026-11-30 review) and the line `@types/node` 26 describes, so types and
runtime agree ([ADR 0016](decisions/0016-node-26-floor.md)). The capabilities
below arrived in earlier lines and are still relied on today; no API newer
than Node 26 is required:

### 2.1 Built-in `node:sqlite`

Node's built-in `node:sqlite` avoids needing a native compilation toolchain (e.g. `node-gyp`, which historically pulled in Python build environments) for the fallback storage path. This aligns with do-sift's ground rule (AGENTS.md INV-001) prohibiting Python build chains.

### 2.2 Modern Web Standards and Fetch APIs

do-sift's networking stack (`@do-sift/safe-fetch`, provider adapters, and proxy clients) relies heavily on standard Web platform primitives:

- Global `fetch`, `Request`, `Response`, and `Headers` backed by Undici 6+ with enhanced spec compliance.
- AbortController and AbortSignal enhancements (e.g., `AbortSignal.any`, timeout integration).
- Enhanced streaming and byte handling (`ReadableStream`, `Uint8Array` methods).

Older Node lines required flags or polyfills for several fetch edge behaviors (timeout and redirect handling in particular). Node 22+ stabilizes these out of the box, and Node 26 is the tested baseline.

### 2.3 Native WebSocket Client

Node ships a stable global `WebSocket` client (backed by Undici), eliminating a third-party WebSocket dependency for streaming endpoints.

### 2.4 Enhanced Glob and Filesystem Primitives

Built-in recursive filesystem watching and `node:fs/promises` glob matching are used by do-sift's signal harness and repository auditing tools.

### 2.5 V8 Engine Updates & ECMAScript Features

The supported Node lines provide built-in support for:

- `Array.fromAsync`
- `Iterator.prototype` helpers
- Set methods (`intersection`, `union`, `difference`, `symmetricDifference`)
- Performance improvements in regular expressions and async stack traces.

---

## 3. Upgrading to Node 26

### 3.1 Using `nvm` (Node Version Manager)

The repository includes a `.nvmrc` file pinning the supported default (`26`).

To install and activate the required version:

```bash
# In the repository root:
nvm install
nvm use
```

To upgrade to the latest LTS release (Node 26):

```bash
nvm install 26
nvm use 26
```

Verify your active version:

```bash
node -v
# Output should be >= v26.0.0
```

### 3.2 Using `volta`

The repository configures Volta pinning in `package.json` (`"volta": { "node": "26.15.0" }`) — the newest 26.x security patch (2026-12-07 release); refresh it at every Node security release.

If you use Volta:

```bash
# Volta automatically switches to the pinned Node version when entering the directory:
node -v

# To manually pin or switch versions:
volta pin node@26
```

### 3.3 Using `fnm` (Fast Node Manager)

If you use `fnm`:

```bash
fnm install
fnm use
```

### 3.4 Docker & Container Environments

The shipped image rides the floor line (ADR 0016): the repo Dockerfile uses
`node:26-slim`. Running below the floor (e.g. Node 24 slim images) is
unsupported and untested:

```dockerfile
# Example (floor line)
FROM node:26-slim
```

---

## 4. Post-Upgrade Verification Checklist

After switching your Node version:

1. **Clean stale artifacts (optional if encountering module errors):**

   ```bash
   rm -rf node_modules
   npm ci
   ```

2. **Verify Node version:**

   ```bash
   node -v
   # Must report v26.x or higher
   ```

3. **Run repository checks:**
   ```bash
   npm run check:fast
   npm test
   npm run build
   ```

All checks should pass cleanly.
