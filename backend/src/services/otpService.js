const crypto = require("crypto");
const config = require("../config/env");

/**
 * Generates a 6-digit numeric OTP and its SHA-256 hash.
 */
function generateOtp() {
  const code = String(crypto.randomInt(100000, 1000000));
  const hash = hashOtp(code);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  return { code, hash, expiresAt };
}

/**
 * Hashes an OTP code with SHA-256 using JWT secret as pepper.
 */
function hashOtp(code) {
  return crypto
    .createHmac("sha256", config.jwtSecret)
    .update(String(code).trim())
    .digest("hex");
}

/**
 * Verifies a plaintext OTP against stored hash and expiry.
 */
function verifyOtpHash(code, storedHash, expiresAt) {
  if (!code || !storedHash || !expiresAt) return false;
  if (new Date(expiresAt).getTime() < Date.now()) return false;
  const candidate = hashOtp(code);
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(storedHash));
}

/**
 * Dispatches an OTP via configured Indian DLT SMS gateway, or logs clearly in non-DLT dev mode.
 */
async function sendOtpSms({ phone, code, fullName = "Clinician" }) {
  const dlt = config.dltSms || {};
  const cleanPhone = String(phone || "").replace(/\s+/g, "");

  if (!cleanPhone) {
    return {
      delivered: false,
      channel: "none",
      reason: "User has no phone number configured",
    };
  }

  if (dlt.url && dlt.apiKey && dlt.senderId && dlt.templateId) {
    const message = `Your RKMSP Clinical Portal verification OTP is ${code}. Valid for 10 minutes.`;
    const response = await fetch(dlt.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: dlt.apiKey,
        "x-api-key": dlt.apiKey,
      },
      body: JSON.stringify({
        sender_id: dlt.senderId,
        template_id: dlt.templateId,
        numbers: cleanPhone,
        phone: cleanPhone,
        message,
        variables_values: code,
        route: "dlt",
      }),
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new Error(`DLT SMS gateway error (${response.status}): ${bodyText}`);
    }

    return {
      delivered: true,
      channel: "dlt_sms",
      maskedPhone: maskPhone(cleanPhone),
    };
  }

  // Fallback when DLT gateway credentials are not yet supplied in backend/.env
  console.info(
    `[OTP][DEV FALLBACK] User=${fullName} Phone=${maskPhone(cleanPhone)} Code=${code} (configure DLT_SMS_* in backend/.env for live SMS)`
  );
  return {
    delivered: true,
    channel: "dev_log",
    maskedPhone: maskPhone(cleanPhone),
    devOtp: config.nodeEnv !== "production" ? code : undefined,
  };
}

function maskPhone(phone) {
  const digits = String(phone || "");
  if (digits.length <= 4) return "****";
  return `${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
}

module.exports = {
  generateOtp,
  hashOtp,
  verifyOtpHash,
  sendOtpSms,
  maskPhone,
};
