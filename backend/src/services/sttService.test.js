const assert = require("node:assert/strict");
const test = require("node:test");
const config = require("../config/env");
const { transcribeAudio } = require("./sttService");

const audio = Buffer.from("test audio").toString("base64");

test("mixed-language dictation hints English, Bengali and Hindi on Nova-3", async () => {
  const originalFetch = global.fetch;
  const originalKey = config.deepgramApiKey;
  const originalModel = config.deepgramModel;
  const requests = [];

  try {
    config.deepgramApiKey = "test-key";
    config.deepgramModel = "nova-3";
    global.fetch = async (url) => {
      requests.push(new URL(url));
      return {
        ok: true,
        json: async () => ({
          results: { channels: [{ alternatives: [{ transcript: "Baby stable", languages: ["en"], confidence: 0 }] }] }
        })
      };
    };

    const result = await transcribeAudio({ audioBase64: audio, mime: "audio/webm", language: "multi" });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("model"), "nova-3");
    assert.equal(requests[0].searchParams.get("language"), "multi");
    assert.deepEqual(requests[0].searchParams.getAll("language_hint"), ["en-IN", "bn", "hi"]);
    assert.equal(result.detectedLanguage, "en");
    assert.equal(result.confidence, 0);
  } finally {
    global.fetch = originalFetch;
    config.deepgramApiKey = originalKey;
    config.deepgramModel = originalModel;
  }
});

test("a rejected keyterm request keeps the model and language on retry", async () => {
  const originalFetch = global.fetch;
  const originalKey = config.deepgramApiKey;
  const originalModel = config.deepgramModel;
  const requests = [];

  try {
    config.deepgramApiKey = "test-key";
    config.deepgramModel = "nova-3";
    global.fetch = async (url) => {
      requests.push(new URL(url));
      if (requests.length === 1) return { ok: false, status: 400 };
      return {
        ok: true,
        json: async () => ({ results: { channels: [{ alternatives: [{ transcript: "বেবি stable" }] }] } })
      };
    };

    const result = await transcribeAudio({ audioBase64: audio, mime: "audio/webm", language: "multi" });
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.searchParams.get("model"), "nova-3");
      assert.equal(request.searchParams.get("language"), "multi");
      assert.deepEqual(request.searchParams.getAll("language_hint"), ["en-IN", "bn", "hi"]);
    }
    assert.ok(requests[0].searchParams.has("keyterm"));
    assert.ok(!requests[1].searchParams.has("keyterm"));
    assert.equal(result.text, "বেবি stable");
  } finally {
    global.fetch = originalFetch;
    config.deepgramApiKey = originalKey;
    config.deepgramModel = originalModel;
  }
});
