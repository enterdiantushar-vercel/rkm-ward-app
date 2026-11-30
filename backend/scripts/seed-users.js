/**
 * Seed Script: Creates default hospital staff & admin users + RolePolicies in MongoDB.
 * Usage: cd backend && npm run seed:users (or node scripts/seed-users.js)
 */
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const { connectDB } = require("../src/config/db");
const User = require("../src/models/User");
const DoctorProfile = require("../src/models/DoctorProfile");
const RolePolicy = require("../src/models/RolePolicy");

const DEFAULT_USERS = [
  {
    email: "admin@rkmsp.org",
    password: "Rkmsp@2026",
    fullName: "RKMSP Admin",
    phone: "+919000000001",
    role: "admin",
    roles: ["admin", "doctor"],
    is_admin: true,
    designation: "Medical Superintendent / Admin",
    reg_no: "WBMC-ADMIN-001",
  },
  {
    email: "doctor@rkmsp.org",
    password: "Doctor@2026",
    fullName: "Dr. Attending Physician",
    phone: "+919000000002",
    role: "doctor",
    roles: ["doctor", "nurse"],
    is_admin: false,
    designation: "RMO / Ward Physician",
    reg_no: "WBMC-RMO-102",
  },
  {
    email: "sarbajitr@kmapp.com",
    password: "Rkmsp@2026",
    fullName: "Dr. Sarbajit R",
    phone: "+919000000003",
    role: "admin",
    roles: ["admin", "doctor", "xray_staff"],
    is_admin: true,
    designation: "Consultant",
    reg_no: "WBMC-CONS-204",
  },
];

const DEFAULT_POLICIES = [
  {
    module: "ward",
    allowedRoles: ["admin", "doctor", "nurse", "ward_staff"],
    requireOtp: false,
    requireCompleteProfile: false,
  },
  {
    module: "patient",
    allowedRoles: ["admin", "doctor", "nurse", "ward_staff", "staff"],
    requireOtp: false,
    requireCompleteProfile: false,
  },
  {
    module: "diagnostic",
    allowedRoles: ["admin", "doctor", "lab_staff", "xray_staff"],
    requireOtp: false,
    requireCompleteProfile: false,
  },
];

async function seed() {
  const conn = await connectDB();
  if (!conn) {
    console.error("[Seed] Could not connect to MongoDB.");
    process.exit(1);
  }

  for (const u of DEFAULT_USERS) {
    const passwordHash = await bcrypt.hash(u.password, 10);
    const saved = await User.findOneAndUpdate(
      { email: u.email.toLowerCase() },
      {
        $set: {
          email: u.email.toLowerCase(),
          passwordHash,
          fullName: u.fullName,
          phone: u.phone,
          role: u.role,
          roles: u.roles,
          is_admin: u.is_admin,
          designation: u.designation,
          reg_no: u.reg_no,
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );

    if (u.is_admin) {
      await DoctorProfile.findOneAndUpdate(
        { user_id: String(saved._id) },
        {
          $setOnInsert: {
            user_id: String(saved._id),
            email: saved.email,
            full_name: saved.fullName,
            designation: saved.designation,
            reg_no: saved.reg_no,
            approved: true,
            approved_by: "system-seed",
            approved_at: new Date(),
          },
        },
        { upsert: true }
      );
    }

    console.log(`[Seed] Upserted user: ${u.email} (roles=${u.roles.join(",")})`);
  }

  for (const policy of DEFAULT_POLICIES) {
    await RolePolicy.updateOne(
      { module: policy.module },
      { $setOnInsert: policy },
      { upsert: true }
    );
  }
  console.log("[Seed] Ensured default module RolePolicies.");

  await mongoose.disconnect();
  console.log("[Seed] Done.");
}

seed().catch((err) => {
  console.error("[Seed] Error:", err);
  process.exit(1);
});
