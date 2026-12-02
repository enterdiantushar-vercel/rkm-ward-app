const mongoose = require("mongoose");

const VALID_ROLES = [
  "admin",
  "doctor",
  "nurse",
  "medical_coordinator",
  "ward_staff",
  "lab_staff",
  "xray_staff",
  "staff"
];

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, default: "", trim: true },
    avatarPath: { type: String, default: "" },
    role: { type: String, enum: VALID_ROLES, default: "doctor" },
    roles: { type: [String], default: ["doctor"] },
    is_admin: { type: Boolean, default: false },
    designation: { type: String, default: "" },
    reg_no: { type: String, default: "" },
    isActive: { type: Boolean, default: true },
    otpCodeHash: { type: String, default: null },
    otpExpiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model("User", userSchema);
module.exports.VALID_ROLES = VALID_ROLES;
