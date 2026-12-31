const crypto = require('node:crypto');
const config = require('./config');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signToken(payload, secret = config.sessionSecret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token, secret = config.sessionSecret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function createSessionToken(user) {
  return signToken({
    sub: user.id,
    role: user.role,
    exp: Date.now() + config.sessionMaxAgeMs
  });
}

function createReaderToken({ bookId, userId, email, fullAccess, previewPages, totalPages }) {
  return signToken({
    typ: 'reader',
    bookId,
    userId: userId || null,
    email: email || 'Invitado',
    fullAccess: Boolean(fullAccess),
    previewPages,
    totalPages,
    exp: Date.now() + config.readerTokenTtlSec * 1000
  });
}

function verifyReaderToken(token, expectedBookId) {
  const payload = verifyToken(token);
  if (!payload || payload.typ !== 'reader') return null;
  if (expectedBookId && payload.bookId !== expectedBookId) return null;
  return payload;
}

function setSessionCookie(res, token) {
  res.cookie(config.sessionCookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionMaxAgeMs,
    path: '/'
  });
}

function clearSessionCookie(res) {
  res.clearCookie(config.sessionCookieName, { path: '/' });
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifyToken,
  createReaderToken,
  verifyReaderToken,
  setSessionCookie,
  clearSessionCookie
};
