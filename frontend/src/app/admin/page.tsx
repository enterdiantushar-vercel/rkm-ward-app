"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Download,
  FileCheck2,
  Loader2,
  Shield,
  ShieldAlert,
  UserCheck,
  UserPlus,
  Users,
  XCircle
} from "lucide-react";
import AppHeader from "@/components/AppHeader";
import AuthGuard from "@/components/AuthGuard";
import { apiFetchAuthed, getToken } from "@/lib/api";

const ALL_ROLES = ["admin", "doctor", "nurse", "ward_staff", "lab_staff", "xray_staff", "staff"];

interface AdminUserRow {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  role: string;
  roles: string[];
  is_admin: boolean;
  designation?: string;
  reg_no?: string;
  isActive: boolean;
}

interface DoctorProfileRow {
  user_id: string;
  email: string;
  full_name: string;
  designation: string;
  reg_no: string;
  signature_path: string;
  approved: boolean;
  approved_by?: string;
}

interface PolicyRow {
  module: "ward" | "patient" | "diagnostic";
  allowedRoles: string[];
  requireOtp: boolean;
  requireCompleteProfile: boolean;
}

interface AuditLogRow {
  _id: string;
  userEmail: string;
  action: string;
  module: string;
  mrd?: string;
  timestamp: string;
}

function AdminPanelInner({ email, isAdmin }: { email: string; isAdmin: boolean }) {
  const [tab, setTab] = useState<"users" | "signatures" | "policies" | "audit">("users");
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState("");

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [profiles, setProfiles] = useState<DoctorProfileRow[]>([]);
  const [policies, setPolicies] = useState<PolicyRow[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);

  const [newUser, setNewUser] = useState({
    fullName: "",
    email: "",
    password: "",
    phone: "",
    designation: "",
    reg_no: "",
    roles: ["doctor"] as string[],
    is_admin: false
  });

  async function loadAll() {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [uRes, pRes, polRes, logRes] = await Promise.all([
        apiFetchAuthed("/api/admin/users"),
        apiFetchAuthed("/api/admin/doctor-profiles"),
        apiFetchAuthed("/api/admin/policies"),
        apiFetchAuthed("/api/admin/audit-logs?limit=80")
      ]);
      setUsers(uRes.users || []);
      setProfiles(pRes.profiles || []);
      setPolicies(polRes.policies || []);
      setLogs(logRes.logs || []);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to load admin data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  async function toggleUserActive(u: AdminUserRow) {
    try {
      await apiFetchAuthed(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !u.isActive })
      });
      setStatusMsg(`${u.email} is now ${!u.isActive ? "Active" : "Disabled"}.`);
      await loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Update failed.");
    }
  }

  async function toggleUserRole(u: AdminUserRow, roleName: string) {
    const has = (u.roles || []).includes(roleName);
    const nextRoles = has
      ? (u.roles || []).filter((r) => r !== roleName)
      : [...(u.roles || []), roleName];
    if (nextRoles.length === 0) {
      setStatusMsg("At least one role must remain assigned.");
      return;
    }
    try {
      await apiFetchAuthed(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          roles: nextRoles,
          is_admin: nextRoles.includes("admin")
        })
      });
      await loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to update roles.");
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetchAuthed("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(newUser)
      });
      setNewUser({
        fullName: "",
        email: "",
        password: "",
        phone: "",
        designation: "",
        reg_no: "",
        roles: ["doctor"],
        is_admin: false
      });
      setStatusMsg("Staff user created in MongoDB.");
      await loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Could not create user.");
    }
  }

  async function toggleApproveProfile(p: DoctorProfileRow) {
    try {
      await apiFetchAuthed(`/api/admin/doctor-profiles/${p.user_id}/approve`, {
        method: "PATCH",
        body: JSON.stringify({ approved: !p.approved })
      });
      setStatusMsg(`Doctor profile for ${p.full_name} ${!p.approved ? "approved" : "revoked"}.`);
      await loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Approval failed.");
    }
  }

  async function savePolicy(pol: PolicyRow) {
    try {
      await apiFetchAuthed(`/api/admin/policies/${pol.module}`, {
        method: "PUT",
        body: JSON.stringify({
          allowedRoles: pol.allowedRoles,
          requireOtp: pol.requireOtp,
          requireCompleteProfile: pol.requireCompleteProfile
        })
      });
      setStatusMsg(`Updated security policy for ${pol.module} module.`);
      await loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Could not update policy.");
    }
  }

  async function downloadBackup() {
    try {
      const token = await getToken();
      const API_BASE = process.env.NEXT_PUBLIC_API_URL || "";
      const res = await fetch(`${API_BASE}/api/admin/backup-export`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Backup export failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `rkmsp-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg("Full database backup exported cleanly.");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Backup failed.");
    }
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <div className="clinical-card p-8">
          <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-rose-600" />
          <h2 className="text-lg font-bold text-slate-900">Administrator Access Required</h2>
          <p className="mt-2 text-sm text-slate-600">
            Signed in as {email}. Only hospital administrators can manage staff roles, doctor approvals, and audit trails.
          </p>
        </div>
      </div>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: "users", label: "Staff & Multi-Roles", icon: Users },
            { id: "signatures", label: "Doctor Signature Approvals", icon: FileCheck2 },
            { id: "policies", label: "Module Security Policies", icon: Shield },
            { id: "audit", label: "Audit Logs & Backup", icon: Activity }
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? "bg-teal-700 text-white shadow-sm"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <button type="button" onClick={downloadBackup} className="btn-outline py-2 text-xs">
          <Download className="h-3.5 w-3.5 text-teal-700" />
          Export Full DB Backup (.json)
        </button>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-2.5 text-xs font-semibold text-teal-900">
          {statusMsg}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-teal-700" />
        </div>
      ) : (
        <>
          {tab === "users" && (
            <div className="space-y-6">
              <div className="clinical-card p-5">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                  <UserPlus className="h-4 w-4 text-teal-700" />
                  Create Hospital Staff Account
                </h2>
                <form onSubmit={handleCreateUser} className="grid gap-3 sm:grid-cols-3">
                  <input
                    className="clinical-input text-xs"
                    placeholder="Full Name (e.g. Dr. Sen)"
                    value={newUser.fullName}
                    onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })}
                    required
                  />
                  <input
                    className="clinical-input text-xs"
                    type="email"
                    placeholder="Email (doctor@rkmsp.org)"
                    value={newUser.email}
                    onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                    required
                  />
                  <input
                    className="clinical-input text-xs"
                    type="password"
                    placeholder="Initial Password"
                    value={newUser.password}
                    onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                    required
                  />
                  <input
                    className="clinical-input text-xs"
                    placeholder="Mobile (+91...)"
                    value={newUser.phone}
                    onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })}
                  />
                  <input
                    className="clinical-input text-xs"
                    placeholder="Designation"
                    value={newUser.designation}
                    onChange={(e) => setNewUser({ ...newUser, designation: e.target.value })}
                  />
                  <input
                    className="clinical-input text-xs"
                    placeholder="Registration No."
                    value={newUser.reg_no}
                    onChange={(e) => setNewUser({ ...newUser, reg_no: e.target.value })}
                  />
                  <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {ALL_ROLES.map((r) => {
                        const checked = newUser.roles.includes(r);
                        return (
                          <label
                            key={r}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked
                                  ? newUser.roles.filter((x) => x !== r)
                                  : [...newUser.roles, r];
                                setNewUser({
                                  ...newUser,
                                  roles: next.length ? next : ["doctor"],
                                  is_admin: next.includes("admin")
                                });
                              }}
                            />
                            {r}
                          </label>
                        );
                      })}
                    </div>
                    <button type="submit" className="btn-teal py-2 text-xs">
                      Create Staff User
                    </button>
                  </div>
                </form>
              </div>

              <div className="clinical-card overflow-x-auto p-5">
                <h2 className="mb-3 text-sm font-bold text-slate-900">
                  Registered Users ({users.length})
                </h2>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Name &amp; Email</th>
                      <th className="py-2 pr-3">Phone</th>
                      <th className="py-2 pr-3">Assigned Roles</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr key={u.id} className="border-b border-slate-100">
                        <td className="py-3 pr-3">
                          <div className="font-semibold text-slate-900">{u.fullName}</div>
                          <div className="text-slate-500">{u.email}</div>
                        </td>
                        <td className="py-3 pr-3 text-slate-600">{u.phone || "-"}</td>
                        <td className="py-3 pr-3">
                          <div className="flex flex-wrap gap-1">
                            {ALL_ROLES.map((r) => {
                              const active = (u.roles || []).includes(r);
                              return (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => toggleUserRole(u, r)}
                                  className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                                    active
                                      ? "bg-teal-700 text-white"
                                      : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                                  }`}
                                >
                                  {r}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-3 pr-3">
                          {u.isActive ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" /> Active
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 font-semibold text-rose-700">
                              <XCircle className="h-3 w-3" /> Disabled
                            </span>
                          )}
                        </td>
                        <td className="py-3">
                          <button
                            type="button"
                            onClick={() => toggleUserActive(u)}
                            className="btn-outline py-1 px-2.5 text-[11px]"
                          >
                            {u.isActive ? "Disable Access" : "Enable Access"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "signatures" && (
            <div className="clinical-card p-5">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                <UserCheck className="h-4 w-4 text-teal-700" />
                Doctor Signature &amp; Registration Approvals
              </h2>
              {profiles.length === 0 ? (
                <p className="text-xs text-slate-500">No clinician signature profiles uploaded yet.</p>
              ) : (
                <div className="space-y-3">
                  {profiles.map((p) => (
                    <div
                      key={p.user_id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-900">{p.full_name}</div>
                        <div className="text-xs text-slate-600">
                          {p.email} &bull; {p.designation || "No designation"} &bull; Reg:{" "}
                          {p.reg_no || "-"}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          Vault Key: {p.signature_path || "None"}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                            p.approved
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          {p.approved ? `Approved (${p.approved_by || "admin"})` : "Pending Approval"}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleApproveProfile(p)}
                          className={p.approved ? "btn-outline py-1.5 text-xs" : "btn-teal py-1.5 text-xs"}
                        >
                          {p.approved ? "Revoke Approval" : "Approve Signature"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "policies" && (
            <div className="grid gap-4 md:grid-cols-3">
              {policies.map((pol) => (
                <div key={pol.module} className="clinical-card p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold uppercase tracking-wide text-slate-900">
                      {pol.module} Module
                    </h3>
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-600">Allowed Roles:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_ROLES.map((r) => {
                        const checked = pol.allowedRoles.includes(r);
                        return (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              const next = checked
                                ? pol.allowedRoles.filter((x) => x !== r)
                                : [...pol.allowedRoles, r];
                              setPolicies((prev) =>
                                prev.map((item) =>
                                  item.module === pol.module
                                    ? { ...item, allowedRoles: next }
                                    : item
                                )
                              );
                            }}
                            className={`rounded px-2 py-1 text-[11px] font-semibold ${
                              checked
                                ? "bg-teal-700 text-white"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {r}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pol.requireOtp}
                      onChange={(e) =>
                        setPolicies((prev) =>
                          prev.map((item) =>
                            item.module === pol.module
                              ? { ...item, requireOtp: e.target.checked }
                              : item
                          )
                        )
                      }
                    />
                    Require Mobile OTP Verification
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pol.requireCompleteProfile}
                      onChange={(e) =>
                        setPolicies((prev) =>
                          prev.map((item) =>
                            item.module === pol.module
                              ? { ...item, requireCompleteProfile: e.target.checked }
                              : item
                          )
                        )
                      }
                    />
                    Require Approved Clinician Profile
                  </label>
                  <button
                    type="button"
                    onClick={() => savePolicy(pol)}
                    className="btn-teal w-full py-2 text-xs"
                  >
                    Save Policy
                  </button>
                </div>
              ))}
            </div>
          )}

          {tab === "audit" && (
            <div className="clinical-card overflow-x-auto p-5">
              <h2 className="mb-3 text-sm font-bold text-slate-900">
                Recent Security &amp; Clinical Audit Trail ({logs.length})
              </h2>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 pr-3">User</th>
                    <th className="py-2 pr-3">Module</th>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2">MRD</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l._id} className="border-b border-slate-100">
                      <td className="py-2 pr-3 text-slate-500">
                        {new Date(l.timestamp).toLocaleString("en-GB", {
                          timeZone: "Asia/Kolkata"
                        })}
                      </td>
                      <td className="py-2 pr-3 font-medium text-slate-800">{l.userEmail || "-"}</td>
                      <td className="py-2 pr-3">
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                          {l.module}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-semibold text-teal-800">{l.action}</td>
                      <td className="py-2 text-slate-600">{l.mrd || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </main>
  );
}

export default function AdminPage() {
  return (
    <AuthGuard>
      {({ email, isAdmin }) => (
        <div className="min-h-screen bg-[#F4F7F8]">
          <AppHeader
            title="Admin & Security Governance"
            subtitle="Roles, Doctor Approvals, OTP Policies, Audit Logs & Backups"
            backHref="/"
            backLabel="Dashboard"
            userEmail={email}
          />
          <AdminPanelInner email={email} isAdmin={isAdmin} />
        </div>
      )}
    </AuthGuard>
  );
}
