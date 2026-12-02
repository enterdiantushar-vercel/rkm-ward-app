const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const config = require("../config/env");
const { getDbStatus } = require("../config/db");
const { requireAuth, requireAdmin, getEffectiveRoles } = require("../middleware/auth");
const User = require("../models/User");
const Session = require("../models/Session");
const DoctorProfile = require("../models/DoctorProfile");
const { recordAudit, extractClientIp } = require("../services/auditService");
const { generateOtp, verifyOtpHash, sendOtpSms } = require("../services/otpService");
const { createSignedStorageUrl } = require("./storage");

const router = express.Router();

function serializeUser(userDoc, extra = {}) {
  const effectiveRoles = getEffectiveRoles(userDoc);
  return {
    id: String(userDoc._id),
    email: userDoc.email,
    fullName: userDoc.fullName,
    phone: userDoc.phone || "",
    avatarPath: userDoc.avatarPath || "",
    role: userDoc.role,
    roles: effectiveRoles,
    is_admin: Boolean(userDoc.is_admin || effectiveRoles.includes("admin")),
    designation: userDoc.designation || "",
    reg_no: userDoc.reg_no || "",
    isActive: userDoc.isActive !== false,
    ...extra,
  };
}

async function serializeUserWithAvatar(userDoc, extra = {}) {
  const base = serializeUser(userDoc, extra);
  let avatarUrl = null;
  if (base.avatarPath) {
    try {
      avatarUrl = await createSignedStorageUrl(base.avatarPath, null, 600);
    } catch (_e) {
      avatarUrl = null;
    }
  }
  return { ...base, avatarUrl };
}

function issueAccessToken({ userDoc, jti, otpVerified }) {
  return jwt.sign(
    {
      sub: String(userDoc._id),
      jti,
      email: userDoc.email,
      fullName: userDoc.fullName,
      role: userDoc.role,
      roles: getEffectiveRoles(userDoc),
      is_admin: Boolean(userDoc.is_admin),
      otpVerified: Boolean(otpVerified),
    },
    config.jwtSecret,
    { expiresIn: "1h" }
  );
}

function hashRefreshToken(rawToken) {
  return crypto
    .createHmac("sha256", config.jwtSecret)
    .update(String(rawToken))
    .digest("hex");
}

// POST /api/auth/login
router.post("/login", async (req, res, next) => {
  try {
    if (getDbStatus() !== "connected") {
      return res.status(503).json({ error: "Database unavailable. Please try again." });
    }

    const email = String((req.body && req.body.email) || "").trim().toLowerCase();
    const password = String((req.body && req.body.password) || "");

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required." });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    if (!user.isActive) {
      await recordAudit({
        req,
        userId: String(user._id),
        userEmail: user.email,
        action: "login_blocked_disabled",
        module: "auth",
      });
      return res.status(403).json({
        error: "This user account has been disabled by an administrator.",
        code: "ACCOUNT_DISABLED",
      });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      await recordAudit({
        req,
        userId: String(user._id),
        userEmail: user.email,
        action: "login_failed",
        module: "auth",
      });
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const jti = crypto.randomUUID();
    const rawRefreshToken = crypto.randomBytes(40).toString("hex");
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);

    await Session.create({
      jti,
      refreshTokenHash: hashRefreshToken(rawRefreshToken),
      userId: user._id,
      email: user.email,
      otpVerified: false,
      lastActivityAt: new Date(),
      expiresAt,
      ip: extractClientIp(req),
      userAgent: req.headers["user-agent"] || "",
    });

    const token = issueAccessToken({ userDoc: user, jti, otpVerified: false });

    await recordAudit({
      req,
      userId: String(user._id),
      userEmail: user.email,
      action: "login_success",
      module: "auth",
      resourceId: jti,
    });

    return res.status(200).json({
      token,
      refreshToken: rawRefreshToken,
      idleTimeoutMs: config.idleTimeoutMs,
      user: await serializeUserWithAvatar(user, { otpVerified: false }),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/refresh (Rule A3: Refresh active non-idle session token cleanly)
router.post("/refresh", async (req, res, next) => {
  try {
    const rawRefreshToken = String(req.body?.refreshToken || "").trim();
    if (!rawRefreshToken) {
      return res.status(400).json({ error: "refreshToken is required." });
    }

    const session = await Session.findOne({
      refreshTokenHash: hashRefreshToken(rawRefreshToken),
      revoked: false,
    });

    if (!session) {
      return res.status(401).json({ error: "Invalid or revoked refresh token." });
    }

    const now = Date.now();
    if (new Date(session.expiresAt).getTime() <= now) {
      session.revoked = true;
      session.revokedReason = "expired";
      await session.save();
      return res.status(401).json({ error: "Session expired. Please sign in again." });
    }

    if (now - new Date(session.lastActivityAt).getTime() > config.idleTimeoutMs) {
      session.revoked = true;
      session.revokedReason = "idle_timeout_30m";
      await session.save();
      return res.status(401).json({ error: "Session timed out after 30 minutes of inactivity." });
    }

    const user = await User.findById(session.userId);
    if (!user || !user.isActive) {
      session.revoked = true;
      session.revokedReason = "user_disabled";
      await session.save();
      return res.status(401).json({ error: "User account is disabled." });
    }

    const nextRefreshToken = crypto.randomBytes(40).toString("hex");
    session.refreshTokenHash = hashRefreshToken(nextRefreshToken);
    session.lastActivityAt = new Date();
    await session.save();

    const token = issueAccessToken({
      userDoc: user,
      jti: session.jti,
      otpVerified: session.otpVerified,
    });

    return res.status(200).json({
      token,
      refreshToken: nextRefreshToken,
      idleTimeoutMs: config.idleTimeoutMs,
      user: serializeUser(user, { otpVerified: session.otpVerified }),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout (Rule A4: Server-side session revocation)
router.post("/logout", requireAuth, async (req, res, next) => {
  try {
    if (req.sessionDoc) {
      req.sessionDoc.revoked = true;
      req.sessionDoc.revokedReason = "user_logout";
      await req.sessionDoc.save();
    } else if (req.user?.jti) {
      await Session.updateOne(
        { jti: req.user.jti },
        { $set: { revoked: true, revokedReason: "user_logout" } }
      );
    }

    await recordAudit({
      req,
      action: "logout",
      module: "auth",
      resourceId: req.user?.jti || "",
    });

    return res.status(200).json({ ok: true, message: "Session terminated." });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id).select("-passwordHash").lean();
    if (!user) {
      return res.status(404).json({ error: "User not found." });
    }
    const profile = await DoctorProfile.findOne({ user_id: req.user.id }).lean();
    return res.status(200).json({
      user: await serializeUserWithAvatar(user, { otpVerified: req.user.otpVerified }),
      profile: profile || null,
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/auth/profile (Any logged-in user can update their name & profile image)
router.put("/profile", requireAuth, async (req, res, next) => {
  try {
    const { fullName, avatarPath } = req.body || {};
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ error: "User not found." });
    }

    if (typeof fullName === "string" && fullName.trim()) {
      user.fullName = fullName.trim();
    }
    if (typeof avatarPath === "string") {
      user.avatarPath = avatarPath.trim();
    }
    await user.save();

    if (user.fullName) {
      await DoctorProfile.updateOne(
        { user_id: String(user._id) },
        { $set: { full_name: user.fullName } }
      );
    }

    await recordAudit({
      req,
      action: "user_profile_updated",
      module: "auth",
      resourceId: String(user._id),
    });

    return res.status(200).json({
      user: await serializeUserWithAvatar(user, { otpVerified: req.user.otpVerified }),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/send-otp (Rule M3: Indian DLT SMS OTP with non-DLT dev fallback)
router.post("/send-otp", requireAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ error: "User not active." });
    }

    const phone = String(req.body?.phone || user.phone || "").trim();
    if (!phone) {
      return res.status(400).json({
        error: "Phone number is required to receive OTP. Please update your mobile number.",
      });
    }

    if (phone !== user.phone) {
      user.phone = phone;
    }

    const { code, hash, expiresAt } = generateOtp();
    user.otpCodeHash = hash;
    user.otpExpiresAt = expiresAt;
    await user.save();

    const delivery = await sendOtpSms({
      phone,
      code,
      fullName: user.fullName,
    });

    await recordAudit({
      req,
      action: "otp_sent",
      module: "auth",
      details: { channel: delivery.channel, maskedPhone: delivery.maskedPhone },
    });

    return res.status(200).json({
      ok: true,
      channel: delivery.channel,
      maskedPhone: delivery.maskedPhone,
      devOtp: delivery.devOtp,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/verify-otp
router.post("/verify-otp", requireAuth, async (req, res, next) => {
  try {
    const code = String(req.body?.otp || req.body?.code || "").trim();
    if (!code) {
      return res.status(400).json({ error: "OTP code is required." });
    }

    const user = await User.findById(req.user.id);
    if (!user || !verifyOtpHash(code, user.otpCodeHash, user.otpExpiresAt)) {
      await recordAudit({
        req,
        action: "otp_verify_failed",
        module: "auth",
      });
      return res.status(400).json({ error: "Invalid or expired OTP code." });
    }

    user.otpCodeHash = null;
    user.otpExpiresAt = null;
    await user.save();

    if (req.sessionDoc) {
      req.sessionDoc.otpVerified = true;
      req.sessionDoc.lastActivityAt = new Date();
      await req.sessionDoc.save();
    }

    const token = req.user.jti
      ? issueAccessToken({ userDoc: user, jti: req.user.jti, otpVerified: true })
      : null;

    await recordAudit({
      req,
      action: "otp_verified",
      module: "auth",
    });

    return res.status(200).json({
      ok: true,
      otpVerified: true,
      token,
      user: serializeUser(user, { otpVerified: true }),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/register (Rule B1: Admin only)
router.post("/register", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const {
      email,
      password,
      fullName,
      phone,
      avatarPath,
      role,
      roles,
      is_admin,
      designation,
      reg_no,
    } = req.body || {};

    if (!email || !password || !fullName) {
      return res.status(400).json({ error: "email, password, and fullName are required." });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ error: "A user with this email already exists." });
    }

    const validSet = new Set(User.VALID_ROLES || ["admin", "doctor", "nurse", "medical_coordinator"]);
    const roleList = Array.isArray(roles)
      ? roles.filter((r) => validSet.has(r))
      : role && validSet.has(role)
        ? [role]
        : ["doctor"];

    if (is_admin && !roleList.includes("admin")) {
      roleList.push("admin");
    }

    const primaryRole = roleList[0] || "doctor";
    const passwordHash = await bcrypt.hash(String(password), 10);

    const created = await User.create({
      email: normalizedEmail,
      passwordHash,
      fullName: String(fullName).trim(),
      phone: String(phone || "").trim(),
      avatarPath: String(avatarPath || "").trim(),
      role: primaryRole,
      roles: roleList,
      is_admin: Boolean(is_admin || roleList.includes("admin")),
      designation: designation || "",
      reg_no: reg_no || "",
      isActive: true,
    });

    await recordAudit({
      req,
      action: "user_created",
      module: "admin",
      resourceId: String(created._id),
      details: { targetEmail: created.email, roles: created.roles },
    });

    return res.status(201).json({
      user: serializeUser(created),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
