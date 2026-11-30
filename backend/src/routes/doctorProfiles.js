const express = require("express");
const { requireAuth } = require("../middleware/auth");
const DoctorProfile = require("../models/DoctorProfile");
const User = require("../models/User");
const { recordAudit } = require("../services/auditService");
const { createSignedStorageUrl } = require("./storage");

const router = express.Router();

async function attachSignedSignatureUrls(profile) {
  if (!profile) return null;
  let signatureUrl = null;
  let stampUrl = null;

  if (profile.signature_path) {
    try {
      signatureUrl = await createSignedStorageUrl(profile.signature_path, null, 300);
    } catch (_e) {
      signatureUrl = null;
    }
  }
  if (profile.stamp_path) {
    try {
      stampUrl = await createSignedStorageUrl(profile.stamp_path, null, 300);
    } catch (_e) {
      stampUrl = null;
    }
  }
  return { ...profile, signatureUrl, stampUrl };
}

// GET /api/doctor-profiles/me
router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const profile = await DoctorProfile.findOne({ user_id: req.user.id }).lean();
    const enriched = await attachSignedSignatureUrls(profile);
    return res.status(200).json({ profile: enriched });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/doctor-profiles/me (Rules B3 & C5: Doctor edits own profile; CANNOT self-approve)
router.put("/me", requireAuth, async (req, res, next) => {
  try {
    const { full_name, designation, reg_no, signature_path, stamp_path } = req.body || {};
    const existing = await DoctorProfile.findOne({ user_id: req.user.id });

    const nextFullName = String(full_name || existing?.full_name || req.user.fullName || "").trim();
    const nextDesignation = String(designation ?? existing?.designation ?? req.user.designation ?? "").trim();
    const nextRegNo = String(reg_no ?? existing?.reg_no ?? req.user.reg_no ?? "").trim();
    const nextSignaturePath = String(signature_path ?? existing?.signature_path ?? "").trim();
    const nextStampPath = String(stamp_path ?? existing?.stamp_path ?? "").trim();

    if (!nextFullName) {
      return res.status(400).json({ error: "full_name is required." });
    }

    // Rule C5: Only own user_id allowed; if signature changed by non-admin, require re-approval
    const signatureChanged = existing && existing.signature_path && nextSignaturePath !== existing.signature_path;
    const isAdminUser = Boolean(req.user.is_admin);

    const updated = await DoctorProfile.findOneAndUpdate(
      { user_id: req.user.id },
      {
        $set: {
          user_id: req.user.id,
          email: req.user.email,
          full_name: nextFullName,
          designation: nextDesignation,
          reg_no: nextRegNo,
          signature_path: nextSignaturePath,
          stamp_path: nextStampPath,
          approved: isAdminUser
            ? existing?.approved ?? true
            : signatureChanged
              ? false
              : existing?.approved ?? false,
          approved_by: isAdminUser && existing?.approved === undefined ? req.user.email : existing?.approved_by ?? null,
          approved_at: isAdminUser && existing?.approved === undefined ? new Date() : existing?.approved_at ?? null,
        },
      },
      { upsert: true, new: true, lean: true }
    );

    await User.updateOne(
      { _id: req.user.id },
      {
        $set: {
          fullName: nextFullName,
          designation: nextDesignation,
          reg_no: nextRegNo,
        },
      }
    );

    await recordAudit({
      req,
      action: "doctor_profile_updated",
      module: "doctor_profiles",
      resourceId: req.user.id,
      details: { signatureChanged: Boolean(signatureChanged) },
    });

    const enriched = await attachSignedSignatureUrls(updated);
    return res.status(200).json({ profile: enriched });
  } catch (err) {
    return next(err);
  }
});

// GET /api/doctor-profiles/approved (for authorized display of approved clinician profiles)
router.get("/approved", requireAuth, async (req, res, next) => {
  try {
    const profiles = await DoctorProfile.find({ approved: true }).sort({ full_name: 1 }).lean();
    const enriched = await Promise.all(profiles.map(attachSignedSignatureUrls));
    return res.status(200).json({ profiles: enriched });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
