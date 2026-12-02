"use client";

import React, { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Loader2, Save, User } from "lucide-react";
import AppHeader from "@/components/AppHeader";
import AuthGuard from "@/components/AuthGuard";
import { apiUpdateMyProfile, apiUploadStorage } from "@/lib/api";
import { AuthUser, updateStoredSession, verifyServerSession } from "@/lib/auth";

export default function ProfilePage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [fullName, setFullName] = useState("");
  const [avatarPath, setAvatarPath] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    verifyServerSession()
      .then((u) => {
        if (u) {
          setUser(u);
          setFullName(u.fullName || "");
          setAvatarPath(u.avatarPath || "");
          setAvatarUrl(u.avatarUrl || null);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    setUploading(true);
    setStatus("");
    try {
      const ext = (file.name.split(".").pop() || "png").toLowerCase();
      const uploaded = await apiUploadStorage({
        path: `avatars/${user.id}/avatar-${Date.now()}.${ext}`,
        blob: file,
        contentType: file.type || "image/png"
      });
      setAvatarPath(uploaded.path);
      setAvatarUrl(uploaded.signedUrl);
      setStatus("Profile image uploaded. Click Save Profile to apply.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to upload image.");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!fullName.trim()) {
      setStatus("Name cannot be empty.");
      return;
    }
    setSaving(true);
    setStatus("");
    try {
      const updated = await apiUpdateMyProfile({
        fullName: fullName.trim(),
        avatarPath
      });
      updateStoredSession({ user: updated });
      setUser(updated);
      setAvatarUrl(updated.avatarUrl || avatarUrl);
      setStatus("Profile updated cleanly.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to update profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AuthGuard>
      {({ email }) => (
        <div className="min-h-screen bg-[#F4F7F8]">
          <AppHeader
            title="My Profile"
            subtitle="Account Name & Profile Image"
            backHref="/"
            backLabel="Dashboard"
            userEmail={email}
          />
          <main className="mx-auto max-w-xl px-4 py-8 sm:px-6">
            {loading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-teal-700" />
              </div>
            ) : (
              <form onSubmit={handleSave} className="clinical-card space-y-5 p-6">
                <div className="flex items-center gap-4">
                  <div className="relative h-20 w-20 overflow-hidden rounded-full border-2 border-teal-700/25 bg-teal-50 flex items-center justify-center">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt="Profile" className="h-full w-full object-cover" />
                    ) : (
                      <User className="h-9 w-9 text-teal-700" />
                    )}
                  </div>
                  <div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleAvatarChange}
                    />
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      disabled={uploading}
                      className="btn-outline py-1.5 text-xs"
                    >
                      {uploading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Camera className="h-3.5 w-3.5" />
                      )}
                      {uploading ? "Uploading..." : "Upload Profile Photo"}
                    </button>
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Stored privately in Cloudflare R2
                    </p>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Full Name
                  </label>
                  <input
                    type="text"
                    className="clinical-input"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    required
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Email</label>
                    <input
                      type="text"
                      className="clinical-input bg-slate-50"
                      value={user?.email || email}
                      disabled
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Role</label>
                    <input
                      type="text"
                      className="clinical-input bg-slate-50 capitalize"
                      value={(user?.roles || [user?.role || "staff"])
                        .map((r) => r.replace(/_/g, " "))
                        .join(", ")}
                      disabled
                    />
                  </div>
                </div>

                {status && (
                  <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-900">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700" />
                    <span>{status}</span>
                  </div>
                )}

                <button type="submit" disabled={saving} className="btn-teal w-full py-2.5">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {saving ? "Saving..." : "Save Profile"}
                </button>
              </form>
            )}
          </main>
        </div>
      )}
    </AuthGuard>
  );
}
