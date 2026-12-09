# Rider Ledger

Track daily and monthly delivery income, fuel and food & drink expenses. Installable web app (PWA) that works offline. Data stays on your device.

Live app: https://zuls-test.github.io/rider-ledger/

## Security tests

`tests/security.test.mjs` attacks the app in a real browser (XSS, malicious backups, CSV formulas, clickjacking, outside network calls, backup/restore). GitHub Actions runs it on every push and only publishes to GitHub Pages when all tests pass.

Run locally: `npm install` then `npm test` (or `PW_CHANNEL=msedge npm test` to use installed Edge).

## Releasing a change

Bump the version number in all four places (the tests check they match):
`docs/app.js` (`APP_VERSION`), `docs/index.html` (`app.js?v=N`), `docs/sw.js` (`VERSION` and `app.js?v=N`).
