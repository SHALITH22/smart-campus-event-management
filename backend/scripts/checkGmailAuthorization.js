const { resolve } = require("node:path");
const { configuration } = require("../src/utils/staffInviteEmail");
const { refreshGmailAccess } = require("../src/utils/gmailInviteEmail");

require("dotenv").config({ path: resolve(__dirname, "../.env"), quiet: true });

async function main() {
  if (process.env.STAFF_EMAIL_PROVIDER?.trim() !== "gmail") {
    console.error("Set STAFF_EMAIL_PROVIDER=gmail to check Gmail authorization.");
    process.exitCode = 1;
    return;
  }
  const { error } = await refreshGmailAccess(configuration(), AbortSignal.timeout(10000));
  if (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }
  console.log("Google accepted the Gmail refresh token. No email was sent.");
}

main().catch(error => {
  console.error(error.status === 503 ? error.message : "Could not check Gmail authorization.");
  process.exitCode = 1;
});
