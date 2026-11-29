import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { loginRequiresOtp } from "@/lib/services/verification";
import { POST } from "@/app/api/token/route";

const {
  authenticateUser,
  issueLoginChallenge,
  signAccessToken,
  signRefreshToken,
  setSessionCookies,
  cookieSet,
  cookieDelete,
  enforceRateLimit,
  clientIp,
} = vi.hoisted(() => ({
  authenticateUser: vi.fn(),
  issueLoginChallenge: vi.fn(),
  signAccessToken: vi.fn(),
  signRefreshToken: vi.fn(),
  setSessionCookies: vi.fn(),
  cookieSet: vi.fn(),
  cookieDelete: vi.fn(),
  enforceRateLimit: vi.fn(),
  clientIp: vi.fn(),
}));

vi.mock("@/lib/services/auth", () => ({ authenticateUser }));
vi.mock("@/lib/services/verification", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services/verification")>();
  return {
    ...actual,
    issueLoginChallenge,
    LOGIN_CHALLENGE_COOKIE: "login_challenge",
  };
});
vi.mock("@/lib/auth/tokens", () => ({ signAccessToken, signRefreshToken }));
vi.mock("@/lib/auth/session", () => ({ setSessionCookies }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit, clientIp }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: cookieSet, delete: cookieDelete }),
}));

function loginRequest(username: string, password = "secret-password") {
  return new NextRequest("https://travel.test/api/token/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

const dateJoined = new Date("2024-01-02T03:04:05.000Z");

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    username: "traveller",
    email: "traveller@example.com",
    isStaff: false,
    isSuperuser: false,
    isActive: true,
    accountType: "CUSTOMER",
    sessionVersion: 1,
    dateJoined,
    ...overrides,
  };
}

describe("loginRequiresOtp", () => {
  it("does not require OTP for customers, companies, or drivers", () => {
    expect(loginRequiresOtp({ isStaff: false, isSuperuser: false })).toBe(false);
    expect(loginRequiresOtp({ isStaff: false })).toBe(false);
  });

  it("requires OTP for staff and superusers", () => {
    expect(loginRequiresOtp({ isStaff: true, isSuperuser: false })).toBe(true);
    expect(loginRequiresOtp({ isStaff: false, isSuperuser: true })).toBe(true);
  });
});

describe("POST /api/token/ OTP policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enforceRateLimit.mockResolvedValue(undefined);
    clientIp.mockReturnValue("203.0.113.10");
    signAccessToken.mockResolvedValue("access-token");
    signRefreshToken.mockResolvedValue("refresh-token");
    setSessionCookies.mockResolvedValue(undefined);
    issueLoginChallenge.mockResolvedValue({
      challengeToken: "challenge-token",
      maskedEmail: "tr***@example.com",
      expiresAt: new Date("2026-01-01T00:10:00.000Z"),
      cooldownSeconds: 60,
    });
  });

  it("signs a customer in immediately with session cookies", async () => {
    authenticateUser.mockResolvedValue(user());

    const response = await POST(loginRequest("traveller"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.requires_verification).toBe(false);
    expect(body.user).toMatchObject({
      id: 7,
      username: "traveller",
      email: "traveller@example.com",
      is_staff: false,
      account_type: "CUSTOMER",
      date_joined: dateJoined.toISOString(),
    });
    expect(signAccessToken).toHaveBeenCalledOnce();
    expect(signRefreshToken).toHaveBeenCalledOnce();
    expect(setSessionCookies).toHaveBeenCalledWith("access-token", "refresh-token");
    expect(cookieDelete).toHaveBeenCalledWith("login_challenge");
    expect(issueLoginChallenge).not.toHaveBeenCalled();
  });

  it.each(["DRIVER", "PRIVATE_HIRE_COMPANY"])(
    "signs a %s account in immediately",
    async (accountType) => {
      authenticateUser.mockResolvedValue(user({ accountType }));

      const response = await POST(loginRequest("traveller"));
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.requires_verification).toBe(false);
      expect(setSessionCookies).toHaveBeenCalledOnce();
      expect(issueLoginChallenge).not.toHaveBeenCalled();
    },
  );

  it("issues an email challenge for staff without creating a session", async () => {
    authenticateUser.mockResolvedValue(
      user({ isStaff: true, email: "admin@example.com" }),
    );

    const response = await POST(loginRequest("traveller"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      requires_verification: true,
      masked_email: "tr***@example.com",
      expires_at: "2026-01-01T00:10:00.000Z",
      cooldown: 60,
    });
    expect(issueLoginChallenge).toHaveBeenCalledWith(7, "203.0.113.10");
    expect(cookieSet).toHaveBeenCalledWith(
      "login_challenge",
      "challenge-token",
      expect.objectContaining({ httpOnly: true, path: "/", maxAge: 600 }),
    );
    expect(signAccessToken).not.toHaveBeenCalled();
    expect(signRefreshToken).not.toHaveBeenCalled();
    expect(setSessionCookies).not.toHaveBeenCalled();
  });

  it("issues an email challenge for superusers even without the staff flag", async () => {
    authenticateUser.mockResolvedValue(user({ isSuperuser: true }));

    const response = await POST(loginRequest("traveller"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.requires_verification).toBe(true);
    expect(issueLoginChallenge).toHaveBeenCalledOnce();
    expect(setSessionCookies).not.toHaveBeenCalled();
  });
});
