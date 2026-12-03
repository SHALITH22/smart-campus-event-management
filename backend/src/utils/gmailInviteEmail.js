function isMailbox(address) {
  return typeof address === "string" && address === address.trim()
    && /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d.-]+\.[a-z]{2,63}$/i.test(address);
}

function encodePart(body) {
  return Buffer.from(body, "utf8").toString("base64").match(/.{1,76}/g).join("\r\n");
}

function encodeMessage({ from, to, subject, text, html }, requestId) {
  const boundary = `campus-${requestId}`;
  const lines = [
    `From: DBIT Campus <${from}>`,
    `To: <${to}>`,
    `Subject: =?UTF-8?B?${encodePart(subject)}?=`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ""
  ];
  for (const [type, body] of [["plain", text], ["html", html]]) {
    lines.push(
      `--${boundary}`, `Content-Type: text/${type}; charset=UTF-8`,
      "Content-Transfer-Encoding: base64", "", encodePart(body)
    );
  }
  lines.push(`--${boundary}--`, "");
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

const sendScopes = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/"
];

async function refreshGmailAccess({ clientId, clientSecret, refreshToken }, signal) {
  let tokenResponse;
  try {
    tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token"
      }),
      signal
    });
  } catch {
    return { error: "The API could not reach Google's OAuth endpoint. Check the backend connection and try again." };
  }
  const authorization = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !authorization?.access_token) {
    console.warn("Gmail token exchange failed with HTTP status", tokenResponse.status);
    if (authorization?.error === "invalid_grant") {
      return { error: "Gmail authorization expired or was revoked. Reauthorize the sender, update GMAIL_REFRESH_TOKEN, then retry the invite." };
    }
    if (authorization?.error === "invalid_client") {
      return { error: "Google rejected the Gmail OAuth client. Check the backend client ID and client secret." };
    }
    return { error: "Google could not authorize Gmail sending. Check the sender authorization and try again." };
  }
  if (typeof authorization.scope === "string") {
    const scopes = authorization.scope.split(/\s+/);
    if (!sendScopes.some(scope => scopes.includes(scope))) {
      return { error: "Gmail sending permission is missing. Reauthorize the sender with the gmail.send scope." };
    }
  }
  return { accessToken: authorization.access_token };
}

async function sendGmail(config, message, requestId) {
  if (!isMailbox(message.to)) return "Check that the staff email is a valid address.";
  const raw = encodeMessage(message, requestId);
  const signal = AbortSignal.timeout(10000);
  const authorization = await refreshGmailAccess(config, signal);
  if (authorization.error) return authorization.error;
  try {
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authorization.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ raw }),
      signal
    });
    if (response.ok) return null;
    console.warn("Gmail declined a staff email with HTTP status", response.status);
    if (response.status === 403) {
      const { error } = await response.json().catch(() => ({})) ?? {};
      const disabled = Array.isArray(error?.details) && error.details.find(
        detail => detail?.reason === "SERVICE_DISABLED" && detail.metadata?.service === "gmail.googleapis.com"
      );
      const notConfigured = Array.isArray(error?.errors) && error.errors.some(item => item?.reason === "accessNotConfigured");
      if (disabled || notConfigured) {
        const project = /^projects\/(\d+)$/.exec(disabled?.metadata?.consumer)?.[1];
        const name = project ? `Google Cloud project ${project}` : "the Google Cloud project that owns your OAuth client";
        return `Gmail API is disabled in ${name}. Enable it in Google Cloud, then resend the invite.`;
      }
      return "Gmail denied the send. Check that the sender authorized the gmail.send scope.";
    }
    if (response.status === 401) {
      return "Gmail rejected the access token. Check the sender authorization and try again.";
    }
    if (response.status === 429) return "Gmail's send limit was reached. Wait before trying again.";
    return "Gmail rejected the invitation email. Check the sender account and try again.";
  } catch {
    console.warn("The Gmail request could not be completed.");
    return "The API could not reach Google in time. Check your connection and the sender's Sent folder before resending.";
  }
}

module.exports = { isMailbox, refreshGmailAccess, sendGmail };
