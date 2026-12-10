# Mizusuite — Application Documentation

Mizusuite is a personal Todoist-style task manager built around three layers:

1. **Web App (PWA)** — Vanilla HTML/CSS/JavaScript frontend in `web/`, using Supabase for auth and data persistence, `chrono-node` for natural-language date parsing, and a service worker (`web/sw.js`) for offline shell caching and web notifications.
2. **Supabase Backend** — PostgreSQL `tasks` table with Row Level Security (RLS) policies in `supabase/`.
3. **Android Companion App** — Kotlin WebView + background `WorkManager` / `AlarmManager` app in `android/` for persistent native reminders.

---

## 1. Project Structure

```text
mizusuite/
├── README.md                  # Quick-start setup guide
├── DOCUMENTATION.md           # This documentation file
├── package.json               # Only for `npm test`; the app itself has no build step
├── tests/
│   ├── run.js                 # Runs every *.test.js and summarises the result
│   ├── boot.test.js           # Cold start: app or login card, never a flash
│   ├── offline.test.js        # Work written with no connection, flushed on reconnect
│   └── gmail.test.js          # Where a Google token is read back from a URL
├── supabase/
│   ├── schema.sql             # Full tasks table schema, RLS policies, and index
│   ├── migration_v2.sql       # Migration adding tags, recurrence_rule, has_time
│   ├── migration_v3.sql       # Migration adding completed_at for Reporting
│   ├── migration_v4.sql       # Migration adding reminder_at + idempotent catch-up
│   ├── migration_v5_mizukanvas.sql # Canvas assessments, conflicts and device pairing
│   ├── migration_v6_mizukanvas_project.sql # Configurable Canvas destination project
│   ├── functions/
│   │   └── device-session/index.ts # Mints a separate session for a paired device
│   └── fix_avatar_metadata.sql # Removes a data-URL avatar that bloated the access token
├── web/
│   ├── index.html             # Main app shell (auth screen, sidebar, views, modals)
│   ├── style.css              # Application styles & Material 3 CSS variable bindings
│   ├── theme.js               # Material 3 light/dark/system mode & 8 color schemes (Mizuki default)
│   ├── config.js              # Supabase keys, build number, optional GOOGLE_CLIENT_ID
│   ├── manifest.json          # PWA manifest
│   ├── sw.js                  # Service worker (cache: tasks-v40)
│   ├── outlook-addin.html     # Outlook taskpane add-in UI
│   ├── manifest.xml           # Static Outlook OfficeApp manifest
│   ├── idle-game.html         # Standalone idle game popout ("Browse templates")
│   └── js/                    # Modular frontend scripts (loaded in order by index.html)
│       ├── state.js           # Supabase client, global state, getMonday(), switchToView()
│       ├── calendar-manager.js# Outlook & custom iCal/Webcal ICS parser and sync
│       ├── date-utils.js      # Date predicates, tag colors, escapeHtml(), calendar grid helper
│       ├── project-tags.js    # Custom projects/labels, right-click menus, Canvas destination project
│       ├── notifications.js   # Service worker registration & Notification API timers
│       ├── tasks-data.js      # Local-first task cache, offline outbox, Supabase CRUD, recurrence
│       ├── date-picker.js     # Custom Todoist-style date/time picker popover
│       ├── smart-input.js     # Natural-language parser (chrono-node + tags/projects/priority/recurrence)
│       ├── task-edit.js       # Task edit drawer, recurring delete modal, taskRow() renderer
│       ├── view-upcoming.js   # 7-day Upcoming view, week strip, overdue section, inline add
│       ├── view-standard.js   # Today, Tasks, Project, Tag, and Filter task list views
│       ├── view-filters.js    # Filters & Labels view
│       ├── view-reporting.js  # Completed tasks history grouped by day with project/date filters
│       ├── render-core.js     # Main render() dispatcher, sidebar badges, project/tag lists
│       ├── nav-controls.js    # Week navigation, overdue reschedule, display dropdown, quick add, nav wiring
│       ├── rail-drag.js       # Drag-and-drop reordering of the app rail (Tasks/Calendar/Mail/Word)
│       ├── device-pairing.js  # Mizukanvas one-time device pairing card and WebCrypto envelope
│       ├── profile-settings.js# Profile dropdown, Settings modal tabs, Account & 2FA, Outlook manifest export
│       ├── sidebar.js         # Desktop sidebar collapse & mobile drawer toggle
│       ├── mail-data.js       # Provider-aware mailbox helpers, local store, seeds, attachments, .ics events
│       ├── mail-gmail.js      # Gmail API + Google Identity Services auth, folder/message sync, send & drafts
│       ├── mail.js            # Mail rail/sidebar UI, reader, compose, Gmail setup, task & Word handoffs
│       ├── search.js          # Cmd+K / '/' command palette search modal
│       ├── word-editor.js     # Full-screen Word notes editor, Vim motions, .docx import/export
│       ├── export.js          # CSV export of completed tasks from Reporting view
│       ├── keyboard-shortcuts.js # Global keyboard shortcuts (q, /, Cmd+K, Esc, G+..., O+...)
│       ├── auth.js            # Email/password auth, Google OAuth, AndroidBridge token handoff
│       └── app-shortcuts.js   # ?tool=/#tool launch URLs and window.mizusuiteOpenTool()
└── android/
    └── app/src/main/java/com/mizusuite/app/
        ├── Constants.kt       # Supabase URL/key, Web App URL, notification channels
        ├── MainActivity.kt    # WebView host + AndroidBridge JS interface
        ├── SupabaseApi.kt     # Direct REST calls to Supabase for background sync
        ├── TokenStore.kt      # Encrypted/local auth token storage
        ├── SyncWorker.kt      # Periodic WorkManager job checking due tasks
        ├── AlarmReceiver.kt   # AlarmManager broadcast receiver firing native notifications
        ├── BootReceiver.kt    # Reschedules alarms after device reboot
        └── NotificationHelper.kt # Notification channel setup and rendering
```

---

## 2. Database Schema (`supabase/schema.sql`)

All tasks live in a single `tasks` table with Row Level Security enabled (`auth.uid() = user_id` for `select`, `insert`, `update`, and `delete`):

| Column | Type | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `gen_random_uuid()` | Primary key |
| `user_id` | `uuid` | — | Foreign key to `auth.users` |
| `title` | `text` | — | Task title |
| `notes` | `text` | `''` | Optional task notes/description |
| `project` | `text` | `'Inbox'` | Project name |
| `priority` | `int` | `4` | `1` (highest / red) to `4` (lowest) |
| `due_at` | `timestamptz` | `null` | Due date/time |
| `reminder_minutes_before` | `int` | `0` | Minutes before `due_at` to notify (`-1` = off) |
| `reminder_at` | `timestamptz` | `null` | Optional custom reminder timestamp |
| `has_time` | `boolean` | `false` | Distinguishes date-only tasks from timed tasks |
| `tags` | `text[]` | `'{}'` | Array of tag strings (without `@`) |
| `recurrence_rule` | `text` | `null` | e.g. `daily`, `weekday`, `weekly`, `biweekly`, `monthly`, `bimonthly`, `yearly`, `every:<N>:<unit>` |
| `completed` | `boolean` | `false` | Completion state |
| `completed_at` | `timestamptz` | `null` | Completion timestamp (used by Reporting view) |
| `position` | `int` | `0` | Ordering field |
| `created_at` | `timestamptz` | `now()` | Creation timestamp |

Index: `tasks_due_at_idx` on `(user_id, due_at) where completed = false`.

---

## 3. Web App Features & Architecture

### Views (`render-core.js`)
- **Public holidays (`holidays.js`)**: rule tables (fixed dates, Easter offsets, nth-weekday rules, weekend shifting) for GB, IE, AU, NZ, CA, US, SG, MY, IN, PH and DE, with an international fallback; the region follows the browser locale and the Holidays row names it. Lunar dates come from two places: `date.nager.at` (CORS-open, no key) for the regions it publishes, cached in `localStorage` for 30 days so the calendar still works offline, and computed estimates when there is no official list — Chinese New Year from the new moons around the December solstice, Vesak from the last May full moon, and the Islamic dates from the tabular Hijri calendar. Computed entries carry `estimated: true` and show an "est." tag in the agenda, because the announced dates can land a day either side. Lunar-calendar holidays that need a per-year table (Deepavali, Chinese New Year day 2) only appear with the API list.
- **Holiday location (`holidays.js` + the calendar's left menu)**: the Holidays row in My calendars reads `Holidays · United States` from the device locale; the country picker directly under it overrides that. The choice is stored in `calendar_holiday_region` (`AUTO` means follow the locale), the holiday cache is dropped so the new country's list is fetched, and `CalendarHolidays` exposes `region`, `savedRegion`, `setRegion`, `regionOptions`, `regionName` and `forYear`.
- **Calendar on a phone (`view-calendar.js` + `style.css`)**: the month view owns the whole screen — page padding, the task top bar, the left mobile rail and the task FAB are hidden while `app.calendar-open` is set. The month toolbar sits on the top edge (menu button, month + arrows + Today, Day/Week/Day-Week/Month switch that collapses to D/W/M below 430px), the weekday header follows, and the 6 week rows share the space down to the bottom app bar (`grid-auto-rows: 1fr`), so a month never scrolls sideways or leaves a gap. Date numbers are centred at the top of each cell (today is a filled circle), outside days are dimmed, and weekend tint is off. The boxes are square (`aspect-ratio: 1`, so 56px on a 390px screen) and never taller than the room the viewport leaves, so a short screen cannot push the grid off it; two event pills fit a box. The space they free goes to a day stream under the grid: every day from the selected one that has something on it, in order, each later day introduced by a rule with its date in the middle (`Wed, 9 Dec`), so scrolling through one day's events runs into the date of the next. The grid is pinned and only that list scrolls (`#calendarView` is `100dvh` with `overflow: hidden`, the list is the only scroller), so the month stays on screen while you read its agenda. Tapping an event opens it full-screen over the calendar with its title, date/time and notes (tasks use `notes` as the description), plus an Open task button. The calendars/sources panel moved into a slide-over opened by the menu button, with a backdrop, and a 54px FAB opens the same panel focused on the quick add. Above 780px none of this applies.
- **Startup (`state.js`)**: The app opens in **Tasks** on every launch; Upcoming, Today, projects and filters are reached from the sidebar, the app rail, or shortcuts.
- **Opening the app (`auth.js`)**: the page opens on `#bootScreen`, not the login card. `readStoredSession()` reads the last session out of `localStorage` (`sb-<ref>-auth-token`) synchronously, so a returning user paints the app on the first frame instead of seeing "Sign in" flash for half a second while `getSession()` answers. The login card is only revealed once auth.js knows there is no session (or an OAuth return failed); a cached session the server cannot confirm — offline, or a token that needs re-signing — deliberately keeps the app open on the local cache and leaves the sync chip to report what is waiting. Boot is released after at most 8 s whatever happens.
- **Working offline (`tasks-data.js`)**: every task write lands in `localStorage` first (cache + pending insert/update/delete queues), so creating, editing, completing and deleting tasks with no connection is instant and survives a reload. `syncPendingTasks()` returns immediately while `navigator.onLine` is false instead of waiting out a request timeout, and the `online` event flushes the outbox before refreshing. A compact `sync-chip` pill (bottom centre) is the visible state: "Offline — N changes saved here" while there is no connection, "Saving N changes…" while a flush is in flight, and hidden when everything is sent. Word documents, calendar data and the Outlook event cache were already `localStorage`-only; Gmail reads and sends need the network by definition.
- **Cross-client refresh (`tasks-data.js`)**: Local-first cache plus an outbox; the app reloads remote changes on focus, visibility change, reconnect, and every minute while visible. Android also requests an immediate native sync after task mutations. Supabase reads are aborted once they exceed their timeout so retries cannot stack behind a stalled request; writes are never aborted (a cancelled POST leaves the row in an unknown state and Firefox reports it as "NetworkError"), they time out after 20s instead. Insert payloads omit default/null optional fields and cache missing schema columns (`missingTaskColumns`). When `supabase-js` fails with a network error, reads and writes fall back to minimal raw `fetch` requests (`directSupabaseRequest` without `X-Client-Info`, `Content-Profile`, `Accept-Profile`, `Prefer`, cookies, or `return=representation`); writes also fall back after a timeout, because a timed-out write may have committed and the direct request is idempotent. Oversized inserts fall back to a two-step minimal `POST` + `PATCH`. Profile photos are compressed to at most 4 KB before they are stored in `user_metadata`, because Supabase embeds `user_metadata` in every access token: a ~80 KB photo once produced a 110,835-character token, and the path to Supabase drops headers near 64 KB, so every signed-in request failed with `NetworkError` while the same request with only the `apikey` header answered. An existing oversized photo is re-compressed after sign-in, and `supabase/fix_avatar_metadata.sql` (also copied by **Copy fix SQL** in Cloud sync) removes a data-URL photo that has already bloated the token. Missing schema columns are listed in the Cloud sync summary and the copied report (for example `reminder_at`, which needs `supabase/migration_v4.sql`). A write that fails without a reply is confirmed with a follow-up read before it is reported, so a lost response cannot show "Cloud sync failed" for a task that was already saved. Failed writes are retried once immediately (refreshing an expired session first when needed), failed outbox flushes retry with a 5s→60s backoff, and the first load is deferred out of the auth callback. When the device cannot reach `*.supabase.co` at all (filtered DNS, VPN, blocked host), both the SDK call and the minimal fallback fail, so the app shows one "Can't reach Supabase" toast instead of the load and outbox toasts stacking, backs the load retry off from 30s to 5 minutes, and holds the outbox until a load succeeds; reconnecting resets the backoff. Settings → Account → Cloud sync shows the last failure (including transport, payload size, and read-back status), runs a staged connection test (control host, Supabase host, anonymous GET/PATCH, authenticated GET, 14 B PATCH, ~450 B PATCH, ~480 B POST, ~105 B minimal POST, a 79-char dummy-token GET, and the real token cut short) with a copyable report whose first line names the token size, and exports unsynced changes as JSON. Automatic failure diagnosis runs those same probes and only replaces the toast when it identifies a specific failing hop (`device`, `host`, `api`, `write`, `auth-header` when even a tiny Authorization header is dropped, `auth-token` when only the full token fails, `auth-read`, `auth-write`, `mtu-write`, `post-write`). Every supabase-js and fallback request carries a hard 30s ceiling so a silent socket cannot hold the auth lock and wedge later writes. Local scripts and stylesheets carry a `?v=` release tag that matches the precache, and `supabase-js` is pinned to `2.120.0`.
- **Notifications (`notifications.js` / Android)**: Web timers handle browser notifications; Android schedules native `AlarmManager` reminders from Supabase (due time, relative reminder, or custom `reminder_at`). Settings shows live permission/exact-alarm status and a test notification. Android also has an opt-in **Ring through silent mode** switch: when the phone is on silent/vibrate or in Do Not Disturb, reminders play on the alarm stream. The **Alarm sound** row opens Android's system alarm-tone picker (with Silent and Preview options), and the chosen tone is stored natively for both the silent-mode bypass and the test sound. Alarm volume must be audible and Do Not Disturb must allow alarms; otherwise Android mutes the tone too.
- **Upcoming (`view-upcoming.js`)**: 7-day horizontal week strip, collapsible Overdue section with bulk reschedule (`Today`, `Tomorrow`, `Next Week`), per-day calendar event cards, task lists, and inline `+ Add task`.
- **Today / Tasks / Projects / Tags / Filters (`view-standard.js`)**: Standard list view with optional Today calendar card, sorted uncompleted tasks, and toggleable completed tasks section. The default project is still stored as `Inbox` in Supabase; the UI labels it **Tasks**.
- **Filters & Labels (`view-filters.js`)**: Built-in filters (`Assigned to me`, `Priority 1`) and custom/task-derived `@label` rows with active task counts.
- **Reporting (`view-reporting.js`)**: Completed task history grouped by completion day, filterable by project and date window (`Any date`, `Today`, `Past 7 days`, `Past 30 days`), with CSV export (`export.js`).

### Smart Quick-Add (`smart-input.js`)
Parses natural-language input before saving:
- **Priority**: `p1`–`p4`, `!1`–`!4`, `!urgent`, `!high`, `!med`, `!low`
- **Tags**: `@tagname` or `tag:tagname`
- **Project**: `#ProjectName` or `project:Name`
- **Recurrence**: `daily` / `every day`, `every weekday`, `weekly` / `every week`, `biweekly` / `fortnightly`, `monthly`, `bimonthly`, `quarterly`, `yearly`, `every <N> days|weeks|months|years`, or `every <weekday>`
- **Dates & Times**: Parsed via `chrono-node` (including shorthands like `tod`, `tmrw`/`tmw`, `eod`)

### Recurring Tasks (`tasks-data.js` & `task-edit.js`)
- **Completing** a recurring task inserts a completed copy (`completed: true`, `completed_at: now`) for Reporting history and advances the recurring task's `due_at` via `nextOccurrence()`.
- **Deleting** a recurring task prompts a confirmation modal (`deleteRecurringModal`) to either skip the current occurrence (`deleteTaskOccurrence`) or delete the entire series (`deleteTaskSeries`).

### Calendar & Outlook Integration (`calendar-manager.js`)
- Supports **Microsoft Outlook** published `.ics` / `webcal://` links and custom iCal feeds.
- Fetches feeds directly with multi-proxy CORS fallbacks (`allorigins.win`, `corsproxy.io`, `api.codetabs.com`).
- Includes an RFC 5545 `VEVENT` parser with line unfolding and `RRULE` recurrence expansion (`DAILY`, `WEEKLY` with `BYDAY`, `MONTHLY`, `YEARLY`, `INTERVAL`, `UNTIL`).
- Auto-syncs connected Outlook calendars on startup and every 15 minutes.

### Mizukanvas Device Pairing (`device-pairing.js` + `supabase/functions/device-session`)
- **Settings → Devices → Add device** calls the `device-session` Edge Function with the browser's current access token. The function validates that JWT, derives the account email from it, generates a magic link with the service role, and exchanges the link's hashed token for a new session. The browser's own refresh token is never reused, so a Mizukanvas refresh cannot sign the web app out.
- The browser generates a 12-character Crockford base32 code, derives an AES-256 key with PBKDF2-HMAC-SHA-256 (210,000 iterations, 16-byte salt), and encrypts the new refresh token with AES-256-GCM (12-byte nonce). Only the SHA-256 of the normalised code and the base64 ciphertext/salt/nonce go to `create_device_pairing`; the code is displayed once and expires after five minutes.
- `mizukanvas auth pair --code ...` redeems it through `redeem_device_pairing`, decrypts the envelope locally, and stores the session in Mizukanvas's state directory. Pairing rows are RPC-only: RLS is enabled and direct grants are revoked.

### Mail client (`mail.js` + `mail-data.js` + `mail-gmail.js`)
- **App rail**: the far-left rail switches between **Tasks**, **Mail** and **Word** (plus Settings/account). Opening **Mail** adds a folder sidebar for Inbox, Logins, Drafts, Sent, Deleted and Junk and hides the Tasks sidebar, so the folder column and message list get the full width. The previous collapsed/expanded state is restored when Mail closes.
- **Two providers**: Mail uses one or more Gmail mailboxes (personal or Google Workspace) through the Gmail API when connected, and otherwise keeps a local demo mailbox. The local store lives in `localStorage` under `tasks_mail_v1_<user id>` and seeds a small inbox on first open; its attachments are capped at 1.1 MB each. Real Gmail attachments are downloaded on demand and messages are not copied into local storage.
- **Gmail connection**: Several mailboxes can be connected at once; each keeps its own access token, and the active one drives folders, reading and compose. The folder column shows only the active mailbox; its button opens a Google-style switcher with every connected account (current one checked, remove actions, **Add another account**). With two or more mailboxes an **All inboxes** folder merges each account's inbox (up to 20 recent messages per account) and labels every row with its address; opening one keeps the merged view and routes reading, stars, trash and junk through that message's own account token, so the selected mailbox does not change. A mailbox whose token expired shows a per-account error in that list and stays available for a reconnect from the switcher. A **Logins** folder collects security alerts, verification codes, password resets and recovery mail from every connected account: a Gmail search finds candidates and a subject check keeps newsletters out, and those messages are removed from the Inbox and All inboxes lists. A **Sort** control above the message list offers **Smart** (default: likely junk goes below normal mail), **Newest first**, **Oldest first** and **Unread first**. A message is **Likely junk** when Gmail labels it `CATEGORY_PROMOTIONS` or it combines marketing/ad phrases, a no-reply or promo sender, bulk headers and suspicious domains. Inbox and All inboxes collapse likely junk behind a **N likely junk hidden · Show** note; the mode is stored per Mizusuite user, and the heuristic never moves or deletes a message automatically. **Mail → Setup** explains the one-time Google Cloud setup. Enable the Gmail API, configure the **Google Auth Platform** (Branding, then Audience → External/Internal and test users), declare the scopes `gmail.modify`, `userinfo.email` and `userinfo.profile` under **Data access → Add or remove scopes** using their full `https://www.googleapis.com/auth/…` URLs, then create a **Web application** OAuth client and add the page's exact origin as an **Authorized JavaScript origin**. Paste the **OAuth 2.0 Client ID**; `GOOGLE_CLIENT_ID` in `config.js` can prefill it for a deployment. No client secret is used. Sign-in uses Google Identity Services' token model in a popup, so the app never sees the password; the access token is stored per Mizusuite user in `localStorage` and renewed silently while the Google session is active. **Disconnect** revokes and removes it. **School/work accounts** use the same flow; the Cloud project and OAuth client can be created with a personal Google account, but a Workspace admin can still block third-party apps (`admin_policy_enforced` / `access_denied`) or restrict the Gmail scopes, and a consent screen left in Testing only allows the test users added to it. Connect always goes through a small account prompt: the address typed there is passed to Google as `login_hint`, so the browser's default (often a blocked school account) cannot hijack the popup; a blocked result reopens that prompt instead of dead-ending. Silent token renewal names the active mailbox for the same reason. Publishing an External app with the Gmail scope requires Google's verification review; for personal use, keeping it in Testing is usually easier.
- **Gmail sync**: folder counts come from Gmail's system labels (`INBOX`, `DRAFT`, `SENT`, `TRASH`, `SPAM`), while **Logins** counts the classified search results; each folder loads its 30 newest messages (metadata first, full body on open). Read/star changes use `messages.modify`, delete moves a message to Trash, Junk applies the `SPAM` label, Restore untrashes and re-adds `INBOX`, and **Refresh** re-fetches labels and the active folder. Failures show an inline connection/folder error with a retry instead of silently falling back to demo data.
- **Reading**: folder list with unread/draft/deleted counts, a message list with unread dots, stars and event/attachment chips, and a reading pane. Messages open as read; delete/junk/restore update the folder counts and the rail badge. Gmail messages show a loading state while their body arrives and a retry if hydration fails.
- **Compose**: To/Subject/body plus multiple attachments, Save draft, auto-save on close, Send, and draft re-opening. In Gmail mode, Save draft creates a real Gmail draft from a raw MIME message (including attachments up to 10 MB total), Send updates then sends it through Gmail, and Discard deletes it. Closing a non-empty compose saves it; local mode files sent mail into Sent, while Gmail sends it through Google and refreshes Sent.
- **Tasks integration**: **Add to Tasks** creates a task with the sender, recipient and body in its notes and a `mail` tag. Invitations with an `.ics` attachment use `SUMMARY`/`DTSTART`/`LOCATION`; other messages try `parseSmartInput()` on the subject (and the body for invitation-shaped subjects). The button reads **Save event to Tasks** when a date was detected.
- **Word integration**: **Save as note** opens the message as a new Word document. Attachments in `.docx`, `.txt`, `.md`, `.html`, `.csv`, `.json` and `.ics` formats open from the reader via `WordEditor.openFile()`; `.docx` uses `mammoth`, `.md` converts headings/lists/code to editable HTML, and edits autosave into `tasks_word_docs` as a normal Word note.

### Word document editor (`word-editor.js`)
- **Open**: the Word icon in the app rail opens a full-screen page with its own copy of the three-icon app rail on the left, so Tasks/Mail/Word stay one click away; the sidebar collapses into the burger at the top left, and the view rows are drag-reorderable (`tasks_nav_order`). `G` then `W` opens it from anywhere, and the command palette lists it too.
- **Documents**: local drafts live in `tasks_word_docs` (active id in `tasks_word_active_doc`) with autosave, pin, rename, duplicate, delete, export (`.docx`, `.html`, `.md`, `.txt`) and print. Failed writes surface in the editor status bar. The document logo at the top left and the File tab both open the recent-documents page, where each row has a three-dot menu (open, copy, rename, download, pin, delete), a share/export menu and a pin star.
- **Menus**: Home is the first tab and carries New, Open, DOCX/HTML/MD/TXT export and the formatting ribbon. The File tab opens a compact Google Docs-style dropdown with New (blank or import), Open (`Ctrl+O`), Import `.docx`, Make a copy, Share, Download, Auto-save to folder, Rename, Move to bin, Document details, Page setup and Print (`Ctrl+P`). Import and Print live only in this dropdown so the Home ribbon stays one row high. Home → Open and `Ctrl+O` open the recent-documents backstage.
- **DOCX export**: `docx@9.16.2` (CDN, on demand) converts the editor HTML into a real OOXML `.docx` with headings, lists, tables, links, embedded data images, page breaks, headers/footers, page numbers and the current page setup. Suggestion deletions are removed and insertions are accepted; remote images are fetched where CORS allows and skipped otherwise.
- **Folder auto-save**: on desktop Chromium, `File → Auto-save to folder` uses the File System Access API to store a directory handle in IndexedDB and write `<title>.docx` after each local save. A OneDrive-synced folder works as the destination, so no Microsoft OAuth is involved. Permission is checked before writes and can be re-granted from the same menu after a browser restart. The feature is unavailable in Firefox/Safari and on mobile browsers without `showDirectoryPicker`; local browser drafts remain the source of truth.
- **Ribbon**: Home (New/Open, undo/redo, clipboard, font, colors, lists, indent, alignment, styles, find), Insert (page break, table, pictures, drawing, link, table of contents, bookmarks, online video, comment, header/footer, page numbers, equation, symbol, emoji), Layout (margins, orientation, page size, columns, breaks, line numbers, indents, paragraph spacing, page borders, page color), References (table of contents, footnotes, endnotes, citations/bibliography), Review (writing insights, spelling & grammar, word count, accessibility, translate, comments, markup, track changes), View (separate pages, reading view, immersive reader, zoom, ruler, outline, header/footer, dark mode, background, Vim) and Help.
- **Page furniture**: header and footer text is stored per document and repeated in print; page numbers can sit in either; footnotes/endnotes and a generated bibliography are ordinary document blocks. Page setup (size, orientation, margins, columns, borders, line numbers, background) is stored in `tasks_word_prefs`.
- **Vim motions**: normal mode by default — `i`, `a`, `I`, `A`, `o`, `O` (lowercase opens a line below, uppercase above); `h j k l`, `w b e`, `0 ^ $`, `gg G`; `x X`, `dd cc yy`, `D C S Y`, `p P`, counts, `u` and `Ctrl+r`; `v`/`V` visual selection with `d y c`; `:w`, `:q`, `:wq`, `:new`, `:help`. Normal-mode keys are also caught at the page level, so motions keep working after focus drifts to the menubar or ribbon. Normal and visual modes draw a block cursor over the character (insert mode keeps the text caret). The status bar shows the live mode, line/column, and `?` opens the cheat sheet. Vim can be switched off, which turns the page into a normal text box.
- **Import**: `File → Import .docx` or `File → New → Import .docx` (or drop a `.docx` on the page) converts with `mammoth` (CDN, cached by the browser) and sanitizes the HTML. Embedded images that would overflow local storage are left out with a notice, and the imported document opens as a new local draft.

### Themes & Personalization (`theme.js` & `profile-settings.js`)
- `ThemeManager` persists `tasks_theme_prefs` (`mode`: `system` | `light` | `dark`, `scheme`: `mizuki`, `red`, `purple`, `blue`, `green`, `orange`, `teal`, `pink`) in `localStorage` and applies `--md-*` CSS custom properties immediately on load.
- **Mizuki** is the default and the shipped visual language: Mizuclean's hand-tuned `#DDAACC` Material 3 palette (deep plum surfaces, rose ink) with SekaiPop-inspired pastel glows, rounded cards, ribbon accents and Cherry Bomb One type across the app (bundled locally, so it renders offline). A one-time theme revision migrates existing saved preferences to Mizuki without overriding later user choices.
- Settings opens on a grouped list page (Account, General, Calendar; Personalization; Productivity; Data) in the Mizuclean theme. Tapping a row opens its detail page, and both the back arrow and the Android back gesture return to the list before closing the sheet. The same back handler unwinds other open sheets, the mobile drawer, and in-app view history instead of closing the app.
- Settings pages include Notifications, Reminders, Theme, Calendars, Integrations (including dynamic `manifest.xml` download for the Outlook Add-in), Devices (Mizukanvas pairing and the Canvas destination project), Account (avatar upload, display name, email/password update, Supabase TOTP 2FA, OAuth identity linking, JSON data export, account deletion), General, and Productivity (persisted `tasks_daily_goal`).

### Projects & Labels (`project-tags.js`)
- Projects are the `project` name stored on each task; tasks with no project show under **Tasks**. `getProjects()` merges task-derived names with the custom list in `tasks_custom_projects`, so a project can exist before it holds any tasks.
- **Sidebar → +** (or right-click → New project) prompts for a name and switches to the new project. Custom labels persist in `tasks_custom_labels`, so labels added from Filters & Labels survive reloads.
- Right-clicking a project or label in the sidebar (or long-pressing on touch, 550 ms) opens an in-app context menu with Open, Rename, and Delete. Deleting a project moves its tasks to Tasks instead of deleting them; deleting a label removes it from every task. Renames and deletes update the local cache, persist changes, and sync through the normal offline outbox.
- **Settings → Devices → Canvas project** stores the Mizukanvas destination (`mizukanvas_settings.target_project` for the account, mirrored in `tasks_mizukanvas_project`). When set, `upsert_assessment` files every Canvas capture into that project and treats `project` as not Canvas-owned; leaving it empty keeps one project per Canvas course.

### Keyboard Shortcuts (`keyboard-shortcuts.js`)
| Shortcut | Action |
| :--- | :--- |
| `q` | Open Quick Add |
| `/` or `Cmd+K` / `Ctrl+K` | Open Command Palette Search |
| `Esc` | Close active modals, drawers, dropdowns, or search |
| `G` then `H` / `U` | Go to Upcoming |
| `G` then `I` | Go to Tasks |
| `G` then `T` | Go to Today |
| `G` then `V` | Go to Filters & Labels |
| `G` then `A` | Go to Reporting |
| `G` then `W` | Open the Word document editor |
| `O` then `S` | Open Settings (Notifications) |
| `O` then `P` | Open Settings (Account) |

---

## 4. Configuration & Deployment

1. **Supabase**: Run `supabase/schema.sql` in the Supabase SQL Editor (or `supabase/migration_v4.sql` on an existing project). If sync ever failed with `NetworkError` while anonymous requests worked, run `supabase/fix_avatar_metadata.sql` too — it removes a data-URL avatar from `user_metadata` that had grown the access token past the header limit. Enable Email (and optionally Google OAuth) under Authentication → Providers.
2. **Web App**: Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `web/config.js`, then host `web/` on any static host (e.g., GitHub Pages).
3. **Android App**: Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `WEB_APP_URL` in `android/app/src/main/java/com/mizusuite/app/Constants.kt`, then build/run from Android Studio.
   - **One launcher icon per tool** (`AndroidManifest.xml`): besides the plain **Mizusuite** icon, the app installs **Tasks**, **Calendar**, **Mail** and **Word** icons, each with its own artwork (adaptive vector icons in `res/mipmap-anydpi-v26/ic_tool_*.xml` + `res/drawable/ic_tool_*_foreground.xml`). They are `activity-alias` entries targeting `MainActivity`, so no extra code runs: the alias carries `meta-data mizusuite.tool=mail` (or `calendar`/`word`/`tasks`) and `MainActivity.resolveRequestedTool()` reads it.
   - **Cold start** opens the web app as `WEB_APP_URL?tool=mail`; `web/js/app-shortcuts.js` holds that tool until the login screen is done and then calls `mailOpen()` / `calendarOpen()` / `openWordEditor()` / `switchToView("inbox")`, and strips the parameter so a reload does not reopen it.
   - **Warm start** (tapping another tool icon while the app is open) arrives through `onNewIntent` — `MainActivity` is `singleTask` — and calls `window.mizusuiteOpenTool("mail")` in the running WebView instead of reloading; if the loaded page is an older cached build without that function, it falls back to a fresh load with the tool in the URL.
   - `mizusuite://mail` (etc.) deep links are accepted by the same activity, and `web/manifest.json` also declares the four tools as PWA shortcuts.
   - **No connection at launch**: `WebViewClient.onReceivedError` replaces Chromium's "Webpage not available" with the bundled `assets/offline.html` page, which says the app's screens need one connection, promises that saved work syncs on its own, and calls `AndroidBridge.retryLoad()` to try the app again. The page is local, so it always renders.
   - **Google sign-in inside the app**: connecting Gmail opens Google Identity Services' window with `window.open`, so the WebView enables multiple windows (`setSupportMultipleWindows`), copies the spoofed Chrome user agent and third-party cookie policy into it, and shows it in a real `Dialog` with a **Close** control. Google answers a token request on the URL of the page that asked, and a WebView never posts that back to `window.opener`; when the window reaches `WEB_APP_URL` with a token or error, `MainActivity` hands the URL to `window.mizusuiteGmailAuth()`, which finishes the connect in the page and clears the address bar. A page that reloads with the same token (`window.mizusuiteGmailAuth` unavailable, or the token on the main window's URL) is read at parse time by `mail-gmail.js` and completed after sign-in. Closing the window without an answer calls `window.mizusuiteGmailAuthCancel()` so the Connect button does not stay on "Connecting". Links to anything other than Google's own sign-in hosts open in the system browser.
4. **Mizukanvas (optional)**: Run `supabase/migration_v5_mizukanvas.sql` and then `supabase/migration_v6_mizukanvas_project.sql`, then `supabase functions deploy device-session` from the repository root. Pair from **Settings → Devices → Add device** with `mizukanvas auth pair --code ...`. Choose where Canvas captures are filed under **Settings → Devices → Canvas project** (`One project per Canvas course` keeps the old behaviour).

## 5. Checks

`npm test` (or `node tests/run.js`) runs the three suites in `tests/`. They have no dependencies and need no build: each one loads a real file from `web/js` into a Node `vm` with stubbed `document`, `localStorage`, `navigator` and Supabase surfaces, then drives the paths that are painful to reproduce by hand — a cold start that must not flash the login card, tasks written with no connection that must survive a reload and flush on reconnect, and a Google token that comes back on a URL instead of through the Identity Services callback. `.github/workflows/web-checks.yml` runs the same command on every push and pull request.
