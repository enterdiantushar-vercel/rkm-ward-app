const mongoose = require("mongoose");

// Rules D-3 & D-4: Diagnostic module lab/X-ray reports (immutable once signed; corrections link to previous)
const diagnosticReportSchema = new mongoose.Schema(
  {
    mrd: { type: String, required: true, index: true },
    report_type: { type: String, enum: ["lab", "xray", "imaging", "other"], default: "lab" },
    title: { type: String, required: true },
    findings: { type: String, default: "" },
    attachment_key: { type: String, default: "" },
    signed: { type: Boolean, default: false },
    signed_by: { type: String, default: null },
    signed_at: { type: Date, default: null },
    created_by: { type: String, required: true },
    corrected_from_id: { type: mongoose.Schema.Types.ObjectId, ref: "DiagnosticReport", default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model("DiagnosticReport", diagnosticReportSchema);
