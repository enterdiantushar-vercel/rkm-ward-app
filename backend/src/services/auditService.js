const AuditLog = require("../models/AuditLog");

/**
 * Extracts client IP address from Express request safely.
 */
function extractClientIp(req) {
  const fwd = req?.headers?.["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req?.ip || req?.socket?.remoteAddress || "";
}

/**
 * Writes an immutable audit log entry without breaking primary request flow on transient DB failure.
 */
async function recordAudit({
  req = null,
  userId = null,
  userEmail = "",
  action,
  module = "system",
  mrd = "",
  resourceId = "",
  details = {},
}) {
  try {
    const resolvedUserId = userId || req?.user?.sub || req?.user?._id || null;
    const resolvedEmail = userEmail || req?.user?.email || "";
    await AuditLog.create({
      userId: resolvedUserId || undefined,
      userEmail: resolvedEmail,
      action,
      module,
      mrd: mrd || "",
      resourceId: resourceId ? String(resourceId) : "",
      details: details || {},
      ip: req ? extractClientIp(req) : "",
      timestamp: new Date(),
    });
  } catch (err) {
    console.warn("[auditService] Failed to persist audit log:", err.message);
  }
}

module.exports = { recordAudit, extractClientIp };
