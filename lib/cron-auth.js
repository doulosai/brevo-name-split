import { createHash, timingSafeEqual } from "node:crypto";

function digest(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

// Vercel cron sends `Authorization: Bearer <CRON_SECRET>`. Callers are
// refused when the secret is unset so a missing env var never opens the route.
export function isAuthorizedCronRequest(req) {
  const secret = process.env.CRON_SECRET;
  if (typeof secret !== "string" || secret.length === 0) return false;

  const header = req?.headers?.authorization;
  if (typeof header !== "string") return false;

  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

export function rejectUnauthorizedCron(req, res) {
  if (isAuthorizedCronRequest(req)) return false;
  res.status(401).send("Unauthorized");
  return true;
}
