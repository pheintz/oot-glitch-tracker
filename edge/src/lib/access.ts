/**
 * Cloudflare Access check for the review Worker (docs/design.md, "Security rules"):
 * Access sits in front of the whole review host, and the Worker *also* verifies the
 * Cf-Access-Jwt-Assertion header, so a misconfigured Access rule fails closed.
 */
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { Env } from "../env.ts";

export type Reviewer = { email: string; isOwner: boolean };

const jwksByTeam = new Map<string, JWTVerifyGetKey>();

function jwksFor(team: string): JWTVerifyGetKey {
  let jwks = jwksByTeam.get(team);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${team}/cdn-cgi/access/certs`));
    jwksByTeam.set(team, jwks);
  }
  return jwks;
}

export function ownerEmails(env: Env): Set<string> {
  return new Set(
    (env.OWNER_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Returns the reviewer, or null if the request isn't from someone Access let in.
 * `getKey` is injectable for tests; production fetches the team's signing keys.
 */
export async function verifyAccess(
  request: Request,
  env: Env,
  getKey?: JWTVerifyGetKey,
): Promise<Reviewer | null> {
  const owners = ownerEmails(env);
  const host = new URL(request.url).hostname;

  // Local `wrangler dev` only: there's no Access in front of localhost.
  if (env.DEV_BYPASS_ACCESS === "true" && (host === "localhost" || host === "127.0.0.1")) {
    const email = [...owners][0] ?? "dev@localhost";
    return { email, isOwner: true };
  }

  const team = env.ACCESS_TEAM_DOMAIN?.replace(/\/+$/, "");
  const aud = env.ACCESS_AUD;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return null; // fail closed

  try {
    const { payload } = await jwtVerify(token, getKey ?? jwksFor(team), {
      issuer: team,
      audience: aud,
      algorithms: ["RS256"],
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
    if (!email) return null;
    return { email, isOwner: owners.has(email) };
  } catch {
    return null;
  }
}
