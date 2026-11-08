import { env } from "cloudflare:workers";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { jobsFor, NIGHTLY } from "../src/cron.ts";
import type { Env } from "../src/env.ts";
import { verifyAccess } from "../src/lib/access.ts";
import { rsaKeys } from "./helpers.ts";

const TEAM = "https://test-team.cloudflareaccess.com";

async function setup() {
  const { pair } = await rsaKeys();
  const token = (claims: Record<string, unknown>, aud = "test-aud", iss = TEAM) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("5m")
      .setAudience(aud)
      .setIssuer(iss)
      .sign(pair.privateKey);
  const getKey = async () => pair.publicKey;
  const req = (jwt?: string, host = "ogt-review.example.workers.dev") =>
    new Request(`https://${host}/api/feed`, {
      headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {},
    });
  return { token, getKey, req };
}

describe("verifyAccess", () => {
  it("accepts a valid Access token and recognizes the owner", async () => {
    const { token, getKey, req } = await setup();
    expect(
      await verifyAccess(req(await token({ email: "Owner@Example.com" })), env, getKey),
    ).toEqual({
      email: "owner@example.com",
      isOwner: true,
    });
    expect(
      await verifyAccess(req(await token({ email: "helper@example.com" })), env, getKey),
    ).toEqual({
      email: "helper@example.com",
      isOwner: false,
    });
  });

  it("fails closed: no header, wrong audience, wrong issuer, no email, Access not configured", async () => {
    const { token, getKey, req } = await setup();
    expect(await verifyAccess(req(), env, getKey)).toBeNull();
    expect(
      await verifyAccess(req(await token({ email: "a@b.c" }, "other-app")), env, getKey),
    ).toBeNull();
    expect(
      await verifyAccess(
        req(await token({ email: "a@b.c" }, "test-aud", "https://evil.example")),
        env,
        getKey,
      ),
    ).toBeNull();
    expect(await verifyAccess(req(await token({})), env, getKey)).toBeNull();
    const unconfigured = { ...env, ACCESS_AUD: "" } as Env;
    expect(
      await verifyAccess(req(await token({ email: "a@b.c" })), unconfigured, getKey),
    ).toBeNull();
  });

  it("the dev bypass only works on localhost", async () => {
    const { req } = await setup();
    const dev = { ...env, DEV_BYPASS_ACCESS: "true" } as Env;
    expect(await verifyAccess(req(undefined, "localhost:8787"), dev)).toMatchObject({
      isOwner: true,
    });
    expect(await verifyAccess(req(undefined, "ogt-review.example.workers.dev"), dev)).toBeNull();
  });
});

describe("cron schedule", () => {
  const names = (cron: string, iso: string) => jobsFor(cron, new Date(iso), env).map((j) => j.name);

  it("runs publishing every 15 minutes and the polls on the hour", () => {
    expect(names("*/15 * * * *", "2026-11-07T10:30:00Z")).toEqual(["publish-batch", "draft-prs"]);
    expect(names("*/15 * * * *", "2026-11-07T11:00:00Z")).toEqual([
      "publish-batch",
      "draft-prs",
      "sync-sources",
      "youtube-poll",
      "websub-renew",
    ]);
  });

  it("renews WebSub leases nightly", () => {
    expect(names(NIGHTLY, "2026-11-07T05:17:00Z")).toEqual(["sync-sources", "websub-renew"]);
  });
});
