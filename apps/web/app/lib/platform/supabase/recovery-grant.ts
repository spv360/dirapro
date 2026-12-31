import { createHmac, timingSafeEqual } from "node:crypto";

export const RECOVERY_GRANT_COOKIE = "dira_recovery";
export const RECOVERY_GRANT_TTL = 15 * 60;

function signature(refreshToken: string, userId: string, issuedAt: number): Buffer {
  return createHmac("sha256", refreshToken)
    .update(`dira-password-recovery:${userId}:${issuedAt}`)
    .digest();
}

export function createRecoveryGrant(refreshToken: string, userId: string, now = Date.now()): string {
  const issuedAt = Math.floor(now / 1000);
  return `${issuedAt}.${signature(refreshToken, userId, issuedAt).toString("hex")}`;
}

export function validRecoveryGrant(
  grant: string | undefined,
  refreshToken: string,
  userId: string,
  now = Date.now(),
): boolean {
  if (!grant || !refreshToken || !userId) return false;
  const match = /^(\d{1,12})\.([a-f0-9]{64})$/.exec(grant);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  const age = Math.floor(now / 1000) - issuedAt;
  if (age < 0 || age > RECOVERY_GRANT_TTL) return false;
  return timingSafeEqual(Buffer.from(match[2], "hex"), signature(refreshToken, userId, issuedAt));
}
