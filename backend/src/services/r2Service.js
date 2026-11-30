const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const config = require("../config/env");

let s3Client = null;

/**
 * Returns true when Cloudflare R2 endpoint, bucket, and credentials are all populated.
 */
function isR2Configured() {
  return Boolean(
    config.r2?.endpoint &&
      config.r2?.bucket &&
      config.r2?.accessKeyId &&
      config.r2?.secretAccessKey
  );
}

/**
 * Lazily initializes and caches the S3Client configured for Cloudflare R2.
 */
function getR2Client() {
  if (!isR2Configured()) {
    throw new Error("Cloudflare R2 credentials are not configured in backend/.env");
  }
  if (!s3Client) {
    s3Client = new S3Client({
      region: "auto",
      endpoint: config.r2.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.r2.accessKeyId,
        secretAccessKey: config.r2.secretAccessKey,
      },
    });
  }
  return s3Client;
}

/**
 * Uploads a binary buffer to the private Cloudflare R2 bucket.
 */
async function uploadToR2({ key, buffer, contentType = "application/octet-stream" }) {
  const client = getR2Client();
  const safeKey = String(key).replace(/^\/+/, "");
  await client.send(
    new PutObjectCommand({
      Bucket: config.r2.bucket,
      Key: safeKey,
      Body: buffer,
      ContentType: contentType,
    })
  );
  return {
    provider: "r2",
    bucket: config.r2.bucket,
    key: safeKey,
  };
}

/**
 * Generates a short-lived signed GET URL (default 300s / 5m) for private R2 objects.
 */
async function createR2SignedUrl(key, expiresInSeconds = 300) {
  const client = getR2Client();
  const safeKey = String(key).replace(/^\/+/, "");
  const command = new GetObjectCommand({
    Bucket: config.r2.bucket,
    Key: safeKey,
  });
  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

/**
 * Deletes an object from Cloudflare R2 (used only for non-immutable staging assets or rollbacks).
 */
async function deleteFromR2(key) {
  const client = getR2Client();
  const safeKey = String(key).replace(/^\/+/, "");
  await client.send(
    new DeleteObjectCommand({
      Bucket: config.r2.bucket,
      Key: safeKey,
    })
  );
}

/**
 * Verifies connectivity to the configured Cloudflare R2 bucket.
 */
async function checkR2Health() {
  if (!isR2Configured()) {
    return { configured: false, reachable: false, bucket: config.r2?.bucket || null };
  }
  try {
    const client = getR2Client();
    await client.send(new HeadBucketCommand({ Bucket: config.r2.bucket }));
    return { configured: true, reachable: true, bucket: config.r2.bucket };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      bucket: config.r2.bucket,
      error: err.message,
    };
  }
}

module.exports = {
  isR2Configured,
  uploadToR2,
  createR2SignedUrl,
  deleteFromR2,
  checkR2Health,
};
