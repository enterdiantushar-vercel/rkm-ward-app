const express = require("express");
const { requireAuth, requireModuleAccess } = require("../middleware/auth");
const { getDbStatus } = require("../config/db");
const Patient = require("../models/Patient");
const DailyPhoto = require("../models/DailyPhoto");
const WardHistory = require("../models/WardHistory");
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

// Sync / upsert patient data into MongoDB with backend demographic lock (Rule C1)
router.post("/sync", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ synced: false });
    }
    const payload = { ...(req.body || {}) };
    if (!payload.mrd) return res.status(400).json({ error: "mrd required" });

    const mrd = String(payload.mrd).trim();
    const existing = await Patient.findOne({ mrd }).lean();

    if (existing && !req.user.is_admin) {
      const violatedFields = [];
      for (const field of LOCKED_DEMOGRAPHIC_FIELDS) {
        const currentVal = existing[field];
        const incomingVal = payload[field];
        if (
          currentVal !== null &&
          currentVal !== undefined &&
          String(currentVal).trim() !== "" &&
          incomingVal !== undefined &&
          String(incomingVal).trim() !== String(currentVal).trim()
        ) {
          violatedFields.push(field);
        }
      }

      if (violatedFields.length > 0) {
        return res.status(403).json({
          error: `Demographic fields (${violatedFields.join(", ")}) are locked after admission. Only an administrator can modify patient identity records.`,
          code: "DEMOGRAPHIC_LOCKED",
          lockedFields: violatedFields,
        });
      }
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

router.get("/", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ patients: [] });
    }
    const filter = {};
    if (req.query.mrd) filter.mrd = String(req.query.mrd).trim();
    const patients = await Patient.find(filter).sort({ is_discharged: 1, name: 1 }).lean();
    return res.status(200).json({ patients });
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
      uploaded_by: req.user.email, // Rule C3: always server-assigned from session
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

// List daily photos for an MRD on a date with fresh short-lived signed URLs (Rule D1)
router.get("/:mrd/photos", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const filter = { mrd };
    if (req.query.date) filter.photo_date = String(req.query.date);

    const photos = await DailyPhoto.find(filter).sort({ createdAt: -1 }).lean();
    const enriched = await Promise.all(
      photos.map(async (p) => {
        let signedUrl = null;
        if (p.photo_url && !String(p.photo_url).startsWith("http")) {
          try {
            signedUrl = await createSignedStorageUrl(p.photo_url, null, 300);
          } catch (_e) {
            signedUrl = null;
          }
        }
        return { ...p, signedUrl };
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

// Rule C2: Patient medical documents cannot be deleted
router.delete("/:mrd/photos/:photoId", requireAuth, (_req, res) => {
  return res.status(403).json({
    error: "Patient clinical uploads are immutable and cannot be deleted.",
  });
});

// Rule C4: Ward transfer / bed change history with server-assigned marked_by
router.post("/:mrd/ward-history", requireAuth, requireModuleAccess("patient"), async (req, res, next) => {
  try {
    const mrd = String(req.params.mrd).trim();
    const { from_ward, from_bed, to_ward, to_bed, effective_date } = req.body || {};
    if (!to_ward || !effective_date) {
      return res.status(400).json({ error: "to_ward and effective_date are required." });
    }

    const entry = await WardHistory.create({
      mrd,
      from_ward: from_ward || null,
      from_bed: from_bed || null,
      to_ward: String(to_ward),
      to_bed: String(to_bed || ""),
      effective_date: String(effective_date),
      marked_by: req.user.email, // Rule C4: always server-assigned
    });

    await Patient.updateOne(
      { mrd },
      { $set: { ward: String(to_ward), bed_no: String(to_bed || "") } }
    );

    await recordAudit({
      req,
      action: "ward_transfer_recorded",
      module: "patient",
      mrd,
      resourceId: String(entry._id),
      details: { from_ward, to_ward, to_bed, effective_date },
    });

    return res.status(201).json({ entry });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
