# Folio — Plataforma de Publicaciones Digitales en PDF

Aplicación web completa (Node.js 22 + Express 5 + SQLite integrado + `pdf-lib` + `PDF.js`) para publicar libros en PDF mediante membresías, con **modo lectura protegido en `<canvas>` sin descarga** y **panel administrador editable desde la web (`/admin`)**.

## Qué incluye

- **Lector PDF.js real protegido en `<canvas>`**:
  - Renderizado página por página desde un token firmado HMAC-SHA256 de 5 minutos.
  - **Recorte real en servidor (`pdf-lib`)**: si el usuario no tiene el plan requerido, el backend genera y entrega únicamente las páginas de vista previa gratis. Las páginas bloqueadas nunca llegan al navegador.
  - Marca de agua dinámica con el correo del lector estampada en los píxeles del canvas.
  - Bloqueo de clic derecho, atajos `Ctrl/Cmd+S`, `Ctrl/Cmd+P`, `Ctrl/Cmd+U` e impresión (`@media print`).
  - Modos **Papel**, **Sepia** y **Noche**, zoom, marcadores y progreso guardado en SQLite.
- **Panel administrador web (`/admin`)**:
  - **Libros PDF**: subir archivos `.pdf` reales y portadas opcionales, definir plan requerido, páginas de vista previa gratis, estado (`published`/`draft`), editar o eliminar.
  - **Ajustes del sitio**: editar nombre de marca, eslogan, textos del hero, color principal, moneda predeterminada, texto de marca de agua, correo de contacto e instrucciones de pago.
  - **Planes y precios**: editar nombres, precios en HNL y USD, descuento anual y beneficios.
  - **Usuarios y pagos**: cambiar rol/plan manualmente y aprobar o rechazar solicitudes de pago (transferencia, Tigo Money, etc.) activando la membresía con un clic.
  - **Seguridad**: cambiar la contraseña del administrador.

## Ejecutar en local o en un VPS

```bash
npm install
cp .env.example .env
# Edita .env con SESSION_SECRET, ADMIN_EMAIL y ADMIN_PASSWORD (y COOKIE_SECURE=false si pruebas sin HTTPS)
npm start
```

O con Docker Compose:

```bash
docker compose up -d --build
```

Abre `http://localhost:3000` e ingresa a `/admin` con tu correo y contraseña configurados.

## Despliegue rápido en producción

Puedes desplegar este mismo repositorio (con `Dockerfile`) en **Railway**, **Render**, **Fly.io** o cualquier VPS con Docker + Nginx/Caddy (HTTPS automático).

Recuerda montar un **volumen persistente** en `/app/data` para conservar la base de datos `folio.sqlite`, los archivos PDF privados y las portadas entre reinicios o nuevos despliegues.

## Próxima mejora opcional: pagos automáticos

El flujo actual permite recibir referencias de pago (transferencias bancarias / Tigo Money / BAC) y aprobarlas en 1 clic desde `/admin`. Cuando tengas tu cuenta comercial lista (Stripe, Tilopay, Pagadito o BAC Credomatic), se añade un webhook `POST /api/webhooks/payments` que actualiza `users.plan_id`, `plan_status` y `plan_expires_at` automáticamente.
