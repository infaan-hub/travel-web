import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { handleApiError, ok, readJson } from "@/lib/api/http";
import { enforceRateLimit, clientIp } from "@/lib/security/rate-limit";
import { loginSchema } from "@/lib/validation/schemas";
import { authenticateUser } from "@/lib/services/auth";
import {
  issueLoginChallenge,
  loginRequiresOtp,
  LOGIN_CHALLENGE_COOKIE,
} from "@/lib/services/verification";
import { signAccessToken, signRefreshToken } from "@/lib/auth/tokens";
import { setSessionCookies } from "@/lib/auth/session";

export async function POST(request: NextRequest) {
  try {
    await enforceRateLimit(request, "login", 10, 15 * 60 * 1000);
    const body = loginSchema.parse(await readJson(request));
    const user = await authenticateUser(body.username, body.password);
    const jar = await cookies();

    if (!loginRequiresOtp(user)) {
      // Customers, companies, company drivers, and public drivers sign in
      // directly. Only administrator accounts keep the email OTP step.
      jar.delete(LOGIN_CHALLENGE_COOKIE);

      const access = await signAccessToken(user);
      const refresh = await signRefreshToken(user);
      await setSessionCookies(access, refresh);

      return ok({
        requires_verification: false,
        access,
        refresh,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          is_staff: user.isStaff,
          account_type: user.accountType,
          date_joined: user.dateJoined.toISOString(),
          profile_image_url: null,
        },
      });
    }

    const challenge = await issueLoginChallenge(user.id, clientIp(request));

    jar.set(LOGIN_CHALLENGE_COOKIE, challenge.challengeToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 10 * 60,
    });

    // Admin sessions are not issued until the email code is verified.
    return ok({
      requires_verification: true,
      masked_email: challenge.maskedEmail,
      expires_at: challenge.expiresAt.toISOString(),
      cooldown: challenge.cooldownSeconds,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
