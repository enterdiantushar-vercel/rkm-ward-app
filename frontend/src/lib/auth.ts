import { supabase } from "./supabase";

const TOKEN_KEY = "rkmsp_auth_token";
const REFRESH_KEY = "rkmsp_auth_refresh";
const USER_KEY = "rkmsp_auth_user";
const API_BASE = process.env.NEXT_PUBLIC_API_URL || "";

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  role: string;
  roles?: string[];
  is_admin: boolean;
  designation?: string;
  reg_no?: string;
  otpVerified?: boolean;
}

export function getStoredAuth(): { token: string; refreshToken: string | null; user: AuthUser } | null {
  if (typeof window === "undefined") return null;
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    if (!token || !rawUser) return null;

    const payloadPart = token.split(".")[1];
    if (payloadPart) {
      const payload = JSON.parse(atob(payloadPart.replace(/-/g, "+").replace(/_/g, "/")));
      if (payload.exp && Date.now() >= payload.exp * 1000) {
        return null;
      }
    }
    return { token, refreshToken, user: JSON.parse(rawUser) as AuthUser };
  } catch {
    return null;
  }
}

export function clearAuth() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(USER_KEY);
}

export function updateStoredSession(data: { token?: string | null; refreshToken?: string | null; user?: AuthUser }) {
  if (typeof window === "undefined") return;
  if (data.token) localStorage.setItem(TOKEN_KEY, data.token);
  if (data.refreshToken) localStorage.setItem(REFRESH_KEY, data.refreshToken);
  if (data.user) localStorage.setItem(USER_KEY, JSON.stringify(data.user));
}

export async function loginWithMongo(email: string, password: string): Promise<AuthUser> {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "Invalid email or password.");
  }

  updateStoredSession({
    token: data.token,
    refreshToken: data.refreshToken,
    user: data.user
  });
  return data.user as AuthUser;
}

export async function refreshMongoSession(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  if (!refreshToken) return false;
  try {
    const res = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken })
    });
    if (!res.ok) {
      clearAuth();
      return false;
    }
    const data = await res.json();
    updateStoredSession({
      token: data.token,
      refreshToken: data.refreshToken,
      user: data.user
    });
    return true;
  } catch {
    return false;
  }
}

export async function verifyServerSession(): Promise<AuthUser | null> {
  const stored = getStoredAuth();
  if (!stored) {
    const refreshed = await refreshMongoSession();
    if (!refreshed) return null;
  }
  const current = getStoredAuth();
  if (!current) return null;

  try {
    const res = await fetch(`${API_BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${current.token}` }
    });
    if (res.status === 401 || res.status === 403) {
      clearAuth();
      return null;
    }
    if (!res.ok) return current.user;
    const data = await res.json();
    if (data.user) {
      updateStoredSession({ user: data.user });
      return data.user as AuthUser;
    }
    return current.user;
  } catch {
    return current.user;
  }
}

export async function sendOtpRequest(phone?: string) {
  const stored = getStoredAuth();
  if (!stored?.token) throw new Error("Not authenticated.");
  const res = await fetch(`${API_BASE}/api/auth/send-otp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${stored.token}`
    },
    body: JSON.stringify({ phone })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to send OTP.");
  return data as { ok: boolean; channel: string; maskedPhone: string; devOtp?: string };
}

export async function verifyOtpRequest(otp: string) {
  const stored = getStoredAuth();
  if (!stored?.token) throw new Error("Not authenticated.");
  const res = await fetch(`${API_BASE}/api/auth/verify-otp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${stored.token}`
    },
    body: JSON.stringify({ otp })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Invalid or expired OTP.");
  updateStoredSession({ token: data.token, user: data.user });
  return data;
}

export async function logoutAuth() {
  const stored = getStoredAuth();
  if (stored?.token) {
    try {
      await fetch(`${API_BASE}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${stored.token}` }
      });
    } catch {
      // ignore network failure during signout
    }
  }
  clearAuth();
  try {
    await supabase.auth.signOut();
  } catch {
    // ignore
  }
}
