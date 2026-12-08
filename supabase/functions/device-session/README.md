# device-session

Mints a separate Supabase session for a signed-in Mizusuite user. The browser
uses it once, encrypts the refresh token with a Mizukanvas pairing code, and
stores only the encrypted envelope. Mizusuite's own browser session is not
reused, so a Mizukanvas refresh cannot sign the web app out.

## Deploy

From the Mizusuite repository root, with the Supabase CLI linked to the project:

```bash
supabase functions deploy device-session
```

The Edge Function runtime supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY`. Do not add the service-role key to `web/config.js`
or any browser file.

The pairing RPCs must exist first:

```sql
-- Supabase -> SQL Editor -> New query
-- paste supabase/migration_v5_mizukanvas.sql
```

## Request

`POST /functions/v1/device-session` with a normal user `Authorization: Bearer`
header. No body or user id is accepted; the account is derived from the JWT.

## Response

```json
{ "refresh_token": "..." }
```

The response is `Cache-Control: no-store`. Errors are generic so internal auth
details are not exposed to the browser.
