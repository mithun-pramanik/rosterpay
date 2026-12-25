# RosterPay

Portable roster & salary web app. Runs entirely in your browser — no cloud, no account. Data lives in `localStorage` on your device.

**Live app:** https://mithun-pramanik.github.io/rosterpay/

## Features

- 🔒 4-digit PIN lock (first run sets the PIN)
- 👥 Employee management (name, code, hourly rate)
- 📅 Month roster grid — Day / Night / Off / Leave presets per day
- ⏱️ Automatic hour calculation (overnight shifts handled, OT split after 8h)
- 💰 Live salary totals (regular × rate + OT × rate × multiplier)
- 📊 Excel export via SheetJS (one row per employee)
- 📱 Works on phone — add to home screen for app-like use
- 🔌 Single-file bundle — all assets inlined, no server needed

## Using the app

1. Open the URL (or `dist/index.html` served over HTTP)
2. Set a 4-digit PIN — this protects your data on that device
3. Add employees with the **+ Add Employee** button
4. In the roster grid, tap a day cell and pick a shift (D/N/O/L)
5. Totals update live: Reg (≤8h/day), OT (>8h/day), Gross
6. **Export Excel** downloads a `.xlsx` salary sheet

## Data & privacy

- Everything is stored in your browser's `localStorage` — nothing leaves the device
- Clearing browser data / site data **erases the roster** (use Export Excel as backup)
- Data is per-browser, per-device: the PIN and roster on your PC are separate from your phone
- PIN is stored as a salted hash in localStorage — it guards casual access, not a determined attacker with device access

## Development

```bash
npm install
npm run dev      # dev server with HMR
npm run build    # produces dist/index.html (single file)
npm run preview  # serve the built file locally
```

## Deployment

Pushes to `main` auto-build and deploy via GitHub Actions (`.github/workflows/deploy.yml`). First-time setup: repo **Settings → Pages → Source: GitHub Actions**.
