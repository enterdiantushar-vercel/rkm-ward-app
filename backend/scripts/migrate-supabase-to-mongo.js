/**
 * Idempotent Non-Destructive Migration Script:
 *   Supabase (PostgreSQL Text Tables + Storage Buckets) -> MongoDB Atlas + Cloudflare R2
 *
 * NOTE: Strictly READS from Supabase and NEVER deletes or modifies anything inside Supabase.
 * Usage:
 *   cd backend && npm run migrate
 */
const config = require("../src/config/env");
const { connectDB } = require("../src/config/db");
const mongoose = require("mongoose");

const Patient = require("../src/models/Patient");
const DailyPhoto = require("../src/models/DailyPhoto");
const ClinicalChart = require("../src/models/ClinicalChart");
const WardHistory = require("../src/models/WardHistory");
const CategoryHistory = require("../src/models/CategoryHistory");
const EnhancementLog = require("../src/models/EnhancementLog");
const LosReference = require("../src/models/LosReference");
const StaffRole = require("../src/models/StaffRole");
const DoctorProfile = require("../src/models/DoctorProfile");
const { isR2Configured, uploadToR2 } = require("../src/services/r2Service");

async function fetchAllFromSupabase(table) {
  const pageSize = 1000;
  let offset = 0;
  let allRows = [];

  while (true) {
    const url = `${config.supabaseUrl}/rest/v1/${table}?select=*&limit=${pageSize}&offset=${offset}`;
    const res = await fetch(url, {
      headers: {
        apikey: config.supabaseKey,
        Authorization: `Bearer ${config.supabaseKey}`,
      },
    });

    if (res.status === 404) {
      console.warn(`[Migration] Table "${table}" not found in Supabase, skipping.`);
      return [];
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to fetch ${table}: ${res.status} ${errText}`);
    }

    const rows = await res.json();
    allRows = allRows.concat(rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  return allRows;
}

async function downloadSupabaseStorageObject(bucket, rawPath) {
  const clean = String(rawPath || "").replace(/^\/+/, "");
  const objectPath = clean.startsWith(`${bucket}/`) ? clean.slice(bucket.length + 1) : clean;
  const endpoints = [
    `${config.supabaseUrl}/storage/v1/object/${bucket}/${objectPath}`,
    `${config.supabaseUrl}/storage/v1/object/authenticated/${bucket}/${objectPath}`,
  ];

  for (const url of endpoints) {
    const res = await fetch(url, {
      headers: {
        apikey: config.supabaseKey,
        Authorization: `Bearer ${config.supabaseKey}`,
      },
    });
    if (res.ok) {
      const arrBuf = await res.arrayBuffer();
      return {
        buffer: Buffer.from(arrBuf),
        contentType: res.headers.get("content-type") || "application/octet-stream",
        objectPath,
      };
    }
  }
  return null;
}

async function migrate() {
  if (!config.supabaseUrl || !config.supabaseKey) {
    console.error("[Migration] SUPABASE_URL and SUPABASE_KEY are required in backend/.env.");
    process.exit(1);
  }

  const conn = await connectDB();
  if (!conn) {
    console.error("[Migration] Aborted: could not connect to MongoDB.");
    process.exit(1);
  }

  console.log("[Migration] Starting non-destructive Supabase -> MongoDB + R2 migration...");

  // 1. Patients
  const patients = await fetchAllFromSupabase("Patients");
  for (const p of patients) {
    await Patient.findOneAndUpdate(
      { mrd: String(p.mrd) },
      {
        $set: {
          mrd: String(p.mrd),
          name: p.name,
          pmjay_id: p.pmjay_id,
          ward: p.ward || "",
          bed_no: p.bed_no || "",
          doctor_unit: p.doctor_unit,
          admission_date: p.admission_date,
          patient_category: p.patient_category || "Medicine",
          los_days: p.los_days,
          los_start_date: p.los_start_date,
          is_discharged: !!p.is_discharged,
          discharged_date: p.discharged_date,
          sex: p.sex,
          dob: p.dob,
          gestational_age: p.gestational_age,
          birth_weight: p.birth_weight,
          admission_weight: p.admission_weight,
          age_text: p.age_text,
          supabase_created_at: p.created_at ? new Date(p.created_at) : null,
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] Patients synced: ${patients.length}`);

  // 2. daily_photos + Storage object copy to R2
  const photos = await fetchAllFromSupabase("daily_photos");
  let r2CopiedCount = 0;
  for (const ph of photos) {
    let resolvedPhotoUrl = ph.photo_url || "";
    if (resolvedPhotoUrl && isR2Configured() && !resolvedPhotoUrl.startsWith("http")) {
      const targetKey = resolvedPhotoUrl.startsWith("patient-photos/")
        ? resolvedPhotoUrl
        : `patient-photos/${resolvedPhotoUrl.replace(/^\/+/, "")}`;
      try {
        const downloaded = await downloadSupabaseStorageObject("patient-photos", resolvedPhotoUrl);
        if (downloaded && downloaded.buffer.length > 0) {
          await uploadToR2({
            key: targetKey,
            buffer: downloaded.buffer,
            contentType: ph.file_type === "pdf" ? "application/pdf" : downloaded.contentType,
          });
          resolvedPhotoUrl = targetKey;
          r2CopiedCount++;
        }
      } catch (err) {
        console.warn(`[Migration] R2 copy skipped for "${resolvedPhotoUrl}": ${err.message}`);
      }
    }

    await DailyPhoto.findOneAndUpdate(
      { supabase_id: ph.id },
      {
        $set: {
          supabase_id: ph.id,
          mrd: String(ph.mrd),
          photo_date: ph.photo_date,
          photo_type: ph.photo_type,
          photo_url: resolvedPhotoUrl,
          file_type: ph.file_type || "pdf",
          geo_location: ph.geo_location || "",
          uploaded_by: ph.uploaded_by || "",
          uploaded_at: ph.uploaded_at ? new Date(ph.uploaded_at) : new Date(),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] DailyPhoto metadata synced: ${photos.length} (R2 files copied: ${r2CopiedCount})`);

  // 3. nicu_charts (Clinical round notes)
  const charts = await fetchAllFromSupabase("nicu_charts");
  for (const c of charts) {
    await ClinicalChart.findOneAndUpdate(
      { supabase_id: c.id },
      {
        $set: {
          supabase_id: c.id,
          mrd: String(c.mrd),
          chart_date: c.chart_date,
          chart_type: c.data?.chart_type === "adult" ? "adult" : "nicu",
          data: c.data || {},
          signed_by: c.signed_by || null,
          author_email: c.author_email || "",
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] ClinicalCharts synced: ${charts.length}`);

  // 4. ward_history
  const wardHist = await fetchAllFromSupabase("ward_history");
  for (const h of wardHist) {
    await WardHistory.findOneAndUpdate(
      { supabase_id: h.id },
      {
        $set: {
          supabase_id: h.id,
          mrd: String(h.mrd),
          old_ward: h.old_ward || "",
          old_bed: h.old_bed || "",
          new_ward: h.new_ward || "",
          new_bed: h.new_bed || "",
          changed_by: h.changed_by || "",
          changed_at: h.changed_at ? new Date(h.changed_at) : new Date(),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] WardHistory synced: ${wardHist.length}`);

  // 5. category_history
  const catHist = await fetchAllFromSupabase("category_history");
  for (const h of catHist) {
    await CategoryHistory.findOneAndUpdate(
      { supabase_id: h.id },
      {
        $set: {
          supabase_id: h.id,
          mrd: String(h.mrd),
          old_category: h.old_category || "",
          new_category: h.new_category || "",
          changed_by: h.changed_by || "",
          changed_at: h.changed_at ? new Date(h.changed_at) : new Date(),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] CategoryHistory synced: ${catHist.length}`);

  // 6. enhancement_log
  const enhLogs = await fetchAllFromSupabase("enhancement_log");
  for (const l of enhLogs) {
    await EnhancementLog.findOneAndUpdate(
      { supabase_id: l.id },
      {
        $set: {
          supabase_id: l.id,
          mrd: String(l.mrd),
          marked_by: l.marked_by || "",
          marked_at: l.marked_at ? new Date(l.marked_at) : new Date(),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] EnhancementLog synced: ${enhLogs.length}`);

  // 7. los_reference
  const losRefs = await fetchAllFromSupabase("los_reference");
  for (const r of losRefs) {
    await LosReference.findOneAndUpdate(
      { code: String(r.code) },
      {
        $set: {
          code: String(r.code),
          package_name: r.package_name || "",
          los_days: r.los_days ?? null,
          los_display: r.los_display || "",
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] LosReference synced: ${losRefs.length}`);

  // 8. staff_roles
  const roles = await fetchAllFromSupabase("staff_roles");
  for (const r of roles) {
    await StaffRole.findOneAndUpdate(
      { user_id: String(r.user_id) },
      {
        $set: {
          supabase_id: r.id,
          user_id: String(r.user_id),
          is_admin: !!r.is_admin,
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] StaffRoles synced: ${roles.length}`);

  // 9. doctor_profiles + doctor-signatures R2 copy
  const docProfiles = await fetchAllFromSupabase("doctor_profiles");
  let sigCopiedCount = 0;
  for (const dp of docProfiles) {
    let sigPath = dp.signature_path || "";
    let stampPath = dp.stamp_path || "";
    if (isR2Configured()) {
      if (sigPath && !sigPath.startsWith("doctor-signatures/")) {
        try {
          const downloaded = await downloadSupabaseStorageObject("doctor-signatures", sigPath);
          if (downloaded) {
            const key = `doctor-signatures/${sigPath.replace(/^\/+/, "")}`;
            await uploadToR2({ key, buffer: downloaded.buffer, contentType: downloaded.contentType });
            sigPath = key;
            sigCopiedCount++;
          }
        } catch (_e) {}
      }
      if (stampPath && !stampPath.startsWith("doctor-signatures/")) {
        try {
          const downloaded = await downloadSupabaseStorageObject("doctor-signatures", stampPath);
          if (downloaded) {
            const key = `doctor-signatures/${stampPath.replace(/^\/+/, "")}`;
            await uploadToR2({ key, buffer: downloaded.buffer, contentType: downloaded.contentType });
            stampPath = key;
            sigCopiedCount++;
          }
        } catch (_e) {}
      }
    }

    await DoctorProfile.findOneAndUpdate(
      { user_id: String(dp.user_id) },
      {
        $setOnInsert: {
          user_id: String(dp.user_id),
          email: dp.email || `${dp.user_id}@migrated.local`,
          full_name: dp.full_name || "Doctor",
          designation: dp.designation || "",
          reg_no: dp.reg_no || "",
          signature_path: sigPath,
          stamp_path: stampPath,
          approved: Boolean(dp.approved),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] DoctorProfiles synced: ${docProfiles.length} (R2 sigs copied: ${sigCopiedCount})`);

  console.log("[Migration] Complete! Supabase was read-only and nothing in Supabase was modified or deleted.");
  await mongoose.disconnect();
}

migrate().catch((err) => {
  console.error("[Migration] Fatal error:", err);
  process.exit(1);
});
