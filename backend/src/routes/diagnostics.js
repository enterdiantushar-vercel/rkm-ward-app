const express = require("express");
const { requireAuth, requireModuleAccess } = require("../middleware/auth");
const DiagnosticReport = require("../models/DiagnosticReport");
const DoctorProfile = require("../models/DoctorProfile");
const { recordAudit } = require("../services/auditService");
const { createSignedStorageUrl } = require("./storage");

const router = express.Router();

router.use(requireAuth, requireModuleAccess("diagnostic"));

// GET /api/diagnostics
router.get("/", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.mrd) filter.mrd = String(req.query.mrd).trim();
    if (req.query.report_type) filter.report_type = String(req.query.report_type).trim();

    const reports = await DiagnosticReport.find(filter).sort({ createdAt: -1 }).limit(200).lean();

    const enriched = await Promise.all(
      reports.map(async (r) => {
        let attachmentSignedUrl = null;
        if (r.attachment_key) {
          try {
            attachmentSignedUrl = await createSignedStorageUrl(r.attachment_key, null, 300);
          } catch (_e) {
            attachmentSignedUrl = null;
          }
        }
        return { ...r, attachmentSignedUrl };
      })
    );

    if (req.query.mrd) {
      await recordAudit({
        req,
        action: "diagnostic_reports_viewed",
        module: "diagnostic",
        mrd: String(req.query.mrd),
      });
    }

    return res.status(200).json({ reports: enriched });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diagnostics
router.post("/", async (req, res, next) => {
  try {
    const { mrd, report_type, title, findings, attachment_key } = req.body || {};
    if (!mrd || !title) {
      return res.status(400).json({ error: "mrd and title are required." });
    }

    const created = await DiagnosticReport.create({
      mrd: String(mrd).trim(),
      report_type: ["lab", "xray", "imaging", "other"].includes(report_type) ? report_type : "lab",
      title: String(title).trim(),
      findings: String(findings || ""),
      attachment_key: String(attachment_key || ""),
      created_by: req.user.email,
      signed: false,
    });

    await recordAudit({
      req,
      action: "diagnostic_report_created",
      module: "diagnostic",
      mrd: created.mrd,
      resourceId: String(created._id),
      details: { report_type: created.report_type, title: created.title },
    });

    return res.status(201).json({ report: created });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diagnostics/:id/sign (Rule D-3: Doctor / X-ray reporter signs & locks report permanently)
router.post("/:id/sign", async (req, res, next) => {
  try {
    const report = await DiagnosticReport.findById(req.params.id);
    if (!report) {
      return res.status(404).json({ error: "Diagnostic report not found." });
    }
    if (report.signed) {
      return res.status(409).json({
        error: "This diagnostic report is already signed and immutable. Use /correct to issue an addendum.",
      });
    }

    const roles = req.user.roles || [];
    const canSign =
      req.user.is_admin || roles.includes("doctor") || roles.includes("xray_staff");
    if (!canSign) {
      return res.status(403).json({
        error: "Only doctors or authorized X-ray/imaging specialists can sign diagnostic reports.",
      });
    }

    if (!req.user.is_admin) {
      const profile = await DoctorProfile.findOne({ user_id: req.user.id }).lean();
      if (!profile || !profile.approved) {
        return res.status(403).json({
          error: "Your clinician signature profile must be approved by an administrator before signing.",
          code: "SIGNATURE_NOT_APPROVED",
        });
      }
    }

    report.signed = true;
    report.signed_by = req.user.fullName || req.user.email;
    report.signed_at = new Date();
    await report.save();

    await recordAudit({
      req,
      action: "diagnostic_report_signed",
      module: "diagnostic",
      mrd: report.mrd,
      resourceId: String(report._id),
      details: { signed_by: report.signed_by },
    });

    return res.status(200).json({ report });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diagnostics/:id/correct (Rule D-4: Corrections create a NEW immutable record linked via corrected_from_id)
router.post("/:id/correct", async (req, res, next) => {
  try {
    const original = await DiagnosticReport.findById(req.params.id).lean();
    if (!original) {
      return res.status(404).json({ error: "Original diagnostic report not found." });
    }

    const { title, findings, attachment_key, sign_now } = req.body || {};
    const addendum = await DiagnosticReport.create({
      mrd: original.mrd,
      report_type: original.report_type,
      title: String(title || `${original.title} (Correction)`).trim(),
      findings: String(findings ?? original.findings),
      attachment_key: String(attachment_key ?? original.attachment_key),
      created_by: req.user.email,
      corrected_from_id: original._id,
      signed: Boolean(sign_now),
      signed_by: sign_now ? req.user.fullName || req.user.email : null,
      signed_at: sign_now ? new Date() : null,
    });

    await recordAudit({
      req,
      action: "diagnostic_report_corrected",
      module: "diagnostic",
      mrd: addendum.mrd,
      resourceId: String(addendum._id),
      details: { corrected_from_id: String(original._id) },
    });

    return res.status(201).json({ report: addendum });
  } catch (err) {
    return next(err);
  }
});

// Block direct edits to signed diagnostic reports & block all deletes (Rule C2 / D-3)
router.put("/:id", async (req, res, next) => {
  try {
    const report = await DiagnosticReport.findById(req.params.id);
    if (!report) return res.status(404).json({ error: "Diagnostic report not found." });
    if (report.signed) {
      return res.status(403).json({
        error: "Signed diagnostic reports are immutable. Create a correction entry instead.",
      });
    }
    const { title, findings, attachment_key } = req.body || {};
    if (typeof title === "string" && title.trim()) report.title = title.trim();
    if (typeof findings === "string") report.findings = findings;
    if (typeof attachment_key === "string") report.attachment_key = attachment_key;
    await report.save();

    await recordAudit({
      req,
      action: "diagnostic_report_draft_updated",
      module: "diagnostic",
      mrd: report.mrd,
      resourceId: String(report._id),
    });

    return res.status(200).json({ report });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", (_req, res) => {
  return res.status(403).json({
    error: "Medical diagnostic reports cannot be deleted. Issue a correction entry instead.",
  });
});

module.exports = router;
