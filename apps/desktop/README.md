# Dynamicode Desktop Shell (`@dynamic/desktop`)

Ultra-thin **Tauri v2** native desktop wrapper for Dynamicode (`macOS`, `Windows`, `Linux`).

By design, this shell contains **zero business logic** and bundles the standalone `dynamicode-daemon` sidecar (Hub + embedded local Worker compiled with Bun) so installing Dynamicode on a single machine works immediately out of the box:

- Launches the bundled `dynamicode-daemon` sidecar automatically in **Standalone** mode (`127.0.0.1:5173`, optional LAN/Tailscale `0.0.0.0`) or connects as a **Remote** Worker node in multi-machine mesh mode (persisted in `~/.dynamic/desktop-mode.json`).
- Renders the shared React Web/PWA client (`apps/web/dist`) or navigates directly to a configured `DYNAMIC_HUB_URL`.
- Exposes minimal desktop IPC commands (`get_runtime_config`, `set_desktop_mode`, `restart_daemon`) and cleanly terminates the managed sidecar on app exit.
- Provides optional system tray controls (**Open Dynamicode** / **Quit**), native OS notifications, single-instance focus, and signed auto-updates via `tauri-plugin-updater`.

> **Workspace note:** `apps/desktop` is intentionally excluded from root `pnpm-workspace.yaml` so headless Node/TypeScript setups (`pnpm install`, `pnpm build`, `pnpm test`) work without requiring a Rust toolchain. Run desktop commands with `pnpm --dir apps/desktop ...`.

---

## 1. Prerequisites

Install **Node.js 24**, **pnpm 12+**, and **Rust stable (`rustup`)**:

- **All platforms**: https://rustup.rs (`rustc >= 1.77.2`)
- **macOS (Apple Silicon / Intel)**:
  ```bash
  xcode-select --install
  ```
- **Windows (x64)**:
  - Install [Visual Studio Build Tools 2022](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the **Desktop development with C++** workload.
  - WebView2 Runtime (preinstalled on Windows 11; bundled bootstrapper fallback configured in `tauri.conf.json`).
- **Linux (Ubuntu / Debian x64)**:
  ```bash
  sudo apt-get update
  sudo apt-get install -y \
    libwebkit2gtk-4.1-dev \
    build-essential \
    curl \
    wget \
    file \
    libxdo-dev \
    libssl-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    patchelf
  ```

---

## 2. Install, Compile Sidecar & Regenerate Platform Icons

From the repository root (requires [Bun](https://bun.sh) for compiling the bundled sidecar binary):

```bash
# 1. Install workspace dependencies and build Hub/Worker/Web
pnpm install --frozen-lockfile
pnpm build

# 2. Compile the standalone native sidecar (src-tauri/binaries/dynamicode-daemon-<triple>)
node apps/desktop/scripts/build-sidecar.mjs

# 3. Install Tauri v2 CLI & API dependencies inside apps/desktop
pnpm --dir apps/desktop install --frozen-lockfile

# 4. (Optional) Regenerate .png/.icns/.ico icons after editing src-tauri/icons/icon.svg
pnpm --dir apps/desktop run icon
```

---

## 3. Running in Development

The shell uses `http://127.0.0.1:5175` as the Vite dev server URL (`beforeDevCommand` launches `@dynamic/web` on port `5175`).

```bash
# Default (connects to Stable Hub on port 5173)
pnpm --dir apps/desktop run dev
```

### Side-by-Side Stable vs. Dev Isolation

You can run an installed **Stable** Dynamicode (`dev.dynamic.ade`, Hub `:5173`, `~/.dynamic`) alongside a **Dev** instance (`dev.dynamic.ade.dev`, Hub `:5174`, `~/.dynamic-dev`) without data or single-instance collisions.

#### macOS / Linux

```bash
# Launch isolated Dev desktop shell pointing to Dev Hub (:5174)
DYNAMIC_PORT=5174 \
DYNAMIC_HOME="$HOME/.dynamic-dev" \
DYNAMIC_CHANNEL=dev \
DYNAMIC_HUB_URL="http://127.0.0.1:5174" \
pnpm --dir apps/desktop run dev:isolated
```

#### Windows (PowerShell)

```powershell
$env:DYNAMIC_PORT = "5174"
$env:DYNAMIC_HOME = "$HOME\.dynamic-dev"
$env:DYNAMIC_CHANNEL = "dev"
$env:DYNAMIC_HUB_URL = "http://127.0.0.1:5174"
pnpm --dir apps/desktop run dev:isolated
```

### Runtime Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `DYNAMIC_PORT` | `5173` | Target Hub port (`5173` stable, `5174` dev). |
| `DYNAMIC_HOME` | `~/.dynamic` (or `~/.dynamic-dev` when dev) | Data directory reported via `get_runtime_config`. |
| `DYNAMIC_CHANNEL` | `stable` (`dev` if port `5174`) | Release channel; `dev` updates window title to `Dynamicode (Dev)`. |
| `DYNAMIC_HUB_URL` | `http://127.0.0.1:<DYNAMIC_PORT>` | Optional explicit Hub URL (e.g. Tailscale MagicDNS `https://dynamic.tailnet.ts.net`). When set, the webview navigates directly to it. |
| `DYNAMIC_NO_TRAY` | unset | Set to `1` to disable the system tray icon. |

---

## 4. Production Builds

Platform target overrides (`tauri.macos.conf.json`, `tauri.windows.conf.json`, `tauri.linux.conf.json`) are merged automatically by Tauri v2, and `beforeBuildCommand` runs `pnpm --filter @dynamic/web... build` from the monorepo root.

```bash
# macOS (.dmg + .app)
pnpm --dir apps/desktop exec tauri build --no-sign --bundles dmg,app

# Windows (.nsis + .msi)
pnpm --dir apps/desktop exec tauri build --no-sign --bundles nsis,msi

# Linux (.AppImage + .deb) — NO_STRIP=true avoids Ubuntu 24.04 linuxdeploy strip issues
NO_STRIP=true pnpm --dir apps/desktop exec tauri build --no-sign --bundles deb,appimage
```

Build artifacts are output under `apps/desktop/src-tauri/target/release/bundle/`.

---

## 5. Updater Signing Setup

Auto-updates use `tauri-plugin-updater` backed by GitHub Releases (`latest.json` + `.sig` artifacts). Base `tauri.conf.json` sets `createUpdaterArtifacts: false` so local and PR CI builds succeed without signing keys; `src-tauri/tauri.release.conf.json` enables `createUpdaterArtifacts: true` for signed releases.

1. Generate an Ed25519 signing keypair once (never commit the private key):
   ```bash
   pnpm --dir apps/desktop exec tauri signer generate -w ~/.tauri/dynamicode.key
   ```
2. Put the generated **public key** into `apps/desktop/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`, and replace `OWNER/REPO` in `plugins.updater.endpoints`.
3. Store the **private key** and password in GitHub Actions Secrets:
   - `TAURI_SIGNING_PRIVATE_KEY`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
4. Push a semver tag (`git tag v0.1.8 && git push origin v0.1.8`) to trigger `.github/workflows/release.yml`.
