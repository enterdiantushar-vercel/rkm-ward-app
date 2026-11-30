const mongoose = require("mongoose");

// Rules P3 & M1: Database-driven role permissions per module
const rolePolicySchema = new mongoose.Schema(
  {
    module: { type: String, required: true, unique: true, index: true }, // ward, patient, diagnostic, admin
    allowedRoles: { type: [String], default: [] },
    requireOtp: { type: Boolean, default: false },
    requireCompleteProfile: { type: Boolean, default: false }
  },
  { timestamps: true }
);

module.exports = mongoose.model("RolePolicy", rolePolicySchema);
