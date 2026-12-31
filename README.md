# File Player · TOM TxP

Upload a file and it plays right inside the website. Works on both mobile and desktop.

## How to run
1. Install Node.js 18 or newer. No `npm install` needed.
2. `cd backend`
3. `node server.js`
4. On this computer, open: http://localhost:3000
5. On your phone (same Wi-Fi): open the address the server prints when it starts.

## Accounts
- **Sign in or create an account on the same form.** If the name is new, the account is created automatically. If it exists, the password must match.
- Names can start with `@` (`@zed` and `zed` are the same account). Allowed: 2–32 characters of any language's letters, numbers, `_`, `.` or `-`. Stored in lowercase.
- **Settings are per account.** Theme and autoplay are saved on the server, so each account's interface looks the same on every device.
- Password: at least 4 characters. Passwords are stored as salted scrypt hashes, never in plain text.
- **Each account is separate.** It has its own upload folder, its own storage quota, and its own file list. Other accounts cannot see or open those files.
- Storage quota: 1 GB per account by default. Change it with the `QUOTA_MB` environment variable, for example `QUOTA_MB=2048 node server.js`.
- Seeded accounts in `backend/users.json`: `admin / admin123` (admin role, can see all accounts' files), plus `user1`–`user4`. **Change these passwords before putting the site on the internet.**

## What each file type does
| File | Result |
|---|---|
| Images, MP4/WebM video, MP3/WAV audio | Plays directly |
| HTML, or a ZIP containing HTML | Runs as a website or game |
| JS | Shows the output |
| Python | Shows the output (needs internet) |
| PDF, TXT, JSON, CSV, code | Can be read |
| APK, EXE, Word, Excel, etc. | Cannot run, but can be downloaded |

## Security notes
- Uploaded code runs in a sandboxed frame. It cannot read the site's login or other accounts' data.
- Sessions are kept in memory. Restarting the server means signing in again.
- Put the site behind HTTPS before opening it to the public internet. A reverse proxy such as Caddy or Nginx can handle this.
- Open sign-up means anyone can create an account. The per-account quota limits how much disk one account can use, but it does not limit how many accounts can be created.
