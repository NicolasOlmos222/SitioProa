// Biblioteca Proa: préstamos de libros y retiro de kits/herramientas de robótica
process.removeAllListeners('warning'); // oculta el aviso "experimental" de node:sqlite

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { db } = require('./db');
const SQLiteStore = require('./session-store');
const { parseCSV } = require('./csv');
const { normalizarIsbn, buscarLibro } = require('./isbn');
const { iniciarAvisos } = require('./avisos');

const PORT = Number(process.env.PORT || 3000);
const DIAS_LIBRO = Number(process.env.PRESTAMO_DIAS_LIBRO || 14);
const DIAS_KIT = Number(process.env.PRESTAMO_DIAS_KIT || 7);
// A partir de cuántos días afuera se avisa en el inicio y en la lista de préstamos
const DIAS_AVISO = Number(process.env.PRESTAMO_DIAS_AVISO || 15);
const NOMBRE_INSTITUCION = process.env.NOMBRE_INSTITUCION || 'Biblioteca Proa';

// ---------- Admin inicial ----------
function crearAdminInicial() {
  const hay = db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin'").get().n;
  if (hay > 0) return;
  const usuario = (process.env.ADMIN_USUARIO || 'admin').trim().toLowerCase();
  let pass = process.env.ADMIN_PASSWORD;
  if (!pass) {
    pass = crypto.randomBytes(6).toString('base64url');
    console.log('='.repeat(60));
    console.log(` Admin creado. Usuario: ${usuario}  Contraseña: ${pass}`);
    console.log(' Cambiala apenas entres (Mi cuenta).');
    console.log('='.repeat(60));
  }
  db.prepare("INSERT INTO usuarios (rol, nombre, apellido, usuario, password_hash) VALUES ('admin', 'Administración', '', ?, ?)")
    .run(usuario, bcrypt.hashSync(pass, 10));
}
crearAdminInicial();

// ---------- Secreto de sesión ----------
function secretoSesion() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Si no se define, se genera uno y se guarda en la base para que sobreviva reinicios
  db.exec('CREATE TABLE IF NOT EXISTS config (clave TEXT PRIMARY KEY, valor TEXT)');
  const row = db.prepare("SELECT valor FROM config WHERE clave = 'session_secret'").get();
  if (row) return row.valor;
  const s = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT INTO config (clave, valor) VALUES ('session_secret', ?)").run(s);
  return s;
}

// ---------- App ----------
const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1); // Coolify / Traefik delante

app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '7d' }));
app.use('/static/vendor/html5-qrcode.min.js', (req, res) =>
  res.sendFile(require.resolve('html5-qrcode/html5-qrcode.min.js'), { maxAge: '30d' }));
// Lectura de texto en fotos (OCR) dentro del navegador: tesseract.js, su motor y el idioma español
app.use('/static/vendor/tesseract', express.static(path.dirname(require.resolve('tesseract.js/dist/tesseract.min.js')), { maxAge: '30d' }));
app.use('/static/vendor/tesseract-core', express.static(path.dirname(require.resolve('tesseract.js-core/package.json')), { maxAge: '30d' }));
app.use('/static/vendor/tesseract-idioma', express.static(path.join(path.dirname(require.resolve('@tesseract.js-data/spa/package.json')), '4.0.0_best_int'), { maxAge: '30d' }));
app.use(express.urlencoded({ extended: false, limit: '5mb' }));
app.use(express.json());
app.use((req, res, next) => { req.body ||= {}; next(); });

app.use(session({
  store: new SQLiteStore(),
  secret: secretoSesion(),
  name: 'proa.sid',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true' ? true : 'auto',
    maxAge: 1000 * 60 * 60 * 12, // 12 h
  },
}));

// Usuario actual + helpers para vistas
const qUsuarioPorId = db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1');
app.use((req, res, next) => {
  req.user = req.session.uid ? qUsuarioPorId.get(req.session.uid) : null;
  if (req.session.uid && !req.user) delete req.session.uid;
  res.locals.user = req.user;
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  res.locals.path = req.path;
  res.locals.institucion = NOMBRE_INSTITUCION;
  res.locals.fmtFecha = fmtFecha;
  res.locals.nombreCompleto = nombreCompleto;
  res.locals.tipoLabel = tipoLabel;
  res.locals.tituloItem = tituloItem;
  res.locals.faltantes = faltantes;
  res.locals.marbeteItem = marbeteItem;
  res.locals.rolLabel = rolLabel;
  res.locals.hoy = hoyISO();
  res.locals.diasDesde = diasDesde;
  res.locals.DIAS_AVISO = DIAS_AVISO;
  next();
});

function flash(req, tipo, texto) {
  (req.session.flash ||= []).push({ tipo, texto });
}
function nombreCompleto(u) {
  if (!u) return '';
  return [u.apellido, u.nombre].filter(Boolean).join(', ');
}
function tipoLabel(t) {
  return { libro: 'Libro', kit: 'Kit de robótica', herramienta: 'Herramienta' }[t] || t;
}
// Un ítem se puede guardar sin título (para completarlo después): se muestra con su código
function tituloItem(it) {
  if (it && it.titulo) return it.titulo;
  if (it && it.codigo) return `Sin título (${it.codigo})`;
  if (it && it.inventario) return `Sin título (inventario ${it.inventario})`;
  return 'Sin título';
}
// Cómo se ve el marbete del lomo: etiqueta y número de inventario
function marbeteItem(it) {
  return [it && it.marbete, it && it.inventario].filter(Boolean).join(' · ');
}
// Datos importantes que todavía no se cargaron (solo para libros)
function faltantes(it) {
  if (!it || it.tipo !== 'libro') return [];
  return [['titulo', 'título'], ['autor', 'autor']]
    .filter(([k]) => !it[k]).map(([, nombre]) => nombre);
}
const SQL_SIN_CODIGO = "(i.tipo = 'libro' AND COALESCE(i.codigo,'') = '')";
const SQL_INCOMPLETO = "(i.tipo = 'libro' AND (COALESCE(i.titulo,'') = '' OR COALESCE(i.autor,'') = ''))";
function rolLabel(r) {
  return { admin: 'Administración', docente: 'Docente', estudiante: 'Estudiante' }[r] || r;
}
function hoyISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}
function sumarDias(dias) {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}
// Días enteros entre la fecha (AAAA-MM-DD...) y hoy
function diasDesde(s) {
  if (!s) return 0;
  const f = String(s).slice(0, 10);
  return Math.round((Date.parse(hoyISO()) - Date.parse(f)) / 86400000);
}
function fmtFecha(s, conHora = false) {
  if (!s) return '';
  const [f, h] = String(s).split(/[ T]/);
  const [y, m, d] = f.split('-');
  const base = `${d}/${m}/${y}`;
  return conHora && h ? `${base} ${h.slice(0, 5)}` : base;
}
const limpiar = (v) => (typeof v === 'string' ? v.trim() : '');
const limpiarDni = (v) => limpiar(v).replace(/[.\s-]/g, '');

// ---------- Permisos ----------
function auth(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      if (req.method === 'GET') req.session.volver = req.originalUrl;
      return res.redirect('/login');
    }
    if (roles.length && !roles.includes(req.user.rol)) {
      return res.status(403).render('error', { titulo: 'Sin permiso', mensaje: 'Tu usuario no tiene permiso para entrar acá.' });
    }
    next();
  };
}
const staff = auth('admin', 'docente');
const soloAdmin = auth('admin');

// ---------- Consultas ----------
const qItemPorCodigo = db.prepare('SELECT * FROM items WHERE codigo = ?');
const qItemPorInventario = db.prepare('SELECT * FROM items WHERE inventario = ?');
const qItem = db.prepare('SELECT * FROM items WHERE id = ?');
const qPrestamoAbierto = db.prepare(`
  SELECT p.*, u.nombre, u.apellido, u.rol, u.curso, u.dni,
         r.nombre AS reg_nombre, r.apellido AS reg_apellido
  FROM prestamos p
  JOIN usuarios u ON u.id = p.persona_id
  JOIN usuarios r ON r.id = p.registrado_por
  WHERE p.item_id = ? AND p.devuelto_en IS NULL`);
const qHistorialItem = db.prepare(`
  SELECT p.*, u.nombre, u.apellido, u.rol, u.curso
  FROM prestamos p JOIN usuarios u ON u.id = p.persona_id
  WHERE p.item_id = ? ORDER BY p.salida DESC LIMIT 30`);

const SQL_PRESTAMOS = `
  SELECT p.*, i.codigo, i.titulo, i.tipo, i.autor, i.inventario, i.marbete,
         u.nombre, u.apellido, u.rol, u.curso, u.dni,
         r.nombre AS reg_nombre, r.apellido AS reg_apellido
  FROM prestamos p
  JOIN items i ON i.id = p.item_id
  JOIN usuarios u ON u.id = p.persona_id
  JOIN usuarios r ON r.id = p.registrado_por`;

// ---------- Login ----------
app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { error: null, usuario: '' });
});

const intentos = new Map(); // freno simple a fuerza bruta por IP
app.post('/login', (req, res) => {
  const ip = req.ip;
  const reg = intentos.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - reg.t > 15 * 60 * 1000) { reg.n = 0; reg.t = Date.now(); }
  if (reg.n >= 15) {
    return res.status(429).render('login', { error: 'Demasiados intentos. Esperá unos minutos.', usuario: '' });
  }
  const usuario = limpiar(req.body.usuario).toLowerCase();
  const pass = req.body.password || '';
  const u = db.prepare('SELECT * FROM usuarios WHERE (usuario = ? OR dni = ?) AND activo = 1').get(usuario, limpiarDni(usuario));
  if (!u || !u.password_hash || !bcrypt.compareSync(pass, u.password_hash)) {
    reg.n++; intentos.set(ip, reg);
    return res.status(401).render('login', { error: 'Usuario o contraseña incorrectos.', usuario });
  }
  intentos.delete(ip);
  req.session.regenerate(() => {
    req.session.uid = u.id;
    const volver = req.session.volver;
    res.redirect(volver && volver.startsWith('/') ? volver : '/');
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ---------- Inicio ----------
app.get('/', auth(), (req, res) => {
  if (req.user.rol === 'estudiante') {
    const prestamos = db.prepare(`${SQL_PRESTAMOS} WHERE p.persona_id = ? ORDER BY p.devuelto_en IS NOT NULL, p.salida DESC LIMIT 50`).all(req.user.id);
    return res.render('inicio-estudiante', { prestamos });
  }
  const hoy = hoyISO();
  const activos = db.prepare(`${SQL_PRESTAMOS} WHERE p.devuelto_en IS NULL ORDER BY p.vence ASC LIMIT 200`).all();
  const misKits = activos.filter((p) => p.persona_id === req.user.id);
  // Préstamos que ya cumplieron DIAS_AVISO días afuera (los más viejos primero)
  const demorados = db.prepare(`${SQL_PRESTAMOS} WHERE p.devuelto_en IS NULL AND date(p.salida) <= ? ORDER BY p.salida ASC`).all(sumarDias(-DIAS_AVISO));
  const idsDemorados = new Set(demorados.map((p) => p.id));
  // Los vencidos que no aparecen ya en la lista anterior (kits, o fechas de devolución cortas)
  const vencidos = activos.filter((p) => p.vence && p.vence < hoy && !idsDemorados.has(p.id));
  const stats = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM items WHERE activo = 1 AND tipo = 'libro') AS libros,
      (SELECT COUNT(*) FROM items WHERE activo = 1 AND tipo <> 'libro') AS kits,
      (SELECT COUNT(*) FROM prestamos WHERE devuelto_en IS NULL) AS afuera,
      (SELECT COUNT(*) FROM usuarios WHERE rol = 'estudiante' AND activo = 1) AS estudiantes,
      (SELECT COUNT(*) FROM items i WHERE i.activo = 1 AND ${SQL_INCOMPLETO}) AS incompletos,
      (SELECT COUNT(*) FROM items i WHERE i.activo = 1 AND ${SQL_SIN_CODIGO}) AS sinCodigo`).get();
  const ultimos = db.prepare(`${SQL_PRESTAMOS} ORDER BY COALESCE(p.devuelto_en, p.salida) DESC LIMIT 8`).all();
  res.render('inicio', { activos, misKits, demorados, vencidos, stats, ultimos });
});

// ---------- Escaneo ----------
app.get('/escanear', staff, (req, res) => {
  const codigo = limpiar(req.query.codigo);
  if (!codigo) return res.render('escanear', { codigo: '' });
  // También se puede escribir el número de inventario del marbete
  const item = qItemPorCodigo.get(codigo) || qItemPorInventario.get(codigo.replace(/^0+(?=\d)/, ''));
  if (item) return res.redirect(`/items/${item.id}`);
  const sinCodigo = req.user.rol === 'admin'
    ? db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE i.activo = 1 AND ${SQL_SIN_CODIGO}`).get().n
    : 0;
  res.render('codigo-desconocido', { codigo, sinCodigo });
});

// ---------- Items ----------
app.get('/items', staff, (req, res) => {
  const q = limpiar(req.query.q);
  const tipo = ['libro', 'kit', 'herramienta'].includes(req.query.tipo) ? req.query.tipo : '';
  const estado = ['disponible', 'prestado', 'baja', 'incompleto', 'sincodigo'].includes(req.query.estado) ? req.query.estado : '';
  const where = [];
  const params = [];
  if (q) {
    where.push('(i.titulo LIKE ? OR i.autor LIKE ? OR i.codigo LIKE ? OR i.descripcion LIKE ? OR i.isbn LIKE ? OR i.editorial LIKE ? OR i.marbete LIKE ? OR i.inventario = ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like, q);
  }
  if (tipo) { where.push('i.tipo = ?'); params.push(tipo); }
  if (estado === 'baja') where.push('i.activo = 0');
  else {
    where.push('i.activo = 1');
    if (estado === 'prestado') where.push('p.id IS NOT NULL');
    if (estado === 'disponible') where.push('p.id IS NULL');
    if (estado === 'incompleto') where.push(SQL_INCOMPLETO);
    if (estado === 'sincodigo') where.push(SQL_SIN_CODIGO);
  }
  const items = db.prepare(`
    SELECT i.*, p.id AS prestamo_id, p.vence, u.nombre, u.apellido
    FROM items i
    LEFT JOIN prestamos p ON p.item_id = i.id AND p.devuelto_en IS NULL
    LEFT JOIN usuarios u ON u.id = p.persona_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.tipo, i.titulo COLLATE NOCASE LIMIT 2000`).all(...params);
  res.render('items', { items, q, tipo, estado });
});

app.get('/items/nuevo', soloAdmin, (req, res) => {
  res.render('item-form', {
    item: { codigo: limpiar(req.query.codigo), tipo: ['libro', 'kit', 'herramienta'].includes(req.query.tipo) ? req.query.tipo : 'libro' },
    error: null,
  });
});

function leerItem(body) {
  const portada = limpiar(body.portada);
  return {
    codigo: limpiar(body.codigo) || null,
    inventario: limpiar(body.inventario).replace(/^0+(?=\d)/, ''),
    marbete: limpiar(body.marbete).toUpperCase(),
    categoria: limpiar(body.categoria),
    tipo: ['libro', 'kit', 'herramienta'].includes(body.tipo) ? body.tipo : 'libro',
    titulo: limpiar(body.titulo),
    autor: limpiar(body.autor),
    editorial: limpiar(body.editorial),
    descripcion: limpiar(body.descripcion),
    ubicacion: limpiar(body.ubicacion),
    isbn: limpiar(body.isbn).replace(/[^0-9Xx-]/g, '').toUpperCase(),
    anio: limpiar(body.anio).replace(/\D/g, '').slice(0, 4),
    portada: /^https:\/\/[^\s"'<>]+$/.test(portada) ? portada : '',
  };
}

function avisoGuardado(req, it, texto) {
  const f = faltantes(it);
  if (f.length) texto += ` Faltan: ${f.join(', ')}. Lo podés completar ahora o más adelante desde Catálogo › Datos incompletos.`;
  flash(req, 'ok', texto);
}

// Datos de un libro por ISBN (lo usa el formulario de carga)
app.get('/api/isbn/:isbn', soloAdmin, async (req, res) => {
  const isbn = normalizarIsbn(req.params.isbn);
  if (!isbn) return res.status(400).json({ error: 'Ese número no es un ISBN válido.' });
  try {
    res.json(await buscarLibro(isbn));
  } catch (e) {
    res.status(502).json({ error: 'No se pudo consultar el catálogo: ' + e.message });
  }
});

// Devuelve el error a mostrar, o null si el ítem se puede guardar
function errorItem(it) {
  if (!it.codigo && !it.titulo && !it.inventario) return 'Poné al menos el código de barras, el título o el número de inventario.';
  if (!it.codigo && it.tipo !== 'libro') return 'Los kits y herramientas necesitan código de barras.';
  const otro = it.codigo && qItemPorCodigo.get(it.codigo);
  if (otro && otro.id !== it.id) return `Ese código ya lo usa "${tituloItem(otro)}".`;
  const otroInv = it.inventario && qItemPorInventario.get(it.inventario);
  if (otroInv && otroInv.id !== it.id) return `El inventario ${it.inventario} ya es de "${tituloItem(otroInv)}".`;
  return null;
}

app.post('/items', soloAdmin, (req, res) => {
  const it = leerItem(req.body);
  const error = errorItem(it);
  if (error) return res.status(400).render('item-form', { item: it, error });
  const r = db.prepare('INSERT INTO items (codigo, tipo, titulo, autor, editorial, descripcion, ubicacion, isbn, anio, portada, inventario, marbete, categoria) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(it.codigo, it.tipo, it.titulo, it.autor, it.editorial, it.descripcion, it.ubicacion, it.isbn, it.anio, it.portada, it.inventario || null, it.marbete, it.categoria);
  avisoGuardado(req, it, `"${tituloItem(it)}" quedó cargado.`);
  if (req.body.otro) return res.redirect(`/items/nuevo?tipo=${it.tipo}`);
  res.redirect(`/items/${r.lastInsertRowid}`);
});

// ---------- Libros sin código de barras ----------
// Lista para pegarles la etiqueta y pasar el lector uno por uno.
// Con ?codigo=… (viene de escanear un código que no existe) se elige a qué libro asignarlo.
app.get('/items/sin-codigo', soloAdmin, (req, res) => {
  const q = limpiar(req.query.q);
  const codigo = limpiar(req.query.codigo);
  const where = ['i.activo = 1', SQL_SIN_CODIGO];
  const params = [];
  if (q) {
    where.push('(i.titulo LIKE ? OR i.autor LIKE ? OR i.marbete LIKE ? OR i.inventario = ?)');
    params.push(`%${q}%`, `%${q}%`, `${q}%`, q.replace(/^0+(?=\d)/, ''));
  }
  const libros = db.prepare(`SELECT i.* FROM items i WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(i.inventario,'') = '', CAST(i.inventario AS INTEGER), i.titulo COLLATE NOCASE`).all(...params);
  const total = q ? db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE i.activo = 1 AND ${SQL_SIN_CODIGO}`).get().n : libros.length;
  res.render('sin-codigo', { libros, total, q, codigo });
});

app.post('/items/:id/codigo', soloAdmin, (req, res) => {
  const quiereJson = (req.get('accept') || '').includes('application/json');
  const responder = (status, datos) => {
    if (quiereJson) return res.status(status).json(datos);
    flash(req, datos.error ? 'error' : 'ok', datos.error || datos.mensaje);
    if (datos.error || req.body.volver !== 'item') return res.redirect(`/items/sin-codigo${req.body.q ? '?q=' + encodeURIComponent(req.body.q) : ''}`);
    res.redirect(`/items/${req.params.id}`);
  };
  const item = qItem.get(Number(req.params.id));
  if (!item) return responder(404, { error: 'Ese libro no existe.' });
  const codigo = limpiar(req.body.codigo);
  if (!codigo) return responder(400, { error: 'Falta el código.' });
  const otro = qItemPorCodigo.get(codigo);
  if (otro && otro.id !== item.id) return responder(409, { error: `Ese código ya lo tiene "${tituloItem(otro)}".` });
  // Si el código es el ISBN y el libro no tenía, se guarda también como ISBN
  const isbn = item.isbn || normalizarIsbn(codigo) || '';
  db.prepare('UPDATE items SET codigo = ?, isbn = ? WHERE id = ?').run(codigo, isbn, item.id);
  responder(200, { ok: true, codigo, mensaje: `"${tituloItem(item)}" ahora tiene el código ${codigo}.` });
});

function cargarItem(req, res, next) {
  const item = qItem.get(Number(req.params.id));
  if (!item) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Ese ítem no existe.' });
  req.item = item;
  next();
}

app.get('/items/:id', staff, cargarItem, (req, res) => {
  const item = req.item;
  const prestamo = qPrestamoAbierto.get(item.id);
  const historial = qHistorialItem.all(item.id);
  const docentes = req.user.rol === 'admin'
    ? db.prepare("SELECT * FROM usuarios WHERE rol = 'docente' AND activo = 1 ORDER BY apellido, nombre").all()
    : [];
  res.render('item', {
    item, prestamo, historial, docentes,
    venceSugerido: sumarDias(item.tipo === 'libro' ? DIAS_LIBRO : DIAS_KIT),
  });
});

app.get('/items/:id/editar', soloAdmin, cargarItem, (req, res) => {
  res.render('item-form', { item: req.item, error: null });
});

app.post('/items/:id', soloAdmin, cargarItem, (req, res) => {
  const it = leerItem(req.body);
  it.id = req.item.id;
  const error = errorItem(it);
  if (error) return res.status(400).render('item-form', { item: it, error });
  db.prepare('UPDATE items SET codigo=?, tipo=?, titulo=?, autor=?, editorial=?, descripcion=?, ubicacion=?, isbn=?, anio=?, portada=?, inventario=?, marbete=?, categoria=? WHERE id=?')
    .run(it.codigo, it.tipo, it.titulo, it.autor, it.editorial, it.descripcion, it.ubicacion, it.isbn, it.anio, it.portada, it.inventario || null, it.marbete, it.categoria, it.id);
  avisoGuardado(req, it, 'Cambios guardados.');
  res.redirect(`/items/${it.id}`);
});

app.post('/items/:id/baja', soloAdmin, cargarItem, (req, res) => {
  if (qPrestamoAbierto.get(req.item.id)) {
    flash(req, 'error', 'No se puede dar de baja mientras está prestado.');
  } else {
    const activo = req.item.activo ? 0 : 1;
    db.prepare('UPDATE items SET activo = ? WHERE id = ?').run(activo, req.item.id);
    flash(req, 'ok', activo ? 'El ítem volvió al catálogo.' : 'El ítem quedó dado de baja.');
  }
  res.redirect(`/items/${req.item.id}`);
});

// ---------- Préstamo de libro ----------
function crearEstudianteRapido(body, creadoPor) {
  const nombre = limpiar(body.nuevo_nombre);
  const apellido = limpiar(body.nuevo_apellido);
  const dni = limpiarDni(body.nuevo_dni);
  const curso = limpiar(body.nuevo_curso);
  if (!nombre || !apellido || !dni) throw new Error('Para registrar al estudiante hacen falta nombre, apellido y DNI.');
  const existe = db.prepare('SELECT * FROM usuarios WHERE dni = ?').get(dni);
  if (existe) {
    if (!existe.activo) throw new Error('Ya hay una persona con ese DNI, pero está desactivada. Pedile a administración que la reactive.');
    return existe; // ya estaba: se usa la existente
  }
  const r = db.prepare("INSERT INTO usuarios (rol, nombre, apellido, dni, curso, telefono, email, creado_por) VALUES ('estudiante', ?, ?, ?, ?, ?, ?, ?)")
    .run(nombre, apellido, dni, curso, limpiar(body.nuevo_telefono), limpiar(body.nuevo_email), creadoPor);
  return db.prepare('SELECT * FROM usuarios WHERE id = ?').get(r.lastInsertRowid);
}

function fechaValida(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null;
}

app.post('/items/:id/prestar', staff, cargarItem, (req, res) => {
  const item = req.item;
  const volver = `/items/${item.id}`;
  if (item.tipo !== 'libro') { flash(req, 'error', 'Los kits y herramientas se retiran, no se prestan a estudiantes.'); return res.redirect(volver); }
  if (!item.activo) { flash(req, 'error', 'Este libro está dado de baja.'); return res.redirect(volver); }
  if (qPrestamoAbierto.get(item.id)) { flash(req, 'error', 'Este libro ya figura como prestado.'); return res.redirect(volver); }

  let persona;
  try {
    db.exec('BEGIN');
    if (req.body.modo === 'nuevo') {
      persona = crearEstudianteRapido(req.body, req.user.id);
    } else {
      persona = db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(Number(req.body.persona_id));
      if (!persona) throw new Error('Elegí a quién se le presta el libro.');
    }
    const vence = fechaValida(req.body.vence) || sumarDias(DIAS_LIBRO);
    db.prepare('INSERT INTO prestamos (item_id, persona_id, registrado_por, vence, notas) VALUES (?,?,?,?,?)')
      .run(item.id, persona.id, req.user.id, vence, limpiar(req.body.notas));
    db.exec('COMMIT');
    flash(req, 'ok', `Préstamo registrado: "${tituloItem(item)}" a ${nombreCompleto(persona)}. Vence el ${fmtFecha(vence)}.`);
    res.redirect('/escanear');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    flash(req, 'error', e.message.includes('UNIQUE') ? 'Este libro ya figura como prestado.' : e.message);
    res.redirect(volver);
  }
});

// ---------- Retiro de kit / herramienta (solo docentes) ----------
app.post('/items/:id/retirar', staff, cargarItem, (req, res) => {
  const item = req.item;
  const volver = `/items/${item.id}`;
  if (item.tipo === 'libro') { flash(req, 'error', 'Los libros se prestan desde la opción "Prestar".'); return res.redirect(volver); }
  if (!item.activo) { flash(req, 'error', 'Este ítem está dado de baja.'); return res.redirect(volver); }
  if (qPrestamoAbierto.get(item.id)) { flash(req, 'error', 'Este ítem ya está retirado.'); return res.redirect(volver); }

  let docente = req.user;
  if (req.user.rol === 'admin') {
    docente = db.prepare("SELECT * FROM usuarios WHERE id = ? AND rol = 'docente' AND activo = 1").get(Number(req.body.docente_id));
    if (!docente) { flash(req, 'error', 'Elegí qué docente retira el kit.'); return res.redirect(volver); }
  }
  const vence = fechaValida(req.body.vence) || sumarDias(DIAS_KIT);
  try {
    db.prepare('INSERT INTO prestamos (item_id, persona_id, registrado_por, vence, notas) VALUES (?,?,?,?,?)')
      .run(item.id, docente.id, req.user.id, vence, limpiar(req.body.notas));
  } catch {
    flash(req, 'error', 'Este ítem ya está retirado.');
    return res.redirect(volver);
  }
  flash(req, 'ok', `Retiro registrado: "${tituloItem(item)}" a ${nombreCompleto(docente)}. Devolver antes del ${fmtFecha(vence)}.`);
  res.redirect('/escanear');
});

// ---------- Devolución ----------
app.post('/items/:id/devolver', staff, cargarItem, (req, res) => {
  const p = qPrestamoAbierto.get(req.item.id);
  if (!p) { flash(req, 'error', 'Este ítem no figura como prestado.'); return res.redirect(`/items/${req.item.id}`); }
  db.prepare("UPDATE prestamos SET devuelto_en = datetime('now','localtime'), recibido_por = ?, notas_devolucion = ? WHERE id = ?")
    .run(req.user.id, limpiar(req.body.notas_devolucion), p.id);
  flash(req, 'ok', `Devuelto: "${tituloItem(req.item)}" (lo tenía ${nombreCompleto(p)}).`);
  let destino = '/escanear';
  if (req.body.volver === 'inicio') {
    try { destino = new URL(req.get('referer') || '/', 'http://x').pathname + (new URL(req.get('referer') || '/', 'http://x').search); } catch { destino = '/'; }
    if (!destino.startsWith('/') || destino.startsWith('//')) destino = '/';
  }
  res.redirect(destino);
});

// ---------- Préstamos ----------
app.get('/prestamos', staff, (req, res) => {
  const vista = ['activos', 'demorados', 'vencidos', 'historial'].includes(req.query.vista) ? req.query.vista : 'activos';
  const tipo = ['libro', 'kits'].includes(req.query.tipo) ? req.query.tipo : '';
  const q = limpiar(req.query.q);
  const where = [];
  const params = [];
  if (vista === 'activos') where.push('p.devuelto_en IS NULL');
  if (vista === 'demorados') { where.push('p.devuelto_en IS NULL AND date(p.salida) <= ?'); params.push(sumarDias(-DIAS_AVISO)); }
  if (vista === 'vencidos') { where.push('p.devuelto_en IS NULL AND p.vence < ?'); params.push(hoyISO()); }
  if (tipo === 'libro') where.push("i.tipo = 'libro'");
  if (tipo === 'kits') where.push("i.tipo <> 'libro'");
  if (q) {
    where.push('(i.titulo LIKE ? OR i.autor LIKE ? OR i.codigo LIKE ? OR i.inventario LIKE ? OR u.nombre LIKE ? OR u.apellido LIKE ? OR u.dni LIKE ? OR u.curso LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like, like);
  }
  // En los activos, primero lo que hace más tiempo que está afuera
  const orden = vista === 'historial' ? 'p.salida DESC' : 'p.salida ASC';
  const prestamos = db.prepare(`${SQL_PRESTAMOS} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${orden} LIMIT 500`).all(...params);
  if (req.query.formato === 'csv') {
    const filas = [['Código', 'Tipo', 'Título', 'Persona', 'Rol', 'Curso', 'DNI', 'Salida', 'Días afuera', 'Vence', 'Devuelto', 'Registró']];
    for (const p of prestamos) {
      filas.push([p.codigo || marbeteItem(p), tipoLabel(p.tipo), tituloItem(p), nombreCompleto(p), rolLabel(p.rol), p.curso || '', p.dni || '',
        fmtFecha(p.salida, true), p.devuelto_en ? '' : diasDesde(p.salida), fmtFecha(p.vence), fmtFecha(p.devuelto_en, true), [p.reg_apellido, p.reg_nombre].filter(Boolean).join(', ')]);
    }
    const csv = '﻿' + filas.map((f) => f.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="prestamos-${vista}-${hoyISO()}.csv"`);
    return res.send(csv);
  }
  const cuentaDemorados = db.prepare('SELECT COUNT(*) AS n FROM prestamos WHERE devuelto_en IS NULL AND date(salida) <= ?').get(sumarDias(-DIAS_AVISO)).n;
  res.render('prestamos', { prestamos, vista, tipo, q, cuentaDemorados });
});

// ---------- Personas ----------
app.get('/api/personas', staff, (req, res) => {
  const q = limpiar(req.query.q);
  if (q.length < 2) return res.json([]);
  const like = `%${q}%`;
  const filas = db.prepare(`
    SELECT id, nombre, apellido, dni, curso, rol,
      (SELECT COUNT(*) FROM prestamos p WHERE p.persona_id = usuarios.id AND p.devuelto_en IS NULL) AS activos
    FROM usuarios
    WHERE activo = 1 AND rol IN ('estudiante','docente')
      AND (nombre LIKE ? OR apellido LIKE ? OR dni LIKE ? OR (apellido || ' ' || nombre) LIKE ? OR (nombre || ' ' || apellido) LIKE ?)
    ORDER BY rol DESC, apellido, nombre LIMIT 15`).all(like, like, `%${limpiarDni(q)}%`, like, like);
  res.json(filas);
});

app.get('/personas', staff, (req, res) => {
  const rol = req.user.rol === 'admin' && ['docente', 'estudiante', 'admin'].includes(req.query.rol) ? req.query.rol : 'estudiante';
  const q = limpiar(req.query.q);
  const params = [rol];
  let filtro = '';
  if (q) {
    filtro = 'AND (u.nombre LIKE ? OR u.apellido LIKE ? OR u.dni LIKE ? OR u.curso LIKE ? OR u.usuario LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  const personas = db.prepare(`
    SELECT u.*, (SELECT COUNT(*) FROM prestamos p WHERE p.persona_id = u.id AND p.devuelto_en IS NULL) AS activos
    FROM usuarios u WHERE u.rol = ? ${filtro}
    ORDER BY u.activo DESC, u.apellido COLLATE NOCASE, u.nombre COLLATE NOCASE LIMIT 1000`).all(...params);
  res.render('personas', { personas, rol, q });
});

app.get('/personas/nueva', staff, (req, res) => {
  const rol = req.user.rol === 'admin' && ['docente', 'admin'].includes(req.query.rol) ? req.query.rol : 'estudiante';
  res.render('persona-form', { persona: { rol }, error: null });
});

function leerPersona(body, esAdmin) {
  return {
    rol: esAdmin && ['admin', 'docente', 'estudiante'].includes(body.rol) ? body.rol : 'estudiante',
    nombre: limpiar(body.nombre),
    apellido: limpiar(body.apellido),
    dni: limpiarDni(body.dni) || null,
    usuario: limpiar(body.usuario).toLowerCase() || null,
    email: limpiar(body.email),
    telefono: limpiar(body.telefono),
    curso: limpiar(body.curso),
    password: body.password || '',
  };
}

function validarPersona(p, id = null, esNueva = false) {
  if (!p.nombre || !p.apellido) return 'Nombre y apellido son obligatorios.';
  if (p.rol === 'estudiante' && !p.dni) return 'El DNI del estudiante es obligatorio.';
  if (p.rol !== 'estudiante' && !p.usuario && !p.dni) return 'Poné un usuario o DNI para que pueda iniciar sesión.';
  if (p.rol !== 'estudiante' && esNueva && p.password.length < 6) return 'La contraseña tiene que tener al menos 6 caracteres.';
  if (p.password && p.password.length < 6) return 'La contraseña tiene que tener al menos 6 caracteres.';
  if (p.dni) {
    const otro = db.prepare('SELECT id FROM usuarios WHERE dni = ?').get(p.dni);
    if (otro && otro.id !== id) return 'Ya hay otra persona con ese DNI.';
  }
  if (p.usuario) {
    if (!/^[a-z0-9._-]{3,}$/.test(p.usuario)) return 'El usuario solo puede tener letras, números, punto, guion y al menos 3 caracteres.';
    const otro = db.prepare('SELECT id FROM usuarios WHERE usuario = ?').get(p.usuario);
    if (otro && otro.id !== id) return 'Ese nombre de usuario ya está en uso.';
  }
  return null;
}

app.post('/personas', staff, (req, res) => {
  const esAdmin = req.user.rol === 'admin';
  const p = leerPersona(req.body, esAdmin);
  if (!esAdmin) { p.password = ''; p.usuario = null; } // docentes solo cargan estudiantes, sin acceso
  const err = validarPersona(p, null, true);
  if (err) return res.status(400).render('persona-form', { persona: p, error: err });
  const r = db.prepare('INSERT INTO usuarios (rol, nombre, apellido, dni, usuario, email, telefono, curso, password_hash, creado_por) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(p.rol, p.nombre, p.apellido, p.dni, p.usuario, p.email, p.telefono, p.curso, p.password ? bcrypt.hashSync(p.password, 10) : null, req.user.id);
  flash(req, 'ok', `${rolLabel(p.rol)} ${p.nombre} ${p.apellido} quedó registrado.`);
  if (req.body.otro) return res.redirect(`/personas/nueva?rol=${p.rol}`);
  res.redirect(`/personas/${r.lastInsertRowid}`);
});

function cargarPersona(req, res, next) {
  const persona = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(Number(req.params.id));
  if (!persona) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Esa persona no existe.' });
  if (req.user.rol !== 'admin' && persona.rol !== 'estudiante' && persona.id !== req.user.id) {
    return res.status(403).render('error', { titulo: 'Sin permiso', mensaje: 'Solo administración puede ver esta ficha.' });
  }
  req.persona = persona;
  next();
}

app.get('/personas/:id', staff, cargarPersona, (req, res) => {
  const prestamos = db.prepare(`${SQL_PRESTAMOS} WHERE p.persona_id = ? ORDER BY p.devuelto_en IS NOT NULL, p.salida DESC LIMIT 100`).all(req.persona.id);
  res.render('persona', { persona: req.persona, prestamos });
});

app.get('/personas/:id/editar', soloAdmin, cargarPersona, (req, res) => {
  res.render('persona-form', { persona: req.persona, error: null });
});

app.post('/personas/:id', soloAdmin, cargarPersona, (req, res) => {
  const p = leerPersona(req.body, true);
  p.id = req.persona.id;
  if (p.id === req.user.id) p.rol = 'admin'; // no quitarse el admin a uno mismo
  const err = validarPersona(p, p.id, p.rol !== 'estudiante' && !req.persona.password_hash);
  if (err) return res.status(400).render('persona-form', { persona: { ...req.persona, ...p }, error: err });
  db.prepare('UPDATE usuarios SET rol=?, nombre=?, apellido=?, dni=?, usuario=?, email=?, telefono=?, curso=? WHERE id=?')
    .run(p.rol, p.nombre, p.apellido, p.dni, p.usuario, p.email, p.telefono, p.curso, p.id);
  if (p.password) db.prepare('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(p.password, 10), p.id);
  flash(req, 'ok', 'Datos actualizados.');
  res.redirect(`/personas/${p.id}`);
});

app.post('/personas/:id/activo', soloAdmin, cargarPersona, (req, res) => {
  const per = req.persona;
  if (per.id === req.user.id) { flash(req, 'error', 'No podés desactivar tu propio usuario.'); return res.redirect(`/personas/${per.id}`); }
  const activo = per.activo ? 0 : 1;
  db.prepare('UPDATE usuarios SET activo = ? WHERE id = ?').run(activo, per.id);
  if (!activo) db.prepare('DELETE FROM sesiones WHERE data LIKE ?').run(`%"uid":${per.id}}%`);
  flash(req, 'ok', activo ? 'Usuario reactivado.' : 'Usuario desactivado. Ya no puede entrar ni recibir préstamos.');
  res.redirect(`/personas/${per.id}`);
});

// ---------- Importar CSV (admin) ----------
app.get('/importar', soloAdmin, (req, res) => res.render('importar', { resultado: null }));

app.post('/importar', soloAdmin, (req, res) => {
  const tipo = req.body.tipo; // items | estudiantes | docentes
  const filas = parseCSV(req.body.contenido || '');
  if (filas.length < 2) return res.render('importar', { resultado: { error: 'No encontré filas. La primera línea tiene que ser el encabezado.' } });
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const cab = filas[0].map(norm);
  const col = (fila, ...nombres) => {
    for (const n of nombres) { const i = cab.indexOf(n); if (i >= 0) return (fila[i] || '').trim(); }
    return '';
  };
  let ok = 0;
  let repetidos = 0;
  let actualizados = 0;
  const errores = [];
  db.exec('BEGIN');
  try {
    filas.slice(1).forEach((f, idx) => {
      const linea = idx + 2;
      if (f.every((c) => !c.trim())) return;
      if (tipo === 'items') {
        const codigo = col(f, 'codigo', 'codigo de barras', 'barcode', 'isbn');
        const titulo = col(f, 'titulo', 'nombre');
        // Excel guarda los números como 12.0: se deja solo la parte entera
        const inventario = col(f, 'inventario', 'n inventario', 'nro inventario', 'numero de inventario', 'n° inventario')
          .replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
        const marbete = col(f, 'marbete', 'etiqueta').toUpperCase();
        const categoria = col(f, 'categoria', 'genero');
        let t = norm(col(f, 'tipo'));
        t = t.startsWith('kit') ? 'kit' : t.startsWith('herr') ? 'herramienta' : 'libro';
        if (!codigo && !titulo && !inventario) return errores.push(`Línea ${linea}: no tiene código, título ni inventario.`);
        if (!codigo && t !== 'libro') return errores.push(`Línea ${linea}: los kits y herramientas necesitan código.`);
        if (codigo && qItemPorCodigo.get(codigo)) return errores.push(`Línea ${linea}: el código ${codigo} ya existe.`);
        if (inventario && qItemPorInventario.get(inventario)) { repetidos++; return; }
        // Si el libro ya estaba cargado (por ejemplo escaneando el ISBN) pero sin inventario,
        // se le agregan los datos del marbete en vez de duplicarlo
        if (inventario && t === 'libro' && titulo) {
          const previo = db.prepare("SELECT * FROM items WHERE tipo = 'libro' AND COALESCE(inventario,'') = '' AND lower(trim(titulo)) = lower(?) ORDER BY id LIMIT 1").get(titulo);
          if (previo) {
            db.prepare("UPDATE items SET inventario = ?, marbete = ?, categoria = COALESCE(NULLIF(categoria,''), ?), autor = COALESCE(NULLIF(autor,''), ?), codigo = COALESCE(codigo, ?) WHERE id = ?")
              .run(inventario, marbete, categoria, col(f, 'autor'), codigo || null, previo.id);
            actualizados++;
            return;
          }
        }
        db.prepare('INSERT INTO items (codigo, tipo, titulo, autor, editorial, descripcion, ubicacion, isbn, anio, inventario, marbete, categoria) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(codigo || null, t, titulo, col(f, 'autor'), col(f, 'editorial'), col(f, 'descripcion'), col(f, 'ubicacion', 'estante'),
            col(f, 'isbn'), col(f, 'ano', 'anio', 'ano de edicion').replace(/\D/g, '').slice(0, 4), inventario || null, marbete, categoria);
        ok++;
      } else {
        const rol = tipo === 'docentes' ? 'docente' : 'estudiante';
        const p = {
          rol,
          nombre: col(f, 'nombre', 'nombres'),
          apellido: col(f, 'apellido', 'apellidos'),
          dni: limpiarDni(col(f, 'dni', 'documento')) || null,
          usuario: col(f, 'usuario').toLowerCase() || null,
          email: col(f, 'email', 'mail', 'correo'),
          telefono: col(f, 'telefono'),
          curso: col(f, 'curso', 'division', 'ano'),
          password: col(f, 'contrasena', 'password', 'clave'),
        };
        if (rol === 'docente' && !p.usuario && p.dni) p.usuario = null;
        const err = validarPersona(p, null, rol === 'docente');
        if (err) return errores.push(`Línea ${linea}: ${err}`);
        db.prepare('INSERT INTO usuarios (rol, nombre, apellido, dni, usuario, email, telefono, curso, password_hash, creado_por) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(p.rol, p.nombre, p.apellido, p.dni, p.usuario, p.email, p.telefono, p.curso, p.password ? bcrypt.hashSync(p.password, 8) : null, req.user.id);
        ok++;
      }
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return res.render('importar', { resultado: { error: 'Error al importar: ' + e.message } });
  }
  const sinCodigo = db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE i.activo = 1 AND ${SQL_SIN_CODIGO}`).get().n;
  res.render('importar', { resultado: { ok, errores, repetidos, actualizados, sinCodigo } });
});

// ---------- Mi cuenta ----------
const avisos = iniciarAvisos({
  db, SQL_PRESTAMOS, DIAS_AVISO, institucion: NOMBRE_INSTITUCION,
  h: { diasDesde, nombreCompleto, tituloItem, fmtFecha, hoyISO, sumarDias },
});
function datosCuenta(req) {
  if (req.user.rol !== 'admin') return { mail: null };
  return { mail: { configurado: avisos.configurado, destinatarios: avisos.destinatarios().length, ultimo: avisos.ultimoResumen() } };
}
app.get('/cuenta', auth(), (req, res) => res.render('cuenta', { error: null, ...datosCuenta(req) }));
app.post('/cuenta/probar-mail', soloAdmin, async (req, res) => {
  try {
    await avisos.probar(limpiar(req.body.email));
    flash(req, 'ok', `Mail de prueba enviado a ${limpiar(req.body.email)}.`);
  } catch (e) {
    flash(req, 'error', `No se pudo mandar el mail: ${e.message}`);
  }
  res.redirect('/cuenta');
});
app.post('/cuenta', auth(), (req, res) => {
  const { actual = '', nueva = '', repetir = '' } = req.body;
  if (!req.user.password_hash || !bcrypt.compareSync(actual, req.user.password_hash)) return res.status(400).render('cuenta', { error: 'La contraseña actual no es correcta.' });
  if (nueva.length < 6) return res.status(400).render('cuenta', { error: 'La nueva contraseña tiene que tener al menos 6 caracteres.' });
  if (nueva !== repetir) return res.status(400).render('cuenta', { error: 'Las contraseñas nuevas no coinciden.' });
  db.prepare('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(nueva, 10), req.user.id);
  flash(req, 'ok', 'Contraseña cambiada.');
  res.redirect('/');
});

app.get('/salud', (req, res) => {
  db.prepare('SELECT 1').get();
  res.json({ ok: true });
});

app.use((req, res) => res.status(404).render('error', { titulo: 'Página no encontrada', mensaje: 'La dirección no existe.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { titulo: 'Algo salió mal', mensaje: 'Ocurrió un error inesperado. Probá de nuevo.' });
});

app.listen(PORT, () => console.log(`${NOMBRE_INSTITUCION} escuchando en el puerto ${PORT}`));
