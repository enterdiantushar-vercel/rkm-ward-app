/**
 * RKMSP Clinical Suite - Secure Express Backend
 * Handles Multilingual STT (Deepgram), Clinical Structuring (Claude AI),
 * MongoDB Text Persistence, Cloudflare R2 Private Storage, and Security Middleware.
 */
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const config = require("./src/config/env");
const { connectDB } = require("./src/config/db");
const { notFound, errorHandler } = require("./src/middleware/errorHandler");
const RolePolicy = require("./src/models/RolePolicy");
const { isR2Configured } = require("./src/services/r2Service");

const app = express();

app.set("trust proxy", 1);
app.use(helmet());

const allowedOrigins = config.corsOrigin.split(",").map((s) => s.trim()).filter(Boolean);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("CORS origin not permitted"));
    },
    credentials: true,
  })
);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please wait a moment and try again." },
});

app.use("/api/", apiLimiter);
app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
  next();
});

// Routes
app.use("/api/auth", require("./src/routes/auth"));
app.use("/api/health", require("./src/routes/health"));
app.use("/api/transcribe", require("./src/routes/transcribe"));
app.use("/api/sort", require("./src/routes/sort"));
app.use("/api/charts", require("./src/routes/charts"));
app.use("/api/patients", require("./src/routes/patients"));
app.use("/api/storage", require("./src/routes/storage"));
app.use("/api/doctor-profiles", require("./src/routes/doctorProfiles"));
app.use("/api/admin", require("./src/routes/admin"));
app.use("/api/diagnostics", require("./src/routes/diagnostics"));

app.use(notFound);
app.use(errorHandler);

async function seedDefaultPolicies() {
  const defaults = [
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

  for (const policy of defaults) {
    await RolePolicy.updateOne(
      { module: policy.module },
      { $setOnInsert: policy },
      { upsert: true }
    );
  }
}

async function start() {
  const conn = await connectDB();
  if (conn) {
    await seedDefaultPolicies().catch((err) =>
      console.warn("[RolePolicy Seed] Warning:", err.message)
    );
  }
  app.listen(config.port, () => {
    console.log("==================================================");
    console.log(`  RKMSP Clinical Backend running on port ${config.port}`);
    console.log(`  Anthropic Model : ${config.anthropicModel}`);
    console.log(`  Deepgram Model  : ${config.deepgramModel}`);
    console.log(`  Private R2      : ${isR2Configured() ? config.r2.bucket : "fallback -> Supabase"}`);
    console.log(`  CORS Origin     : ${allowedOrigins.join(", ")}`);
    console.log("==================================================");
  });
}

start();
