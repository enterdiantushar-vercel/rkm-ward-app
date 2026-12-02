const express = require("express");
const { requireAuth, requireModuleAccess } = require("../middleware/auth");
const { getDbStatus } = require("../config/db");
const ClinicalChart = require("../models/ClinicalChart");
const DailyPhoto = require("../models/DailyPhoto");
const Patient = require("../models/Patient");
const { isR2Configured } = require("../services/r2Service");
const { recordAudit } = require("../services/auditService");
const { createSignedStorageUrl } = require("./storage");

const router = express.Router();

// Rules W1 & C2: Ward module access & immutable clinical round notes
router.post("/", requireAuth, requireModuleAccess("ward"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ savedToMongo: false, reason: "MongoDB disconnected" });
    }

    const {
      mrd,
      chart_date,
      chart_type,
      data,
      raw_dictation,
      signed_by,
      pdf_storage_path,
      storage_provider,
      corrected_from_id,
    } = req.body || {};

    if (!mrd || !chart_date) {
      return res.status(400).json({ error: "mrd and chart_date are required" });
    }

    // Rule W2: Only clinical roles (doctor, nurse, ward_staff, admin) may sign charts
    if (signed_by) {
      const roles = req.user.roles || [];
      const canSign =
        req.user.is_admin ||
        roles.includes("doctor") ||
        roles.includes("nurse") ||
        roles.includes("ward_staff");
      if (!canSign) {
        return res.status(403).json({
          error: "Only doctors, nurses, or ward clinicians can sign clinical round charts.",
        });
      }
    }

    let validCorrectedFrom = null;
    if (corrected_from_id) {
      const parent = await ClinicalChart.findById(corrected_from_id).lean();
      if (!parent) {
        return res.status(404).json({ error: "Referenced chart for correction was not found." });
      }
      validCorrectedFrom = parent._id;
    }

    const resolvedProvider =
      storage_provider === "r2" || storage_provider === "supabase"
        ? storage_provider
        : isR2Configured()
          ? "r2"
          : "supabase";

    const doc = await ClinicalChart.create({
      mrd: String(mrd).trim(),
      chart_date: String(chart_date).trim(),
      chart_type: chart_type === "adult" ? "adult" : "nicu",
      data: data || {},
      raw_dictation: raw_dictation || "",
      signed_by: signed_by ? req.user.fullName || String(signed_by) : null,
      author_email: req.user.email || "",
      pdf_storage_path: pdf_storage_path || "",
      storage_provider: resolvedProvider,
      corrected_from_id: validCorrectedFrom,
    });

    if (pdf_storage_path) {
      await DailyPhoto.create({
        mrd: String(mrd).trim(),
        photo_date: String(chart_date).trim(),
        photo_type: "IPD Chart",
        photo_url: pdf_storage_path,
        file_type: "pdf",
        geo_location: "",
        uploaded_by: req.user.email || "",
        uploaded_at: new Date(),
      });
    }

    if (data && data.current_weight && String(data.current_weight).trim()) {
      const cleanWt = String(data.current_weight).trim();
      await Patient.updateOne(
        { mrd: String(mrd).trim() },
        {
          $set: { current_weight: cleanWt },
          $push: {
            weight_history: {
              weight: cleanWt,
              recorded_by: req.user.email || "",
              recorded_at: new Date(),
            },
          },
        }
      );
    }

    await recordAudit({
      req,
      action: validCorrectedFrom ? "clinical_chart_corrected" : "clinical_chart_created",
      module: "ward",
      mrd: String(mrd),
      resourceId: String(doc._id),
      details: {
        chart_date,
        chart_type: doc.chart_type,
        signed: Boolean(doc.signed_by),
        storage_provider: resolvedProvider,
        corrected_from_id: validCorrectedFrom ? String(validCorrectedFrom) : null,
      },
    });

    return res.status(201).json({
      savedToMongo: true,
      id: doc._id,
      chart: doc,
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/:mrd", requireAuth, requireModuleAccess("ward"), async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(200).json({ charts: [] });
    }
    const mrd = String(req.params.mrd).trim();
    const charts = await ClinicalChart.find({ mrd }).sort({ createdAt: -1 }).limit(50).lean();

    const enriched = await Promise.all(
      charts.map(async (c) => {
        let signedPdfUrl = null;
        if (c.pdf_storage_path) {
          try {
            signedPdfUrl = await createSignedStorageUrl(c.pdf_storage_path, c.storage_provider, 300);
          } catch (_e) {
            signedPdfUrl = null;
          }
        }
        return { ...c, signedPdfUrl };
      })
    );

    await recordAudit({
      req,
      action: "clinical_charts_viewed",
      module: "ward",
      mrd,
      details: { count: enriched.length },
    });

    return res.status(200).json({ charts: enriched });
  } catch (err) {
    return next(err);
  }
});

// Rules C2 & W5: Saved clinical round charts are immutable — edits & deletes strictly blocked
router.put("/:id", requireAuth, (_req, res) => {
  return res.status(403).json({
    error: "Clinical charts are immutable once saved. Submit a new correction entry linked via corrected_from_id.",
  });
});

router.patch("/:id", requireAuth, (_req, res) => {
  return res.status(403).json({
    error: "Clinical charts are immutable once saved. Submit a new correction entry linked via corrected_from_id.",
  });
});

router.delete("/:id", requireAuth, (_req, res) => {
  return res.status(403).json({
    error: "Clinical charts cannot be deleted for medical-legal audit compliance.",
  });
});

module.exports = router;
