# DO NOT USE, THIS IS AI GENERATED AND FOR PERSONAL USE, I WILL NOT BE ACCEPTING ANY ERROR REPORTS

# Tasks — setup guide

Three parts, in this order: **Supabase** (free database + login) → **Web app** (free hosting) → **Android app** (native reminders).

## 1. Supabase (free backend)

1. Go to supabase.com → New project (free tier). Wait ~2 min for it to spin up.
2. Project → SQL Editor → New query → paste the contents of `supabase/schema.sql` → Run.
3. Project Settings → API → copy the **Project URL** and the **anon public** key.
4. Project → Authentication → Providers → make sure **Email** is enabled (it is by default).
   - Optional: Authentication → Settings → turn OFF "Confirm email" if you don't want to click a confirmation link the first time you sign up.

### Already set up Supabase before? Run the migration
Open SQL Editor and run `supabase/migration_v4.sql`. It safely adds any missing columns from v2/v3 plus `reminder_at` (used by custom reminders). Fresh setups can skip this — the updated `schema.sql` already includes all columns.

## 2. Web app (free hosting via GitHub Pages)

1. Open `web/config.js` and paste in your Supabase URL + anon key from step 1.3.
2. Create a new **public** GitHub repository (e.g. `my-tasks`).
3. Upload everything inside the `web/` folder to the repo root (drag-and-drop on github.com works fine, or `git push`).
4. Repo → Settings → Pages → Source: "Deploy from a branch" → Branch: `main` / `root` → Save.
5. Wait a minute, then your app is live at:
   `https://YOUR_USERNAME.github.io/my-tasks/`
6. Open that URL, create an account, add a task or two to confirm it works.

You can stop here and just use it as a website/PWA (Android: open the site in Chrome → ⋮ menu → "Add to Home screen" for an app-like icon). Continue below for real native notifications.

## 3. Android app (native, persistent reminders)

1. Install **Android Studio** (free): developer.android.com/studio
2. Open Android Studio → Open → select the `android/` folder from this project.
3. Let it sync (first sync downloads Gradle + dependencies, takes a few minutes).
4. Open `app/src/main/java/com/mizusuite/app/Constants.kt` and fill in:
   - `SUPABASE_URL` and `SUPABASE_ANON_KEY` — same values as `web/config.js`
   - `WEB_APP_URL` — your GitHub Pages URL from step 2.5
5. (Optional) The app ships as `com.mizusuite.app`. To use your own id, rename the package in Android Studio (right-click the package → Refactor → Rename) and update `applicationId` and `namespace` in `app/build.gradle`. Changing the id makes Android treat it as a different app, so an installed copy has to be uninstalled first.
6. Plug in your Android phone (enable Developer Options → USB debugging), or use an emulator.
7. Click the green ▶ Run button. The app installs and opens.
8. Sign in with the same account you created in step 2.6. Grant the notification permission when Android asks.
9. To get a real installable file: Build menu → Build Bundle(s)/APK(s) → Build APK(s). Android Studio shows a "locate" link to the generated `.apk` — copy that to your phone (or any Android device) to install it directly, no Play Store needed. You'll need to allow "install unknown apps" for whichever app you use to open the file.

### Download a test APK from GitHub Actions
Every push to `main` builds a fresh debug APK and uploads it to the **Android debug APK** workflow. Open the repository's **Actions** tab → **Android debug APK** → the latest run → **Artifacts**, download `mizusuite-debug-apk`, unzip it, and install `app-debug.apk`. You can also start a build manually with **Run workflow**. Debug APKs are signed with the standard debug key, so they can't update a release-signed install — uninstall the old app first if Android refuses the install.

### How the reminders actually work
The Android app doesn't just show the website in a window — it also talks to Supabase directly in the background (via Android's WorkManager, checking every 15 minutes, plus right after you sign in, after a task change, and right after a reboot) and schedules native Android alarms for upcoming due dates and custom reminder times. Those alarms use `AlarmManager`, the same mechanism native alarm-clock apps use, so they fire even if the app is closed or the phone was restarted. This is meaningfully more reliable than browser notifications, though Android's battery optimization can still occasionally delay a notification by a few minutes on some phones — if that happens, go to Settings → Apps → Tasks → Battery → set to "Unrestricted".

Android 14+ also requires the "Alarms & reminders" special access for exact timing. If reminders are late, open Mizusuite → Settings → Notifications and tap **Allow exact alarms**. The same screen has a **Send test notification** button and the live permission status.

### A note on limits
This is a solid personal-use setup, not a polished commercial app — e.g. there's no password reset flow yet. Per-task reminders support "at due time", relative times, and a custom date/time; Settings → Reminders also has a default for new tasks.

## Optional: Mizukanvas Canvas capture

Mizukanvas is a separate CLI + Firefox extension that captures Canvas assignments into Mizusuite. It only reads Canvas; it never writes there.

1. In Supabase → SQL Editor, run `supabase/migration_v5_mizukanvas.sql` (safe to re-run).
2. From this repository, deploy the device-session function with the Supabase CLI (run `supabase link --project-ref <your-project-ref>` first if this checkout is not linked):
   ```bash
   supabase functions deploy device-session
   ```
   The function uses Supabase's built-in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`; no extra secrets are needed. Never put the service-role key in `web/config.js`.
3. In Mizusuite, open **Settings → Devices → Add device**.
4. Copy the one-time code and run, on the computer with Mizukanvas:
   ```bash
   mizukanvas auth pair --code XXXX-XXXX-XXXX
   ```

The code expires after five minutes and is shown once. Mizukanvas gets its own Supabase session, so your Mizusuite browser stays signed in.

## What's new: themes, smart dates, tags, repeating tasks

- **Settings page** (sidebar → Settings): light/dark/system mode, plus 7 Material You–style color schemes. Preference is saved per-device (localStorage), applied instantly, and works the same inside the Android WebView.
- **Smart quick-add**: type naturally, e.g. `Pay rent tomorrow 5pm every month @bills #Home`. It detects the due date/time (via the chrono-node library), recurrence (`every day`, `every weekday`, `every week`, `every month`, `every 3 days`), tags (`@word`), project (`#word`), and priority (`p1`–`p4`) — stripping them from the title and showing a live chip preview. The dropdowns below stay there as a manual fallback/override.
- **Tags**: shown as `@tag` chips on tasks, filterable from the sidebar.
- **Repeating tasks**: checking one off advances it to its next due date instead of completing it for good — the Android sync worker picks up the new date on its next check, and task changes trigger an immediate sync.
- **Cross-client sync**: changes are written to Supabase through an offline outbox. Open clients refresh when they regain focus and every minute while visible, so Android and desktop stay in step.
- **Mail**: the left app rail opens a Mail client with Inbox, Logins, Drafts, Sent, Deleted and Junk folders; the Tasks sidebar steps aside so Mail gets the full width. Messages can become tasks (with `.ics` event dates), become Word notes, and open `.docx`/text attachments in Word for editing. Mail can connect one or more real **Gmail or Google Workspace** mailboxes through the Gmail API — a compact switcher at the top of the folder column shows the active mailbox and opens a Google-style list of the others, and a click switches the active one: folder sync, reading, read/star/move/delete, drafts, sending, and attachments all go to that mailbox. With two or more mailboxes, an **All inboxes** folder merges their inboxes, tags each row with its account, and opening a message keeps the merged view while reads, stars and moves use that account's own token — the selected mailbox does not change. A **Logins** folder collects account-security mail (security alerts, verification codes, password resets and recovery messages) from every connected account and keeps it out of the Inbox. A **Sort** control above the list offers **Smart** (the default), **Newest first**, **Oldest first** and **Unread first**; the choice is remembered per user. Gmail's Promotions category, bulk-mail headers and marketing phrases mark **Likely junk**, which Inbox and All inboxes collapse behind a **Show** note (Smart also pushes them to the bottom); nothing is moved or deleted automatically. Use **Mail → Setup** once to paste a Google OAuth 2.0 Client ID (Web application type, with this page's origin as an Authorized JavaScript origin), or ship one in `GOOGLE_CLIENT_ID` in `config.js`. Before Google's window opens, Mail asks which address to use and passes it as a login hint, so a personal account can be chosen even when the browser is signed in only to a school account; if the Workspace admin blocks third-party apps or the consent screen is in Testing, that account has to be allowed by IT or added as a test user. Without a connection, a local demo mailbox keeps Inbox/Logins/Drafts/Sent/Deleted/Junk working in this browser.

Since the web app loads CDN scripts (chrono-node, supabase-js, and Google Identity Services for Gmail), it needs an internet connection to load initially — after that the service worker caches the app shell for offline use.
