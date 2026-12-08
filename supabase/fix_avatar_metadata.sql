-- Mizusuite: undo an access token that a stored profile photo grew too large.
--
-- Supabase copies user_metadata into every access token, so a photo saved
-- there as a data URL grows the Authorization header on every request until
-- the browser or the gateway drops it. Build 27 measured a 110,835-character
-- token (~80 KB photo) and the request failed with "NetworkError when
-- attempting to fetch resource" before it left the browser; the same request
-- with only the apikey header answered normally.
--
-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New
-- query). It only removes data-URL photos; Google/Facebook picture URLs stay.
-- Then open Mizusuite, sign out and sign in again (or wait for the session to
-- refresh) so this device receives a small token.

update auth.users
   set raw_user_meta_data = raw_user_meta_data - 'avatar_url'
 where raw_user_meta_data ->> 'avatar_url' like 'data:%';

-- How large the tokens will be afterwards (a healthy token is ~1-2 KB,
-- anything near 60 KB is dropped on the way to Supabase):
--   select email, length(raw_user_meta_data::text) as metadata_chars
--     from auth.users;
