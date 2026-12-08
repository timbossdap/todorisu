# Mizusuite cloud sync — failure report

**Date:** 2026-12-04
**Repository:** `timbossdap/mizusuite`, branch `main`
**Reported at commit:** `c950c1c`
**Affected build:** `https://timbossdap.github.io/mizusuite/web/` (cache `tasks-v23`)
**Platforms:** Chrome for Android, Firefox for Android, Android WebView app (`WEB_APP_URL` points at the live site)

## 1. Summary

Cloud sync fails on the user's phone. Tasks are still saved locally and render from
cache, but they never reach Supabase. The failure is confined to one class of
request: **the authenticated write** — `POST` when a task is created, `PATCH` when
it is edited, `DELETE` when it is removed. That request dies at the browser's
network layer without an HTTP response (`TypeError: Failed to fetch` in Chrome,
`NetworkError when attempting to fetch resource` in Firefox).

Everything around it works: sign-in, reads, DNS, TLS, the CORS handshake, and a
small anonymous write probe. The failure is not data loss — the outbox in
`localStorage` keeps every change, retries with a 5 s → 60 s backoff, and flushes
again on `online`, focus and visibility changes.

## 2. What the toast actually proves

The reported toast is:

```
Cloud sync failed: no reply from Supabase — changes saved locally — tap to retry
```

It is emitted only by `syncFailure(error, op)` in `web/js/tasks-data.js`, which has
exactly three call sites, all inside `syncPass()`:

- `syncFailure(error, "delete")` — line 760
- `syncFailure(result.error, "insert")` — line 783
- `syncFailure(error, "update")` — line 833

The read path uses different wording (`Sync failed — showing saved tasks: …`,
`Could not load tasks: …`), and that wording has not appeared in any screenshot.
So the failing operation is a **write**, and reads are most likely fine — though
the absence of a load toast is not proof on its own, since a write can be
attempted right after a local edit without a successful load.

The `noReply` branch requires the error text to match
`failed to fetch | fetch failed | load failed | NetworkError`. That means:

- **not a timeout** — since `c950c1c` a timeout reads
  `Cloud sync timed out while saving a task — changes saved locally`;
- **not a server reply** — there is no status code, no body and no error code;
- the connection produced nothing at all.

### Uncertainty in reading the screenshot

The base toast is shown first and replaced ~0.5–3 s later if the diagnosis names a
blocked hop. The toast lives only 4 s, and the probe chain (internet → host → read
→ write, each with a 10 s ceiling) can be slower than that on a bad link. A
screenshot can therefore predate the verdict rather than show the final state.
The verdict text would be strictly more informative.

## 3. What has been ruled out

| Suspect | Evidence |
|---|---|
| Supabase project / schema | Reachable; anon `PATCH` returns `204`; `supabase/schema.sql` has no triggers; RLS is a plain `auth.uid() = user_id` on four policies |
| CORS | Preflight `200`; CORS headers present even on `401`; reads complete from the same origin |
| DNS / TLS / device clock | `/auth/v1/health` answers; clock skew is measured and reported by the diagnosis |
| Service-worker staleness | Cache is `tasks-v23`; every local asset is `?v=23`; GitHub Pages verified serving the new build; user also cleared cache and cookies |
| Sync logic | Outbox intact; idempotent UUIDs; one network retry; one session refresh; ambiguous-write re-read; 30 s ceiling on every supabase-js request |
| Auth-lock deadlock | Reads and writes share the same client, lock and token; reads complete; the ceiling now releases a wedged lock |

## 4. History of attempts

Each entry was a genuine defect that was fixed — none of them was the observed
failure.

| Commit | Change | Intended fix | Outcome |
|---|---|---|---|
| `bba3c73` | keep web sync online when a single fetch fails | stop one failed fetch from flipping the app to "Offline" | UI stopped flapping, toast remained |
| `af3b0b2` | stop cloud sync timing out behind the supabase auth lock | bound `getSession()` so a wedged auth lock cannot hang sync | no change to the toast |
| `37545b3` | retry a dropped cloud write before surfacing the failure | one immediate retry + one session refresh before reporting | no change; failure is persistent, not transient |
| `3634b7e` | confirm dropped cloud writes and add in-app sync diagnostics | re-read the row before reporting; Test connection, copyable report, export | no change; gave observability |
| `5fded02` | say why a phone cannot reach supabase instead of a bare network error | control-host probe to separate "device offline" / "host blocked" / "API blocked" | verdict always said "intermittent", because every probe answered |
| `2d671c4` | probe a real write so a dead write path is named instead of guessed | zero-row `PATCH` probe; always replace the toast with the verdict | made it worse: the fallback verdict *overwrote the real error*, producing the same "Supabase dropped the request" text every time |
| `c950c1c` | name the write that failed instead of guessing at the network | verdict may only override the toast when it names a blocked hop; failures probe live; server replies are no longer classified as network errors; operation/status/code recorded; 30 s ceiling on supabase-js requests | real error is now visible — this produced the current "no reply from Supabase" toast |

## 5. The gap that remains

The diagnosis's "write" probe is not the request that fails:

| | diagnosis probe | real write |
|---|---|---|
| method | `PATCH` | `POST` (insert) in most cases |
| credentials | `apikey` only | `apikey` + `Authorization: Bearer <JWT>` |
| body | `{"priority":4}` (~15 B) | full task row (~250–600 B) |
| target | `id=eq.000…`, matches 0 rows | a real row |
| response | `204`, empty | `201` + JSON representation |
| client | raw `fetch` | supabase-js |

A passing probe therefore only proves that a tiny anonymous `PATCH` gets a reply.
It says nothing about a several-hundred-byte `POST` carrying a JWT. That is why
"no reply from Supabase" and "every probe answers" can both be true at the same
instant.

## 6. Remaining hypotheses, ranked

1. **The path carries small requests but drops larger POST bodies.** Path-MTU
   black hole, a VPN or Data-Saver proxy, or HTTP/3 (QUIC) behaving differently for
   larger uploads. Small GET/`PATCH` succeed, a ~500-byte `POST` is dropped; both
   browsers and the WebView share the same phone network, so all three fail
   identically. Best fit for the evidence.
2. **The response is lost after the write commits.** A later retry hits `23505`
   and resolves. Testable: does the task appear on another device after the toast?
3. **The request is aborted by the page/WebView lifecycle** — the app is
   backgrounded immediately after the tap and the socket is torn down.
4. **supabase-js write headers fail the preflight** (`Prefer`, `x-client-info`).
   Weak: the probe's preflight passes, but the header sets differ.
5. **Server-side statement timeout.** Practically eliminated — no triggers, trivial
   policies — and `c950c1c` would now surface `(insert, HTTP 500, 57014)` instead of
   "no reply".

## 7. What would settle it

1. **`chrome://net-export/` on the phone** (supported on Android Chrome). Start
   logging, trigger a task change, stop, inspect the log. It names the exact
   `net_error` per request (`ERR_QUIC_PROTOCOL_ERROR`, `ERR_CONNECTION_RESET`,
   `ERR_HTTP2_PROTOCOL_ERROR`, …), which separates hypotheses 1–4 immediately. No
   code change needed.
2. **Settings → Account → Cloud sync → Test connection → Copy report** after a
   failure. It now prints `Last failure (insert, HTTP …): <message>` plus the
   verdict for each probe stage.
3. **A probe that mirrors the real write** (not yet built): zero-row `PATCH` with
   the real headers *and* a body of realistic size, plus a variant carrying the
   `Authorization` header. If the small probe passes and the large one fails,
   hypothesis 1 is confirmed.

## 8. Workarounds available now

Local-first behaviour is intact: nothing is lost, tasks render from cache, and
**Export unsynced** (Settings → Account) produces a JSON with pending
inserts/updates/deletes, the last error and the last diagnosis. Importing it on a
device that syncs will push the changes.

Disabling VPN, Data Saver/Lite mode, private DNS and content blockers, or switching
between Wi-Fi and mobile data, tests the network-path hypotheses directly.

## 9. Limitation of this investigation

The failing hop cannot be reproduced from the development environment: every
request issued from there succeeds, including authenticated-shaped ones. The
verification performed so far (syntax checks, a 37-case `vm` harness, live-page
checks after each deploy) confirms the client code behaves as designed; it cannot
confirm the transport. Until one of the captures in section 7 is available, further
code changes are guesses.

## 10. Follow-up after the diagnostic transcript (2026-12-04)

The follow-up did not run on the failing phone either, so it still cannot prove
the dropped hop. It did produce two concrete findings:

1. **Schema drift.** The live project's schema cache has no `reminder_at` column
   (`PGRST204` from PostgREST). The client strips missing columns and retries,
   but custom reminders are not saved until `supabase/migration_v4.sql` is run.
   Missing columns now appear in the Cloud sync summary and the copied report.
2. **Token size.** `user_metadata` is embedded in every Supabase access token. A
   profile photo picked before uploads were shrunk is stored as a multi-megabyte
   data URL there. The client now re-compresses an existing oversized photo after
   sign-in and reports the token length.

The write fallback now runs after a timeout as well as an immediate fetch
failure, and it strips every SDK-only header (`Content-Profile`,
`Accept-Profile`, `X-Client-Info`, `Prefer`). It still sends `Authorization`,
`apikey` and `Content-Type`, so it only fixes the failure if the drop is caused
by those SDK headers. Deploy the build, trigger one failure, then use Settings →
Account → Cloud sync → Test connection → Copy report, or `chrome://net-export`.
