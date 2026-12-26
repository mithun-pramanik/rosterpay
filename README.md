# RosterPay — Desktop Edition

Local desktop app for managing employee rosters, computing working hours, and deriving salary (hours × rate + OT). Built with **Electron + React + TypeScript**, styled with a **Liquid Glass** UI (translucent frosted panels over an animated gradient backdrop).

Runs on **Windows** and **macOS** (Intel, macOS 10.11 El Capitan and newer). No cloud, no account — data lives on your machine.

## Features

- 🔒 4-digit PIN lock (first run sets the PIN)
- 👥 Employee management (name, code, hourly rate)
- 📅 Month roster grid — Day / Night / Off / Leave presets per day
- ⏱️ Automatic hour calculation (overnight shifts handled, OT split after 8h)
- 💰 Live salary totals (regular × rate + OT × rate × multiplier)
- 📊 Excel export via SheetJS (one row per employee)
- 💾 JSON backup export/import — move data between Windows and Mac
- 🪟 Liquid Glass UI — frosted panels, animated gradient blobs, specular highlights

## Download

GitHub Actions builds installers automatically on every push to `main`:

1. Go to the repo's **Actions → Build Desktop App** run
2. Download the artifact for your platform:
   - `RosterPay-win` → portable `RosterPay.exe` (no install needed, double-click to run)
   - `RosterPay-mac` → `RosterPay-mac.zip` (contains `RosterPay.app`)

### First launch on macOS (unsigned app)

The Mac build is unsigned, so Gatekeeper blocks it the first time:

1. Unzip `RosterPay-mac.zip`
2. **Right-click** `RosterPay.app` → **Open** → **Open** (do not double-click normally)
3. After the first launch it opens normally

## Where data lives

| Platform | Location |
|---|---|
| Windows | `%APPDATA%\rosterpay\` |
| macOS | `~/Library/Application Support/rosterpay/` |

Data is **per-machine**. To move your workspace between machines, use **💾 Export Backup** (saves a `.json`) and **📂 Import Backup** on the other machine. Delete the data folder above to reset the app.

## Development

```bash
npm install
npm run dev             # Vite dev server in browser (http://localhost:5173)
npm run electron:dev    # Vite + Electron window with HMR
npm run build           # produces dist/index.html (single file bundle)
npm run electron:build  # build + package portable exe and mac zip
```

Packaging output goes to `dist-electron/`.

## Notes

- Electron is pinned to **22.3.27** for compatibility with older macOS (10.11+ Intel). Electron 22 is EOL (June 2023) — acceptable for an offline personal app.
- The PIN is stored as a salted hash locally — it guards casual access, not a determined attacker with device access.
- The old GitHub Pages web version was retired; this repo is now desktop-only.
