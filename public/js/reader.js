import * as pdfjsLib from '/vendor/pdfjs/pdf.mjs';
import { api, showToast } from './api.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';

let pdfDoc = null;
let sessionInfo = null;
let currentPage = 1;
let zoom = 1;
let readerTheme = localStorage.getItem('folio_reader_theme') || 'paper';
let renderTask = null;
let onNavigatePlans = () => {};
let onProgressSaved = () => {};
let getBookmarks = () => [];
let getUser = () => null;
let onBookmarkToggle = async () => false;

const els = {};

function cacheEls() {
  if (els.modal) return;
  els.modal = document.getElementById('reader-modal');
  els.title = document.getElementById('reader-title');
  els.meta = document.getElementById('reader-meta');
  els.stage = document.getElementById('reader-stage');
  els.loading = document.getElementById('reader-loading');
  els.canvas = document.getElementById('pdf-canvas');
  els.paywall = document.getElementById('reader-paywall');
  els.paywallCopy = document.getElementById('paywall-copy');
  els.progressBar = document.getElementById('reader-progress-bar');
  els.pageInput = document.getElementById('page-input');
  els.pageTotal = document.getElementById('page-total');
  els.prevBtn = document.getElementById('page-prev');
  els.nextBtn = document.getElementById('page-next');
  els.zoomReadout = document.getElementById('zoom-readout');
  els.bookmarkIcon = document.getElementById('reader-bookmark-icon');
}

export function initReader({ navigatePlans, progressSaved, bookmarksGetter, userGetter, toggleBookmark }) {
  cacheEls();
  onNavigatePlans = navigatePlans;
  onProgressSaved = progressSaved;
  getBookmarks = bookmarksGetter;
  getUser = userGetter;
  onBookmarkToggle = toggleBookmark;

  document.getElementById('reader-close').addEventListener('click', closeReader);
  els.prevBtn.addEventListener('click', () => goToPage(currentPage - 1));
  els.nextBtn.addEventListener('click', () => goToPage(currentPage + 1));
  els.pageInput.addEventListener('change', () => {
    const n = parseInt(els.pageInput.value, 10);
    if (!Number.isNaN(n)) goToPage(n);
  });

  document.getElementById('zoom-in').addEventListener('click', () => {
    zoom = Math.min(1.6, Math.round((zoom + 0.15) * 100) / 100);
    els.zoomReadout.textContent = `${Math.round(zoom * 100)}%`;
    renderPage();
  });
  document.getElementById('zoom-out').addEventListener('click', () => {
    zoom = Math.max(0.7, Math.round((zoom - 0.15) * 100) / 100);
    els.zoomReadout.textContent = `${Math.round(zoom * 100)}%`;
    renderPage();
  });

  document.querySelectorAll('#reader-theme-group .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      readerTheme = btn.dataset.rtheme;
      localStorage.setItem('folio_reader_theme', readerTheme);
      applyTheme();
    });
  });

  document.getElementById('reader-bookmark').addEventListener('click', async () => {
    if (!sessionInfo) return;
    if (!getUser()) {
      showToast('Inicia sesión para guardar marcadores.');
      return;
    }
    const saved = await onBookmarkToggle(sessionInfo.book.id, currentPage);
    updateBookmarkIcon(saved);
    showToast(saved ? `Página ${currentPage} guardada en marcadores` : 'Marcador eliminado');
  });

  document.getElementById('paywall-plans-btn').addEventListener('click', () => {
    closeReader();
    onNavigatePlans();
  });
  document.getElementById('paywall-back-btn').addEventListener('click', () => {
    els.paywall.classList.add('hidden');
  });

  // Deter casual downloads / copying inside the protected reader
  els.stage.addEventListener('contextmenu', e => {
    e.preventDefault();
    showToast('Clic derecho deshabilitado para proteger la publicación.');
  });

  document.addEventListener('keydown', e => {
    if (els.modal.classList.contains('hidden')) return;
    if ((e.ctrlKey || e.metaKey) && ['s', 'p', 'u'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      showToast('Guardar o imprimir está restringido en el lector.');
      return;
    }
    if (e.key === 'ArrowRight') goToPage(currentPage + 1);
    if (e.key === 'ArrowLeft') goToPage(currentPage - 1);
    if (e.key === 'Escape') closeReader();
  });

  applyTheme();
}

function applyTheme() {
  els.canvas.classList.remove('theme-sepia', 'theme-night');
  if (readerTheme === 'sepia') els.canvas.classList.add('theme-sepia');
  if (readerTheme === 'night') els.canvas.classList.add('theme-night');
  document.querySelectorAll('#reader-theme-group .seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.rtheme === readerTheme);
  });
}

function updateBookmarkIcon(forceState) {
  if (!sessionInfo) return;
  const exists = typeof forceState === 'boolean'
    ? forceState
    : getBookmarks().some(b => b.bookId === sessionInfo.book.id && b.page === currentPage);
  els.bookmarkIcon.setAttribute('fill', exists ? 'currentColor' : 'none');
}

export async function openReader(bookId, startPage = 1) {
  cacheEls();
  els.modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  els.loading.classList.remove('hidden');
  els.paywall.classList.add('hidden');
  els.canvas.style.opacity = '0.2';

  try {
    sessionInfo = await api(`/api/reader/token/${encodeURIComponent(bookId)}`);
    els.title.textContent = sessionInfo.book.title;
    els.meta.textContent = sessionInfo.fullAccess
      ? `${sessionInfo.book.author} · Acceso completo (${sessionInfo.book.totalPages} págs.)`
      : `${sessionInfo.book.author} · Vista previa protegida (${sessionInfo.allowedPages} de ${sessionInfo.book.totalPages} págs.)`;

    // Fetch real PDF bytes through the short-lived token endpoint
    const resp = await fetch(sessionInfo.streamUrl, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error('No se pudo cargar el documento PDF.');
    const buf = await resp.arrayBuffer();

    if (pdfDoc) {
      await pdfDoc.destroy();
      pdfDoc = null;
    }

    pdfDoc = await pdfjsLib.getDocument({ data: buf, disableAutoFetch: true, disableStream: true }).promise;
    currentPage = Math.max(1, Math.min(startPage, pdfDoc.numPages));
    zoom = 1;
    els.zoomReadout.textContent = '100%';
    els.pageTotal.textContent = `de ${sessionInfo.book.totalPages}`;
    els.pageInput.max = pdfDoc.numPages;

    els.loading.classList.add('hidden');
    els.canvas.style.opacity = '1';
    applyTheme();
    await renderPage();
  } catch (err) {
    els.loading.classList.add('hidden');
    showToast(err.message || 'Error abriendo el PDF');
    closeReader();
  }
}

export function closeReader() {
  if (!els.modal) return;
  els.modal.classList.add('hidden');
  document.body.style.overflow = '';
  if (renderTask) {
    try { renderTask.cancel(); } catch {}
    renderTask = null;
  }
  if (pdfDoc) {
    pdfDoc.destroy().catch(() => {});
    pdfDoc = null;
  }
  sessionInfo = null;
}

async function goToPage(n) {
  if (!pdfDoc || !sessionInfo) return;
  if (n < 1) return;
  if (n > pdfDoc.numPages) {
    if (!sessionInfo.fullAccess) {
      showPaywall();
    }
    return;
  }
  currentPage = n;
  els.paywall.classList.add('hidden');
  await renderPage();
  els.stage.scrollTop = 0;

  if (getUser()) {
    try {
      await api('/api/progress', {
        method: 'POST',
        body: { bookId: sessionInfo.book.id, page: currentPage }
      });
      onProgressSaved(sessionInfo.book.id, currentPage);
    } catch {}
  }
}

function showPaywall() {
  els.paywallCopy.textContent =
    `El servidor entregó únicamente las ${sessionInfo.allowedPages} páginas gratuitas de vista previa. Activa una membresía para desbloquear las ${sessionInfo.book.totalPages} páginas completas.`;
  els.paywall.classList.remove('hidden');
  els.paywall.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function stampWatermark(ctx, width, height, text) {
  ctx.save();
  ctx.fillStyle = 'rgba(40, 40, 40, 0.085)';
  ctx.font = '600 18px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  const stepY = Math.max(200, Math.round(height / 4));
  const stepX = Math.max(300, Math.round(width / 2));
  for (let y = 110; y < height; y += stepY) {
    for (let x = 150; x < width; x += stepX) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.42);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}

async function renderPage() {
  if (!pdfDoc || !sessionInfo) return;
  if (renderTask) {
    try { renderTask.cancel(); } catch {}
  }

  const page = await pdfDoc.getPage(currentPage);
  const baseViewport = page.getViewport({ scale: 1 });
  const stageMaxW = Math.min(els.stage.clientWidth - 36, 780);
  const fitScale = Math.max(0.55, (stageMaxW / baseViewport.width) * zoom);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: fitScale * dpr });

  els.canvas.width = viewport.width;
  els.canvas.height = viewport.height;
  els.canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
  els.canvas.style.height = `${Math.round(viewport.height / dpr)}px`;

  const ctx = els.canvas.getContext('2d');
  renderTask = page.render({ canvasContext: ctx, viewport });

  try {
    await renderTask.promise;
    stampWatermark(ctx, viewport.width, viewport.height, sessionInfo.watermarkText || 'SOLO LECTURA');
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  } finally {
    renderTask = null;
  }

  els.pageInput.value = currentPage;
  els.prevBtn.disabled = currentPage <= 1;
  els.nextBtn.disabled = sessionInfo.fullAccess && currentPage >= pdfDoc.numPages;
  const pct = Math.round((currentPage / sessionInfo.book.totalPages) * 100);
  els.progressBar.style.width = `${pct}%`;
  updateBookmarkIcon();

  if (!sessionInfo.fullAccess && currentPage === pdfDoc.numPages) {
    showPaywall();
  } else {
    els.paywall.classList.add('hidden');
  }
}
