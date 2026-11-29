import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { signAccessToken, signRefreshToken } from "@/lib/auth/tokens";
import { applySessionCookies } from "@/lib/auth/session";
import { postLoginPath } from "@/lib/onboarding";
import { LOGIN_CHALLENGE_COOKIE } from "@/lib/services/verification";
import {
  exchangeGoogleCode,
  findOrCreateGoogleCustomer,
  getGoogleRedirectUri,
  googleOAuthCookies,
  safeRedirectPath,
  verifyGoogleIdToken,
} from "@/lib/services/google-auth";

function loginErrorRedirect(request: NextRequest, reason: string) {
  const url = new URL("/login", request.url);
  url.searchParams.set("error", reason);
  return NextResponse.redirect(url);
}

export async function GET(request: NextRequest) {
  const jar = await cookies();
  const stateCookie = jar.get(googleOAuthCookies.state)?.value;
  const fromCookie = jar.get(googleOAuthCookies.from)?.value;
  const redirectUriCookie = jar.get(googleOAuthCookies.redirectUri)?.value;
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const oauthError = request.nextUrl.searchParams.get("error");

  jar.delete(googleOAuthCookies.state);
  jar.delete(googleOAuthCookies.from);
  jar.delete(googleOAuthCookies.redirectUri);

  if (oauthError) {
    return loginErrorRedirect(request, "google_sign_in_failed");
  }
  if (!code || !state || !stateCookie || state !== stateCookie) {
    return loginErrorRedirect(request, "google_sign_in_failed");
  }

  try {
    const { id_token } = await exchangeGoogleCode(code, redirectUriCookie || getGoogleRedirectUri(request.nextUrl.origin));
    const profile = await verifyGoogleIdToken(id_token);
    const user = await findOrCreateGoogleCustomer(profile);

    // Google customers are never admins, so they receive a session directly
    // instead of an email verification challenge.
    const access = await signAccessToken(user);
    const refresh = await signRefreshToken(user);

    const from = safeRedirectPath(fromCookie);
    const destination = postLoginPath(
      { id: user.id, is_staff: user.isStaff, account_type: user.accountType },
      from,
      { isInstalledApp: false },
    );

    const response = NextResponse.redirect(new URL(destination, request.url));
    response.cookies.delete(LOGIN_CHALLENGE_COOKIE);
    return applySessionCookies(response, access, refresh);
  } catch (error) {
    console.error("google callback failed", error);
    return loginErrorRedirect(request, "google_sign_in_failed");
  }
}
