const express = require("express");
const config = require("../config/env");
const { requireAuth } = require("../middleware/auth");
const RolePolicy = require("../models/RolePolicy");
const { recordAudit } = require("../services/auditService");
const {
  isR2Configured,
  uploadToR2,
  createR2SignedUrl,
} = require("../services/r2Service");

const router = express.Router();

const ALLOWED_PREFIXES = [
  "patient-photos/",
  "clinical-pdfs/",
  "doctor-signatures/",
  "avatars/",
  "diagnostics/",
];

function sanitizeStorageKey(rawPath) {
  const cleaned = String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");

  if (!cleaned || cleaned.includes("..")) {
    return null;
  }
  const hasAllowedPrefix = ALLOWED_PREFIXES.some((prefix) => cleaned.startsWith(prefix));
  if (!hasAllowedPrefix) {
    return null;
  }
  return cleaned;
}

function assertSignatureOwnership(key, user) {
  if (key.startsWith("doctor-signatures/")) {
    if (user?.is_admin) return true;
    return key.startsWith(`doctor-signatures/${user.id}/`);
  }
  if (key.startsWith("avatars/")) {
    if (user?.is_admin) return true;
    return key.startsWith(`avatars/${user.id}/`);
  }
  return true;
}

function mapSupabaseBucketAndPath(key) {
  if (key.startsWith("doctor-signatures/")) {
    return {
      bucket: "doctor-signatures",
      objectPath: key.slice("doctor-signatures/".length),
    };
  }
  return {
    bucket: "patient-photos",
    objectPath: key,
  };
}

async function uploadToSupabaseFallback({ key, buffer, contentType }) {
  if (!config.supabaseUrl || !config.supabaseKey) {
    throw new Error("Neither Cloudflare R2 nor Supabase Storage is configured.");
  }
  const { bucket, objectPath } = mapSupabaseBucketAndPath(key);
  const url = `${config.supabaseUrl}/storage/v1/object/${bucket}/${objectPath}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: config.supabaseKey,
      Authorization: `Bearer ${config.supabaseKey}`,
      "Content-Type": contentType,
      "x-upsert": "true",
    },
    body: buffer,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Supabase Storage upload error (${res.status}): ${errText}`);
  }
  return { provider: "supabase", bucket, key };
}

async function createSupabaseSignedUrl(key, expiresInSeconds = 300) {
  if (!config.supabaseUrl || !config.supabaseKey) {
    throw new Error("Neither Cloudflare R2 nor Supabase Storage is configured.");
  }
  const { bucket, objectPath } = mapSupabaseBucketAndPath(key);
  const url = `${config.supabaseUrl}/storage/v1/object/sign/${bucket}/${objectPath}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: config.supabaseKey,
      Authorization: `Bearer ${config.supabaseKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expiresIn: expiresInSeconds }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Supabase signed URL error (${res.status}): ${errText}`);
  }
  const json = await res.json();
  const signedPath = json.signedURL || json.signedUrl || "";
  if (!signedPath) {
    throw new Error("Supabase did not return a signedURL");
  }
  return signedPath.startsWith("http")
    ? signedPath
    : `${config.supabaseUrl}/storage/v1${signedPath.startsWith("/") ? "" : "/"}${signedPath}`;
}

// POST /api/storage/upload (supports JSON base64 or raw binary body)
router.post(
  "/upload",
  requireAuth,
  express.raw({
    type: ["application/pdf", "image/*", "application/octet-stream"],
    limit: "25mb",
  }),
  async (req, res, next) => {
    try {
      const isBufferBody = Buffer.isBuffer(req.body);
      const rawKey = isBufferBody
        ? req.headers["x-storage-path"] || req.query.path
        : req.body?.path;
      const contentType = String(
        (isBufferBody ? req.headers["x-content-type"] || req.headers["content-type"] : req.body?.contentType) ||
          "application/octet-stream"
      );

      const safeKey = sanitizeStorageKey(rawKey);
      if (!safeKey) {
        return res.status(400).json({
          error:
            "Invalid storage path. Allowed prefixes: patient-photos/, clinical-pdfs/, doctor-signatures/, diagnostics/.",
        });
      }

      if (!assertSignatureOwnership(safeKey, req.user)) {
        return res.status(403).json({
          error: "You can only upload signature or stamp files into your own user directory.",
        });
      }

      let fileBuffer;
      if (isBufferBody) {
        fileBuffer = req.body;
      } else if (req.body?.base64) {
        const cleanBase64 = String(req.body.base64).replace(/^data:[^;]+;base64,/, "");
        fileBuffer = Buffer.from(cleanBase64, "base64");
      } else {
        return res.status(400).json({ error: "Missing file binary body or base64 payload." });
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return res.status(400).json({ error: "Uploaded file buffer is empty." });
      }

      let result;
      if (isR2Configured()) {
        result = await uploadToR2({ key: safeKey, buffer: fileBuffer, contentType });
      } else {
        result = await uploadToSupabaseFallback({ key: safeKey, buffer: fileBuffer, contentType });
      }

      const signedUrl =
        result.provider === "r2"
          ? await createR2SignedUrl(safeKey, 300)
          : await createSupabaseSignedUrl(safeKey, 300);

      await recordAudit({
        req,
        action: "file_uploaded",
        module: "storage",
        resourceId: safeKey,
        details: {
          provider: result.provider,
          bucket: result.bucket,
          bytes: fileBuffer.length,
          contentType,
        },
      });

      return res.status(201).json({
        ok: true,
        provider: result.provider,
        bucket: result.bucket,
        path: safeKey,
        signedUrl,
        expiresIn: 300,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/storage/signed-url (Rule D1 & D2: short-lived private signed URLs only)
router.post("/signed-url", requireAuth, async (req, res, next) => {
  try {
    const safeKey = sanitizeStorageKey(req.body?.path || req.body?.key);
    if (!safeKey) {
      return res.status(400).json({ error: "Invalid or missing storage path." });
    }

    // Rule D2: Private doctor signatures/stamps readable only by owner or admin
    if (!assertSignatureOwnership(safeKey, req.user)) {
      return res.status(403).json({
        error: "Signature files are private and can only be read by the owning doctor or an administrator.",
      });
    }

    // Rule D1: Enforce module RolePolicy before issuing signed URLs for clinical files
    if (!req.user.is_admin && !safeKey.startsWith("doctor-signatures/")) {
      const targetModule = safeKey.startsWith("diagnostics/")
        ? "diagnostic"
        : safeKey.startsWith("clinical-pdfs/")
          ? "ward"
          : "patient";
      const policy = await RolePolicy.findOne({ module: targetModule }).lean();
      if (policy?.allowedRoles?.length) {
        const userRoles = req.user.roles || [];
        const allowed = userRoles.some((r) => policy.allowedRoles.includes(r));
        if (!allowed) {
          return res.status(403).json({
            error: `Access denied for ${targetModule} files.`,
          });
        }
      }
    }

    const requestedProvider = req.body?.provider;
    const requestedExpires = Number(req.body?.expiresIn || 300);
    const expiresIn = Math.min(Math.max(Number.isFinite(requestedExpires) ? requestedExpires : 300, 30), 600);

    let signedUrl = "";
    let providerUsed = "";

    if (requestedProvider === "supabase") {
      signedUrl = await createSupabaseSignedUrl(safeKey, expiresIn);
      providerUsed = "supabase";
    } else if (isR2Configured()) {
      try {
        signedUrl = await createR2SignedUrl(safeKey, expiresIn);
        providerUsed = "r2";
      } catch (r2Err) {
        if (!requestedProvider && config.supabaseUrl && config.supabaseKey) {
          signedUrl = await createSupabaseSignedUrl(safeKey, expiresIn);
          providerUsed = "supabase";
        } else {
          throw r2Err;
        }
      }
    } else {
      signedUrl = await createSupabaseSignedUrl(safeKey, expiresIn);
      providerUsed = "supabase";
    }

    await recordAudit({
      req,
      action: "signed_url_issued",
      module: "storage",
      resourceId: safeKey,
      details: { provider: providerUsed, expiresIn },
    });

    return res.status(200).json({
      provider: providerUsed,
      path: safeKey,
      signedUrl,
      expiresIn,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
module.exports.sanitizeStorageKey = sanitizeStorageKey;
module.exports.createSignedStorageUrl = async (key, preferredProvider, expiresIn = 300) => {
  const safeKey = sanitizeStorageKey(key);
  if (!safeKey) return null;
  if (preferredProvider === "supabase") {
    return createSupabaseSignedUrl(safeKey, expiresIn);
  }
  if (isR2Configured()) {
    return createR2SignedUrl(safeKey, expiresIn);
  }
  return createSupabaseSignedUrl(safeKey, expiresIn);
};
