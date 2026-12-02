import { clearAuth, getStoredAuth, refreshMongoSession } from "./auth";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "";

export async function getToken(): Promise<string> {
  const stored = getStoredAuth();
  if (stored?.token) return stored.token;
  const refreshed = await refreshMongoSession();
  if (refreshed) {
    return getStoredAuth()?.token || "";
  }
  return "";
}

export async function apiFetchAuthed(path: string, init?: RequestInit) {
  let token = await getToken();
  let res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });

  if (res.status === 401) {
    const refreshed = await refreshMongoSession();
    if (refreshed) {
      token = getStoredAuth()?.token || "";
      res = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers || {}),
          Authorization: `Bearer ${token}`
        }
      });
    } else if (typeof window !== "undefined") {
      clearAuth();
      window.location.href = "/";
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export async function apiTranscribe(
  payload: {
    audio: string;
    mime: string;
    language?: string;
    sort?: boolean;
    chart?: "nicu" | "adult";
    field?: string;
    prior?: string;
  },
  signal?: AbortSignal
) {
  return apiFetchAuthed("/api/transcribe", {
    method: "POST",
    body: JSON.stringify(payload),
    signal
  });
}

export async function apiSort(
  payload: {
    text: string;
    chart?: "nicu" | "adult";
    field?: string;
  },
  signal?: AbortSignal
) {
  return apiFetchAuthed("/api/sort", {
    method: "POST",
    body: JSON.stringify(payload),
    signal
  });
}

export async function apiUploadStorage(params: {
  path: string;
  blob: Blob;
  contentType?: string;
}): Promise<{ ok: boolean; provider: "r2" | "supabase"; bucket: string; path: string; signedUrl: string }> {
  const token = await getToken();
  const contentType = params.contentType || params.blob.type || "application/octet-stream";
  const res = await fetch(`${API_BASE}/api/storage/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
      "x-storage-path": params.path,
      "x-content-type": contentType
    },
    body: params.blob
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "Private file upload failed");
  }
  return data;
}

export async function apiGetSignedUrl(
  path: string,
  expiresIn = 300,
  provider?: "r2" | "supabase"
): Promise<{ signedUrl: string; provider: string; path: string }> {
  return apiFetchAuthed("/api/storage/signed-url", {
    method: "POST",
    body: JSON.stringify({ path, expiresIn, provider })
  });
}

export async function apiSaveChartToMongo(payload: {
  mrd: string;
  chart_date: string;
  chart_type: "nicu" | "adult";
  data: Record<string, string>;
  raw_dictation?: string;
  signed_by?: string | null;
  pdf_storage_path?: string;
  storage_provider?: "r2" | "supabase";
  corrected_from_id?: string | null;
}) {
  return apiFetchAuthed("/api/charts", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function apiListPatients(params?: {
  is_discharged?: boolean;
  category?: string;
  mrd?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.is_discharged !== undefined) {
    qs.set("is_discharged", String(params.is_discharged));
  }
  if (params?.category) qs.set("category", params.category);
  if (params?.mrd) qs.set("mrd", params.mrd);
  const query = qs.toString() ? `?${qs.toString()}` : "";
  const data = await apiFetchAuthed(`/api/patients${query}`);
  return data.patients || [];
}

export async function apiGetPatient(mrd: string) {
  const data = await apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}`);
  return data.patient;
}

export async function apiCreatePatient(payload: Record<string, unknown>) {
  const data = await apiFetchAuthed("/api/patients", {
    method: "POST",
    body: JSON.stringify(payload)
  });
  return data.patient;
}

export async function apiUpdatePatient(mrd: string, payload: Record<string, unknown>) {
  const data = await apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}`, {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
  return data.patient;
}

export async function apiSyncPatientToMongo(patient: Record<string, unknown>) {
  try {
    const data = await apiFetchAuthed("/api/patients/sync", {
      method: "POST",
      body: JSON.stringify(patient)
    });
    return { ok: true, status: 200, data };
  } catch (err) {
    return {
      ok: false,
      status: 403,
      data: { error: err instanceof Error ? err.message : "Sync failed" }
    };
  }
}

export async function apiGetPhotosSummary(mrds?: string[]) {
  const qs = mrds && mrds.length ? `?mrds=${encodeURIComponent(mrds.join(","))}` : "";
  const data = await apiFetchAuthed(`/api/patients/photos-summary${qs}`);
  return data.photos || [];
}

export async function apiGetPatientPhotos(mrd: string) {
  const data = await apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/photos`);
  return data.photos || [];
}

export async function apiRecordDailyPhoto(
  mrd: string,
  payload: {
    photo_date: string;
    photo_type: string;
    photo_url: string;
    file_type?: string;
    geo_location?: string;
  }
) {
  const data = await apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/photos`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  return data.photo;
}

export async function apiMovePatientPhoto(mrd: string, photoId: string, photo_type: string) {
  const data = await apiFetchAuthed(
    `/api/patients/${encodeURIComponent(mrd)}/photos/${encodeURIComponent(photoId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ photo_type })
    }
  );
  return data.photo;
}

export async function apiGetPatientHistories(mrd: string) {
  return apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/histories`);
}

export async function apiRecordWardHistory(
  mrd: string,
  payload: {
    old_ward?: string | null;
    old_bed?: string | null;
    new_ward: string;
    new_bed: string;
    from_ward?: string | null;
    from_bed?: string | null;
    to_ward?: string;
    to_bed?: string;
    effective_date?: string;
  }
) {
  return apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/ward-history`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function apiConvertCategory(
  mrd: string,
  payload: { patient_category: string; los_days?: number | null; los_start_date?: string | null }
) {
  const data = await apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/convert-category`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  return data.patient;
}

export async function apiCorrectMrd(mrd: string, newMrd: string) {
  return apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/correct-mrd`, {
    method: "POST",
    body: JSON.stringify({ newMrd })
  });
}

export async function apiArchivePatient(mrd: string) {
  return apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/archive`, {
    method: "POST"
  });
}

export async function apiListDeletedArchive() {
  const data = await apiFetchAuthed("/api/patients/deleted-archive");
  return data.records || [];
}

export async function apiRestoreArchivedPatient(archiveId: string) {
  return apiFetchAuthed(`/api/patients/restore/${encodeURIComponent(archiveId)}`, {
    method: "POST"
  });
}

export async function apiGetEnhancementData(today?: string) {
  const qs = today ? `?today=${encodeURIComponent(today)}` : "";
  return apiFetchAuthed(`/api/patients/enhancement-data${qs}`);
}

export async function apiMarkEnhancement(
  mrd: string,
  opts?: { marked_at?: string; backdated?: boolean }
) {
  return apiFetchAuthed(`/api/patients/${encodeURIComponent(mrd)}/enhancement`, {
    method: "POST",
    body: JSON.stringify(opts || {})
  });
}

export async function apiGetMyDoctorProfile() {
  const data = await apiFetchAuthed("/api/doctor-profiles/me");
  return data.profile;
}

export async function apiSaveMyDoctorProfile(payload: {
  full_name: string;
  designation?: string;
  reg_no?: string;
  signature_path?: string;
  stamp_path?: string;
}) {
  const data = await apiFetchAuthed("/api/doctor-profiles/me", {
    method: "PUT",
    body: JSON.stringify(payload)
  });
  return data.profile;
}

export async function apiUpdateMyProfile(payload: {
  fullName: string;
  avatarPath?: string;
}) {
  const data = await apiFetchAuthed("/api/auth/profile", {
    method: "PUT",
    body: JSON.stringify(payload)
  });
  return data.user;
}
