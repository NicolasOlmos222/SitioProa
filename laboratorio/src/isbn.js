// Búsqueda de datos de un libro por ISBN en catálogos públicos (Open Library y Google Books).
// Se consulta desde el servidor para no exponer la clave de Google (opcional) y para guardar
// en memoria los resultados recientes.

const GOOGLE_KEY = process.env.GOOGLE_BOOKS_API_KEY || '';
const TIEMPO_MAX = 8000;

// ---------- Validación ----------
function soloDigitos(s) {
  return String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
}

function isbn10Valido(s) {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let suma = 0;
  for (let i = 0; i < 10; i++) suma += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
  return suma % 11 === 0;
}

function isbn13Valido(s) {
  if (!/^97[89]\d{10}$/.test(s)) return false;
  let suma = 0;
  for (let i = 0; i < 13; i++) suma += Number(s[i]) * (i % 2 ? 3 : 1);
  return suma % 10 === 0;
}

// Devuelve el ISBN-13 normalizado, o null si el texto no es un ISBN válido
function normalizarIsbn(texto) {
  const s = soloDigitos(texto);
  if (isbn13Valido(s)) return s;
  if (isbn10Valido(s)) {
    const base = '978' + s.slice(0, 9);
    let suma = 0;
    for (let i = 0; i < 12; i++) suma += Number(base[i]) * (i % 2 ? 3 : 1);
    return base + ((10 - (suma % 10)) % 10);
  }
  return null;
}

// ---------- Fuentes ----------
async function pedirJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIEMPO_MAX), headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const anioDe = (s) => (String(s || '').match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || '';
const https = (u) => (u ? String(u).replace(/^http:/, 'https:') : '');

async function openLibrary(isbn) {
  const j = await pedirJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
  const b = j[`ISBN:${isbn}`];
  if (!b) return null;
  return {
    titulo: b.title || '',
    subtitulo: b.subtitle || '',
    autor: (b.authors || []).map((a) => a.name).filter(Boolean).join(', '),
    editorial: (b.publishers || []).map((p) => p.name).filter(Boolean).join(', '),
    anio: anioDe(b.publish_date),
    paginas: b.number_of_pages || '',
    portada: https(b.cover && (b.cover.medium || b.cover.large || b.cover.small)),
    descripcion: '',
  };
}

async function googleBooks(isbn) {
  const clave = GOOGLE_KEY ? `&key=${encodeURIComponent(GOOGLE_KEY)}` : '';
  const j = await pedirJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=1${clave}`);
  const v = j.items && j.items[0] && j.items[0].volumeInfo;
  if (!v) return null;
  const img = v.imageLinks || {};
  return {
    titulo: v.title || '',
    subtitulo: v.subtitle || '',
    autor: (v.authors || []).join(', '),
    editorial: v.publisher || '',
    anio: anioDe(v.publishedDate),
    paginas: v.pageCount || '',
    portada: https(img.thumbnail || img.smallThumbnail).replace('&edge=curl', ''),
    descripcion: (v.description || '').replace(/<[^>]+>/g, ''),
  };
}

// ---------- Búsqueda combinada ----------
const cache = new Map();

async function buscarLibro(isbn) {
  if (cache.has(isbn)) return cache.get(isbn);
  const [ol, gb] = await Promise.allSettled([openLibrary(isbn), googleBooks(isbn)]);
  const fuentes = [];
  const datos = { isbn, titulo: '', autor: '', editorial: '', anio: '', portada: '', descripcion: '' };
  // Para cada campo se usa el primer valor que aparezca (Google suele traer mejor los libros en castellano)
  for (const [nombre, r] of [['Google Books', gb], ['Open Library', ol]]) {
    if (r.status !== 'fulfilled' || !r.value) continue;
    fuentes.push(nombre);
    for (const k of Object.keys(datos)) if (!datos[k] && r.value[k]) datos[k] = String(r.value[k]).trim();
  }
  if (datos.descripcion.length > 700) datos.descripcion = datos.descripcion.slice(0, 700).replace(/\s+\S*$/, '') + '…';
  const errores = [ol, gb].filter((r) => r.status === 'rejected').length;
  const resultado = { encontrado: fuentes.length > 0 && !!(datos.titulo || datos.autor), fuentes, datos, sinConexion: errores === 2 };
  // Solo se guarda en memoria si las consultas respondieron (para reintentar si falló la red)
  if (errores === 0 || resultado.encontrado) {
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    cache.set(isbn, resultado);
  }
  return resultado;
}

module.exports = { normalizarIsbn, buscarLibro };
