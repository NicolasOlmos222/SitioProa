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
  codigo TEXT UNIQUE,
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
for (const [col, def] of [['isbn', 'TEXT'], ['anio', 'TEXT'], ['portada', 'TEXT'],
  ['inventario', 'TEXT'], ['marbete', 'TEXT'], ['categoria', 'TEXT']]) {
  if (!columnasItems.includes(col)) db.exec(`ALTER TABLE items ADD COLUMN ${col} ${def}`);
}

// Al principio el código de barras era obligatorio. Ahora un libro puede estar cargado
// solo con su número de inventario y recibir el código más adelante. SQLite no deja
// sacar un NOT NULL, así que se rehace la tabla (mismo contenido, mismos ids).
const colCodigo = db.prepare('PRAGMA table_info(items)').all().find((c) => c.name === 'codigo');
if (colCodigo && colCodigo.notnull) {
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name).join(', ');
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    const sqlViejo = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'").get().sql;
    const sqlNuevo = sqlViejo
      .replace(/CREATE TABLE\s+"?items"?/i, 'CREATE TABLE items_nueva')
      .replace(/codigo\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i, 'codigo TEXT UNIQUE');
    db.exec(sqlNuevo);
    db.exec(`INSERT INTO items_nueva (${cols}) SELECT ${cols} FROM items`);
    db.exec('DROP TABLE items');
    db.exec('ALTER TABLE items_nueva RENAME TO items');
    db.exec("UPDATE items SET codigo = NULL WHERE codigo = ''");
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  db.exec('PRAGMA foreign_keys = ON;');
}
const columnasPrestamos = db.prepare('PRAGMA table_info(prestamos)').all().map((c) => c.name);
// Cuándo se mandó el mail de recordatorio a quien tiene el préstamo
if (!columnasPrestamos.includes('aviso_mail_en')) db.exec('ALTER TABLE prestamos ADD COLUMN aviso_mail_en TEXT');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_items_inventario ON items(inventario) WHERE inventario IS NOT NULL AND inventario <> ''");

module.exports = { db, DB_PATH };
