const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const multer = require('multer');

const config = require('./config');
const {
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifyToken,
  createReaderToken,
  verifyReaderToken,
  setSessionCookie,
  clearSessionCookie
} = require('./auth');
const {
  db,
  seedIfEmpty,
  getAllSettings,
  setSettings,
  getPlans,
  slugify,
  mapBook,
  mapUser,
  getEffectivePlanId
} = require('./db');
const {
  getPdfPageCount,
  safeResolveIn,
  getPreviewPdfPath,
  invalidatePreviewCache
} = require('./pdfService');

const COVER_PALETTES = [
  ['linear-gradient(155deg, #1b4332, #0b2419)', '#edf6f0'],
  ['linear-gradient(155deg, #1e3a5f, #0f1f36)', '#eef4fb'],
  ['linear-gradient(155deg, #5c3d2e, #2d1b14)', '#f6efe9'],
  ['linear-gradient(155deg, #3a4f52, #182325)', '#edf4f5'],
  ['linear-gradient(155deg, #4a3f35, #221d18)', '#f5f1ec'],
  ['linear-gradient(155deg, #5e2c3a, #2c1219)', '#f9eef1']
];

const app = express();
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      workerSrc: ["'self'", 'blob:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"],
      upgradeInsecureRequests: config.cookieSecure ? [] : null
    }
  },
  hsts: config.cookieSecure,
  crossOriginEmbedderPolicy: false
}));

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Attach current authenticated user if valid session cookie exists
app.use((req, _res, next) => {
  req.user = null;
  const raw = req.cookies[config.sessionCookieName];
  const payload = verifyToken(raw);
  if (payload && payload.sub) {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (row) req.user = mapUser(row);
  }
  next();
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera unos minutos e intenta nuevamente.' }
});

const streamLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false
});

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Acceso restringido. Inicia sesión como administrador.' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Se requieren permisos de administrador.' });
  next();
}

function getPlanRankMap() {
  const map = {};
  for (const p of getPlans()) map[p.id] = p.rank;
  return map;
}

// Multer config for private PDF and cover uploads
const storage = multer.diskStorage({
  destination: (_req, file, cb) => {
    if (file.fieldname === 'pdf') cb(null, config.pdfDir);
    else cb(null, config.coverDir);
  },
  filename: (_req, file, cb) => {
    const ext = file.fieldname === 'pdf'
      ? '.pdf'
      : path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg';
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: config.maxPdfSizeBytes },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'pdf') {
      const okMime = file.mimetype === 'application/pdf';
      const okExt = path.extname(file.originalname).toLowerCase() === '.pdf';
      if (!okMime && !okExt) return cb(new Error('Solo se permiten archivos PDF (.pdf).'));
      return cb(null, true);
    }
    if (file.fieldname === 'cover') {
      const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
      if (!ok) return cb(new Error('La portada debe ser JPG, PNG o WebP.'));
      return cb(null, true);
    }
    cb(new Error('Campo de archivo no permitido.'));
  }
});

// ==================== PUBLIC & HEALTH ====================
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('/api/bootstrap', (req, res) => {
  const settings = getAllSettings();
  const plans = getPlans();
  const books = db.prepare(`
    SELECT * FROM books WHERE status = 'published' ORDER BY created_at DESC
  `).all().map(mapBook);

  let progress = {};
  let bookmarks = [];
  let paymentRequests = [];
  if (req.user) {
    for (const r of db.prepare('SELECT book_id, page FROM reading_progress WHERE user_id = ?').all(req.user.id)) {
      progress[r.book_id] = r.page;
    }
    bookmarks = db.prepare(`
      SELECT bm.id, bm.book_id, bm.page, bm.note, bm.created_at, b.title AS book_title
      FROM bookmarks bm
      JOIN books b ON b.id = bm.book_id
      WHERE bm.user_id = ?
      ORDER BY bm.created_at DESC
    `).all(req.user.id).map(r => ({
      id: r.id,
      bookId: r.book_id,
      bookTitle: r.book_title,
      page: r.page,
      note: r.note,
      createdAt: r.created_at
    }));
    paymentRequests = db.prepare(`
      SELECT * FROM payment_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 10
    `).all(req.user.id).map(r => ({
      id: r.id,
      planId: r.plan_id,
      cycle: r.cycle,
      currency: r.currency,
      amount: r.amount,
      method: r.method,
      referenceCode: r.reference_code,
      status: r.status,
      createdAt: r.created_at
    }));
  }

  res.json({
    settings,
    plans,
    books,
    user: req.user,
    effectivePlanId: getEffectivePlanId(req.user),
    progress,
    bookmarks,
    paymentRequests
  });
});

app.get('/api/covers/:filename', (req, res) => {
  try {
    const filePath = safeResolveIn(config.coverDir, req.params.filename);
    if (!fs.existsSync(filePath)) return res.status(404).end();
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(filePath);
  } catch {
    res.status(400).end();
  }
});

// ==================== AUTH ====================
app.post('/api/auth/register', authLimiter, (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const name = String(req.body.name || '').trim();
  const password = String(req.body.password || '');

  if (!email || !email.includes('@')) return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
  if (name.length < 2) return res.status(400).json({ error: 'Ingresa tu nombre.' });
  if (password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) return res.status(409).json({ error: 'Ya existe una cuenta con ese correo.' });

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, plan_id, plan_status, plan_expires_at, created_at)
    VALUES (?, ?, ?, ?, 'reader', 'free', 'active', NULL, ?)
  `).run(id, email, name, hashPassword(password), now);

  const user = mapUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  setSessionCookie(res, createSessionToken(user));
  res.status(201).json({ user, effectivePlanId: getEffectivePlanId(user) });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const password = String(req.body.password || '');
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
  }
  const user = mapUser(row);
  setSessionCookie(res, createSessionToken(user));
  res.json({ user, effectivePlanId: getEffectivePlanId(user) });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user, effectivePlanId: getEffectivePlanId(req.user) });
});

// ==================== PROTECTED PDF READER ====================
app.get('/api/reader/token/:bookId', (req, res) => {
  const book = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.bookId);
  if (!book) return res.status(404).json({ error: 'Publicación no encontrada.' });
  if (book.status !== 'published' && (!req.user || req.user.role !== 'admin')) {
    return res.status(404).json({ error: 'Publicación no disponible.' });
  }

  const ranks = getPlanRankMap();
  const effectivePlan = getEffectivePlanId(req.user);
  const fullAccess = (ranks[effectivePlan] ?? 0) >= (ranks[book.required_plan_id] ?? 0);

  db.prepare('UPDATE books SET readers_count = readers_count + 1 WHERE id = ?').run(book.id);

  const settings = getAllSettings();
  const wmUser = req.user ? req.user.email : 'Vista previa';
  const token = createReaderToken({
    bookId: book.id,
    userId: req.user?.id,
    email: wmUser,
    fullAccess,
    previewPages: book.preview_pages,
    totalPages: book.total_pages
  });

  res.json({
    token,
    streamUrl: `/api/reader/stream/${encodeURIComponent(book.id)}?token=${encodeURIComponent(token)}`,
    book: mapBook(book),
    fullAccess,
    allowedPages: fullAccess ? book.total_pages : Math.min(book.preview_pages, book.total_pages),
    watermarkText: `${wmUser} · ${settings.watermarkLabel || 'SOLO LECTURA'} · ${settings.siteName || 'Folio'}`
  });
});

app.get('/api/reader/stream/:bookId', streamLimiter, async (req, res) => {
  try {
    const token = String(req.query.token || '');
    const payload = verifyReaderToken(token, req.params.bookId);
    if (!payload) {
      return res.status(403).json({ error: 'Sesión de lectura expirada o inválida. Vuelve a abrir el libro.' });
    }

    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.bookId);
    if (!book) return res.status(404).json({ error: 'Libro no encontrado.' });

    const filePath = payload.fullAccess
      ? safeResolveIn(config.pdfDir, book.pdf_filename)
      : await getPreviewPdfPath(book);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Archivo PDF no disponible en el servidor.' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  } catch (err) {
    console.error('Error streaming PDF:', err);
    res.status(500).json({ error: 'No se pudo cargar la publicación.' });
  }
});

// ==================== READER PROGRESS & BOOKMARKS ====================
app.post('/api/progress', requireAuth, (req, res) => {
  const bookId = String(req.body.bookId || '');
  const page = Math.max(1, parseInt(req.body.page, 10) || 1);
  const book = db.prepare('SELECT id, total_pages FROM books WHERE id = ?').get(bookId);
  if (!book) return res.status(404).json({ error: 'Libro no encontrado.' });
  const clamped = Math.min(page, book.total_pages);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO reading_progress (user_id, book_id, page, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, book_id) DO UPDATE SET page = excluded.page, updated_at = excluded.updated_at
  `).run(req.user.id, bookId, clamped, now);
  res.json({ ok: true, page: clamped });
});

app.post('/api/bookmarks', requireAuth, (req, res) => {
  const bookId = String(req.body.bookId || '');
  const page = Math.max(1, parseInt(req.body.page, 10) || 1);
  const note = String(req.body.note || '').slice(0, 160);
  const existing = db.prepare('SELECT id FROM bookmarks WHERE user_id = ? AND book_id = ? AND page = ?').get(req.user.id, bookId, page);
  if (existing) {
    db.prepare('DELETE FROM bookmarks WHERE id = ?').run(existing.id);
    return res.json({ saved: false });
  }
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO bookmarks (id, user_id, book_id, page, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, req.user.id, bookId, page, note, new Date().toISOString());
  res.status(201).json({ saved: true, id });
});

// ==================== MEMBERSHIP PAYMENT REQUEST ====================
app.post('/api/membership/request', requireAuth, (req, res) => {
  const planId = String(req.body.planId || '');
  const cycle = req.body.cycle === 'annual' ? 'annual' : 'monthly';
  const currency = req.body.currency === 'USD' ? 'USD' : 'HNL';
  const method = String(req.body.method || 'Transferencia bancaria').slice(0, 80);
  const referenceCode = String(req.body.referenceCode || '').trim().slice(0, 100);
  const note = String(req.body.note || '').trim().slice(0, 240);

  if (!referenceCode) return res.status(400).json({ error: 'Ingresa el número de comprobante o referencia.' });
  const plan = getPlans().find(p => p.id === planId && p.id !== 'free');
  if (!plan) return res.status(400).json({ error: 'Plan no válido.' });

  const base = currency === 'HNL' ? plan.monthlyHnl : plan.monthlyUsd;
  const factor = cycle === 'annual' ? 12 * (1 - plan.annualDiscountPct / 100) : 1;
  const amount = Math.round(base * factor * 100) / 100;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO payment_requests (id, user_id, plan_id, cycle, currency, amount, method, reference_code, note, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(id, req.user.id, plan.id, cycle, currency, amount, method, referenceCode, note, now);

  res.status(201).json({ ok: true, id, amount, currency, status: 'pending' });
});

// ==================== ADMIN CMS API ====================
app.get('/api/admin/stats', requireAdmin, (_req, res) => {
  const books = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN status='published' THEN 1 ELSE 0 END) AS published, COALESCE(SUM(total_pages),0) AS pages, COALESCE(SUM(readers_count),0) AS reads FROM books`).get();
  const users = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN plan_id != 'free' AND plan_status='active' THEN 1 ELSE 0 END) AS paid FROM users`).get();
  const pendingPayments = db.prepare(`SELECT COUNT(*) AS c FROM payment_requests WHERE status = 'pending'`).get().c;
  res.json({
    booksTotal: books.total || 0,
    booksPublished: books.published || 0,
    totalPages: books.pages || 0,
    totalReads: books.reads || 0,
    usersTotal: users.total || 0,
    paidMembers: users.paid || 0,
    pendingPayments
  });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const allowedKeys = [
    'siteName', 'siteTagline', 'heroEyebrow', 'heroTitle', 'heroSubtitle',
    'accentColor', 'defaultCurrency', 'watermarkLabel', 'contactEmail',
    'paymentInstructions', 'footerText'
  ];
  const patch = {};
  for (const key of allowedKeys) {
    if (req.body[key] !== undefined) {
      patch[key] = String(req.body[key]).trim().slice(0, 600);
    }
  }
  if (patch.accentColor && !/^#[0-9a-fA-F]{6}$/.test(patch.accentColor)) {
    return res.status(400).json({ error: 'Color inválido. Usa formato hexadecimal (#1b5e43).' });
  }
  if (patch.defaultCurrency && !['HNL', 'USD'].includes(patch.defaultCurrency)) {
    return res.status(400).json({ error: 'Moneda no válida.' });
  }
  const updated = setSettings(patch);
  res.json({ settings: updated });
});

app.put('/api/admin/plans/:id', requireAdmin, (req, res) => {
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan no encontrado.' });

  const name = String(req.body.name ?? plan.name).trim().slice(0, 60);
  const description = String(req.body.description ?? plan.description).trim().slice(0, 240);
  const monthlyHnl = Math.max(0, Number(req.body.monthlyHnl ?? plan.monthly_hnl));
  const monthlyUsd = Math.max(0, Number(req.body.monthlyUsd ?? plan.monthly_usd));
  const annualDiscountPct = Math.max(0, Math.min(80, Number(req.body.annualDiscountPct ?? plan.annual_discount_pct)));
  const isPopular = req.body.isPopular === undefined ? plan.is_popular : (req.body.isPopular ? 1 : 0);
  const features = Array.isArray(req.body.features)
    ? req.body.features.map(f => String(f).trim()).filter(Boolean).slice(0, 12)
    : JSON.parse(plan.features_json || '[]');

  db.prepare(`
    UPDATE plans
    SET name = ?, description = ?, monthly_hnl = ?, monthly_usd = ?, annual_discount_pct = ?, features_json = ?, is_popular = ?
    WHERE id = ?
  `).run(name, description, monthlyHnl, monthlyUsd, annualDiscountPct, JSON.stringify(features), isPopular, plan.id);

  res.json({ plans: getPlans() });
});

app.get('/api/admin/books', requireAdmin, (_req, res) => {
  const books = db.prepare('SELECT * FROM books ORDER BY created_at DESC').all().map(mapBook);
  res.json({ books });
});

app.post('/api/admin/books', requireAdmin, (req, res, next) => {
  upload.fields([{ name: 'pdf', maxCount: 1 }, { name: 'cover', maxCount: 1 }])(req, res, err => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}, async (req, res) => {
  const pdfFile = req.files?.pdf?.[0];
  const coverFile = req.files?.cover?.[0];
  if (!pdfFile) return res.status(400).json({ error: 'Debes adjuntar un archivo PDF.' });

  try {
    const title = String(req.body.title || '').trim();
    const author = String(req.body.author || '').trim();
    const category = String(req.body.category || 'General').trim();
    const description = String(req.body.description || '').trim();
    const year = parseInt(req.body.year, 10) || new Date().getFullYear();
    const requiredPlanId = ['free', 'essential', 'pro'].includes(req.body.requiredPlanId)
      ? req.body.requiredPlanId
      : 'essential';
    const status = req.body.status === 'draft' ? 'draft' : 'published';

    if (!title || !author) {
      fs.unlinkSync(pdfFile.path);
      if (coverFile) fs.unlinkSync(coverFile.path);
      return res.status(400).json({ error: 'Título y autor son obligatorios.' });
    }

    const totalPages = await getPdfPageCount(pdfFile.path);
    const previewPages = Math.max(1, Math.min(parseInt(req.body.previewPages, 10) || 2, totalPages));

    const id = crypto.randomUUID();
    const baseSlug = slugify(title);
    const slugExists = db.prepare('SELECT id FROM books WHERE slug = ?').get(baseSlug);
    const slug = slugExists ? `${baseSlug}-${id.slice(0, 6)}` : baseSlug;
    const count = db.prepare('SELECT COUNT(*) AS c FROM books').get().c;
    const pal = COVER_PALETTES[count % COVER_PALETTES.length];
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO books (id, slug, title, author, category, description, year, required_plan_id, preview_pages, total_pages, pdf_filename, cover_filename, cover_bg, cover_fg, status, readers_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id, slug, title, author, category, description, year, requiredPlanId,
      previewPages, totalPages, pdfFile.filename, coverFile ? coverFile.filename : null,
      pal[0], pal[1], status, now, now
    );

    const book = mapBook(db.prepare('SELECT * FROM books WHERE id = ?').get(id));
    res.status(201).json({ book });
  } catch (err) {
    try { fs.unlinkSync(pdfFile.path); } catch {}
    if (coverFile) { try { fs.unlinkSync(coverFile.path); } catch {} }
    console.error('Error uploading PDF:', err);
    res.status(400).json({ error: 'No se pudo procesar el archivo PDF. Verifica que no esté dañado.' });
  }
});

app.put('/api/admin/books/:id', requireAdmin, (req, res, next) => {
  upload.fields([{ name: 'pdf', maxCount: 1 }, { name: 'cover', maxCount: 1 }])(req, res, err => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}, async (req, res) => {
  const existing = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id);
  const newPdf = req.files?.pdf?.[0];
  const newCover = req.files?.cover?.[0];
  if (!existing) {
    if (newPdf) try { fs.unlinkSync(newPdf.path); } catch {}
    if (newCover) try { fs.unlinkSync(newCover.path); } catch {}
    return res.status(404).json({ error: 'Libro no encontrado.' });
  }

  try {
    let totalPages = existing.total_pages;
    let pdfFilename = existing.pdf_filename;
    if (newPdf) {
      totalPages = await getPdfPageCount(newPdf.path);
      pdfFilename = newPdf.filename;
      try { fs.unlinkSync(safeResolveIn(config.pdfDir, existing.pdf_filename)); } catch {}
    }

    let coverFilename = existing.cover_filename;
    if (newCover) {
      coverFilename = newCover.filename;
      if (existing.cover_filename) {
        try { fs.unlinkSync(safeResolveIn(config.coverDir, existing.cover_filename)); } catch {}
      }
    }

    const title = String(req.body.title ?? existing.title).trim();
    const author = String(req.body.author ?? existing.author).trim();
    const category = String(req.body.category ?? existing.category).trim();
    const description = String(req.body.description ?? existing.description).trim();
    const year = parseInt(req.body.year, 10) || existing.year;
    const requiredPlanId = ['free', 'essential', 'pro'].includes(req.body.requiredPlanId)
      ? req.body.requiredPlanId
      : existing.required_plan_id;
    const status = req.body.status === 'draft' ? 'draft' : (req.body.status === 'published' ? 'published' : existing.status);
    const previewPages = Math.max(1, Math.min(parseInt(req.body.previewPages, 10) || existing.preview_pages, totalPages));

    db.prepare(`
      UPDATE books
      SET title = ?, author = ?, category = ?, description = ?, year = ?, required_plan_id = ?, preview_pages = ?, total_pages = ?, pdf_filename = ?, cover_filename = ?, status = ?, updated_at = ?
      WHERE id = ?
    `).run(title, author, category, description, year, requiredPlanId, previewPages, totalPages, pdfFilename, coverFilename, status, new Date().toISOString(), existing.id);

    invalidatePreviewCache(existing.id);
    const book = mapBook(db.prepare('SELECT * FROM books WHERE id = ?').get(existing.id));
    res.json({ book });
  } catch (err) {
    if (newPdf) try { fs.unlinkSync(newPdf.path); } catch {}
    if (newCover) try { fs.unlinkSync(newCover.path); } catch {}
    res.status(400).json({ error: 'Error actualizando la publicación.' });
  }
});

app.delete('/api/admin/books/:id', requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Libro no encontrado.' });
  db.prepare('DELETE FROM books WHERE id = ?').run(existing.id);
  invalidatePreviewCache(existing.id);
  try { fs.unlinkSync(safeResolveIn(config.pdfDir, existing.pdf_filename)); } catch {}
  if (existing.cover_filename) {
    try { fs.unlinkSync(safeResolveIn(config.coverDir, existing.cover_filename)); } catch {}
  }
  res.json({ ok: true });
});

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY created_at DESC').all().map(mapUser);
  res.json({ users });
});

app.put('/api/admin/users/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Usuario no encontrado.' });

  const planId = ['free', 'essential', 'pro'].includes(req.body.planId) ? req.body.planId : row.plan_id;
  const planStatus = ['active', 'expired', 'canceled'].includes(req.body.planStatus) ? req.body.planStatus : row.plan_status;
  const role = ['reader', 'admin'].includes(req.body.role) ? req.body.role : row.role;
  const planExpiresAt = req.body.planExpiresAt === '' ? null : (req.body.planExpiresAt ?? row.plan_expires_at);

  // Prevent locking yourself out of admin role
  if (row.id === req.user.id && role !== 'admin') {
    return res.status(400).json({ error: 'No puedes quitarte el rol de administrador a ti mismo.' });
  }

  db.prepare(`
    UPDATE users SET plan_id = ?, plan_status = ?, role = ?, plan_expires_at = ? WHERE id = ?
  `).run(planId, planStatus, role, planExpiresAt, row.id);

  res.json({ user: mapUser(db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)) });
});

app.get('/api/admin/payments', requireAdmin, (_req, res) => {
  const rows = db.prepare(`
    SELECT pr.*, u.email AS user_email, u.name AS user_name
    FROM payment_requests pr
    JOIN users u ON u.id = pr.user_id
    ORDER BY CASE pr.status WHEN 'pending' THEN 0 ELSE 1 END, pr.created_at DESC
  `).all().map(r => ({
    id: r.id,
    userId: r.user_id,
    userEmail: r.user_email,
    userName: r.user_name,
    planId: r.plan_id,
    cycle: r.cycle,
    currency: r.currency,
    amount: r.amount,
    method: r.method,
    referenceCode: r.reference_code,
    note: r.note,
    status: r.status,
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at
  }));
  res.json({ payments: rows });
});

app.post('/api/admin/payments/:id/approve', requireAdmin, (req, res) => {
  const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(req.params.id);
  if (!pr) return res.status(404).json({ error: 'Solicitud no encontrada.' });
  if (pr.status !== 'pending') return res.status(400).json({ error: 'Esta solicitud ya fue procesada.' });

  const days = pr.cycle === 'annual' ? 365 : 30;
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();

  db.prepare(`UPDATE payment_requests SET status = 'approved', reviewed_at = ? WHERE id = ?`).run(now, pr.id);
  db.prepare(`UPDATE users SET plan_id = ?, plan_status = 'active', plan_expires_at = ? WHERE id = ?`).run(pr.plan_id, expiresAt, pr.user_id);

  res.json({ ok: true, expiresAt });
});

app.post('/api/admin/payments/:id/reject', requireAdmin, (req, res) => {
  const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(req.params.id);
  if (!pr) return res.status(404).json({ error: 'Solicitud no encontrada.' });
  if (pr.status !== 'pending') return res.status(400).json({ error: 'Esta solicitud ya fue procesada.' });
  db.prepare(`UPDATE payment_requests SET status = 'rejected', reviewed_at = ? WHERE id = ?`).run(new Date().toISOString(), pr.id);
  res.json({ ok: true });
});

app.post('/api/admin/change-password', requireAdmin, (req, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 10) {
    return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 10 caracteres.' });
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(currentPassword, row.password_hash)) {
    return res.status(400).json({ error: 'La contraseña actual no coincide.' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), row.id);
  // Remove initial generated credentials file if present
  const credFile = path.join(config.dataDir, '.initial-admin');
  if (fs.existsSync(credFile)) {
    try { fs.unlinkSync(credFile); } catch {}
  }
  res.json({ ok: true });
});

// ==================== STATIC ASSETS & SPA FALLBACK ====================
app.use(express.static(path.join(config.rootDir, 'public')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint no encontrado.' });
  }
  res.sendFile(path.join(config.rootDir, 'public', 'index.html'));
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Error interno del servidor.' });
});

seedIfEmpty()
  .then(() => {
    app.listen(config.port, '0.0.0.0', () => {
      console.log(`Folio ejecutándose en http://0.0.0.0:${config.port}`);
    });
  })
  .catch(err => {
    console.error('Error iniciando Folio:', err);
    process.exit(1);
  });
