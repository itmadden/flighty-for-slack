// Vercel serverless function invoked by the cron job in vercel.json.
// It runs one reconcile pass (the same core logic as the CLI cron entrypoint)
// and returns the outcome as JSON.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { checkAndUpdate } from "../src/check.js";
import { authorizeCron } from "../src/cron-auth.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Vercel Cron sends CRON_SECRET as a bearer token. The secret is mandatory:
  // without it the endpoint refuses to run at all, so it can never be
  // triggered (or read) by random traffic.
  const auth = authorizeCron(process.env.CRON_SECRET, req.headers.authorization);
  if (auth === "unconfigured") {
    console.error("CRON_SECRET is not set — refusing to run. Set it in the Vercel project.");
    return res.status(500).json({ ok: false, error: "Server is not configured." });
  }
  if (auth === "unauthorized") {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  try {
    // The reason can include calendar event titles: keep it in the logs and
    // out of the HTTP response.
    const result = await checkAndUpdate({ log: (m) => console.log(m) });
    return res.status(200).json({ ok: true, action: result.action });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("check failed:", message);
    return res.status(500).json({ ok: false, error: "Check failed." });
  }
}
