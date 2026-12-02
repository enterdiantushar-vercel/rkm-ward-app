const express = require("express");
const { requireAuth, requireAdmin, requireModuleAccess } = require("../middleware/auth");
const { getDbStatus } = require("../config/db");
const Patient = require("../models/Patient");
const DailyPhoto = require("../models/DailyPhoto");
const WardHistory = require("../models/WardHistory");
const CategoryHistory = require("../models/CategoryHistory");
const EnhancementLog = require("../models/EnhancementLog");
const LosReference = require("../models/LosReference");
const ClinicalChart = require("../models/ClinicalChart");
const DiagnosticReport = require("../models/DiagnosticReport");
const AuditLog = require("../models/AuditLog");
const DeletedPatientArchive = require("../models/DeletedPatientArchive");
const { recordAudit } = require("../services/auditService");
const { createSignedStorageUrl } = require("./storage");

const router = express.Router();

// Locked patient identity / demographic fields (Rule C1: editable only by Admin once recorded)
const LOCKED_DEMOGRAPHIC_FIELDS = [
  "name",
  "dob",
  "sex",
  "admission_date",
  "pmjay_id",
  "patient_category",
  "birth_weight",
  "gestational_age",
];

function findLockedDemographicViolations(existing, incoming, isAdmin) {
  if (!existing || isAdmin) return [];
  const violated = [];
  for (const field of LOCKED_DEMOGRAPHIC_FIELDS) {
    const currentVal = existing[field];
    const nextVal = incoming[field];
    if (
      currentVal !== null &&
      currentVal !== undefined &&
      String(currentVal).trim() !== "" &&
      nextVal !== undefined &&
      String(nextVal).trim() !== String(currentVal).trim()
    ) {
      violated.push(field);
    }
  }
  return violated;
}

// GET /api/patients/los-reference
router.get("/los-reference", requireAuth, async (_req, res, next) => {
  try {
    const refs = await LosReference.find({}).sort({ code: 1 }).lean();
    return res.status(200).json({ losRefs: refs });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients/photos-summary (for active census slot progress pills)
router.get("/photos-summary", requireAuth, async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.mrds) {
      const mrdList = String(req.query.mrds)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (mrdList.length > 0) filter.mrd = { $in: mrdList };
    }
    if (req.query.photo_type) filter.photo_type = String(req.query.photo_type).trim();
    if (req.query.photo_date) filter.photo_date = String(req.query.photo_date).trim();

    const photos = await DailyPhoto.find(filter)
      .select("mrd photo_type photo_date uploaded_at")
      .lean();
    return res.status(200).json({ photos });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients/enhancement-data (aggregated dataset for Enhancement Tracker)
router.get("/enhancement-data", requireAuth, async (req, res, next) => {
  try {
    const todayStr = String(
      req.query.today ||
        new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
    );

    const patients = await Patient.find({
      is_discharged: false,
      patient_category: "Medicine",
    }).lean();

    const mrds = patients.map((p) => p.mrd);
    if (mrds.length === 0) {
      return res.status(200).json({
        patients: [],
        regPhotos: [],
        logs: [],
        dischargePhotos: [],
        todaysPhotos: [],
      });
    }

    const [regPhotos, logs, dischargePhotos, todaysPhotos] = await Promise.all([
      DailyPhoto.find({ mrd: { $in: mrds }, photo_type: "Registration Photos" })
        .select("mrd photo_date")
        .lean(),
      EnhancementLog.find({ mrd: { $in: mrds } })
        .sort({ marked_at: 1 })
        .select("mrd marked_at marked_by")
        .lean(),
      DailyPhoto.find({ mrd: { $in: mrds }, photo_type: "Discharge Photo" })
        .select("mrd uploaded_at")
        .lean(),
      DailyPhoto.find({ mrd: { $in: mrds }, photo_date: todayStr })
        .select("mrd photo_type")
        .lean(),
    ]);

    return res.status(200).json({
      patients,
      regPhotos,
      logs,
      dischargePhotos,
      todaysPhotos,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients/deleted-archive (Admin 7-day soft-archive list)
router.get("/deleted-archive", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const records = await DeletedPatientArchive.find({ deleted_at: { $gte: weekAgo } })
      .sort({ deleted_at: -1 })
      .lean();
    return res.status(200).json({ records });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/restore/:archiveId (Admin restore from 7-day archive)
router.post("/restore/:archiveId", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const archive = await DeletedPatientArchive.findById(req.params.archiveId).lean();
    if (!archive) {
      return res.status(404).json({ error: "Archived patient record not found." });
    }
    const snap = { ...(archive.patient_snapshot || {}) };
    delete snap._id;

    await Patient.findOneAndUpdate(
      { mrd: archive.mrd },
      { $set: snap },
      { upsert: true, new: true }
    );
    await DeletedPatientArchive.deleteOne({ _id: archive._id });

    await recordAudit({
      req,
      action: "patient_restored_from_archive",
      module: "patient",
      mrd: archive.mrd,
      resourceId: String(archive._id),
    });

    return res.status(200).json({ restored: true, mrd: archive.mrd });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/sync (upsert with Rule C1 backend demographic lock)
router.post("/sync", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ synced: false });
    }
    const payload = { ...(req.body || {}) };
    if (!payload.mrd) return res.status(400).json({ error: "mrd required" });

    const mrd = String(payload.mrd).trim();
    const existing = await Patient.findOne({ mrd }).lean();
    const violatedFields = findLockedDemographicViolations(existing, payload, req.user.is_admin);

    if (violatedFields.length > 0) {
      return res.status(403).json({
        error: `Demographic fields (${violatedFields.join(", ")}) are locked after admission. Only an administrator can modify patient identity records.`,
        code: "DEMOGRAPHIC_LOCKED",
        lockedFields: violatedFields,
      });
    }

    const updated = await Patient.findOneAndUpdate(
      { mrd },
      { $set: { ...payload, mrd } },
      { upsert: true, new: true, lean: true }
    );

    await recordAudit({
      req,
      action: existing ? "patient_updated" : "patient_created",
      module: "patient",
      mrd,
      resourceId: String(updated._id),
    });

    return res.status(200).json({ synced: true, patient: updated });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients (supports ?is_discharged=false&category=Medicine&mrd=...)
router.get("/", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ patients: [] });
    }
    const filter = {};
    if (req.query.mrd) filter.mrd = String(req.query.mrd).trim();
    if (req.query.is_discharged === "false") filter.is_discharged = false;
    else if (req.query.is_discharged === "true") filter.is_discharged = true;
    if (req.query.category) filter.patient_category = String(req.query.category).trim();

    const patients = await Patient.find(filter).sort({ is_discharged: 1, name: 1 }).lean();
    return res.status(200).json({ patients });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients (Create a new inpatient record)
router.post("/", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const body = req.body || {};
    const mrd = String(body.mrd || "").trim();
    const name = String(body.name || "").trim();
    if (!mrd || !name) {
      return res.status(400).json({ error: "mrd and name are required." });
    }

    const existing = await Patient.findOne({ mrd }).lean();
    if (existing) {
      return res.status(409).json({ error: `A patient with MRD ${mrd} already exists.` });
    }

    const created = await Patient.create({
      mrd,
      name,
      pmjay_id: body.pmjay_id || null,
      ward: body.ward || "",
      bed_no: body.bed_no || "",
      doctor_unit: body.doctor_unit || null,
      admission_date: body.admission_date || null,
      patient_category: body.patient_category || "Medicine",
      los_days: body.los_days ?? null,
      los_start_date: body.los_start_date || null,
      is_discharged: Boolean(body.is_discharged),
      sex: body.sex || null,
      dob: body.dob || null,
      gestational_age: body.gestational_age || null,
      birth_weight: body.birth_weight || null,
      admission_weight: body.admission_weight || null,
      current_weight: body.current_weight || null,
      weight_history: body.current_weight
        ? [{ weight: String(body.current_weight).trim(), recorded_by: req.user.email, recorded_at: new Date() }]
        : [],
      age_text: body.age_text || null,
    });

    await recordAudit({
      req,
      action: "patient_created",
      module: "patient",
      mrd,
      resourceId: String(created._id),
    });

    return res.status(201).json({ patient: created });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients/:mrd
router.get("/:mrd", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const patient = await Patient.findOne({ mrd }).lean();
    if (!patient) {
      return res.status(404).json({ error: "Patient not found." });
    }

    await recordAudit({
      req,
      action: "patient_viewed",
      module: "patient",
      mrd,
      resourceId: String(patient._id),
    });

    return res.status(200).json({ patient });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/patients/:mrd (Update ward/bed/unit/discharge or admin demographics with Rule C1 lock)
router.patch("/:mrd", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const payload = { ...(req.body || {}) };
    delete payload._id;
    delete payload.mrd;

    const existing = await Patient.findOne({ mrd }).lean();
    if (!existing) {
      return res.status(404).json({ error: "Patient not found." });
    }

    const violatedFields = findLockedDemographicViolations(existing, payload, req.user.is_admin);
    if (violatedFields.length > 0) {
      return res.status(403).json({
        error: `Demographic fields (${violatedFields.join(", ")}) are locked after entry. Only an administrator can modify them.`,
        code: "DEMOGRAPHIC_LOCKED",
        lockedFields: violatedFields,
      });
    }

    const updateOps = { $set: payload };
    if (payload.current_weight && String(payload.current_weight).trim()) {
      const cleanWt = String(payload.current_weight).trim();
      payload.current_weight = cleanWt;
      updateOps.$push = {
        weight_history: {
          weight: cleanWt,
          recorded_by: req.user.email,
          recorded_at: new Date(),
        },
      };
    }

    const updated = await Patient.findOneAndUpdate(
      { mrd },
      updateOps,
      { new: true, lean: true }
    );

    await recordAudit({
      req,
      action: payload.is_discharged ? "patient_discharged" : "patient_updated",
      module: "patient",
      mrd,
      resourceId: String(updated._id),
      details: { updatedFields: Object.keys(payload) },
    });

    return res.status(200).json({ patient: updated });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:mrd/archive (Admin 7-day soft-archive from active census; R2 files remain untouched)
router.post("/:mrd/archive", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const patient = await Patient.findOne({ mrd }).lean();
    if (!patient) {
      return res.status(404).json({ error: "Patient not found." });
    }

    const archive = await DeletedPatientArchive.create({
      mrd,
      patient_name: patient.name,
      patient_snapshot: patient,
      deleted_by: req.user.email,
      deleted_at: new Date(),
    });
    await Patient.deleteOne({ mrd });

    await recordAudit({
      req,
      action: "patient_soft_archived",
      module: "patient",
      mrd,
      resourceId: String(archive._id),
    });

    return res.status(200).json({ archived: true, archiveId: String(archive._id) });
  } catch (err) {
    return next(err);
  }
});

// GET /api/patients/:mrd/histories
router.get("/:mrd/histories", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const [wardHistory, categoryHistory, enhancementLogs, losRefs] = await Promise.all([
      WardHistory.find({ mrd }).sort({ changed_at: -1, createdAt: -1 }).lean(),
      CategoryHistory.find({ mrd }).sort({ changed_at: -1, createdAt: -1 }).lean(),
      EnhancementLog.find({ mrd }).sort({ marked_at: -1, createdAt: -1 }).lean(),
      LosReference.find({}).sort({ code: 1 }).lean(),
    ]);

    return res.status(200).json({
      wardHistory,
      categoryHistory,
      enhancementLogs,
      losRefs,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:mrd/convert-category
router.post("/:mrd/convert-category", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const { patient_category, los_days, los_start_date } = req.body || {};
    if (!patient_category) {
      return res.status(400).json({ error: "patient_category is required." });
    }

    const existing = await Patient.findOne({ mrd }).lean();
    if (!existing) {
      return res.status(404).json({ error: "Patient not found." });
    }

    const update = {
      patient_category: String(patient_category),
      los_days: patient_category === "Medicine" ? null : los_days ?? null,
      los_start_date: patient_category === "Medicine" ? null : los_start_date || null,
    };

    const updated = await Patient.findOneAndUpdate({ mrd }, { $set: update }, { new: true, lean: true });

    await CategoryHistory.create({
      mrd,
      old_category: existing.patient_category || "",
      new_category: String(patient_category),
      changed_by: req.user.email,
      changed_at: new Date(),
    });

    await recordAudit({
      req,
      action: "patient_category_converted",
      module: "patient",
      mrd,
      details: { from: existing.patient_category, to: patient_category },
    });

    return res.status(200).json({ patient: updated });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:mrd/correct-mrd (Admin only)
router.post("/:mrd/correct-mrd", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const oldMrd = String(req.params.mrd).trim();
    const newMrd = String(req.body?.newMrd || "").trim();
    if (!newMrd || newMrd === oldMrd) {
      return res.status(400).json({ error: "Provide a valid different newMrd." });
    }

    const conflict = await Patient.findOne({ mrd: newMrd }).lean();
    if (conflict) {
      return res.status(409).json({ error: `MRD ${newMrd} already belongs to another patient.` });
    }

    const patient = await Patient.findOne({ mrd: oldMrd });
    if (!patient) {
      return res.status(404).json({ error: "Patient not found." });
    }

    await Promise.all([
      Patient.updateOne({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      DailyPhoto.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      ClinicalChart.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      WardHistory.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      CategoryHistory.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      EnhancementLog.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      DiagnosticReport.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
      AuditLog.updateMany({ mrd: oldMrd }, { $set: { mrd: newMrd } }),
    ]);

    await recordAudit({
      req,
      action: "mrd_corrected",
      module: "admin",
      mrd: newMrd,
      details: { oldMrd, newMrd },
    });

    return res.status(200).json({ ok: true, oldMrd, newMrd });
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:mrd/enhancement (Rule C4: server-assigned marked_by)
router.post("/:mrd/enhancement", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const { marked_at, backdated } = req.body || {};
    const resolvedDate = marked_at ? new Date(marked_at) : new Date();
    if (Number.isNaN(resolvedDate.getTime()) || resolvedDate.getTime() > Date.now() + 60000) {
      return res.status(400).json({ error: "Invalid enhancement timestamp." });
    }

    const entry = await EnhancementLog.create({
      mrd,
      marked_by: backdated ? `${req.user.email} (backdated)` : req.user.email,
      marked_at: resolvedDate,
    });

    await recordAudit({
      req,
      action: "enhancement_marked",
      module: "patient",
      mrd,
      resourceId: String(entry._id),
      details: { backdated: Boolean(backdated), marked_at: resolvedDate.toISOString() },
    });

    return res.status(201).json({ entry });
  } catch (err) {
    return next(err);
  }
});

// Rule C3 & D1: Record daily uploaded document metadata with server-assigned uploaded_by
router.post("/:mrd/photos", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const { photo_date, photo_type, photo_url, file_type, geo_location } = req.body || {};
    if (!photo_date || !photo_type || !photo_url) {
      return res.status(400).json({ error: "photo_date, photo_type, and photo_url are required." });
    }

    const created = await DailyPhoto.create({
      mrd,
      photo_date: String(photo_date),
      photo_type: String(photo_type),
      photo_url: String(photo_url),
      file_type: String(file_type || "pdf"),
      geo_location: String(geo_location || ""),
      uploaded_by: req.user.email,
      uploaded_at: new Date(),
    });

    await recordAudit({
      req,
      action: "daily_photo_recorded",
      module: "patient",
      mrd,
      resourceId: String(created._id),
      details: { photo_date, photo_type, photo_url },
    });

    return res.status(201).json({ photo: created });
  } catch (err) {
    return next(err);
  }
});

// List daily photos for an MRD with fresh short-lived signed URLs (Rule D1)
router.get("/:mrd/photos", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const filter = { mrd };
    if (req.query.date) filter.photo_date = String(req.query.date);

    const photos = await DailyPhoto.find(filter).sort({ uploaded_at: 1, createdAt: 1 }).lean();
    const enriched = await Promise.all(
      photos.map(async (p) => {
        let signedUrl = null;
        if (p.photo_url && !String(p.photo_url).startsWith("http")) {
          const normalizedKey = String(p.photo_url).includes("/")
            ? String(p.photo_url).startsWith("patient-photos/") ||
              String(p.photo_url).startsWith("clinical-pdfs/") ||
              String(p.photo_url).startsWith("diagnostics/")
              ? String(p.photo_url)
              : `patient-photos/${String(p.photo_url)}`
            : null;
          if (normalizedKey) {
            try {
              signedUrl = await createSignedStorageUrl(normalizedKey, null, 300);
            } catch (_e) {
              signedUrl = null;
            }
          }
        }
        return { ...p, id: String(p._id), signedUrl };
      })
    );

    await recordAudit({
      req,
      action: "daily_photos_viewed",
      module: "patient",
      mrd,
      details: { date: req.query.date || "all", count: enriched.length },
    });

    return res.status(200).json({ photos: enriched });
  } catch (err) {
    return next(err);
  }
});

// Admin-only move slot category (no deletion of file or record!)
router.patch("/:mrd/photos/:photoId", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { photo_type } = req.body || {};
    if (!photo_type) {
      return res.status(400).json({ error: "photo_type is required." });
    }
    const updated = await DailyPhoto.findByIdAndUpdate(
      req.params.photoId,
      { $set: { photo_type: String(photo_type) } },
      { new: true, lean: true }
    );
    if (!updated) {
      return res.status(404).json({ error: "Photo entry not found." });
    }

    await recordAudit({
      req,
      action: "daily_photo_moved",
      module: "patient",
      mrd: updated.mrd,
      resourceId: String(updated._id),
      details: { photo_type },
    });

    return res.status(200).json({ photo: updated });
  } catch (err) {
    return next(err);
  }
});

// Rule C2: Patient medical documents cannot be deleted
router.delete("/:mrd/photos/:photoId", requireAuth, (_req, res) => {
  return res.status(403).json({
    error: "Patient clinical uploads are immutable and cannot be deleted.",
  });
});

// Rule C4: Ward transfer / bed change history with server-assigned changed_by
router.post("/:mrd/ward-history", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const body = req.body || {};
    const toWard = body.to_ward ?? body.new_ward;
    const toBed = body.to_bed ?? body.new_bed ?? "";
    const fromWard = body.from_ward ?? body.old_ward ?? "";
    const fromBed = body.from_bed ?? body.old_bed ?? "";

    if (!toWard) {
      return res.status(400).json({ error: "new_ward / to_ward is required." });
    }

    const entry = await WardHistory.create({
      mrd,
      old_ward: String(fromWard || ""),
      old_bed: String(fromBed || ""),
      new_ward: String(toWard),
      new_bed: String(toBed || ""),
      changed_by: req.user.email,
      changed_at: new Date(),
    });

    await Patient.updateOne(
      { mrd },
      { $set: { ward: String(toWard), bed_no: String(toBed || "") } }
    );

    await recordAudit({
      req,
      action: "ward_transfer_recorded",
      module: "patient",
      mrd,
      resourceId: String(entry._id),
      details: { old_ward: fromWard, new_ward: toWard, new_bed: toBed },
    });

    return res.status(201).json({ entry });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
