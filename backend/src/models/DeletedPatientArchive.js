const mongoose = require("mongoose");

// Admin 7-day soft-archive for Patient Census (preserves all R2 files & Mongo records for restore)
const deletedPatientArchiveSchema = new mongoose.Schema(
  {
    mrd: { type: String, required: true, index: true },
    patient_name: { type: String, required: true },
    patient_snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
    deleted_by: { type: String, required: true },
    deleted_at: { type: Date, default: Date.now, index: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model("DeletedPatientArchive", deletedPatientArchiveSchema);
