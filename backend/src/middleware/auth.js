const jwt = require("jsonwebtoken");
const config = require("../config/env");
const User = require("../models/User");
const Session = require("../models/Session");
const RolePolicy = require("../models/RolePolicy");
const DoctorProfile = require("../models/DoctorProfile");

/**
 * Normalizes effective role array from a user document (supports single role, multi-roles, and is_admin).
 */
function getEffectiveRoles(user) {
  const roleSet = new Set(Array.isArray(user?.roles) ? user.roles : []);
  if (user?.role) roleSet.add(user.role);
  if (user?.is_admin) roleSet.add("admin");
  return Array.from(roleSet);
}

/**
 * Rule A3, A5, M4: Verifies JWT + active MongoDB Session (30-min idle timeout, not revoked)
 * and confirms the user account is still active in MongoDB.
 */
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Missing or invalid Authorization header." });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ error: "Empty bearer token." });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, config.jwtSecret);
    } catch (_err) {
      return res.status(401).json({ error: "Unauthorized: invalid or expired session token." });
    }

    const userId = decoded.sub || decoded.id;
    const user = await User.findById(userId).select("-passwordHash").lean();
    if (!user || !user.isActive) {
      return res.status(401).json({
        error: "Account is disabled or does not exist. Please contact an administrator.",
        code: "ACCOUNT_DISABLED",
      });
    }

    let otpVerified = Boolean(decoded.otpVerified);
    let session = null;

    if (decoded.jti) {
      session = await Session.findOne({ jti: decoded.jti });
      if (!session || session.revoked) {
        return res.status(401).json({
          error: "Session has been logged out or revoked. Please sign in again.",
          code: "SESSION_REVOKED",
        });
      }

      const now = Date.now();
      if (new Date(session.expiresAt).getTime() <= now) {
        session.revoked = true;
        session.revokedReason = "expired";
        await session.save();
        return res.status(401).json({
          error: "Session expired. Please sign in again.",
          code: "SESSION_EXPIRED",
        });
      }

      const idleMs = now - new Date(session.lastActivityAt).getTime();
      if (idleMs > config.idleTimeoutMs) {
        session.revoked = true;
        session.revokedReason = "idle_timeout_30m";
        await session.save();
        return res.status(401).json({
          error: "Session timed out after 30 minutes of inactivity. Please sign in again.",
          code: "SESSION_IDLE_TIMEOUT",
        });
      }

      session.lastActivityAt = new Date();
      await session.save();
      otpVerified = Boolean(session.otpVerified);
    }

    const effectiveRoles = getEffectiveRoles(user);
    req.user = {
      id: String(user._id),
      sub: String(user._id),
      email: user.email,
      fullName: user.fullName,
      phone: user.phone || "",
      role: user.role,
      roles: effectiveRoles,
      is_admin: Boolean(user.is_admin || effectiveRoles.includes("admin")),
      designation: user.designation || "",
      reg_no: user.reg_no || "",
      jti: decoded.jti || null,
      otpVerified,
    };
    req.sessionDoc = session;

    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Rule B1: Admin-only endpoint guard.
 */
function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) {
    return res.status(403).json({ error: "Administrator privileges required." });
  }
  return next();
}

/**
 * Rules P3, M1, W1, D-1: Database-driven RolePolicy guard per module ("ward", "patient", "diagnostic").
 */
function requireModuleAccess(moduleName) {
  return async (req, res, next) => {
    try {
      const policy = await RolePolicy.findOne({ module: moduleName }).lean();
      if (!policy) {
        return next();
      }

      const userRoles = req.user?.roles || [];
      const isAdmin = Boolean(req.user?.is_admin);

      if (
        !isAdmin &&
        Array.isArray(policy.allowedRoles) &&
        policy.allowedRoles.length > 0
      ) {
        const hasAllowedRole = userRoles.some((r) => policy.allowedRoles.includes(r));
        if (!hasAllowedRole) {
          return res.status(403).json({
            error: `Access denied for ${moduleName} module. Required role: ${policy.allowedRoles.join(", ")}.`,
            code: "ROLE_FORBIDDEN",
          });
        }
      }

      if (!isAdmin && policy.requireOtp && !req.user?.otpVerified) {
        return res.status(403).json({
          error: `OTP verification is required before accessing the ${moduleName} module.`,
          code: "OTP_REQUIRED",
        });
      }

      if (!isAdmin && policy.requireCompleteProfile) {
        const profile = await DoctorProfile.findOne({ user_id: req.user.id }).lean();
        const isComplete =
          profile &&
          profile.full_name &&
          profile.designation &&
          profile.reg_no &&
          profile.signature_path &&
          profile.approved;

        if (!isComplete) {
          return res.status(403).json({
            error: `Approved clinician profile (designation, registration no., and approved signature) is required for the ${moduleName} module.`,
            code: "PROFILE_INCOMPLETE",
          });
        }
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  requireAuth,
  requireAdmin,
  requireModuleAccess,
  getEffectiveRoles,
};
