// ============================================================
// MIZUKANVAS DEVICE PAIRING
// ============================================================
// Mizusuite never hands its own browser refresh token to Mizukanvas. The
// device-session Edge Function mints a separate session for the signed-in
// user, and this module encrypts that refresh token with a one-time code.
// Only the SHA-256 of the normalised code and the AES-GCM envelope are stored.
//
// The crypto must match crates/mizukanvas-core/src/pairing.rs:
//   * 12 Crockford base32 characters
//   * PBKDF2-HMAC-SHA-256, 210,000 iterations, 16-byte salt
//   * AES-256-GCM, 12-byte nonce
//   * standard base64 for ciphertext, salt and nonce
(function () {
  "use strict";

  const CODE_LENGTH = 12;
  const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const PBKDF2_ITERATIONS = 210000;
  const SALT_BYTES = 16;
  const NONCE_BYTES = 12;
  const PAIRING_TTL_MS = 5 * 60 * 1000;
  const DEVICE_SESSION_FUNCTION = "device-session";

  let countdownTimer = null;
  let pairingGeneration = 0;

  function escapeText(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case "&": return "&amp;";
        case "<": return "&lt;";
        case ">": return "&gt;";
        case '"': return "&quot;";
        default: return "&#39;";
      }
    });
  }

  function normalizeCode(input) {
    let normalized = "";
    for (const ch of String(input == null ? "" : input)) {
      if (ch === "-" || /\s/.test(ch)) continue;
      const upper = ch.toUpperCase();
      const mapped = upper === "I" || upper === "L" ? "1" : upper === "O" ? "0" : upper;
      if (!CODE_ALPHABET.includes(mapped)) {
        throw new Error("Pairing code contains an invalid character.");
      }
      normalized += mapped;
    }
    if (normalized.length !== CODE_LENGTH) {
      throw new Error("Pairing code must contain 12 characters.");
    }
    return normalized;
  }

  function formatCode(normalized) {
    return normalizeCode(normalized).replace(/(.{4})(?=.)/g, "$1-");
  }

  function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
    let code = "";
    // 256 is an exact multiple of 32, so the modulo has no bias.
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return code;
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function bytesToHex(bytes) {
    let hex = "";
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  async function sha256Hex(text) {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    );
    return bytesToHex(digest);
  }

  async function derivePairingKey(normalizedCode, salt) {
    const material = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(normalizedCode),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations: PBKDF2_ITERATIONS,
        hash: "SHA-256",
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function encryptRefreshToken(code, refreshToken) {
    const normalized = normalizeCode(code);
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const key = await derivePairingKey(normalized, salt);
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce },
        key,
        new TextEncoder().encode(refreshToken)
      )
    );
    return {
      ciphertext: bytesToBase64(ciphertext),
      salt: bytesToBase64(salt),
      nonce: bytesToBase64(nonce),
    };
  }

  async function codeHash(code) {
    return sha256Hex(normalizeCode(code));
  }

  // Exposed for the Node compatibility test and for the settings UI. The UI
  // functions are attached separately below.
  window.MizukanvasPairing = {
    normalizeCode,
    formatCode,
    randomCode,
    encryptRefreshToken,
    codeHash,
  };

  async function functionErrorMessage(error) {
    let detail = "";
    try {
      if (error && error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        detail = body && (body.error || body.message) ? String(body.error || body.message) : "";
      }
    } catch (_) {
      // The function returned a non-JSON body; fall back to the SDK message.
    }
    if (!detail && error && error.message) detail = String(error.message);

    const status = error && error.context ? error.context.status : 0;
    if (status === 404 || /Failed to send a request|functions\/v1\/device-session/i.test(detail)) {
      return "The device-session function is not deployed. Run `supabase functions deploy device-session`, then try again.";
    }
    if (/Failed to fetch|NetworkError|Load failed|network error/i.test(detail)) {
      return "Could not reach the device-session function. Deploy it with `supabase functions deploy device-session` and check your connection.";
    }
    if (/not authenticated|invalid jwt|jwt expired/i.test(detail)) {
      return "Your Mizusuite session expired. Reload the page, sign in again, and retry.";
    }
    return detail || "Could not create a device session.";
  }

  async function requestDeviceSession() {
    const { data: sessionData, error: sessionError } = await sb.auth.getSession();
    if (sessionError) throw new Error("Could not read your session: " + sessionError.message);
    const session = sessionData && sessionData.session;
    if (!session) throw new Error("You are signed out. Reload the page and sign in again.");

    let result;
    try {
      result = await sb.functions.invoke(DEVICE_SESSION_FUNCTION, {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token },
      });
    } catch (error) {
      // A CORS, DNS or offline failure rejects instead of returning an error
      // object. Normalise it so the card shows the deployment hint.
      throw new Error(await functionErrorMessage(error));
    }
    const { data, error } = result;
    if (error) throw new Error(await functionErrorMessage(error));
    if (!data || typeof data.refresh_token !== "string" || !data.refresh_token) {
      throw new Error("The device-session function returned no refresh token.");
    }
    return data.refresh_token;
  }

  function describeRpcError(error) {
    const message = String((error && error.message) || error || "");
    if (/Could not find the function|schema cache|PGRST202/i.test(message)) {
      return "The Mizukanvas database functions are missing. Run `supabase/migration_v5_mizukanvas.sql` in the Supabase SQL Editor, then try again.";
    }
    return "Could not save the pairing code: " + (message || "unknown database error");
  }

  function setAddButton(button, disabled, label) {
    if (!button) return;
    button.disabled = disabled;
    button.textContent = label;
  }

  function stopCountdown() {
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return minutes + ":" + String(seconds).padStart(2, "0");
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fall through to the selection-based fallback.
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      return copied;
    } catch (_) {
      return false;
    }
  }

  async function copyWithFeedback(button, text, originalLabel) {
    if (!button) return;
    const copied = await copyText(text);
    button.textContent = copied ? "Copied" : "Copy failed";
    setTimeout(() => {
      if (button.isConnected) button.textContent = originalLabel;
    }, 1600);
  }

  function renderMizukanvasDeviceCard() {
    return `
      <div class="mizukanvas-device-card" style="background:#242424; border:1px solid rgba(124,58,237,0.45); border-radius:8px; padding:18px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:16px;">
          <div style="display:flex; gap:12px; align-items:center; min-width:0;">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#c4b5fd" stroke-width="1.7" aria-hidden="true">
              <rect x="2.5" y="4" width="14" height="11" rx="2"></rect>
              <path d="M2.5 18h14"></path>
              <rect x="17.5" y="9" width="4.5" height="11" rx="1.5"></rect>
            </svg>
            <div style="min-width:0;">
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <span style="font-weight:600; font-size:14px; color:#fff;">Mizukanvas</span>
                <span style="background:rgba(124,58,237,0.18); color:#c4b5fd; border:1px solid rgba(124,58,237,0.35); font-size:10px; padding:2px 6px; border-radius:4px; font-weight:600;">Canvas capture</span>
              </div>
              <div style="font-size:12px; color:#888; margin-top:3px;">Capture Canvas assignments from Firefox into this Mizusuite account.</div>
            </div>
          </div>
          <button id="mizukanvasAddDeviceBtn" class="btn-primary" style="background:#7c3aed; font-size:12px; padding:6px 14px; white-space:nowrap;">Add device</button>
        </div>
        <div id="mizukanvasPairingPanel" class="hidden" aria-live="polite" style="margin-top:14px; border-top:1px solid #333; padding-top:14px;"></div>
      </div>
    `;
  }

  function showPairingError(panel, button, message) {
    setAddButton(button, false, "Try again");
    panel.classList.remove("hidden");
    panel.innerHTML = `
      <div role="alert" style="font-size:13px; line-height:1.5; color:#ff9b9b; background:rgba(220,38,38,0.12); border:1px solid rgba(220,38,38,0.35); border-radius:6px; padding:10px 12px;">
        ${escapeText(message)}
      </div>
      <div style="font-size:12px; color:#888; margin-top:10px;">No code was saved. Fix the issue above, then click Try again.</div>
    `;
  }

  function showPairingCode(panel, button, formatted, expiresAt, generation) {
    button.style.display = "none";
    panel.classList.remove("hidden");
    panel.innerHTML = `
      <div style="font-size:13px; color:#ddd; font-weight:600;">Enter this code in Mizukanvas</div>
      <div id="mizukanvasPairingCode" style="margin:8px 0 4px; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:26px; font-weight:600; letter-spacing:4px; color:#fff; word-break:break-all;">${escapeText(formatted)}</div>
      <div style="font-size:12px; color:#999;">Works once. Expires in <strong id="mizukanvasPairingCountdown" style="color:#fff;">${formatRemaining(expiresAt - Date.now())}</strong>.</div>
      <div style="margin-top:12px; font-size:12px; color:#aaa;">On the computer running Mizukanvas:</div>
      <code style="display:block; margin-top:5px; padding:8px 10px; background:#1b1b1b; border:1px solid #333; border-radius:5px; color:#c4b5fd; font-size:12px; overflow-wrap:anywhere;">mizukanvas auth pair --code ${escapeText(formatted)}</code>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
        <button id="mizukanvasCopyCodeBtn" class="btn-secondary" style="font-size:12px; padding:6px 12px;">Copy code</button>
        <button id="mizukanvasCopyCommandBtn" class="btn-secondary" style="font-size:12px; padding:6px 12px;">Copy command</button>
        <button id="mizukanvasDoneBtn" class="btn-secondary" style="font-size:12px; padding:6px 12px;">Done</button>
      </div>
      <div style="font-size:11px; color:#777; margin-top:10px;">Mizukanvas gets its own session; this browser stays signed in. This code is shown only once.</div>
    `;

    const countdown = panel.querySelector("#mizukanvasPairingCountdown");
    const copyCode = panel.querySelector("#mizukanvasCopyCodeBtn");
    const copyCommand = panel.querySelector("#mizukanvasCopyCommandBtn");
    const done = panel.querySelector("#mizukanvasDoneBtn");

    copyCode?.addEventListener("click", () => copyWithFeedback(copyCode, formatted, "Copy code"));
    copyCommand?.addEventListener("click", () => {
      copyWithFeedback(copyCommand, "mizukanvas auth pair --code " + formatted, "Copy command");
    });
    done?.addEventListener("click", () => resetCard(panel, button));

    stopCountdown();
    const tick = () => {
      if (!panel.isConnected || generation !== pairingGeneration) {
        stopCountdown();
        return;
      }
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        stopCountdown();
        if (countdown) countdown.textContent = "expired";
        if (copyCode) copyCode.disabled = true;
        if (copyCommand) copyCommand.disabled = true;
        const note = document.createElement("div");
        note.id = "mizukanvasExpiredNote";
        note.style.cssText = "font-size:12px; color:#ffb86b; margin-top:10px;";
        note.textContent = "This code has expired. Generate a new one.";
        panel.appendChild(note);
        const retry = document.createElement("button");
        retry.id = "mizukanvasNewCodeBtn";
        retry.className = "btn-primary";
        retry.style.cssText = "background:#7c3aed; font-size:12px; padding:6px 12px; margin-top:10px;";
        retry.textContent = "Generate new code";
        retry.addEventListener("click", () => startPairing(panel, button));
        panel.appendChild(retry);
        return;
      }
      if (countdown) countdown.textContent = formatRemaining(remaining);
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function resetCard(panel, button) {
    pairingGeneration += 1;
    stopCountdown();
    panel.classList.add("hidden");
    panel.innerHTML = "";
    button.style.display = "";
    setAddButton(button, false, "Add device");
  }

  async function startPairing(panel, button) {
    if (!panel || !button || button.disabled) return;
    const generation = ++pairingGeneration;
    stopCountdown();
    setAddButton(button, true, "Creating…");
    panel.classList.remove("hidden");
    panel.innerHTML = '<div style="font-size:13px; color:#aaa;">Creating a one-time code…</div>';

    try {
      if (!window.crypto || !crypto.subtle) {
        throw new Error("Device pairing needs HTTPS and a browser with WebCrypto.");
      }
      const refreshToken = await requestDeviceSession();
      if (generation !== pairingGeneration || !panel.isConnected) return;

      const code = randomCode();
      const envelope = await encryptRefreshToken(code, refreshToken);
      const hash = await codeHash(code);
      const expiresAt = Date.now() + PAIRING_TTL_MS;
      if (generation !== pairingGeneration || !panel.isConnected) return;

      const { error } = await sb.rpc("create_device_pairing", {
        p_code_hash: hash,
        p_ciphertext: envelope.ciphertext,
        p_salt: envelope.salt,
        p_nonce: envelope.nonce,
        p_expires_at: new Date(expiresAt).toISOString(),
      });
      if (error) throw new Error(describeRpcError(error));
      if (generation !== pairingGeneration || !panel.isConnected) return;

      showPairingCode(panel, button, formatCode(code), expiresAt, generation);
    } catch (error) {
      if (generation !== pairingGeneration || !panel.isConnected) return;
      showPairingError(panel, button, (error && error.message) || String(error));
    }
  }

  function wireMizukanvasDeviceCard(container) {
    if (!container) return;
    const button = container.querySelector("#mizukanvasAddDeviceBtn");
    const panel = container.querySelector("#mizukanvasPairingPanel");
    if (!button || !panel || button.dataset.mizukanvasWired === "1") return;
    button.dataset.mizukanvasWired = "1";
    button.addEventListener("click", () => startPairing(panel, button));
  }

  window.renderMizukanvasDeviceCard = renderMizukanvasDeviceCard;
  window.wireMizukanvasDeviceCard = wireMizukanvasDeviceCard;
})();
