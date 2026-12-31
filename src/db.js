const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashPassword } = require('./auth');
const { createSamplePdf } = require('./pdfService');

const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      monthly_hnl REAL NOT NULL DEFAULT 0,
      monthly_usd REAL NOT NULL DEFAULT 0,
      annual_discount_pct REAL NOT NULL DEFAULT 20,
      features_json TEXT NOT NULL DEFAULT '[]',
      rank INTEGER NOT NULL DEFAULT 0,
      is_popular INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'reader',
      plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id),
      plan_status TEXT NOT NULL DEFAULT 'active',
      plan_expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      year INTEGER NOT NULL DEFAULT 2026,
      required_plan_id TEXT NOT NULL DEFAULT 'essential' REFERENCES plans(id),
      preview_pages INTEGER NOT NULL DEFAULT 2,
      total_pages INTEGER NOT NULL DEFAULT 1,
      pdf_filename TEXT NOT NULL,
      cover_filename TEXT,
      cover_bg TEXT NOT NULL,
      cover_fg TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      readers_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reading_progress (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      page INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, book_id)
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      page INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (user_id, book_id, page)
    );

    CREATE TABLE IF NOT EXISTS payment_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES plans(id),
      cycle TEXT NOT NULL DEFAULT 'monthly',
      currency TEXT NOT NULL DEFAULT 'HNL',
      amount REAL NOT NULL,
      method TEXT NOT NULL,
      reference_code TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );
  `);
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      out[r.key] = r.value;
    }
  }
  return out;
}

function setSettings(partial) {
  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const [k, v] of Object.entries(partial)) {
    upsert.run(k, JSON.stringify(v));
  }
  return getAllSettings();
}

function getPlans() {
  return db.prepare('SELECT * FROM plans ORDER BY rank ASC').all().map(p => ({
    id: p.id,
    name: p.name,
    description: p.description,
    monthlyHnl: p.monthly_hnl,
    monthlyUsd: p.monthly_usd,
    annualDiscountPct: p.annual_discount_pct,
    features: JSON.parse(p.features_json || '[]'),
    rank: p.rank,
    isPopular: Boolean(p.is_popular),
    active: Boolean(p.active)
  }));
}

function slugify(str) {
  return String(str || 'libro')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 64) || 'libro';
}

function mapBook(b) {
  if (!b) return null;
  return {
    id: b.id,
    slug: b.slug,
    title: b.title,
    author: b.author,
    category: b.category,
    description: b.description,
    year: b.year,
    requiredPlanId: b.required_plan_id,
    previewPages: b.preview_pages,
    totalPages: b.total_pages,
    coverUrl: b.cover_filename ? `/api/covers/${encodeURIComponent(b.cover_filename)}` : null,
    coverBg: b.cover_bg,
    coverFg: b.cover_fg,
    status: b.status,
    readersCount: b.readers_count,
    createdAt: b.created_at,
    updatedAt: b.updated_at
  };
}

function mapUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    planId: u.plan_id,
    planStatus: u.plan_status,
    planExpiresAt: u.plan_expires_at,
    createdAt: u.created_at
  };
}

function getEffectivePlanId(user) {
  if (!user) return 'free';
  if (user.role === 'admin') return 'pro';
  if (user.planStatus !== 'active') return 'free';
  if (user.planExpiresAt && new Date(user.planExpiresAt).getTime() < Date.now()) return 'free';
  return user.planId || 'free';
}

async function seedIfEmpty() {
  initSchema();

  const settingsCount = db.prepare('SELECT COUNT(*) AS c FROM settings').get().c;
  if (settingsCount === 0) {
    setSettings({
      siteName: 'Folio',
      siteTagline: 'Biblioteca Digital',
      heroEyebrow: 'Lectura protegida en navegador — sin descargas',
      heroTitle: 'Publicaciones digitales en un lector creado para leer sin distracciones',
      heroSubtitle: 'Explora libros y guías en PDF directamente desde la web mediante membresía. Las páginas protegidas nunca se envían si no tienes el plan activo.',
      accentColor: '#1b5e43',
      defaultCurrency: 'HNL',
      watermarkLabel: 'SOLO LECTURA',
      contactEmail: 'soporte@folio.local',
      paymentInstructions: 'Realiza tu transferencia bancaria o pago local y registra el número de referencia aquí. El administrador validará y activará tu membresía en minutos.',
      footerText: 'Folio — Plataforma editorial de contenido digital protegido.'
    });
  }

  const plansCount = db.prepare('SELECT COUNT(*) AS c FROM plans').get().c;
  if (plansCount === 0) {
    const insertPlan = db.prepare(`
      INSERT INTO plans (id, name, description, monthly_hnl, monthly_usd, annual_discount_pct, features_json, rank, is_popular, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertPlan.run(
      'free', 'Lector Libre',
      'Explora el catálogo y disfruta títulos abiertos y vistas previas protegidas.',
      0, 0, 0,
      JSON.stringify([
        'Acceso completo a libros gratuitos',
        'Vista previa protegida en libros de pago',
        'Lector PDF.js con modos Papel, Sepia y Noche',
        'Registro de cuenta personal'
      ]),
      0, 0
    );
    insertPlan.run(
      'essential', 'Esencial',
      'Ideal para lectores frecuentes que buscan acceso a la colección principal.',
      199, 7.99, 20,
      JSON.stringify([
        'Todo lo incluido en Lector Libre',
        'Acceso ilimitado a libros Gratis y Esencial',
        'Progreso y marcadores sincronizados en servidor',
        'Lectura protegida en móvil y escritorio'
      ]),
      1, 1
    );
    insertPlan.run(
      'pro', 'Pro Total',
      'Acceso total a toda la biblioteca, incluyendo ediciones técnicas y lanzamientos.',
      399, 15.99, 20,
      JSON.stringify([
        'Todo lo incluido en Esencial',
        'Acceso completo a libros Pro y novedades',
        'Prioridad en nuevas ediciones editoriales',
        'Soporte directo del equipo editorial'
      ]),
      2, 0
    );
  }

  const adminExists = db.prepare('SELECT id FROM users WHERE role = ?').get('admin');
  if (!adminExists) {
    const initialPassword = config.adminPasswordEnv || crypto.randomBytes(9).toString('base64url');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, plan_id, plan_status, plan_expires_at, created_at)
      VALUES (?, ?, ?, ?, 'admin', 'pro', 'active', NULL, ?)
    `).run(crypto.randomUUID(), config.adminEmail, 'Administrador', hashPassword(initialPassword), now);

    if (!config.adminPasswordEnv) {
      const credFile = path.join(config.dataDir, '.initial-admin');
      fs.writeFileSync(
        credFile,
        `EMAIL=${config.adminEmail}\nPASSWORD=${initialPassword}\n`,
        { mode: 0o600 }
      );
      console.log('==============================================================');
      console.log('Cuenta administradora inicial creada:');
      console.log(`  Correo:     ${config.adminEmail}`);
      console.log(`  Contraseña: ${initialPassword}`);
      console.log(`  (También guardada en ${credFile}. Cámbiala desde /admin)`);
      console.log('==============================================================');
    } else {
      console.log(`Cuenta administradora inicial creada para ${config.adminEmail} (usando ADMIN_PASSWORD).`);
    }
  }

  const booksCount = db.prepare('SELECT COUNT(*) AS c FROM books').get().c;
  if (booksCount === 0) {
    const samples = [
      {
        title: 'Sistemas Web Modernos',
        author: 'Diego Castellanos',
        category: 'Tecnología',
        requiredPlanId: 'essential',
        previewPages: 2,
        coverBg: 'linear-gradient(155deg, #1b4332, #0b2419)',
        coverFg: '#edf6f0',
        description: 'Guía práctica sobre arquitectura web, protección de PDFs con tokens firmados, almacenamiento privado y membresías.',
        pages: [
          { heading: 'Capitulo 1: Arquitectura editorial', paragraphs: [
            'Una plataforma de publicaciones digitales equilibra fluidez de lectura con proteccion real del archivo fuente. El PDF original nunca debe exponerse en una carpeta publica.',
            'En Folio cada documento se guarda en almacenamiento privado y se sirve mediante tokens firmados de corta duracion emitidos por el servidor tras validar la membresia.'
          ]},
          { heading: 'Vista previa: Renderizado en canvas', paragraphs: [
            'Al utilizar PDF.js sobre un elemento HTML5 canvas, eliminamos el visor nativo del navegador con boton de descarga y estampamos una marca de agua dinamica con el correo del lector.',
            'Las paginas siguientes pertenecen a la edicion protegida. En un plan sin acceso, el servidor recorta fisicamente el PDF y solo entrega las primeras paginas.'
          ]},
          { heading: 'Capitulo 2: Recorte real en servidor', paragraphs: [
            'Cuando el usuario no tiene el nivel de membresia requerido, el backend genera un PDF de vista previa usando pdf-lib que contiene unicamente las paginas permitidas.',
            'De esta forma, incluso inspeccionando el trafico de red, las paginas bloqueadas jamas viajan hacia el navegador.'
          ]},
          { heading: 'Capitulo 3: Tokens y expiracion', paragraphs: [
            'Cada solicitud de apertura firma un token HMAC-SHA256 con duracion de 5 minutos vinculado al libro y al usuario autenticado.',
            'Esto evita compartir enlaces temporales entre cuentas y prepara la arquitectura para escalar hacia Cloudflare R2 o Amazon S3.'
          ]},
          { heading: 'Capitulo 4: Metricas y crecimiento', paragraphs: [
            'Conocer que titulos y capitulos generan mayor lectura ayuda a definir el calendario editorial y priorizar nuevas obras de mayor impacto.'
          ]}
        ]
      },
      {
        title: 'Manifiesto de la Edicion Digital',
        author: 'Editorial Folio',
        category: 'Literatura',
        requiredPlanId: 'free',
        previewPages: 4,
        coverBg: 'linear-gradient(155deg, #4a3f35, #221d18)',
        coverFg: '#f5f1ec',
        description: 'Edicion abierta de bienvenida: por que leer en linea por suscripcion sostiene a autores independientes y facilita el acceso.',
        pages: [
          { heading: '1. Leer sin fronteras', paragraphs: [
            'La publicacion digital permite que una obra escrita hoy este disponible al instante para cualquier lector desde su telefono o computadora.',
            'Esta edicion es gratuita para que pruebes el lector protegido, los temas Papel, Sepia y Noche, y el sistema de marcadores.'
          ]},
          { heading: '2. El valor de la membresia', paragraphs: [
            'El modelo de suscripcion crea un puente sostenible entre lectores curiosos y autores independientes: tu biblioteca crece mes a mes con ediciones actualizadas.'
          ]},
          { heading: '3. Comodidad tipografica', paragraphs: [
            'El contraste suave, el zoom ajustable y la memoria de la ultima pagina convierten la lectura en pantalla en una experiencia placentera.'
          ]},
          { heading: '4. Como administrar tu sitio', paragraphs: [
            'Ingresa al Panel Administrador en /admin para subir tus propios archivos PDF reales, cambiar colores, precios, textos de portada y gestionar usuarios.'
          ]}
        ]
      },
      {
        title: 'Finanzas para PyMEs y Membresias',
        author: 'Mariana Solorzano',
        category: 'Negocios',
        requiredPlanId: 'pro',
        previewPages: 2,
        coverBg: 'linear-gradient(155deg, #1e3a5f, #0f1f36)',
        coverFg: '#eef4fb',
        description: 'Flujo de caja, estrategia de precios recurrentes y proyecciones financieras para negocios digitales en Latinoamerica.',
        pages: [
          { heading: '1. Flujo de caja real', paragraphs: [
            'Una editorial digital sana observa el ingreso mensual recurrente (MRR), su punto de equilibrio y el margen despues de comisiones de pago.',
            'Ofrecer un plan anual con descuento mejora la liquidez inicial y reduce la tasa de cancelacion.'
          ]},
          { heading: '2. Estructura de planes', paragraphs: [
            'Mantener entre dos y tres niveles claros (Gratis, Esencial y Pro) reduce la duda de compra y destaca el plan recomendado.'
          ]},
          { heading: '3. Metodos de pago locales', paragraphs: [
            'En Centroamerica combinar pagos con tarjeta (Stripe, Tilopay, Pagadito, BAC) y transferencias bancarias verificables desde el panel admin maximiza la conversion.'
          ]},
          { heading: '4. Proyeccion trimestral', paragraphs: [
            'Revisa cada trimestre renovaciones, libros mas leidos y retroalimentacion de tus suscriptores para decidir que colecciones ampliar.'
          ]}
        ]
      }
    ];

    const insertBook = db.prepare(`
      INSERT INTO books (id, slug, title, author, category, description, year, required_plan_id, preview_pages, total_pages, pdf_filename, cover_filename, cover_bg, cover_fg, status, readers_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 2026, ?, ?, ?, ?, NULL, ?, ?, 'published', ?, ?, ?)
    `);

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const id = crypto.randomUUID();
      const slug = slugify(s.title);
      const pdfFilename = `${slug}.pdf`;
      const pdfPath = path.join(config.pdfDir, pdfFilename);
      await createSamplePdf({
        outputPath: pdfPath,
        title: s.title,
        author: s.author,
        pages: s.pages
      });
      const now = new Date().toISOString();
      insertBook.run(
        id, slug, s.title, s.author, s.category, s.description,
        s.requiredPlanId, s.previewPages, s.pages.length, pdfFilename,
        s.coverBg, s.coverFg, 120 + i * 75, now, now
      );
    }
  }
}

module.exports = {
  db,
  seedIfEmpty,
  getAllSettings,
  setSettings,
  getPlans,
  slugify,
  mapBook,
  mapUser,
  getEffectivePlanId
};
