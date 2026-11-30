require("dotenv").config();

function parseR2Endpoint(raw) {
  if (!raw) return { endpoint: "", bucketFromUrl: "" };
  try {
    const u = new URL(raw);
    const seg = u.pathname.replace(/^\/+|\/+$/g, "");
    return { endpoint: u.origin, bucketFromUrl: seg };
  } catch {
    return { endpoint: raw, bucketFromUrl: "" };
  }
}

const r2Parsed = parseR2Endpoint(process.env.R2_ENDPOINT || "");

module.exports = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || "development",
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:3000",
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-haiku-5-5",
  deepgramApiKey: process.env.DEEPGRAM_API_KEY || "",
  deepgramModel: process.env.DEEPGRAM_MODEL || "nova-3",
  supabaseUrl: process.env.SUPABASE_URL || "",
  supabaseKey: process.env.SUPABASE_KEY || "",
  mongoUri: process.env.MONGO_URI || "",
  mongoDbName: process.env.MONGO_DB_NAME || "rkmsp_ward",
  jwtSecret: process.env.JWT_SECRET || "rkmsp_dev_jwt_secret_change_me",
  idleTimeoutMs: 30 * 60 * 1000, // Rule A4: 30 minutes of inactivity
  r2: {
    endpoint: r2Parsed.endpoint,
    bucket: process.env.R2_BUCKET || r2Parsed.bucketFromUrl || "rkm",
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || ""
  },
  dltSms: {
    url: process.env.DLT_SMS_URL || "",
    apiKey: process.env.DLT_SMS_API_KEY || "",
    senderId: process.env.DLT_SENDER_ID || "RKMSPH",
    templateId: process.env.DLT_TEMPLATE_ID || ""
  }
};
