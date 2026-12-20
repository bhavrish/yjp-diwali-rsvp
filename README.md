# YJP Diwali Mixer RSVP

RSVP page for the YJP Diwali Mixer (Chicago, November 6), with an organizer view and a CSV export.
It runs on Cloudflare's free tier: one Worker serves the pages and API, and a D1 (SQLite) database stores the RSVPs.

## Layout
- `public/index.html`, `rsvp.js`: public RSVP form (name, email, dietary needs, party size)
- `public/edit.html`, `edit.js`: guest edit/cancel page, opened with the private link
- `public/admin.html`, `admin.js`: organizer sign-in, dashboard and per-row delete
- `src/worker.js`: API, auth, rate limits, CSV export, security headers
- `schema.sql`: database tables

## Security model
- **Data**: stored in D1 on your Cloudflare account. Guests can only *write* their own RSVP. Reading requires an organizer session.
- **One RSVP per email**: a second RSVP with the same email (any letter case) is refused. A side effect: the form reveals whether an email is already registered, which the per-IP rate limit slows down.
- **Edit / cancel**: each RSVP gets a private link `/edit#<token>` (256-bit random). Only the token's SHA-256 is stored. The token sits in the URL fragment, so it never reaches server logs or Referer headers. The email can't be edited, and cancelling deletes the row. If a guest loses the link, an organizer deletes their RSVP and they submit again.
- **Organizer password**: only exists as the Worker secret `ADMIN_PASSWORD` (encrypted by Cloudflare). It is not in the code or in this folder. It must be at least 12 characters; if it's missing or shorter, admin access is refused.
- **Session**: an HMAC-signed cookie (`HttpOnly; Secure; SameSite=Strict`) that lasts 12 hours. Changing the password signs everyone out.
- **Abuse**: 8 failed logins per IP per 15 minutes; 20 RSVPs per IP per hour; a hidden honeypot field for bots; length caps. IPs are stored only as HMACs and deleted after 24 hours.
- **CSV**: every cell is quoted, and cells starting with `= + - @` get a `'` prefix so a submitted name can't run as a spreadsheet formula.
- **Headers**: strict CSP (no third-party scripts, styles or fonts), HSTS, no framing, nosniff.

## Run locally
```
npm install
cp wrangler.example.toml wrangler.toml   # wrangler.toml is gitignored
echo "ADMIN_PASSWORD=$(openssl rand -base64 18)" > .dev.vars   # local-only password
npm run db:init:local
npm run dev                       # http://127.0.0.1:8787  (loopback only)
```

## Deploy (free)
```
npx wrangler login
npx wrangler d1 create yjp-rsvp          # paste the database_id into your local wrangler.toml
npm run db:init:remote
npx wrangler secret put ADMIN_PASSWORD   # type your password when prompted
npm run deploy
```

## Migrations
- `migrations/001_edit_hash.sql`: adds edit links to an existing database (already applied to the live DB).

## Operate
- Change the password: `npx wrangler secret put ADMIN_PASSWORD`. This also signs everyone out.
- Wipe all RSVPs: `npx wrangler d1 execute yjp-rsvp --remote --command "DELETE FROM rsvps"`
- Requires Node 20 with wrangler 4.86 (pinned). Newer wrangler needs Node 22 or later.
