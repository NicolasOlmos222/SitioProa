// Base de datos SQLite (módulo nativo node:sqlite, sin dependencias compiladas)
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'biblioteca.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rol TEXT NOT NULL CHECK (rol IN ('admin','docente','estudiante')),
  nombre TEXT NOT NULL,
  apellido TEXT NOT NULL DEFAULT '',
  dni TEXT UNIQUE,
  usuario TEXT UNIQUE,
  email TEXT,
  telefono TEXT,
  curso TEXT,
  password_hash TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  creado_en TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  creado_por INTEGER REFERENCES usuarios(id)
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL CHECK (tipo IN ('libro','kit','herramienta')),
  titulo TEXT NOT NULL,
  autor TEXT,
  editorial TEXT,
  descripcion TEXT,
  ubicacion TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  creado_en TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS prestamos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  persona_id INTEGER NOT NULL REFERENCES usuarios(id),
  registrado_por INTEGER NOT NULL REFERENCES usuarios(id),
  salida TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  vence TEXT,
  devuelto_en TEXT,
  recibido_por INTEGER REFERENCES usuarios(id),
  notas TEXT,
  notas_devolucion TEXT
);

CREATE INDEX IF NOT EXISTS idx_prestamos_item ON prestamos(item_id);
CREATE INDEX IF NOT EXISTS idx_prestamos_persona ON prestamos(persona_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_prestamo_abierto ON prestamos(item_id) WHERE devuelto_en IS NULL;

CREATE TABLE IF NOT EXISTS sesiones (
  sid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expira INTEGER NOT NULL
);
`);

// Columnas agregadas después de la primera versión (bases ya creadas)
const columnasItems = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
for (const [col, def] of [['isbn', 'TEXT'], ['anio', 'TEXT'], ['portada', 'TEXT']]) {
  if (!columnasItems.includes(col)) db.exec(`ALTER TABLE items ADD COLUMN ${col} ${def}`);
}

module.exports = { db, DB_PATH };
