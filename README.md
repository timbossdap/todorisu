<div align="center">

# Mizusuite

**Your tasks, your mail, your documents — one calm place.**

A self-hosted productivity suite: a Todoist-style task manager, a multi-account Gmail client, and a full document editor, wrapped in one installable web app with an Android companion that delivers real native reminders.

[**What's inside**](#-whats-inside) · [**Quick start**](#-quick-start) · [**Full setup**](#-full-setup) · [**How reminders work**](#-how-reminders-work) · [**Shortcuts**](#-keyboard-shortcuts) · [**Full docs**](DOCUMENTATION.md)

![Web app](https://img.shields.io/badge/web-app%20%2B%20PWA-ddaacc?style=flat-square)
![Android](https://img.shields.io/badge/android-native%20reminders-aa88aa?style=flat-square)
![Backend](https://img.shields.io/badge/backend-supabase-3ecf8e?style=flat-square)
![Keys](https://img.shields.io/badge/your%20own-your%20data-555555?style=flat-square)

</div>

---

## Why Mizusuite

Most productivity setups are four subscriptions that don't talk to each other. Mizusuite keeps the same idea in one place:

- **Nothing leaves your account.** Tasks live in *your* Supabase project. Mail talks to your own Google account. Documents save to your device.
- **It feels like a native app.** Installable PWA, offline shell, keyboard-driven, Material You theming, and an Android app with alarm-clock-grade reminders.
- **Features hand off to each other.** Turn an email into a task with its date already parsed. Save a message as a document. Pull your Outlook or Canvas calendar in as events — no copy-paste anywhere.

---

## ✨ What's inside

### ✅ Tasks that keep up with how you type

Type `Pay rent tomorrow 5pm every month @bills #Home p1` and press Enter. Mizusuite parses the date, time, recurrence, tags, project, and priority as you type — with a live preview of what it understood.

| | |
| :--- | :--- |
| **Views** | Inbox/Tasks, Today, 7-day Upcoming with a week strip, Filters & Labels, Reporting |
| **Natural input** | Dates and times via `chrono-node` (`tod`, `tmrw`, `eod` all work), `p1`–`p4`, `@tag`, `#project` |
| **Repeating tasks** | `every day`, `every weekday`, `every 3 days`, `every Monday`, monthly, yearly, … |
| **Overdue rescue** | Collapsible Overdue section with bulk reschedule: Today / Tomorrow / Next Week |
| **History** | Completed tasks grouped by day, filterable by project and date, exportable to CSV |
| **Offline-first** | Local cache + write outbox, so edits survive a flaky connection and sync when it returns |

### 📅 A calendar that shows the work, not just the time

The fourth app on the rail — **Day, Week and Month** over the same data, with a mini calendar on the left and a day panel that shows what a month grid can't: course, weighting, marks, and the Canvas assignment behind each assessment.

| | |
| :--- | :--- |
| **Day / Week / Month** | Month is a squared grid with up to three items per day; Week and Day are real time grids with all-day strips, an hour gutter, side-by-side blocks for overlaps, and a red "now" line |
| **Mini calendar** | Always-visible month with dots on busy days; click any date to jump there, arrows to change month |
| **My calendars** | One switch per source — Tasks, Canvas, each Outlook / iCal / Webcal feed you subscribed — remembered per device |
| **Birthdays** | Add people in the panel (name + date); they recur every year. Birthday events inside a subscribed feed are picked up too |
| **Holidays** | Holiday-named feeds and holiday events (Christmas, Eid, Diwali, …) get their own switch and colour |
| **Canvas pulls** | Read from `public.assessments` written by Mizukanvas, so each row carries the real course, type, weighting and marks — and links straight back to the assignment |
| **Add in place** | Quick add under the day panel files the task on the selected day and hour; clicking an empty slot in Day or Week sets that hour |
| **Overdue** | Today's panel opens with everything past due, ready to reschedule |
| **Keyboard** | `D` / `W` / `M` switch views, arrow keys walk days, `G` then `C` from anywhere |

Tasks and Canvas stay distinct on purpose: a task linked to an assessment appears once, under Canvas, with its marks — never twice.

### 📬 Mail that becomes work

The rail switches the whole app over to a real mail client — Inbox, Logins, Drafts, Sent, Deleted, Junk — with one or **many** Gmail or Google Workspace accounts at once.

- **All inboxes** merges every connected account into one list, tags each row with its address, and routes reading and actions through the right account without switching.
- **Logins** folder hoists security alerts, verification codes, password resets and recovery mail out of your inbox from every account.
- **A Sort control** — Smart (default), Newest, Oldest, Unread — remembered per user. Likely-junk mail from Promotions and bulk senders collapses behind a "Show" note instead of vanishing.
- **Handoffs**: *Add to Tasks* creates a task with sender, body, a `mail` tag and the event date from `.ics` invitations. *Save as note* opens the message in the Word editor. `.docx`, `.md`, `.txt`, `.html`, `.csv`, `.json` attachments open there too.
- **No Google connection?** A local demo mailbox keeps every folder usable.

### 📝 A document editor with a real ribbon

The Word view is a full-screen editor — not a textarea.

- **Documents**: autosave, pin, rename, duplicate, print, and export to `.docx`, `.html`, `.md`, `.txt`.
- **Real OOXML export** with headings, tables, links, images, page numbers, headers, footers and page setup.
- **Ribbon**: Home, Insert, Layout, References, Review, View — tables, page breaks, headers/footers, footnotes, citations, comments, track changes, immersive reader, zoom.
- **Vim motions** in normal mode (`h j k l`, `w b e`, `dd`, `yy`, `u`, `:wq`) with a block cursor and a `?` cheat sheet. Switch it off anytime.
- **Import `.docx`** by menu or drag-and-drop. **Auto-save to folder** via the File System Access API — a OneDrive-synced folder works, no Microsoft OAuth needed.

### 🎨 Design that isn't an afterthought

Material 3 tokens throughout, with **Mizuki** as the shipped look: deep plum surfaces, rose ink, pastel glows, rounded cards and a bundled display typeface that renders offline. Eight color schemes, light/dark/system mode, per-device persistence — and the same theme inside the Android WebView.

### 📅 Calendars and integrations

- **Outlook / iCal / Webcal** feeds sync on startup and every 15 minutes, with full `RRULE` expansion, calendar event cards in Upcoming, and their own switch in the Calendar app.
- **Mizukanvas** pushes Canvas assignments into tasks and `public.assessments`; the Calendar app reads that table directly, so courses, weightings and marks show up without a second sync.
- **Outlook add-in** task pane included, with a downloadable `manifest.xml` from Settings.
- **Command palette** (`Cmd/Ctrl+K`) and global shortcuts, `G`-then-key navigation, and a draggable sidebar.

### 📱 Android companion — reminders that actually fire

Not a wrapper around the website: the app talks to Supabase directly in the background and schedules native `AlarmManager` alarms, the same mechanism alarm-clock apps use.

- Fires when the app is closed and after a reboot
- **Ring through silent mode** and Do Not Disturb (opt-in), plus a system alarm-tone picker
- Live permission and exact-alarm status, with a **Send test notification** button

---

## 🚀 Quick start

The web app alone takes about **15 minutes** and costs nothing.

**You need:** a [Supabase](https://supabase.com) account (free tier) and a GitHub account for free hosting.

| Step | What to do |
| :--- | :--- |
| **1. Backend** | Create a Supabase project → SQL Editor → run `supabase/schema.sql` |
| **2. Configure** | Copy your **Project URL** and **anon public** key into `web/config.js` |
| **3. Publish** | Upload the `web/` folder to a public GitHub repo → Settings → Pages → deploy `main` / root |
| **4. Done** | Open `https://YOUR_USERNAME.github.io/YOUR_REPO/`, create an account, add a task |

Then, if you want an app icon: open the site in Chrome → ⋮ → **Add to Home screen**. For real native alarms, continue to [the Android app](#3-android-app-native-reminders).

<details>
<summary><b>Already have a Supabase project from an older version?</b></summary>

<br>

Run `supabase/migration_v4.sql` in the SQL Editor. It safely adds any columns missing from v2/v3 plus `reminder_at` (used by custom reminders). Fresh setups can skip this — `schema.sql` already includes everything.

</details>

---

## 🔧 Full setup

### 1. Supabase (free backend)

1. [supabase.com](https://supabase.com) → **New project** (free tier). Wait ~2 minutes for it to spin up.
2. **Project → SQL Editor → New query** → paste the contents of `supabase/schema.sql` → **Run**.
3. **Project Settings → API** → copy the **Project URL** and the **anon public** key.
4. **Project → Authentication → Providers** → confirm **Email** is enabled (it is by default).
   - Optional: **Authentication → Settings** → turn off *Confirm email* if you don't want a confirmation click the first time you sign up.

### 2. Web app (free hosting via GitHub Pages)

1. Open `web/config.js` and paste your Supabase URL and anon key.
2. Create a new **public** GitHub repository (e.g. `my-tasks`).
3. Upload everything inside `web/` to the repository root — drag-and-drop on github.com works, or `git push`.
4. **Repo → Settings → Pages → Source: Deploy from a branch → Branch: `main` / `root` → Save**.
5. Wait a minute. Your app is live at `https://YOUR_USERNAME.github.io/my-tasks/`.
6. Open it, create an account, add a task or two to confirm it works.

You can stop here and use it as a website/PWA. Everything below is optional.

### 3. Android app (native reminders)

1. Install **[Android Studio](https://developer.android.com/studio)** (free).
2. **Open** → select the `android/` folder from this project.
3. Let it sync — the first sync downloads Gradle and dependencies and takes a few minutes.
4. Edit `app/src/main/java/com/mizusuite/app/Constants.kt`:
   - `SUPABASE_URL` and `SUPABASE_ANON_KEY` — the same values as `web/config.js`
   - `WEB_APP_URL` — your GitHub Pages URL from step 2.5
5. *(Optional)* The app ships as `com.mizusuite.app`. For your own id, right-click the package → **Refactor → Rename**, then update `applicationId` and `namespace` in `app/build.gradle`. Android treats a new id as a different app, so uninstall the old copy first.
6. Plug in your phone (**Developer Options → USB debugging**) or use an emulator.
7. Press **▶ Run**. The app installs and opens.
8. Sign in with the account from step 2.6 and grant the notification permission.

**To get an installable file:** **Build → Build Bundle(s)/APK(s) → Build APK(s)**, then click the *locate* link and copy the `.apk` to any Android device. You'll need to allow "install unknown apps" for whichever app opens the file.

**Or download a test APK from GitHub Actions:** every push to `main` builds a fresh debug APK under the **Android debug APK** workflow. **Actions → Android debug APK → latest run → Artifacts →** download `mizusuite-debug-apk`, unzip, install `app-debug.apk`. You can also start one by hand with **Run workflow**. Debug APKs are signed with the debug key and can't update a release-signed install — uninstall first if Android refuses.

### 4. Optional: Mizukanvas (Canvas capture)

Mizukanvas is a separate CLI + Firefox extension that captures Canvas assignments into Mizusuite. It only reads Canvas; it never writes there.

1. In **Supabase → SQL Editor**, run `supabase/migration_v5_mizukanvas.sql` (safe to re-run).
2. Deploy the device-session function from the repo root — run `supabase link --project-ref <your-project-ref>` first if this checkout isn't linked:

   ```bash
   supabase functions deploy device-session
   ```

   It uses Supabase's built-in `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` — no extra secrets. **Never** put the service-role key in `web/config.js`.
3. In Mizusuite: **Settings → Devices → Add device**.
4. On the computer running Mizukanvas:

   ```bash
   mizukanvas auth pair --code XXXX-XXXX-XXXX
   ```

The code is shown once and expires after five minutes. Mizukanvas gets its own session, so your browser stays signed in. Choose where Canvas captures are filed under **Settings → Devices → Canvas project** (or leave it empty for one project per Canvas course).

---

## 🔔 How reminders work

The Android app doesn't just show the website in a window. It also talks to Supabase directly in the background through **WorkManager** — every 15 minutes, right after sign-in, after a task change, and after a reboot — and schedules native **`AlarmManager`** alarms for due dates and custom reminder times.

- Per-task reminders support *at due time*, *relative* times, and a custom date/time. **Settings → Reminders** sets a default for new tasks.
- **Android 14+ needs "Alarms & reminders" access** for exact timing: Mizusuite → **Settings → Notifications → Allow exact alarms**. The same screen shows live permission status and a **Send test notification** button.
- Some phones still delay background alarms. Fix: **Settings → Apps → Tasks → Battery → Unrestricted**.
- Alarm volume must be audible and **Do Not Disturb must allow alarms**, or Android mutes the tone for you.

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action | | Shortcut | Action |
| :--- | :--- | :--- | :--- | :--- |
| `q` | Quick add | | `G` `W` | Word editor |
| `/` or `⌘/Ctrl K` | Command palette | | `G` `V` | Filters & Labels |
| `Esc` | Close the active thing | | `G` `A` | Reporting |
| `G` `I` | Tasks | | `G` `C` | Calendar |
| `G` `T` | Today | | `O` `S` | Settings → Notifications |
| `G` `H` | Upcoming | | `O` `P` | Settings → Account |
| `?` *(in Word)* | Vim cheat sheet | | | |

---

## 🗂 Project structure

```text
mizusuite/
├── web/            # The whole app: HTML/CSS/vanilla JS, PWA, service worker, Word, Mail
│   ├── index.html  # App shell — auth, rail, sidebar, views, modals
│   ├── config.js   # Supabase keys, build number, optional Gmail client id
│   ├── js/         # 26 focused modules (tasks, mail, word, calendar, theme, …)
│   └── sw.js       # Offline shell cache
├── supabase/       # schema.sql, forward migrations, device-session edge function
├── android/        # Kotlin WebView host + WorkManager/AlarmManager reminders
├── DOCUMENTATION.md# Deep dive: schema, every feature, every module
└── README.md       # You are here
```

Built with plain HTML, CSS and JavaScript — no build step and no framework. Supabase provides Postgres, auth and row-level security; `chrono-node` parses dates; `docx` and `mammoth` handle Word files; Kotlin handles the native side.

---

## ⚠️ Honest limits

Mizusuite is a **solid personal setup, not a commercial product**:

- There is **no password reset flow** yet — keep access to your email account.
- It's **single-user by design**: every task row is scoped to `auth.uid()`, with no sharing or teams.
- The web app loads a few CDN scripts (`chrono-node`, `supabase-js`, Google Identity Services) the first time, so it needs a connection to boot. After that the service worker serves the shell offline.
- Publishing a Gmail OAuth app outside *Testing* requires Google's verification review. For personal use, keep it in Testing and add yourself as a test user.

---

## 📚 Docs & contributing

- **[DOCUMENTATION.md](DOCUMENTATION.md)** — the full tour of every module, the database schema, and the sync engine's error handling.
- **Found a bug?** Open an issue with your build number (shown in Settings) — it's there so a screenshot always says exactly what produced it.

<div align="center">
<br>

**Built to be read, forked, and made yours.** If you run it, change one thing and make it better.

</div>
