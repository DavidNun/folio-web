import { api, esc, showToast } from './api.js';
import { initReader, openReader } from './reader.js';
import { initAdmin, renderAdmin } from './admin.js';

const state = {
  settings: {},
  plans: [],
  books: [],
  user: null,
  effectivePlanId: 'free',
  progress: {},
  bookmarks: [],
  paymentRequests: [],
  selectedCategory: 'Todos',
  billingCycle: 'monthly',
  currency: 'HNL',
  authMode: 'login',
  pendingPlanId: null
};

const ROUTE_MAP = {
  '/': 'catalog',
  '/mis-lecturas': 'library',
  '/membresias': 'plans',
  '/admin': 'admin'
};

function currentViewFromPath() {
  return ROUTE_MAP[window.location.pathname] || 'catalog';
}

function navigate(view) {
  const path = Object.entries(ROUTE_MAP).find(([, v]) => v === view)?.[0] || '/';
  if (window.location.pathname !== path) {
    window.history.pushState({}, '', path);
  }
  renderActiveView();
}

function planName(id) {
  return state.plans.find(p => p.id === id)?.name || id;
}

function planRank(id) {
  return state.plans.find(p => p.id === id)?.rank ?? 0;
}

function applySiteSettings() {
  const s = state.settings;
  document.title = `${s.siteName || 'Folio'} — ${s.siteTagline || 'Biblioteca Digital'}`;
  document.getElementById('brand-name').textContent = s.siteName || 'Folio';
  document.getElementById('brand-tagline').textContent = s.siteTagline || 'Biblioteca Digital';
  document.getElementById('hero-eyebrow').textContent = s.heroEyebrow || '';
  document.getElementById('hero-title').textContent = s.heroTitle || '';
  document.getElementById('hero-subtitle').textContent = s.heroSubtitle || '';
  document.getElementById('footer-text').textContent = s.footerText || '';
  document.getElementById('footer-contact').textContent = s.contactEmail || '';
  if (s.accentColor) {
    document.documentElement.style.setProperty('--accent', s.accentColor);
  }
}

function renderAuthHeader() {
  const area = document.getElementById('auth-area');
  const adminLink = document.getElementById('nav-admin-link');
  adminLink.classList.toggle('hidden', state.user?.role !== 'admin');

  if (!state.user) {
    area.innerHTML = `<button id="btn-open-login" class="btn btn-primary btn-sm">Iniciar sesión</button>`;
    area.querySelector('#btn-open-login').addEventListener('click', () => openAuthModal('login'));
    return;
  }

  area.innerHTML = `
    <span class="user-pill">${esc(state.user.name)} · <strong>${esc(planName(state.effectivePlanId))}</strong></span>
    <button id="btn-logout" class="btn btn-outline btn-sm">Salir</button>
  `;
  area.querySelector('#btn-logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    await refreshBootstrap();
    showToast('Sesión cerrada');
    if (currentViewFromPath() === 'admin') navigate('catalog');
  });
}

function coverMarkup(book) {
  if (book.coverUrl) {
    return `<img src="${esc(book.coverUrl)}" alt="${esc(book.title)}" loading="lazy" />`;
  }
  return `
    <span class="cover-meta">${esc(book.category)}</span>
    <div>
      <div class="cover-title">${esc(book.title)}</div>
      <div class="cover-meta" style="margin-top:4px;">${esc(book.author)}</div>
    </div>
  `;
}

function renderCatalog() {
  const featured = state.books.slice(0, 3);
  const heroCovers = document.getElementById('hero-covers');
  heroCovers.innerHTML = featured.map(b => `
    <button class="book-cover" data-open-book="${esc(b.id)}" style="background:${esc(b.coverBg)};color:${esc(b.coverFg)};" aria-label="Leer ${esc(b.title)}">
      ${coverMarkup(b)}
    </button>
  `).join('');

  const categories = ['Todos', ...new Set(state.books.map(b => b.category))];
  const chipsEl = document.getElementById('category-chips');
  chipsEl.innerHTML = categories.map(c => `
    <button class="chip ${c === state.selectedCategory ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>
  `).join('');
  chipsEl.querySelectorAll('.chip').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.cat;
      renderCatalog();
    });
  });

  const q = (document.getElementById('catalog-search').value || '').toLowerCase().trim();
  const tier = document.getElementById('catalog-tier-filter').value;
  const filtered = state.books.filter(b => {
    const okCat = state.selectedCategory === 'Todos' || b.category === state.selectedCategory;
    const okTier = tier === 'all' || b.requiredPlanId === tier;
    const okQ = !q || b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q) || b.category.toLowerCase().includes(q);
    return okCat && okTier && okQ;
  });

  document.getElementById('catalog-count').textContent = `${filtered.length} ${filtered.length === 1 ? 'publicación' : 'publicaciones'}`;
  const grid = document.getElementById('catalog-grid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="info-card muted" style="grid-column:1/-1;text-align:center;">No hay publicaciones que coincidan con tu búsqueda.</div>`;
    return;
  }

  const userRank = planRank(state.effectivePlanId);
  grid.innerHTML = filtered.map(b => {
    const unlocked = userRank >= planRank(b.requiredPlanId);
    const savedPage = state.progress[b.id];
    const pct = savedPage ? Math.min(100, Math.round((savedPage / b.totalPages) * 100)) : 0;
    return `
      <article class="book-card">
        <div class="book-card-body">
          <button class="book-cover book-card-cover" data-open-book="${esc(b.id)}" style="background:${esc(b.coverBg)};color:${esc(b.coverFg)};" aria-label="Leer ${esc(b.title)}">
            ${coverMarkup(b)}
          </button>
          <div class="book-card-info">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <span class="badge badge-${esc(b.requiredPlanId)}">${esc(planName(b.requiredPlanId))}</span>
              <span class="muted" style="font-size:11.5px;">${esc(b.category)}</span>
            </div>
            <h2 class="book-card-title">${esc(b.title)}</h2>
            <div class="muted" style="font-size:12px;">${esc(b.author)} · ${b.totalPages} págs.</div>
            <p class="book-card-desc">${esc(b.description)}</p>
          </div>
        </div>
        ${pct > 0 ? `
          <div>
            <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:4px;">
              <span class="muted">Progreso</span><strong>${pct}%</strong>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          </div>
        ` : ''}
        <div class="book-card-foot">
          <span>${unlocked ? 'Acceso completo' : `Vista previa (${b.previewPages} págs.)`}</span>
          <button class="btn btn-primary btn-sm" data-open-book="${esc(b.id)}">${savedPage ? 'Continuar' : 'Leer ahora'}</button>
        </div>
      </article>
    `;
  }).join('');

  document.querySelectorAll('[data-open-book]').forEach(el => {
    el.addEventListener('click', () => {
      const id = el.dataset.openBook;
      openReader(id, state.progress[id] || 1);
    });
  });
}

function renderLibrary() {
  const root = document.getElementById('library-content');
  if (!state.user) {
    root.innerHTML = `
      <div class="panel-card" style="max-width:480px;margin:20px auto;text-align:center;">
        <h3>Guarda tu progreso y marcadores</h3>
        <p class="muted">Inicia sesión o crea tu cuenta gratis para retomar tus libros en la página exacta.</p>
        <div><button id="lib-login-btn" class="btn btn-primary">Iniciar sesión</button></div>
      </div>
    `;
    root.querySelector('#lib-login-btn').addEventListener('click', () => openAuthModal('login'));
    return;
  }

  const progEntries = Object.entries(state.progress)
    .map(([bookId, page]) => ({ book: state.books.find(b => b.id === bookId), page }))
    .filter(x => x.book);

  root.innerHTML = `
    <div class="panel-card">
      <h3>En progreso</h3>
      ${progEntries.length ? `
        <div class="book-grid">
          ${progEntries.map(({ book, page }) => `
            <div class="info-card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <div class="min-w-0">
                <strong>${esc(book.title)}</strong>
                <div class="muted text-sm">Página ${page} de ${book.totalPages}</div>
              </div>
              <button class="btn btn-outline btn-sm" data-open-book="${esc(book.id)}" data-page="${page}">Continuar</button>
            </div>
          `).join('')}
        </div>
      ` : '<p class="muted">Todavía no has abierto ninguna publicación.</p>'}
    </div>
    <div class="panel-card">
      <h3>Marcadores guardados</h3>
      ${state.bookmarks.length ? `
        <div class="book-grid">
          ${state.bookmarks.map(bm => `
            <div class="info-card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <div class="min-w-0">
                <strong>${esc(bm.bookTitle)}</strong>
                <div class="muted text-sm">Página ${bm.page}</div>
              </div>
              <button class="btn btn-primary btn-sm" data-open-book="${esc(bm.bookId)}" data-page="${bm.page}">Ir</button>
            </div>
          `).join('')}
        </div>
      ` : '<p class="muted">Usa el icono de marcador dentro del lector para guardar páginas clave.</p>'}
    </div>
  `;

  root.querySelectorAll('[data-open-book]').forEach(btn => {
    btn.addEventListener('click', () => openReader(btn.dataset.openBook, Number(btn.dataset.page) || 1));
  });
}

function formatPlanPrice(plan) {
  const base = state.currency === 'HNL' ? plan.monthlyHnl : plan.monthlyUsd;
  if (!base) return state.currency === 'HNL' ? 'L. 0' : '$0';
  const discounted = state.billingCycle === 'annual' ? base * (1 - plan.annualDiscountPct / 100) : base;
  return state.currency === 'HNL'
    ? `L. ${Math.round(discounted)}`
    : `$${discounted.toFixed(2)}`;
}

function renderPlans() {
  document.querySelectorAll('[data-cycle]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.cycle === state.billingCycle);
  });
  document.querySelectorAll('[data-curr]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.curr === state.currency);
  });

  const grid = document.getElementById('plans-grid');
  grid.innerHTML = state.plans.map(p => {
    const isCurrent = state.user && state.effectivePlanId === p.id;
    return `
      <div class="plan-card ${p.isPopular ? 'popular' : ''}">
        ${p.isPopular ? '<span class="popular-tag">Más popular</span>' : ''}
        <div>
          <h2 style="margin:0 0 4px;font-family:var(--font-serif);font-size:22px;">${esc(p.name)}</h2>
          <p class="muted text-sm" style="margin:0;">${esc(p.description)}</p>
        </div>
        <div class="plan-price">
          <strong>${formatPlanPrice(p)}</strong>
          <span class="muted text-sm">/ mes${state.billingCycle === 'annual' && p.monthlyUsd > 0 ? ' (anual)' : ''}</span>
        </div>
        <ul class="plan-features">
          ${p.features.map(f => `<li><span style="color:var(--success);font-weight:700;">✓</span><span>${esc(f)}</span></li>`).join('')}
        </ul>
        <button class="btn ${p.isPopular ? 'btn-primary' : 'btn-outline'} btn-block" data-select-plan="${esc(p.id)}" ${isCurrent ? 'disabled' : ''}>
          ${isCurrent ? 'Plan activo' : (p.id === 'free' ? 'Crear cuenta gratis' : `Solicitar ${p.name}`)}
        </button>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-select-plan]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.selectPlan;
      if (!state.user) {
        openAuthModal(pid === 'free' ? 'register' : 'login');
        return;
      }
      if (pid === 'free') return;
      openPaymentModal(pid);
    });
  });

  document.getElementById('payment-instructions-box').innerHTML = `
    <strong style="display:block;margin-bottom:4px;">Cómo activar tu membresía</strong>
    <p class="muted text-sm" style="margin:0;">${esc(state.settings.paymentInstructions || '')}</p>
  `;

  const myBox = document.getElementById('my-payments-box');
  if (state.user && state.paymentRequests.length) {
    myBox.innerHTML = `
      <div class="panel-card">
        <h3>Mis solicitudes recientes</h3>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Plan</th><th>Monto</th><th>Referencia</th><th>Estado</th></tr></thead>
            <tbody>
              ${state.paymentRequests.map(r => `
                <tr>
                  <td>${esc(planName(r.planId))} (${r.cycle === 'annual' ? 'Anual' : 'Mensual'})</td>
                  <td>${r.currency === 'HNL' ? 'L.' : '$'} ${r.amount}</td>
                  <td>${esc(r.referenceCode)}</td>
                  <td><span class="badge badge-${esc(r.status)}">${esc(r.status)}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    myBox.innerHTML = '';
  }
}

function renderActiveView() {
  const view = currentViewFromPath();
  document.querySelectorAll('.view').forEach(el => el.classList.add('hidden'));
  document.getElementById(`view-${view}`).classList.remove('hidden');
  document.querySelectorAll('.nav-link').forEach(el => {
    el.classList.toggle('active', el.dataset.nav === view);
  });

  if (view === 'catalog') renderCatalog();
  if (view === 'library') renderLibrary();
  if (view === 'plans') renderPlans();
  if (view === 'admin') {
    renderAdmin(document.getElementById('admin-root'), {
      user: state.user,
      settings: state.settings,
      plans: state.plans,
      openAuth: openAuthModal
    });
  }
}

function openAuthModal(mode = 'login') {
  state.authMode = mode;
  document.getElementById('auth-error').classList.add('hidden');
  document.getElementById('auth-tab-login').classList.toggle('active', mode === 'login');
  document.getElementById('auth-tab-register').classList.toggle('active', mode === 'register');
  document.getElementById('auth-name-wrap').classList.toggle('hidden', mode !== 'register');
  document.getElementById('auth-modal-title').textContent = mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta';
  document.getElementById('auth-submit').textContent = mode === 'login' ? 'Entrar' : 'Registrarme';
  document.getElementById('auth-modal').classList.remove('hidden');
}

function openPaymentModal(planId) {
  state.pendingPlanId = planId;
  const plan = state.plans.find(p => p.id === planId);
  if (!plan) return;
  const base = state.currency === 'HNL' ? plan.monthlyHnl : plan.monthlyUsd;
  const factor = state.billingCycle === 'annual' ? 12 * (1 - plan.annualDiscountPct / 100) : 1;
  const total = Math.round(base * factor * 100) / 100;
  document.getElementById('payment-modal-summary').textContent =
    `Plan ${plan.name} · ${state.billingCycle === 'annual' ? 'Pago anual' : 'Pago mensual'} · Total: ${state.currency === 'HNL' ? 'L.' : '$'} ${total}`;
  document.getElementById('payment-modal-instructions').textContent = state.settings.paymentInstructions || '';
  document.getElementById('payment-error').classList.add('hidden');
  document.getElementById('payment-modal').classList.remove('hidden');
}

async function refreshBootstrap() {
  const data = await api('/api/bootstrap');
  state.settings = data.settings;
  state.plans = data.plans;
  state.books = data.books;
  state.user = data.user;
  state.effectivePlanId = data.effectivePlanId;
  state.progress = data.progress || {};
  state.bookmarks = data.bookmarks || [];
  state.paymentRequests = data.paymentRequests || [];
  state.currency = state.currency || data.settings.defaultCurrency || 'HNL';
  applySiteSettings();
  renderAuthHeader();
  renderActiveView();
}

function wireEvents() {
  document.querySelectorAll('[data-nav]').forEach(el => {
    el.addEventListener('click', e => {
      e.preventDefault();
      navigate(el.dataset.nav);
    });
  });

  window.addEventListener('popstate', renderActiveView);

  document.getElementById('hero-cta-read').addEventListener('click', () => {
    if (state.books.length) openReader(state.books[0].id, state.progress[state.books[0].id] || 1);
  });

  document.getElementById('catalog-search').addEventListener('input', renderCatalog);
  document.getElementById('catalog-tier-filter').addEventListener('change', renderCatalog);

  document.querySelectorAll('[data-cycle]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.billingCycle = btn.dataset.cycle;
      renderPlans();
    });
  });
  document.querySelectorAll('[data-curr]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.currency = btn.dataset.curr;
      renderPlans();
    });
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    document.documentElement.classList.toggle('dark');
    localStorage.setItem('folio_ui_theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light');
  });

  document.querySelectorAll('[data-close-modal]').forEach(el => {
    el.addEventListener('click', () => {
      document.getElementById(el.dataset.closeModal).classList.add('hidden');
    });
  });

  document.getElementById('auth-tab-login').addEventListener('click', () => openAuthModal('login'));
  document.getElementById('auth-tab-register').addEventListener('click', () => openAuthModal('register'));

  document.getElementById('auth-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    errEl.classList.add('hidden');
    const endpoint = state.authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
    const body = {
      email: document.getElementById('auth-email').value,
      password: document.getElementById('auth-password').value
    };
    if (state.authMode === 'register') body.name = document.getElementById('auth-name').value;
    try {
      const res = await api(endpoint, { method: 'POST', body });
      document.getElementById('auth-modal').classList.add('hidden');
      e.target.reset();
      await refreshBootstrap();
      showToast(state.authMode === 'login' ? `Bienvenido, ${res.user.name}` : 'Cuenta creada correctamente');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('payment-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('payment-error');
    errEl.classList.add('hidden');
    try {
      await api('/api/membership/request', {
        method: 'POST',
        body: {
          planId: state.pendingPlanId,
          cycle: state.billingCycle,
          currency: state.currency,
          method: document.getElementById('pay-method').value,
          referenceCode: document.getElementById('pay-ref').value,
          note: document.getElementById('pay-note').value
        }
      });
      document.getElementById('payment-modal').classList.add('hidden');
      e.target.reset();
      await refreshBootstrap();
      showToast('Solicitud enviada. El administrador revisará tu pago.');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });
}

(async function start() {
  if (localStorage.getItem('folio_ui_theme') === 'dark') {
    document.documentElement.classList.add('dark');
  }
  initReader({
    navigatePlans: () => navigate('plans'),
    progressSaved: (bookId, page) => { state.progress[bookId] = page; },
    bookmarksGetter: () => state.bookmarks,
    userGetter: () => state.user,
    toggleBookmark: async (bookId, page) => {
      const res = await api('/api/bookmarks', { method: 'POST', body: { bookId, page } });
      await refreshBootstrap();
      return res.saved;
    }
  });
  initAdmin({
    dataChanged: refreshBootstrap,
    openBook: id => openReader(id, 1)
  });
  wireEvents();
  try {
    await refreshBootstrap();
    state.currency = state.settings.defaultCurrency || 'HNL';
  } catch (err) {
    showToast('Error cargando la plataforma: ' + err.message);
  }
})();
