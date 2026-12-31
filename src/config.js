const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const PDF_DIR = path.join(DATA_DIR, 'pdfs');
const PREVIEW_DIR = path.join(DATA_DIR, 'previews');
const COVER_DIR = path.join(DATA_DIR, 'covers');

for (const dir of [DATA_DIR, PDF_DIR, PREVIEW_DIR, COVER_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function loadOrCreateSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 24) {
    return process.env.SESSION_SECRET;
  }
  const secretPath = path.join(DATA_DIR, '.session-secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 24) return existing;
  }
  const generated = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return generated;
}

const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  rootDir: ROOT_DIR,
  dataDir: DATA_DIR,
  pdfDir: PDF_DIR,
  previewDir: PREVIEW_DIR,
  coverDir: COVER_DIR,
  dbPath: path.join(DATA_DIR, 'folio.sqlite'),
  sessionSecret: loadOrCreateSecret(),
  sessionCookieName: 'folio_session',
  sessionMaxAgeMs: 1000 * 60 * 60 * 24 * 14, // 14 days
  readerTokenTtlSec: 300, // 5 minutes
  maxPdfSizeBytes: Number(process.env.MAX_PDF_MB || 60) * 1024 * 1024,
  maxCoverSizeBytes: 5 * 1024 * 1024,
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@folio.local').toLowerCase().trim(),
  adminPasswordEnv: process.env.ADMIN_PASSWORD || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true'
};

module.exports = config;
