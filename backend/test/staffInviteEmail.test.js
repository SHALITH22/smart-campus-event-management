const { test } = require("node:test");
const assert = require("node:assert/strict");
const mail = require("../src/utils/staffInviteEmail");

const invitee = { email: "coordinator@example.test", staff_verified: false, must_change_password: false };
const frontend = new URL("https://campus.example.test");
const config = {
  provider: "gmail",
  from: "campus-mail@gmail.com",
  frontend,
  clientId: "example-client",
  clientSecret: "example-secret",
  refreshToken: "example-refresh-token"
};

test("Gmail exchanges the refresh token and sends a MIME invitation to the staff address", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, ...options });
    return Response.json(url.includes("/token") ? { access_token: "example-access-token" } : { id: "message-id" });
  });

  assert.equal(await mail.send(config, invitee, "one-time-link-token", "request-id"), null);
  assert.equal(requests.length, 2);
  const [grant, message] = requests;
  assert.equal(grant.url, "https://oauth2.googleapis.com/token");
  assert.deepEqual(Object.fromEntries(grant.body), {
    client_id: "example-client", client_secret: "example-secret",
    refresh_token: "example-refresh-token", grant_type: "refresh_token"
  });
  assert.equal(message.url, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
  assert.equal(message.headers.Authorization, "Bearer example-access-token");
  const raw = Buffer.from(JSON.parse(message.body).raw, "base64url").toString("utf8");
  assert.match(raw, /From: DBIT Campus <campus-mail@gmail\.com>\r\nTo: <coordinator@example\.test>/);
  assert.match(raw, /multipart\/alternative/);
  const plain = raw.match(/Content-Type: text\/plain;[^\r]+\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]+?)\r\n--/)[1];
  assert.match(Buffer.from(plain, "base64").toString(), /https:\/\/campus\.example\.test\/#staff-invite=one-time-link-token/);
  assert.doesNotMatch(raw, /example-secret|example-refresh-token|example-access-token/);
});

test("Expired Gmail authorization reports the problem without attempting delivery", async t => {
  const send = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant", error_description: "private provider details" }, { status: 400 })
  );
  const failure = await mail.send(config, invitee, "one-time-link-token", "request-id");
  assert.match(failure, /authorization expired or was revoked/);
  assert.match(failure, /GMAIL_REFRESH_TOKEN/);
  assert.doesNotMatch(failure, /private provider details/);
  assert.equal(send.mock.callCount(), 1);
});

test("Gmail reports a missing send scope without attempting delivery", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({
    access_token: "example-access-token",
    scope: "https://www.googleapis.com/auth/gmail.readonly"
  }));
  const failure = await mail.send(config, invitee, "one-time-link-token", "request-id");
  assert.match(failure, /sending permission is missing/);
  assert.equal(send.mock.callCount(), 1);
});

test("A disabled Gmail API reports the OAuth client's Google Cloud project", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/token")) return Response.json({ access_token: "example-access-token" });
    return Response.json({
      error: {
        details: [{
          reason: "SERVICE_DISABLED",
          metadata: { service: "gmail.googleapis.com", consumer: "projects/123456789" }
        }],
        errors: [{ reason: "accessNotConfigured" }]
      }
    }, { status: 403 });
  });
  const failure = await mail.send(config, invitee, "one-time-link-token", "request-id");
  assert.match(failure, /Gmail API is disabled in Google Cloud project 123456789/);
});

test("Gmail rejects malformed header addresses before contacting Google", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const failure = await mail.send(config, { ...invitee, email: "coordinator@example.test\r\nBcc: other@example.test" }, "token", "request-id");
  assert.match(failure, /valid address/);
  assert.equal(send.mock.callCount(), 0);
});

test("Resend mail still uses the existing request and recipient", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({ id: "message-id" }));
  assert.equal(await mail.send({ provider: "resend", apiKey: "fake-key", from: "invites@example.test", frontend }, invitee, "token", "request-id"), null);
  const [url, request] = send.mock.calls[0].arguments;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(request.headers["Idempotency-Key"], "request-id");
  assert.deepEqual(JSON.parse(request.body).to, [invitee.email]);
});
