const express = require("express");
const config = require("../config/env");
const { getDbStatus } = require("../config/db");
const { isR2Configured } = require("../services/r2Service");

const router = express.Router();

router.get("/", (_req, res) => {
  res.status(200).json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    services: {
      mongodb: getDbStatus(),
      anthropic: !!config.anthropicApiKey,
      anthropicModel: config.anthropicModel,
      deepgram: !!config.deepgramApiKey,
      deepgramModel: config.deepgramModel,
      supabase: !!config.supabaseUrl,
      r2: isR2Configured(),
      r2Bucket: config.r2?.bucket || null,
      dltSms: Boolean(
        config.dltSms?.url &&
          config.dltSms?.apiKey &&
          config.dltSms?.senderId &&
          config.dltSms?.templateId
      ),
    },
  });
});

module.exports = router;
