"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import api, { authAPI } from "@/lib/api/client";

export type AuthCompanyAccount = { id: number; name: string; slug: string };

export type AuthUser = {
  id: number;
  username: string;
  email: string;
  is_staff: boolean;
  account_type: "CUSTOMER" | "DRIVER" | "PRIVATE_HIRE_COMPANY";
  date_joined: string;
  profile_image_url?: string | null;
  company?: AuthCompanyAccount | null;
};

export type LoginChallengeInfo = {
  requiresVerification: true;
  maskedEmail: string;
  expiresAt: string;
};

export type LoginResult =
  | LoginChallengeInfo
  | { requiresVerification: false; user: AuthUser };

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<LoginResult>;
  register: (username: string, email: string, password: string) => Promise<unknown>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  isAuthenticated: boolean;
  isAdmin: boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    authAPI
      .getUser()
      .then((response) => {
        if (active) setUser(response.data);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (username: string, password: string): Promise<LoginResult> => {
    const response = await api.post("/token/", { username, password });
    const data = response.data ?? {};

    // Only administrator accounts are challenged for an email OTP. Everyone
    // else receives a session cookie from this response and is signed in.
    if (data.requires_verification === false) {
      let currentUser = data.user as AuthUser | undefined;
      try {
        const me = await authAPI.getUser();
        currentUser = me.data as AuthUser;
      } catch {
        // The login payload already carries enough profile data to continue.
      }
      if (!currentUser) {
        throw new Error("Signed in, but the account profile could not be loaded.");
      }
      setUser(currentUser);
      return { requiresVerification: false, user: currentUser };
    }

    return {
      requiresVerification: true,
      maskedEmail: data.masked_email ?? "",
      expiresAt: data.expires_at ?? "",
    };
  }, []);

  const register = useCallback(async (username: string, email: string, password: string) => {
    const response = await api.post("/register/", { username, email, password });
    return response.data;
  }, []);

  const logout = useCallback(async () => {
    try {
      await authAPI.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const response = await authAPI.getUser();
    setUser(response.data);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        register,
        logout,
        refreshUser,
        isAuthenticated: Boolean(user),
        isAdmin: Boolean(user?.is_staff),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
