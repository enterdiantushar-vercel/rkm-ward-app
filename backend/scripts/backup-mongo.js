/**
 * Rule E3: MongoDB Automated Snapshot Backup Script
 * Writes a timestamped JSON snapshot of clinical collections (excluding secret hashes) to backend/backups/.
 * Usage: cd backend && npm run backup
 */
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { connectDB } = require("../src/config/db");
const User = require("../src/models/User");
const Patient = require("../src/models/Patient");
const DailyPhoto = require("../src/models/DailyPhoto");
const WardHistory = require("../src/models/WardHistory");
const ClinicalChart = require("../src/models/ClinicalChart");
const DiagnosticReport = require("../src/models/DiagnosticReport");
const DoctorProfile = require("../src/models/DoctorProfile");
const RolePolicy = require("../src/models/RolePolicy");
const StaffRole = require("../src/models/StaffRole");
const AuditLog = require("../src/models/AuditLog");

async function runBackup() {
  const conn = await connectDB();
  if (!conn) {
    console.error("[Backup] Could not connect to MongoDB.");
    process.exit(1);
  }

  const [
    users,
    patients,
    dailyPhotos,
    wardHistories,
    clinicalCharts,
    diagnosticReports,
    doctorProfiles,
    rolePolicies,
    staffRoles,
    auditLogs,
  ] = await Promise.all([
    User.find({}).select("-passwordHash -otpCodeHash -otpExpiresAt").lean(),
    Patient.find({}).lean(),
    DailyPhoto.find({}).lean(),
    WardHistory.find({}).lean(),
    ClinicalChart.find({}).lean(),
    DiagnosticReport.find({}).lean(),
    DoctorProfile.find({}).lean(),
    RolePolicy.find({}).lean(),
    StaffRole.find({}).lean(),
    AuditLog.find({}).sort({ timestamp: -1 }).limit(5000).lean(),
  ]);

  const backupsDir = path.resolve(__dirname, "../backups");
  fs.mkdirSync(backupsDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = path.join(backupsDir, `rkmsp-backup-${stamp}.json`);

  const payload = {
    exportedAt: new Date().toISOString(),
    counts: {
      users: users.length,
      patients: patients.length,
      daily_photos: dailyPhotos.length,
      ward_histories: wardHistories.length,
      clinical_charts: clinicalCharts.length,
      diagnostic_reports: diagnosticReports.length,
      doctor_profiles: doctorProfiles.length,
      role_policies: rolePolicies.length,
      staff_roles: staffRoles.length,
      audit_logs: auditLogs.length,
    },
    data: {
      users,
      patients,
      daily_photos: dailyPhotos,
      ward_histories: wardHistories,
      clinical_charts: clinicalCharts,
      diagnostic_reports: diagnosticReports,
      doctor_profiles: doctorProfiles,
      role_policies: rolePolicies,
      staff_roles: staffRoles,
      audit_logs: auditLogs,
    },
  };

  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
  console.log(`[Backup] Written ${outPath}`);
  console.log("[Backup] Counts:", JSON.stringify(payload.counts));

  await mongoose.disconnect();
}

runBackup().catch((err) => {
  console.error("[Backup] Failed:", err);
  process.exit(1);
});
