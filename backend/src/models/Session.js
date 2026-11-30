const mongoose = require("mongoose");

// Rule A3, A4, A5: Server-side session tracking for 30-min idle expiry, refresh, and server logout invalidation
const sessionSchema = new mongoose.Schema(
  {
    jti: { type: String, required: true, unique: true, index: true },
    refreshTokenHash: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    email: { type: String, required: true },
    otpVerified: { type: Boolean, default: false },
    lastActivityAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revoked: { type: Boolean, default: false, index: true },
    revokedReason: { type: String, default: "" },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" }
  },
  { timestamps: true }
);

module.exports = mongoose.model("Session", sessionSchema);
