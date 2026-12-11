// One-time helper to obtain a Google refresh token for your own calendar.
//
//   npm run auth
//
// It opens a browser, you consent, and it prints (and offers to save) a
// GOOGLE_REFRESH_TOKEN you can drop into .env. Run this once; the cron job
// and scheduler use the saved token thereafter.
import http from "node:http";
import { URL } from "node:url";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { exec } from "node:child_process";
import { randomBytes } from "node:crypto";
import { google } from "googleapis";
import { googleOAuth } from "./config.js";
import { checkCallback } from "./oauth-callback.js";

const SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"];
const REDIRECT = new URL(googleOAuth.redirectUri);

function openBrowser(url: string) {
  const cmd =
    process.platform === "darwin"
      ? `open "${url}"`
      : process.platform === "win32"
        ? `start "" "${url}"`
        : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

async function saveToEnv(refreshToken: string) {
  const envPath = ".env";
  let contents = existsSync(envPath) ? await readFile(envPath, "utf8") : "";
  const line = `GOOGLE_REFRESH_TOKEN=${refreshToken}`;
  if (/^GOOGLE_REFRESH_TOKEN=.*$/m.test(contents)) {
    contents = contents.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, line);
  } else {
    contents += (contents.endsWith("\n") || contents === "" ? "" : "\n") + line + "\n";
  }
  await writeFile(envPath, contents);
  console.log(`Saved GOOGLE_REFRESH_TOKEN to ${envPath}`);
}

type PkceMethod = NonNullable<
  NonNullable<Parameters<InstanceType<typeof google.auth.OAuth2>["generateAuthUrl"]>[0]>["code_challenge_method"]
>;

async function main() {
  const oauth = new google.auth.OAuth2(
    googleOAuth.clientId(),
    googleOAuth.clientSecret(),
    googleOAuth.redirectUri,
  );

  // Bind this run to its own callback: a random `state` we check before
  // redeeming anything, and PKCE so a code issued for any other authorization
  // request can't be exchanged with our verifier.
  const state = randomBytes(32).toString("base64url");
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  if (!codeChallenge) throw new Error("Could not generate a PKCE challenge.");

  const authUrl = oauth.generateAuthUrl({
    access_type: "offline",
    prompt: "consent", // force a refresh token even on repeat runs
    scope: SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256" as PkceMethod,
  });

  const refreshToken = await new Promise<string>((resolve, reject) => {
    const servers: http.Server[] = [];
    const closeAll = () => servers.forEach((s) => s.close());
    let redeemed = false;

    const onRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
      const callback = checkCallback(req.url, REDIRECT, state);
      // Anything that isn't the callback for this run is turned away without
      // touching the token endpoint, and we keep waiting for the real one.
      if (callback.kind === "ignore" || redeemed) {
        const status = callback.kind === "ignore" ? callback.status : 400;
        res.writeHead(status).end(callback.kind === "ignore" ? callback.message : "Already handled.");
        return;
      }
      redeemed = true; // a code is single-use; never exchange a second one
      if (callback.kind === "denied") {
        res.writeHead(400).end("Authorization was not granted. Check the terminal.");
        closeAll();
        reject(new Error(`Google returned an error: ${callback.error}`));
        return;
      }
      try {
        const { tokens } = await oauth.getToken({ code: callback.code, codeVerifier });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
          "<h2>flighty-for-slack is authorized ✈️</h2><p>You can close this tab and return to your terminal.</p>",
        );
        closeAll();
        if (!tokens.refresh_token) {
          reject(
            new Error(
              "Google did not return a refresh token. Revoke access at https://myaccount.google.com/permissions and try again.",
            ),
          );
          return;
        }
        resolve(tokens.refresh_token);
      } catch (err) {
        res.writeHead(500).end("Token exchange failed. Check the terminal.");
        closeAll();
        reject(err);
      }
    };

    // Listen on loopback only — never on the machine's network interfaces.
    // "localhost" can resolve to either address, so cover both; IPv6 loopback
    // is optional (some machines don't have it).
    const port = Number(REDIRECT.port);
    const listen = (host: string, required: boolean) =>
      new Promise<void>((ok, fail) => {
        const server = http.createServer(onRequest);
        server.once("error", (err) => (required ? fail(err) : ok()));
        server.listen(port, host, () => {
          servers.push(server);
          ok();
        });
      });

    listen("127.0.0.1", true)
      .then(() => listen("::1", false))
      .then(() => {
        console.log("\nOpening your browser to authorize Google Calendar access…");
        console.log(`If it doesn't open, visit:\n${authUrl}\n`);
        openBrowser(authUrl);
      })
      .catch((err) => {
        closeAll();
        reject(err);
      });
  });

  console.log("\nSuccess! Your refresh token is:\n");
  console.log(refreshToken + "\n");
  await saveToEnv(refreshToken);
  process.exit(0);
}

main().catch((err) => {
  console.error("\nAuth failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
