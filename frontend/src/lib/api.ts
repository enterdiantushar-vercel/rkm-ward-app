import { supabase } from "./supabase";
import { getStoredAuth } from "./auth";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "";

export async function getToken(): Promise<string> {
  const stored = getStoredAuth();
  if (stored?.token) return stored.token;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || "";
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
  const token = await getToken();
  const res = await fetch(`${API_BASE}/api/transcribe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload),
    signal
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Transcription failed");
  return data;
}

export async function apiSort(
  payload: {
    text: string;
    chart?: "nicu" | "adult";
    field?: string;
  },
  signal?: AbortSignal
) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}/api/sort`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload),
    signal
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "AI sorting failed");
  return data;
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
  const token = await getToken();
  const res = await fetch(`${API_BASE}/api/storage/signed-url`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ path, expiresIn, provider })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "Failed to generate signed URL");
  }
  return data;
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
  try {
    const token = await getToken();
    const res = await fetch(`${API_BASE}/api/charts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

export async function apiSyncPatientToMongo(patient: Record<string, unknown>) {
  try {
    const token = await getToken();
    const res = await fetch(`${API_BASE}/api/patients/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(patient)
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, data: {} };
  }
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
  try {
    const token = await getToken();
    await fetch(`${API_BASE}/api/patients/${encodeURIComponent(mrd)}/photos`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
  } catch {
    // Non-blocking audit sync
  }
}

export async function apiRecordWardHistory(
  mrd: string,
  payload: {
    from_ward: string | null;
    from_bed: string | null;
    to_ward: string;
    to_bed: string;
    effective_date: string;
  }
) {
  try {
    const token = await getToken();
    await fetch(`${API_BASE}/api/patients/${encodeURIComponent(mrd)}/ward-history`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
  } catch {
    // Non-blocking audit sync
  }
}

export async function apiGetMyDoctorProfile() {
  const token = await getToken();
  const res = await fetch(`${API_BASE}/api/doctor-profiles/me`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Could not load doctor profile");
  return data.profile;
}

export async function apiSaveMyDoctorProfile(payload: {
  full_name: string;
  designation?: string;
  reg_no?: string;
  signature_path?: string;
  stamp_path?: string;
}) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}/api/doctor-profiles/me`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Could not save doctor profile");
  return data.profile;
}

export async function apiFetchAuthed(path: string, init?: RequestInit) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
