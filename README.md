# Bookkeeping

A simple Android expense tracker with two books: a **couple book** that shows how much each person spent this month, and a **personal book** for your own expenses and income.

## Features

- **Two books, one app**: switch between 个人 (personal) and 双人 (couple) at the top of the home and stats pages
- **Personal book**: record expenses and income, see the monthly balance, filter by expense / income
- **Couple expenses flow into the personal book**: anything recorded as "I paid" in the couple book also shows up as a personal expense (can be turned off in settings). It is a live view, not a copy, so edits and deletions stay in sync and nothing is counted twice
- **Two big buttons**: tap "I paid" or "They paid" and the expense is recorded under that person
- **Bought only for the other person**: tap 只给 TA / 只给我 at the top of the editor for something one person bought just for the other. Amounts stay as actually paid, but the home page percentages and split bar count it twice, since the other person uses all of it while shared expenses benefit both. The gap rows count it in full and shared expenses at half (see below)
- **Who paid more, and the running balance**: the couple summary shows the gap for this month, for last month plus this month (上月累计), and for all months so far (全部累计). The gap is how much would even things out: each shared expense counts half for each person, and one bought only for the other counts in full for the other. The color tells who is ahead
- **CAD first, RMB supported**: RMB expenses are converted to CAD for totals (default rate 1 : 4.8, adjustable)
- **Cash**: a withdrawal (取现) is only a note of who took cash out and is left out of every total, gap, chart and widget; record cash purchases as normal expenses and tick 现金. In the couple book, ticking 现金 shows who withdrew cash recently and switches the payer to them. Withdrawals recorded before v1.9.0 still count as spending, so past months don't change. Works the same in both books, and withdrawals I recorded in the couple book also show (greyed out) in the personal book
- **Date picker**: a swipeable day strip that keeps loading earlier days, plus a calendar for any date; the calendar keeps a fixed height so the arrows stay put, and tapping its title jumps straight to any year and month
- **Category library**: 50 built-in expense categories (shared by both books) and 9 income categories; pick your favorites for the quick bar, or add custom ones with your own emoji
- **Charts**: monthly trend, cumulative spending for the month, and category breakdown, split by person (couple) or by expense / income (personal)
- **Recurring entries**: monthly bills like internet or rent, or a monthly salary, are recorded automatically on their due day, in either book
- **Note memory**: each category offers its most-used notes as one-tap chips, and typing suggests matching notes you've written before
- **Home screen widgets**: 个人账本 and 双人账本 widgets (4×2 and 4×1) show this month's totals, with buttons that open the editor directly; the couple 4×2 widget also shows each person's share as a percentage with a split bar, this month's gap and the 上月累计 / 全部累计 balances
- **Quick bar order**: drag categories in Settings to reorder them
- **Encrypted cloud backup**: backs up silently to your own private GitHub repo (AES-GCM, key derived from a backup password; token and key kept in Android Keystore-backed storage)
- **Colors**: pick the colors for 我 / TA and 支出 / 收入 in Settings
- **Month picker**: tap the month at the top to jump to any month of any year; each cell shows how much was spent
- **Stats by month or year**: daily bars for a month, monthly bars for a year, press and slide on the chart to read each bar, category ranking with drill-down
- **Backup**: export / import JSON covering both books; imports merge by record instead of overwriting
- **In-app updates**: tap 检查更新 in Settings to check GitHub Releases; the new APK downloads inside the app and opens the Android installer; records are kept

## Development

```bash
npm install
npm run dev      # browser preview at http://localhost:5173 (auto-merges shark-import.json if present)
npm run build    # bundle www/app.js
```

## Importing from 鲨鱼记账 (Shark Ledger)

`scripts/import_shark.py` converts a Xiaomi phone backup of 鲨鱼记账 (`com.shark.jizhang`) into a backup file the personal book can import. It only uses the Python standard library.

```bash
py scripts/import_shark.py 20261214_210414.zip -o shark-import.json
```

The input can be the Xiaomi backup zip, the `.bak` file inside it, or an extracted `shark_account.db`. Records dated before `--cny-before` (default `2023-01-01`) are treated as RMB, later ones as CAD. Send `shark-import.json` to the phone and open it from Settings → 导入备份. Each record keeps a fixed id (`shark-<original id>`), so importing twice does not create duplicates.

## Building the APK

Requires JDK 21 and the Android SDK (platform 37).

```bash
npm run apk        # debug build: android/app/build/outputs/apk/debug/app-debug.apk
npm run release    # signed release build: android/app/build/outputs/apk/release/app-release.apk
```

The version lives only in `package.json`. The app shows it in Settings, and Gradle turns it into `versionName` and `versionCode` (`1.4.0` → `10400`).

### Release signing

Release builds are signed with a keystore described in `android/keystore.properties` (not in git):

```properties
storeFile=D:/Android/keystore/bookkeeping-release.jks
storePassword=...
keyAlias=bookkeeping
keyPassword=...
```

Every update must be signed with the same key, or Android refuses to install it over the old version. Keep a backup of the keystore and its passwords.

### Publishing an update

1. Bump `version` in `package.json` (for example `1.5.0`)
2. `npm run release`
3. Create a GitHub release tagged `v1.5.0` with the APK attached:

```bash
gh release create v1.5.0 android/app/build/outputs/apk/release/app-release.apk#bookkeeping-v1.5.0.apk --title "v1.5.0" --notes "What changed"
```

On the phone, Settings → 版本更新 → 检查更新 finds it, then downloads and installs it.

Tech stack: vanilla JavaScript, esbuild, Capacitor.

## Author

Dennis-Ding1

## Cloud backup setup

1. Create a **private** repository on GitHub, e.g. `Bookkeeping-backup` (leave it empty).
2. Create a fine-grained personal access token: GitHub → Settings → Developer settings → Fine-grained tokens.
   Repository access: only that backup repo. Permissions: **Contents: Read and write**.
3. In the app: Settings → 云端备份, fill in `owner/repo`, the token and a backup password.

The password is never stored or uploaded. Without it the backup can't be decrypted, so keep it in a password manager.
On a new phone, fill in the same three values and the app restores from the cloud.

