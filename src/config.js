require("dotenv").config();

const path = require("path");

const config = {
  calendarId: process.env.CALENDAR_ID,

  lookbackYears: Number(process.env.CALENDAR_LOOKBACK_YEARS || 2),

  monthsWithoutVisit: Number(process.env.MESES_SEM_VISITA || 6),

  geminiApiKey: process.env.GEMINI_API_KEY,

  geminiModel: process.env.GEMINI_MODEL || "gemini-2.5-flash",

  secretaryPhone: process.env.TELEFONE_SECRETARIA,

  aiThreshold: Number(process.env.MATCH_AI_THRESHOLD || 0.9),

  reviewThreshold: Number(process.env.MATCH_REVIEW_THRESHOLD || 0.7),

  countScheduledAsVisit:
    String(process.env.COUNT_SCHEDULED_AS_VISIT || "true").toLowerCase() ===
    "true",

  countUnknownAsVisit:
    String(process.env.COUNT_UNKNOWN_AS_VISIT || "true").toLowerCase() ===
    "true",

  paths: {
    data: path.join(__dirname, "..", "data"),

    googleCredentials: path.join(__dirname, "..", "credentials", "google.json"),
  },
};

function validate() {
  const missing = [];

  if (!config.calendarId) {
    missing.push("CALENDAR_ID");
  }

  if (!config.geminiApiKey) {
    missing.push("GEMINI_API_KEY");
  }

  if (!config.secretaryPhone) {
    console.warn("⚠️ TELEFONE_SECRETARIA não configurado.");
  }

  if (missing.length > 0) {
    throw new Error(`Configuração ausente no .env: ${missing.join(", ")}`);
  }
}

module.exports = {
  config,
  validate,
};
