const mongoose = require("mongoose");

// Rules B3, C5, D2: Each doctor has one profile row; approval is admin-only
const doctorProfileSchema = new mongoose.Schema(
  {
    user_id: { type: String, required: true, unique: true, index: true },
    email: { type: String, required: true },
    full_name: { type: String, required: true, trim: true },
    designation: { type: String, default: "" },
    reg_no: { type: String, default: "" },
    signature_path: { type: String, default: "" }, // Stored privately in R2 under doctor-signatures/
    stamp_path: { type: String, default: "" }, // Stored privately in R2 under doctor-signatures/
    approved: { type: Boolean, default: false },
    approved_by: { type: String, default: null },
    approved_at: { type: Date, default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model("DoctorProfile", doctorProfileSchema);
