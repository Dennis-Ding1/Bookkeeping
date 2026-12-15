# Bookkeeping

A simple Android expense tracker for two people. See at a glance how much each person spent this month.

## Features

- **Two big buttons**: tap "I paid" or "They paid" and the expense is recorded under that person
- **CAD first, RMB supported**: RMB expenses are converted to CAD for totals (default rate 1 : 4.8, adjustable)
- **Cash withdrawals count as spending**: record a withdrawal under whoever took the cash out; later cash purchases don't need to be logged
- **Date picker**: a swipeable day strip that keeps loading earlier days, plus a calendar for any date
- **Category library**: 47 built-in categories; pick your favorites for the quick bar, or add custom ones with your own emoji
- **Charts**: monthly trend, cumulative spending for the month, and category breakdown, split by person
- **Recurring expenses**: monthly bills like internet or rent are recorded automatically on their due day
- **Backup**: export / import JSON; imports merge by record instead of overwriting

## Development

```bash
npm install
npm run dev      # browser preview at http://localhost:5173
npm run build    # bundle www/app.js
```

## Building the APK

Requires JDK 21 and the Android SDK (platform 37).

```bash
npm run sync                       # build the web app and copy it into android/
cd android && ./gradlew assembleDebug
# Output: android/app/build/outputs/apk/debug/app-debug.apk
```

Tech stack: vanilla JavaScript, esbuild, Capacitor.

## Author

Dennis-Ding1
