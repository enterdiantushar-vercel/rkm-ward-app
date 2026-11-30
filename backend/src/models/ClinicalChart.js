const mongoose = require("mongoose");

// Rules C2 & W5: Immutable clinical charts; corrections create a new entry linked via corrected_from_id
const clinicalChartSchema = new mongoose.Schema(
  {
    supabase_id: { type: Number, index: true, sparse: true },
    mrd: { type: String, required: true, index: true },
    chart_date: { type: String, required: true, index: true },
    chart_type: { type: String, enum: ["nicu", "adult"], default: "nicu" },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    raw_dictation: { type: String, default: "" },
    signed_by: { type: String, default: null },
    author_email: { type: String, default: "" },
    pdf_storage_path: { type: String, default: "" },
    storage_provider: { type: String, enum: ["r2", "supabase"], default: "r2" },
    corrected_from_id: { type: mongoose.Schema.Types.ObjectId, ref: "ClinicalChart", default: null }
  },
  { timestamps: true }
);

clinicalChartSchema.index({ mrd: 1, chart_date: -1 });

module.exports = mongoose.model("ClinicalChart", clinicalChartSchema);
