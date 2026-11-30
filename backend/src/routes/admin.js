const express = require("express");
const { requireAuth, requireAdmin } = require("../middleware/auth");
const User = require("../models/User");
const Session = require("../models/Session");
const DoctorProfile = require("../models/DoctorProfile");
const RolePolicy = require("../models/RolePolicy");
const AuditLog = require("../models/AuditLog");
const Patient = require("../models/Patient");
const DailyPhoto = require("../models/DailyPhoto");
const WardHistory = require("../models/WardHistory");
const ClinicalChart = require("../models/ClinicalChart");
const DiagnosticReport = require("../models/DiagnosticReport");
const StaffRole = require("../models/StaffRole");
const { recordAudit } = require("../services/auditService");

const router = express.Router();

router.use(requireAuth, requireAdmin);

// GET /api/admin/users
router.get("/users", async (_req, res, next) => {
  try {
    const [users, profiles] = await Promise.all([
      User.find({}).select("-passwordHash -otpCodeHash -otpExpiresAt").sort({ createdAt: -1 }).lean(),
      DoctorProfile.find({}).lean(),
    ]);
    const profileMap = new Map(profiles.map((p) => [String(p.user_id), p]));

    const enriched = users.map((u) => ({
      ...u,
      id: String(u._id),
      doctorProfile: profileMap.get(String(u._id)) || null,
    }));

    return res.status(200).json({ users: enriched });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/users/:id (Rules B1, M4: Manage roles & enable/disable user immediately)
router.patch("/users/:id", async (req, res, next) => {
  try {
    const targetId = req.params.id;
    const { isActive, roles, role, is_admin, phone, fullName, designation, reg_no } = req.body || {};

    const target = await User.findById(targetId);
    if (!target) {
      return res.status(404).json({ error: "User not found." });
    }

    // Prevent an admin from disabling their own active admin session accidentally
    if (String(target._id) === req.user.id && isActive === false) {
      return res.status(400).json({ error: "You cannot disable your own active administrator account." });
    }

    const validRoles = new Set(User.VALID_ROLES || ["admin", "doctor", "nurse", "ward_staff", "lab_staff", "xray_staff", "staff"]);
    if (Array.isArray(roles)) {
      const filtered = roles.filter((r) => validRoles.has(r));
      if (filtered.length > 0) {
        target.roles = filtered;
        target.role = filtered[0];
      }
    } else if (role && validRoles.has(role)) {
      target.role = role;
      if (!target.roles.includes(role)) {
        target.roles = [role, ...target.roles];
      }
    }

    if (typeof is_admin === "boolean") {
      target.is_admin = is_admin;
      if (is_admin && !target.roles.includes("admin")) {
        target.roles.push("admin");
      } else if (!is_admin) {
        target.roles = target.roles.filter((r) => r !== "admin");
        if (target.role === "admin") target.role = target.roles[0] || "doctor";
      }
    }

    if (typeof phone === "string") target.phone = phone.trim();
    if (typeof fullName === "string" && fullName.trim()) target.fullName = fullName.trim();
    if (typeof designation === "string") target.designation = designation.trim();
    if (typeof reg_no === "string") target.reg_no = reg_no.trim();
    if (typeof isActive === "boolean") target.isActive = isActive;

    await target.save();

    // Rule M4: Revoke all active sessions immediately when a user is disabled
    if (isActive === false) {
      await Session.updateMany(
        { userId: target._id, revoked: false },
        { $set: { revoked: true, revokedReason: "admin_disabled_user" } }
      );
    }

    await recordAudit({
      req,
      action: isActive === false ? "user_disabled" : "user_updated",
      module: "admin",
      resourceId: String(target._id),
      details: {
        targetEmail: target.email,
        isActive: target.isActive,
        roles: target.roles,
        is_admin: target.is_admin,
      },
    });

    return res.status(200).json({
      user: {
        id: String(target._id),
        email: target.email,
        fullName: target.fullName,
        phone: target.phone,
        role: target.role,
        roles: target.roles,
        is_admin: target.is_admin,
        designation: target.designation,
        reg_no: target.reg_no,
        isActive: target.isActive,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/doctor-profiles
router.get("/doctor-profiles", async (_req, res, next) => {
  try {
    const profiles = await DoctorProfile.find({}).sort({ updatedAt: -1 }).lean();
    return res.status(200).json({ profiles });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/doctor-profiles/:userId/approve (Rule B3 & C5: Admin-only signature approval)
router.patch("/doctor-profiles/:userId/approve", async (req, res, next) => {
  try {
    const { userId } = req.params;
    const approved = req.body?.approved !== false;

    const profile = await DoctorProfile.findOneAndUpdate(
      { user_id: userId },
      {
        $set: {
          approved,
          approved_by: approved ? req.user.email : null,
          approved_at: approved ? new Date() : null,
        },
      },
      { new: true, lean: true }
    );

    if (!profile) {
      return res.status(404).json({ error: "Doctor profile not found." });
    }

    await recordAudit({
      req,
      action: approved ? "doctor_profile_approved" : "doctor_profile_revoked",
      module: "admin",
      resourceId: userId,
      details: { targetEmail: profile.email, approved },
    });

    return res.status(200).json({ profile });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/policies (Rules P3 & M1)
router.get("/policies", async (_req, res, next) => {
  try {
    const policies = await RolePolicy.find({}).sort({ module: 1 }).lean();
    return res.status(200).json({ policies });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/admin/policies/:module
router.put("/policies/:module", async (req, res, next) => {
  try {
    const moduleName = String(req.params.module || "").trim().toLowerCase();
    if (!["ward", "patient", "diagnostic"].includes(moduleName)) {
      return res.status(400).json({ error: "Invalid module name. Expected ward, patient, or diagnostic." });
    }

    const { allowedRoles, requireOtp, requireCompleteProfile } = req.body || {};
    const validSet = new Set(User.VALID_ROLES || ["admin", "doctor", "nurse", "ward_staff", "lab_staff", "xray_staff", "staff"]);
    const sanitizedRoles = Array.isArray(allowedRoles)
      ? allowedRoles.filter((r) => validSet.has(r))
      : [];

    const policy = await RolePolicy.findOneAndUpdate(
      { module: moduleName },
      {
        $set: {
          module: moduleName,
          allowedRoles: sanitizedRoles,
          requireOtp: Boolean(requireOtp),
          requireCompleteProfile: Boolean(requireCompleteProfile),
        },
      },
      { upsert: true, new: true, lean: true }
    );

    await recordAudit({
      req,
      action: "role_policy_updated",
      module: "admin",
      resourceId: moduleName,
      details: policy,
    });

    return res.status(200).json({ policy });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/sessions
router.get("/sessions", async (_req, res, next) => {
  try {
    const sessions = await Session.find({ revoked: false })
      .sort({ lastActivityAt: -1 })
      .limit(100)
      .select("-refreshTokenHash")
      .lean();
    return res.status(200).json({ sessions });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/sessions/:jti/revoke
router.post("/sessions/:jti/revoke", async (req, res, next) => {
  try {
    const updated = await Session.findOneAndUpdate(
      { jti: req.params.jti },
      { $set: { revoked: true, revokedReason: "admin_revoked" } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ error: "Session not found." });
    }
    await recordAudit({
      req,
      action: "session_revoked_by_admin",
      module: "admin",
      resourceId: req.params.jti,
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/audit-logs (Rule E2 & M2)
router.get("/audit-logs", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.module) filter.module = String(req.query.module);
    if (req.query.mrd) filter.mrd = String(req.query.mrd);
    if (req.query.action) filter.action = String(req.query.action);

    const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 500);
    const logs = await AuditLog.find(filter).sort({ timestamp: -1 }).limit(limit).lean();
    return res.status(200).json({ logs });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/backup-export (Rule E3: Full MongoDB JSON snapshot backup download)
router.get("/backup-export", async (req, res, next) => {
  try {
    const [
      users,
      patients,
      dailyPhotos,
      wardHistories,
      clinicalCharts,
      diagnosticReports,
      doctorProfiles,
      rolePolicies,
      staffRoles,
      auditLogs,
    ] = await Promise.all([
      User.find({}).select("-passwordHash -otpCodeHash -otpExpiresAt").lean(),
      Patient.find({}).lean(),
      DailyPhoto.find({}).lean(),
      WardHistory.find({}).lean(),
      ClinicalChart.find({}).lean(),
      DiagnosticReport.find({}).lean(),
      DoctorProfile.find({}).lean(),
      RolePolicy.find({}).lean(),
      StaffRole.find({}).lean(),
      AuditLog.find({}).sort({ timestamp: -1 }).limit(2000).lean(),
    ]);

    const snapshot = {
      exportedAt: new Date().toISOString(),
      exportedBy: req.user.email,
      counts: {
        users: users.length,
        patients: patients.length,
        daily_photos: dailyPhotos.length,
        ward_histories: wardHistories.length,
        clinical_charts: clinicalCharts.length,
        diagnostic_reports: diagnosticReports.length,
        doctor_profiles: doctorProfiles.length,
        role_policies: rolePolicies.length,
        staff_roles: staffRoles.length,
        audit_logs: auditLogs.length,
      },
      data: {
        users,
        patients,
        daily_photos: dailyPhotos,
        ward_histories: wardHistories,
        clinical_charts: clinicalCharts,
        diagnostic_reports: diagnosticReports,
        doctor_profiles: doctorProfiles,
        role_policies: rolePolicies,
        staff_roles: staffRoles,
        audit_logs: auditLogs,
      },
    };

    await recordAudit({
      req,
      action: "database_backup_exported",
      module: "admin",
      details: snapshot.counts,
    });

    const filename = `rkmsp-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.status(200).send(JSON.stringify(snapshot, null, 2));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
