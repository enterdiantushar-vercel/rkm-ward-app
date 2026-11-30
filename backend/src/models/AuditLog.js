const mongoose = require("mongoose");

// Rules E2 & M2: Comprehensive audit trail for login, logout, view, create, edit, sign, file access
const auditLogSchema = new mongoose.Schema(
  {
    userId: { type: String, default: "", index: true },
    userEmail: { type: String, default: "", index: true },
    action: { type: String, required: true, index: true }, // e.g. LOGIN, LOGOUT, VIEW_PATIENT, VIEW_CHART, CREATE_CHART, SIGN_CHART, UPLOAD_FILE, VIEW_FILE, APPROVE_SIGNATURE, DISABLE_USER
    module: { type: String, default: "system", index: true }, // auth, ward, patient, diagnostic, storage, admin
    mrd: { type: String, default: "", index: true },
    resourceId: { type: String, default: "" },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    ip: { type: String, default: "" },
    timestamp: { type: Date, default: Date.now, index: true }
  },
  { timestamps: false }
);

module.exports = mongoose.model("AuditLog", auditLogSchema);
