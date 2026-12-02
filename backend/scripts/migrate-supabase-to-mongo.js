/**
 * Fast, Idempotent, Non-Destructive Migration Script:
 *   Supabase (PostgreSQL Text Tables + Storage Buckets) -> MongoDB Atlas + Cloudflare R2
 *
 * NOTE: Strictly READS from Supabase and NEVER deletes or modifies anything inside Supabase.
 * Usage:
 *   cd backend && npm run migrate
 */
const config = require("../src/config/env");
const { connectDB } = require("../src/config/db");
const mongoose = require("mongoose");
const { S3Client, HeadObjectCommand } = require("@aws-sdk/client-s3");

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

const SOURCE_URL = process.env.PROD_SUPABASE_URL || config.supabaseUrl;
const SOURCE_KEY =
  process.env.PROD_SUPABASE_SERVICE_KEY || process.env.PROD_SUPABASE_KEY || config.supabaseKey;
let AUTH_BEARER = SOURCE_KEY;

async function authenticateIfNeeded() {
  const email = process.env.PROD_SUPABASE_EMAIL;
  const password = process.env.PROD_SUPABASE_PASSWORD;
  if (!email || !password) return;

  const res = await fetch(`${SOURCE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      apikey: SOURCE_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Supabase staff login failed: ${data.error_description || data.msg || res.status}`);
  }
  AUTH_BEARER = data.access_token;
  console.log(`[Migration] Authenticated to source Supabase as ${email}`);
}

async function fetchAllFromSupabase(table) {
  const pageSize = 1000;
  let offset = 0;
  let allRows = [];

  while (true) {
    const url = `${SOURCE_URL}/rest/v1/${table}?select=*&limit=${pageSize}&offset=${offset}`;
    const res = await fetch(url, {
      headers: {
        apikey: SOURCE_KEY,
        Authorization: `Bearer ${AUTH_BEARER}`,
      },
      signal: AbortSignal.timeout(20000),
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
    `${SOURCE_URL}/storage/v1/object/${bucket}/${objectPath}`,
    `${SOURCE_URL}/storage/v1/object/authenticated/${bucket}/${objectPath}`,
  ];

  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: {
          apikey: SOURCE_KEY,
          Authorization: `Bearer ${AUTH_BEARER}`,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const arrBuf = await res.arrayBuffer();
        return {
          buffer: Buffer.from(arrBuf),
          contentType: res.headers.get("content-type") || "application/octet-stream",
          objectPath,
        };
      }
    } catch {
      // try next or skip
    }
  }
  return null;
}

async function runBulkInChunks(model, ops, chunkSize = 500) {
  for (let i = 0; i < ops.length; i += chunkSize) {
    const slice = ops.slice(i, i + chunkSize);
    if (slice.length > 0) {
      await model.bulkWrite(slice, { ordered: false });
    }
  }
}

async function migrate() {
  if (!SOURCE_URL || !SOURCE_KEY) {
    console.error("[Migration] SOURCE_URL and SOURCE_KEY are required.");
    process.exit(1);
  }

  await authenticateIfNeeded();

  const conn = await connectDB();
  if (!conn) {
    console.error("[Migration] Aborted: could not connect to MongoDB.");
    process.exit(1);
  }

  console.log("[Migration] Starting fast non-destructive Supabase -> MongoDB + R2 migration...");

  // 1. Patients (bulk)
  const patients = await fetchAllFromSupabase("Patients");
  await runBulkInChunks(
    Patient,
    patients.map((p) => ({
      updateOne: {
        filter: { mrd: String(p.mrd) },
        update: {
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
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] Patients synced: ${patients.length}`);

  // 2. daily_photos metadata (bulk)
  const photos = await fetchAllFromSupabase("daily_photos");
  await runBulkInChunks(
    DailyPhoto,
    photos.map((ph) => {
      const rawUrl = ph.photo_url || "";
      const normalizedKey =
        rawUrl && !rawUrl.startsWith("http")
          ? rawUrl.startsWith("patient-photos/")
            ? rawUrl
            : `patient-photos/${rawUrl.replace(/^\/+/, "")}`
          : rawUrl;
      return {
        updateOne: {
          filter: { supabase_id: ph.id },
          update: {
            $set: {
              supabase_id: ph.id,
              mrd: String(ph.mrd),
              photo_date: ph.photo_date,
              photo_type: ph.photo_type,
              photo_url: normalizedKey,
              file_type: ph.file_type || "pdf",
              geo_location: ph.geo_location || "",
              uploaded_by: ph.uploaded_by || "",
              uploaded_at: ph.uploaded_at ? new Date(ph.uploaded_at) : new Date(),
            },
          },
          upsert: true,
        },
      };
    })
  );
  console.log(`[Migration] DailyPhoto metadata synced: ${photos.length}`);

  // 3. nicu_charts
  const charts = await fetchAllFromSupabase("nicu_charts");
  await runBulkInChunks(
    ClinicalChart,
    charts.map((c) => ({
      updateOne: {
        filter: { supabase_id: c.id },
        update: {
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
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] ClinicalCharts synced: ${charts.length}`);

  // 4. ward_history
  const wardHist = await fetchAllFromSupabase("ward_history");
  await runBulkInChunks(
    WardHistory,
    wardHist.map((h) => ({
      updateOne: {
        filter: { supabase_id: h.id },
        update: {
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
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] WardHistory synced: ${wardHist.length}`);

  // 5. category_history
  const catHist = await fetchAllFromSupabase("category_history");
  await runBulkInChunks(
    CategoryHistory,
    catHist.map((h) => ({
      updateOne: {
        filter: { supabase_id: h.id },
        update: {
          $set: {
            supabase_id: h.id,
            mrd: String(h.mrd),
            old_category: h.old_category || "",
            new_category: h.new_category || "",
            changed_by: h.changed_by || "",
            changed_at: h.changed_at ? new Date(h.changed_at) : new Date(),
          },
        },
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] CategoryHistory synced: ${catHist.length}`);

  // 6. enhancement_log
  const enhLogs = await fetchAllFromSupabase("enhancement_log");
  await runBulkInChunks(
    EnhancementLog,
    enhLogs.map((l) => ({
      updateOne: {
        filter: { supabase_id: l.id },
        update: {
          $set: {
            supabase_id: l.id,
            mrd: String(l.mrd),
            marked_by: l.marked_by || "",
            marked_at: l.marked_at ? new Date(l.marked_at) : new Date(),
          },
        },
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] EnhancementLog synced: ${enhLogs.length}`);

  // 7. los_reference
  const losRefs = await fetchAllFromSupabase("los_reference");
  await runBulkInChunks(
    LosReference,
    losRefs.map((r) => ({
      updateOne: {
        filter: { code: String(r.code) },
        update: {
          $set: {
            code: String(r.code),
            package_name: r.package_name || "",
            los_days: r.los_days ?? null,
            los_display: r.los_display || "",
          },
        },
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] LosReference synced: ${losRefs.length}`);

  // 8. staff_roles
  const roles = await fetchAllFromSupabase("staff_roles");
  await runBulkInChunks(
    StaffRole,
    roles.map((r) => ({
      updateOne: {
        filter: { user_id: String(r.user_id) },
        update: {
          $set: {
            supabase_id: r.id,
            user_id: String(r.user_id),
            is_admin: !!r.is_admin,
          },
        },
        upsert: true,
      },
    }))
  );
  console.log(`[Migration] StaffRoles synced: ${roles.length}`);

  // 9. Copy active non-empty Storage objects to Cloudflare R2 (20-way concurrent pool)
  const fileEntries = photos.filter((ph) => ph.photo_url && !String(ph.photo_url).startsWith("http"));
  console.log(`[Migration] Checking/copying ${fileEntries.length} non-empty storage files to Cloudflare R2...`);

  if (isR2Configured() && fileEntries.length > 0 && !process.argv.includes("--skip-r2")) {
    const r2Client = new S3Client({
      region: "auto",
      endpoint: config.r2.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.r2.accessKeyId,
        secretAccessKey: config.r2.secretAccessKey,
      },
    });

    let idx = 0;
    let copied = 0;
    let alreadyInR2 = 0;
    let skippedMissing = 0;
    const CONCURRENCY = 20;

    async function worker() {
      while (idx < fileEntries.length) {
        const current = idx++;
        const ph = fileEntries[current];
        const rawUrl = String(ph.photo_url);
        const targetKey = rawUrl.startsWith("patient-photos/")
          ? rawUrl
          : `patient-photos/${rawUrl.replace(/^\/+/, "")}`;

        try {
          await r2Client.send(new HeadObjectCommand({ Bucket: config.r2.bucket, Key: targetKey }));
          alreadyInR2++;
        } catch {
          const downloaded = await downloadSupabaseStorageObject("patient-photos", rawUrl);
          if (downloaded && downloaded.buffer.length > 0) {
            await uploadToR2({
              key: targetKey,
              buffer: downloaded.buffer,
              contentType: ph.file_type === "pdf" ? "application/pdf" : downloaded.contentType,
            });
            copied++;
          } else {
            skippedMissing++;
          }
        }

        const processed = copied + alreadyInR2 + skippedMissing;
        if (processed % 100 === 0 || processed === fileEntries.length) {
          console.log(
            `[Migration] R2 files progress: ${processed}/${fileEntries.length} (copied=${copied}, existing=${alreadyInR2}, missing=${skippedMissing})`
          );
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, fileEntries.length) }, () => worker()));
  }

  // 10. doctor_profiles
  const docProfiles = await fetchAllFromSupabase("doctor_profiles");
  for (const dp of docProfiles) {
    await DoctorProfile.findOneAndUpdate(
      { user_id: String(dp.user_id) },
      {
        $setOnInsert: {
          user_id: String(dp.user_id),
          email: dp.email || `${dp.user_id}@migrated.local`,
          full_name: dp.full_name || "Doctor",
          designation: dp.designation || "",
          reg_no: dp.reg_no || "",
          signature_path: dp.signature_path || "",
          stamp_path: dp.stamp_path || "",
          approved: Boolean(dp.approved),
        },
      },
      { upsert: true }
    );
  }
  console.log(`[Migration] DoctorProfiles synced: ${docProfiles.length}`);

  console.log("[Migration] Complete! Production Supabase was read-only and untouched.");
  await mongoose.disconnect();
}

migrate().catch((err) => {
  console.error("[Migration] Fatal error:", err);
  process.exit(1);
});
