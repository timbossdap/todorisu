const SUPABASE_URL = "https://krhdqranidmepepyuxti.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtyaGRxcmFuaWRtZXBlcHl1eHRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwMDc1NTMsImV4cCI6MjEwNDU4MzU1M30.-EYb39lgDUfe3j1O64Z1mqEJUiuF-yD6wKbGz8TN6x8";
// Bump together with sw.js CACHE/V and the ?v= in index.html. Settings shows
// this number, so a screenshot always says which build produced a message and
// an old cached build cannot pass for a new one.
const APP_BUILD = "48";
// The Gmail OAuth 2.0 Client ID is public (it ships in the page either way), so
// it lives here: Mail can then connect straight to Google without anyone pasting
// it into Setup first, and it survives clearing site data. Never put a client
// secret here.
const GOOGLE_CLIENT_ID = "417937124569-e8rn55u1v9h2pcimr8q5knrp7evlk5qi.apps.googleusercontent.com";
// Setup links open Google Cloud Console in this Google account, so the
// console does not land in a school/work session that cannot create OAuth
// clients. Change it to whichever account owns the Cloud project.
const GOOGLE_CLOUD_ACCOUNT = "ng.tc.timothy@gmail.com";
