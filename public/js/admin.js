import { api, esc, showToast } from './api.js';

let activeAdminTab = 'overview';
let adminBooks = [];
let adminUsers = [];
let adminPayments = [];
let adminStats = null;
let onDataChanged = async () => {};
let onOpenBook = () => {};

export function initAdmin({ dataChanged, openBook }) {
  onDataChanged = dataChanged;
  onOpenBook = openBook;

  const form = document.getElementById('book-form');
  form.addEventListener('submit', handleBookSubmit);
}

export async function renderAdmin(root, ctx) {
  if (!ctx.user || ctx.user.role !== 'admin') {
    root.innerHTML = `
      <div class="panel-card" style="max-width:520px;margin:20px auto;text-align:center;">
        <h3>Acceso exclusivo para administración</h3>
        <p class="muted">Inicia sesión con tu cuenta administradora para editar libros PDF, precios, colores y ajustes del sitio.</p>
        <div>
          <button id="admin-login-btn" class="btn btn-primary">Iniciar sesión como administrador</button>
        </div>
      </div>
    `;
    root.querySelector('#admin-login-btn').addEventListener('click', () => ctx.openAuth('login'));
    return;
  }

  root.innerHTML = `
    <div class="section-head">
      <div>
        <h1 class="section-title">Panel administrador</h1>
        <p class="muted">Edita tu marca, planes, libros PDF reales, usuarios y solicitudes de pago desde la web.</p>
      </div>
      <button id="admin-new-book-btn" class="btn btn-primary">+ Subir nuevo PDF</button>
    </div>

    <div class="admin-tabs" id="admin-tabs">
      <button data-atab="overview" class="chip ${activeAdminTab === 'overview' ? 'active' : ''}">Resumen</button>
      <button data-atab="books" class="chip ${activeAdminTab === 'books' ? 'active' : ''}">Libros PDF</button>
      <button data-atab="settings" class="chip ${activeAdminTab === 'settings' ? 'active' : ''}">Ajustes del sitio</button>
      <button data-atab="plans" class="chip ${activeAdminTab === 'plans' ? 'active' : ''}">Planes y precios</button>
      <button data-atab="users" class="chip ${activeAdminTab === 'users' ? 'active' : ''}">Usuarios y pagos</button>
      <button data-atab="security" class="chip ${activeAdminTab === 'security' ? 'active' : ''}">Seguridad</button>
    </div>

    <div id="admin-body"><p class="muted">Cargando...</p></div>
  `;

  root.querySelector('#admin-new-book-btn').addEventListener('click', () => openBookModal(null));
  root.querySelectorAll('#admin-tabs .chip').forEach(btn => {
    btn.addEventListener('click', () => {
      activeAdminTab = btn.dataset.atab;
      renderAdmin(root, ctx);
    });
  });

  const body = root.querySelector('#admin-body');
  if (activeAdminTab === 'overview') await renderOverview(body);
  if (activeAdminTab === 'books') await renderBooksTab(body, ctx);
  if (activeAdminTab === 'settings') renderSettingsTab(body, ctx);
  if (activeAdminTab === 'plans') renderPlansTab(body, ctx);
  if (activeAdminTab === 'users') await renderUsersTab(body);
  if (activeAdminTab === 'security') renderSecurityTab(body);
}

async function renderOverview(body) {
  adminStats = await api('/api/admin/stats');
  body.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card"><small>Libros publicados</small><strong>${adminStats.booksPublished}</strong></div>
      <div class="kpi-card"><small>Total en catálogo</small><strong>${adminStats.booksTotal}</strong></div>
      <div class="kpi-card"><small>Páginas protegidas</small><strong>${adminStats.totalPages}</strong></div>
      <div class="kpi-card"><small>Lecturas totales</small><strong>${adminStats.totalReads}</strong></div>
      <div class="kpi-card"><small>Usuarios registrados</small><strong>${adminStats.usersTotal}</strong></div>
      <div class="kpi-card"><small>Membresías activas</small><strong>${adminStats.paidMembers}</strong></div>
      <div class="kpi-card"><small>Pagos pendientes</small><strong>${adminStats.pendingPayments}</strong></div>
    </div>
    <div class="panel-card">
      <h3>Lista rápida para producción</h3>
      <p class="muted text-sm">Antes de compartir tu dominio público con clientes:</p>
      <ul class="plan-features">
        <li>1. Cambia la contraseña administradora en la pestaña <strong>Seguridad</strong>.</li>
        <li>2. Ajusta tu nombre de marca, color e instrucciones de pago en <strong>Ajustes del sitio</strong>.</li>
        <li>3. Reemplaza los libros de ejemplo subiendo tus archivos PDF reales en <strong>Libros PDF</strong>.</li>
        <li>4. Configura los precios finales de tus membresías en <strong>Planes y precios</strong>.</li>
      </ul>
    </div>
  `;
}

async function renderBooksTab(body, ctx) {
  const data = await api('/api/admin/books');
  adminBooks = data.books;
  body.innerHTML = `
    <div class="table-card">
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Publicación</th>
              <th>Categoría</th>
              <th>Plan</th>
              <th>Páginas</th>
              <th>Vista previa</th>
              <th>Estado</th>
              <th style="text-align:right;">Acciones</th>
            </tr>
          </thead>
          <tbody>
            ${adminBooks.map(b => `
              <tr>
                <td>
                  <strong>${esc(b.title)}</strong>
                  <div class="muted text-sm">${esc(b.author)}</div>
                </td>
                <td>${esc(b.category)}</td>
                <td><span class="badge badge-${esc(b.requiredPlanId)}">${esc(b.requiredPlanId)}</span></td>
                <td>${b.totalPages}</td>
                <td>${b.previewPages} gratis</td>
                <td><span class="badge ${b.status === 'published' ? 'badge-approved' : 'badge-draft'}">${b.status === 'published' ? 'Publicado' : 'Borrador'}</span></td>
                <td>
                  <div class="row-actions">
                    <button class="btn btn-outline btn-sm" data-read="${esc(b.id)}">Leer</button>
                    <button class="btn btn-outline btn-sm" data-edit="${esc(b.id)}">Editar</button>
                    <button class="btn btn-danger btn-sm" data-del="${esc(b.id)}">Borrar</button>
                  </div>
                </td>
              </tr>
            `).join('') || '<tr><td colspan="7" class="muted">No hay libros todavía.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-read]').forEach(btn => {
    btn.addEventListener('click', () => onOpenBook(btn.dataset.read));
  });
  body.querySelectorAll('[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const book = adminBooks.find(x => x.id === btn.dataset.edit);
      if (book) openBookModal(book);
    });
  });
  body.querySelectorAll('[data-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Eliminar esta publicación y su archivo PDF permanentemente?')) return;
      try {
        await api(`/api/admin/books/${encodeURIComponent(btn.dataset.del)}`, { method: 'DELETE' });
        showToast('Publicación eliminada');
        await onDataChanged();
        renderBooksTab(body, ctx);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

function renderSettingsTab(body, ctx) {
  const s = ctx.settings;
  body.innerHTML = `
    <form id="settings-form" class="panel-card">
      <h3>Identidad y portada del sitio</h3>
      <div class="form-grid">
        <label class="field">
          <span>Nombre del sitio</span>
          <input name="siteName" value="${esc(s.siteName)}" required />
        </label>
        <label class="field">
          <span>Subtítulo / Eslogan</span>
          <input name="siteTagline" value="${esc(s.siteTagline)}" />
        </label>
        <label class="field span-2">
          <span>Etiqueta superior del hero</span>
          <input name="heroEyebrow" value="${esc(s.heroEyebrow)}" />
        </label>
        <label class="field span-2">
          <span>Título principal</span>
          <input name="heroTitle" value="${esc(s.heroTitle)}" />
        </label>
        <label class="field span-2">
          <span>Descripción principal</span>
          <textarea name="heroSubtitle" rows="2">${esc(s.heroSubtitle)}</textarea>
        </label>
        <label class="field">
          <span>Color principal (hex)</span>
          <input name="accentColor" type="color" value="${esc(s.accentColor || '#1b5e43')}" style="height:40px;padding:4px;" />
        </label>
        <label class="field">
          <span>Moneda predeterminada</span>
          <select name="defaultCurrency">
            <option value="HNL" ${s.defaultCurrency === 'HNL' ? 'selected' : ''}>HNL (Lempiras)</option>
            <option value="USD" ${s.defaultCurrency === 'USD' ? 'selected' : ''}>USD (Dólares)</option>
          </select>
        </label>
        <label class="field">
          <span>Texto de marca de agua</span>
          <input name="watermarkLabel" value="${esc(s.watermarkLabel)}" />
        </label>
        <label class="field">
          <span>Correo de contacto</span>
          <input name="contactEmail" type="email" value="${esc(s.contactEmail)}" />
        </label>
        <label class="field span-2">
          <span>Instrucciones de pago (transferencia / Tigo Money / cuentas bancarias)</span>
          <textarea name="paymentInstructions" rows="3">${esc(s.paymentInstructions)}</textarea>
        </label>
        <label class="field span-2">
          <span>Texto del pie de página</span>
          <input name="footerText" value="${esc(s.footerText)}" />
        </label>
      </div>
      <div>
        <button type="submit" class="btn btn-primary">Guardar ajustes y aplicar en vivo</button>
      </div>
    </form>
  `;

  body.querySelector('#settings-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    try {
      await api('/api/admin/settings', { method: 'PUT', body: payload });
      await onDataChanged();
      showToast('Ajustes del sitio guardados y aplicados');
    } catch (err) {
      showToast(err.message);
    }
  });
}

function renderPlansTab(body, ctx) {
  body.innerHTML = ctx.plans.map(p => `
    <form class="panel-card" data-plan-form="${esc(p.id)}">
      <h3>Plan: ${esc(p.name)} <span class="badge badge-${esc(p.id)}">${esc(p.id)}</span></h3>
      <div class="form-grid">
        <label class="field">
          <span>Nombre visible</span>
          <input name="name" value="${esc(p.name)}" required />
        </label>
        <label class="field">
          <span>Descuento anual (%)</span>
          <input name="annualDiscountPct" type="number" min="0" max="80" value="${p.annualDiscountPct}" />
        </label>
        <label class="field">
          <span>Precio mensual HNL (L.)</span>
          <input name="monthlyHnl" type="number" step="0.01" min="0" value="${p.monthlyHnl}" />
        </label>
        <label class="field">
          <span>Precio mensual USD ($)</span>
          <input name="monthlyUsd" type="number" step="0.01" min="0" value="${p.monthlyUsd}" />
        </label>
        <label class="field span-2">
          <span>Descripción</span>
          <input name="description" value="${esc(p.description)}" />
        </label>
        <label class="field span-2">
          <span>Beneficios (uno por línea)</span>
          <textarea name="featuresText" rows="4">${esc(p.features.join('\n'))}</textarea>
        </label>
        <label class="span-2" style="display:flex;align-items:center;gap:8px;font-size:13px;">
          <input type="checkbox" name="isPopular" ${p.isPopular ? 'checked' : ''} />
          Marcar como "Más popular"
        </label>
      </div>
      <div>
        <button type="submit" class="btn btn-primary btn-sm">Guardar plan ${esc(p.name)}</button>
      </div>
    </form>
  `).join('');

  body.querySelectorAll('[data-plan-form]').forEach(form => {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const id = form.dataset.planForm;
      const fd = new FormData(form);
      const payload = {
        name: fd.get('name'),
        description: fd.get('description'),
        monthlyHnl: Number(fd.get('monthlyHnl')),
        monthlyUsd: Number(fd.get('monthlyUsd')),
        annualDiscountPct: Number(fd.get('annualDiscountPct')),
        isPopular: Boolean(fd.get('isPopular')),
        features: String(fd.get('featuresText') || '').split('\n').map(x => x.trim()).filter(Boolean)
      };
      try {
        await api(`/api/admin/plans/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
        await onDataChanged();
        showToast(`Plan ${payload.name} actualizado`);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

async function renderUsersTab(body) {
  const [uData, pData] = await Promise.all([api('/api/admin/users'), api('/api/admin/payments')]);
  adminUsers = uData.users;
  adminPayments = pData.payments;

  body.innerHTML = `
    <div class="panel-card">
      <h3>Solicitudes de pago / transferencias</h3>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Lector</th>
              <th>Plan / Ciclo</th>
              <th>Monto</th>
              <th>Referencia</th>
              <th>Estado</th>
              <th style="text-align:right;">Acción</th>
            </tr>
          </thead>
          <tbody>
            ${adminPayments.map(pr => `
              <tr>
                <td><strong>${esc(pr.userName)}</strong><div class="muted text-sm">${esc(pr.userEmail)}</div></td>
                <td>${esc(pr.planId)} · ${pr.cycle === 'annual' ? 'Anual' : 'Mensual'}</td>
                <td>${pr.currency === 'HNL' ? 'L.' : '$'} ${pr.amount}</td>
                <td>${esc(pr.referenceCode)}<div class="muted text-sm">${esc(pr.method)}</div></td>
                <td><span class="badge badge-${esc(pr.status)}">${esc(pr.status)}</span></td>
                <td>
                  <div class="row-actions">
                    ${pr.status === 'pending' ? `
                      <button class="btn btn-primary btn-sm" data-approve="${esc(pr.id)}">Aprobar</button>
                      <button class="btn btn-danger btn-sm" data-reject="${esc(pr.id)}">Rechazar</button>
                    ` : '<span class="muted text-sm">Procesado</span>'}
                  </div>
                </td>
              </tr>
            `).join('') || '<tr><td colspan="6" class="muted">Sin solicitudes de pago todavía.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel-card">
      <h3>Usuarios registrados</h3>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Usuario</th>
              <th>Rol</th>
              <th>Plan</th>
              <th>Estado</th>
              <th style="text-align:right;">Guardar</th>
            </tr>
          </thead>
          <tbody>
            ${adminUsers.map(u => `
              <tr data-user-row="${esc(u.id)}">
                <td><strong>${esc(u.name)}</strong><div class="muted text-sm">${esc(u.email)}</div></td>
                <td>
                  <select data-field="role">
                    <option value="reader" ${u.role === 'reader' ? 'selected' : ''}>Lector</option>
                    <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
                  </select>
                </td>
                <td>
                  <select data-field="planId">
                    <option value="free" ${u.planId === 'free' ? 'selected' : ''}>Gratis</option>
                    <option value="essential" ${u.planId === 'essential' ? 'selected' : ''}>Esencial</option>
                    <option value="pro" ${u.planId === 'pro' ? 'selected' : ''}>Pro</option>
                  </select>
                </td>
                <td>
                  <select data-field="planStatus">
                    <option value="active" ${u.planStatus === 'active' ? 'selected' : ''}>Activo</option>
                    <option value="expired" ${u.planStatus === 'expired' ? 'selected' : ''}>Vencido</option>
                    <option value="canceled" ${u.planStatus === 'canceled' ? 'selected' : ''}>Cancelado</option>
                  </select>
                </td>
                <td style="text-align:right;">
                  <button class="btn btn-outline btn-sm" data-save-user="${esc(u.id)}">Guardar</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-approve]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/payments/${encodeURIComponent(btn.dataset.approve)}/approve`, { method: 'POST' });
        showToast('Pago aprobado y membresía activada');
        await renderUsersTab(body);
      } catch (err) { showToast(err.message); }
    });
  });

  body.querySelectorAll('[data-reject]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/payments/${encodeURIComponent(btn.dataset.reject)}/reject`, { method: 'POST' });
        showToast('Solicitud rechazada');
        await renderUsersTab(body);
      } catch (err) { showToast(err.message); }
    });
  });

  body.querySelectorAll('[data-save-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveUser;
      const tr = body.querySelector(`[data-user-row="${id}"]`);
      const payload = {
        role: tr.querySelector('[data-field="role"]').value,
        planId: tr.querySelector('[data-field="planId"]').value,
        planStatus: tr.querySelector('[data-field="planStatus"]').value
      };
      try {
        await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
        showToast('Usuario actualizado');
      } catch (err) { showToast(err.message); }
    });
  });
}

function renderSecurityTab(body) {
  body.innerHTML = `
    <form id="pw-form" class="panel-card" style="max-width:480px;">
      <h3>Cambiar contraseña del administrador</h3>
      <label class="field">
        <span>Contraseña actual</span>
        <input name="currentPassword" type="password" required />
      </label>
      <label class="field">
        <span>Nueva contraseña (mínimo 10 caracteres)</span>
        <input name="newPassword" type="password" minlength="10" required />
      </label>
      <button type="submit" class="btn btn-primary">Actualizar contraseña</button>
    </form>
  `;
  body.querySelector('#pw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/change-password', {
        method: 'POST',
        body: {
          currentPassword: fd.get('currentPassword'),
          newPassword: fd.get('newPassword')
        }
      });
      e.target.reset();
      showToast('Contraseña administradora actualizada');
    } catch (err) {
      showToast(err.message);
    }
  });
}

function openBookModal(book) {
  document.getElementById('book-form-error').classList.add('hidden');
  document.getElementById('book-modal-title').textContent = book ? 'Editar publicación' : 'Publicar nuevo libro PDF';
  document.getElementById('bf-id').value = book?.id || '';
  document.getElementById('bf-title').value = book?.title || '';
  document.getElementById('bf-author').value = book?.author || '';
  document.getElementById('bf-category').value = book?.category || 'General';
  document.getElementById('bf-plan').value = book?.requiredPlanId || 'essential';
  document.getElementById('bf-preview').value = book?.previewPages || 2;
  document.getElementById('bf-year').value = book?.year || 2026;
  document.getElementById('bf-status').value = book?.status || 'published';
  document.getElementById('bf-desc').value = book?.description || '';
  document.getElementById('bf-pdf').value = '';
  document.getElementById('bf-cover').value = '';
  document.getElementById('bf-pdf-label').textContent = book
    ? 'Reemplazar archivo PDF (opcional)'
    : 'Archivo PDF (.pdf) *';
  document.getElementById('book-modal').classList.remove('hidden');
}

async function handleBookSubmit(e) {
  e.preventDefault();
  const errEl = document.getElementById('book-form-error');
  errEl.classList.add('hidden');

  const id = document.getElementById('bf-id').value;
  const pdfFile = document.getElementById('bf-pdf').files[0];
  const coverFile = document.getElementById('bf-cover').files[0];

  if (!id && !pdfFile) {
    errEl.textContent = 'Debes seleccionar un archivo PDF para publicar.';
    errEl.classList.remove('hidden');
    return;
  }

  const fd = new FormData();
  fd.append('title', document.getElementById('bf-title').value);
  fd.append('author', document.getElementById('bf-author').value);
  fd.append('category', document.getElementById('bf-category').value);
  fd.append('requiredPlanId', document.getElementById('bf-plan').value);
  fd.append('previewPages', document.getElementById('bf-preview').value);
  fd.append('year', document.getElementById('bf-year').value);
  fd.append('status', document.getElementById('bf-status').value);
  fd.append('description', document.getElementById('bf-desc').value);
  if (pdfFile) fd.append('pdf', pdfFile);
  if (coverFile) fd.append('cover', coverFile);

  const btn = document.getElementById('book-form-submit');
  btn.disabled = true;
  try {
    await api(id ? `/api/admin/books/${encodeURIComponent(id)}` : '/api/admin/books', {
      method: id ? 'PUT' : 'POST',
      body: fd
    });
    document.getElementById('book-modal').classList.add('hidden');
    showToast(id ? 'Publicación actualizada' : 'Libro PDF publicado correctamente');
    await onDataChanged();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}
