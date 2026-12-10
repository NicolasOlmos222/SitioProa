// Avisos por mail:
//  - a quien tiene un préstamo, cuando cumple DIAS_AVISO días afuera (una sola vez por préstamo)
//  - a los docentes (y admins) con mail cargado, un resumen diario con todos los préstamos activos
// Se envían de lunes a viernes, desde la hora MAIL_HORA. Si no hay SMTP configurado, no hace nada.
const nodemailer = require('nodemailer');

const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const MAIL_FROM = process.env.MAIL_FROM || process.env.SMTP_USER || '';
const MAIL_HORA = Number(process.env.MAIL_HORA || 8);
const APP_URL = (process.env.APP_URL || '').replace(/\/+$/, '');

const configurado = Boolean(SMTP_HOST && MAIL_FROM);
const transporte = configurado
  ? nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : SMTP_PORT === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
  })
  : null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '');

function iniciarAvisos({ db, SQL_PRESTAMOS, DIAS_AVISO, institucion, h }) {
  db.exec('CREATE TABLE IF NOT EXISTS config (clave TEXT PRIMARY KEY, valor TEXT)');
  const leer = (k) => (db.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor || null;
  const guardar = (k, v) => db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(k, v);

  const dias = (p) => h.diasDesde(p.salida);
  const quien = (p) => h.nombreCompleto(p) + (p.curso ? ` (${p.curso})` : '');

  function mailPersonal(p) {
    const cosa = p.tipo === 'libro' ? 'el libro' : 'el ítem';
    const texto = `Hola ${p.nombre}:\n\n`
      + `Te recordamos que tenés ${cosa} "${h.tituloItem(p)}" desde el ${h.fmtFecha(p.salida)} (hace ${dias(p)} días).\n`
      + 'Por favor, devolvelo en la biblioteca o avisá si necesitás más tiempo.\n\n'
      + `${institucion}`;
    return {
      subject: `Recordatorio: devolver "${h.tituloItem(p)}"`,
      text: texto,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222">${esc(texto).replace(/\n/g, '<br>')}</div>`,
    };
  }

  function mailResumen(activos) {
    const demorados = activos.filter((p) => dias(p) >= DIAS_AVISO);
    const fila = (p) => {
      const d = dias(p);
      const marca = d >= DIAS_AVISO ? 'background:#fbf3e6;' : '';
      return `<tr style="${marca}">`
        + `<td style="padding:6px 8px;border-bottom:1px solid #ddd">${esc(h.tituloItem(p))}</td>`
        + `<td style="padding:6px 8px;border-bottom:1px solid #ddd">${esc(quien(p))}</td>`
        + `<td style="padding:6px 8px;border-bottom:1px solid #ddd;white-space:nowrap">${h.fmtFecha(p.salida)}</td>`
        + `<td style="padding:6px 8px;border-bottom:1px solid #ddd;text-align:right;${d >= DIAS_AVISO ? 'font-weight:bold;color:#a8641c' : ''}">${d}</td>`
        + '</tr>';
    };
    const intro = demorados.length
      ? `Hay ${activos.length} préstamos sin devolver. ${demorados.length === 1 ? '1 lleva' : demorados.length + ' llevan'} ${DIAS_AVISO} días o más afuera (marcados en la lista).`
      : `Hay ${activos.length} préstamos sin devolver. Ninguno lleva ${DIAS_AVISO} días o más.`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p>${esc(intro)}</p>
<table style="border-collapse:collapse;font-size:14px">
<thead><tr style="text-align:left;border-bottom:2px solid #222">
<th style="padding:6px 8px">Ítem</th><th style="padding:6px 8px">Quién lo tiene</th><th style="padding:6px 8px">Desde</th><th style="padding:6px 8px">Días</th>
</tr></thead><tbody>${activos.map(fila).join('')}</tbody></table>
${APP_URL ? `<p><a href="${esc(APP_URL)}/prestamos">Ver los préstamos en la app</a></p>` : ''}
<p style="color:#777;font-size:12px">${esc(institucion)}. Este mail llega a los docentes con mail cargado en la app.</p>
</div>`;
    const text = intro + '\n\n' + activos.map((p) => `- ${h.tituloItem(p)} · ${quien(p)} · desde ${h.fmtFecha(p.salida)} (${dias(p)} días)`).join('\n')
      + (APP_URL ? `\n\n${APP_URL}/prestamos` : '');
    return { subject: `Préstamos al ${h.fmtFecha(h.hoyISO())}: ${activos.length} sin devolver${demorados.length ? `, ${demorados.length} con ${DIAS_AVISO}+ días` : ''}`, html, text };
  }

  const qActivos = () => db.prepare(`${SQL_PRESTAMOS} WHERE p.devuelto_en IS NULL ORDER BY p.salida ASC`).all();
  const qDestinatarios = () => db.prepare("SELECT email FROM usuarios WHERE activo = 1 AND rol IN ('docente','admin') AND COALESCE(email,'') <> ''").all()
    .map((u) => u.email.trim()).filter(emailValido);

  async function enviarResumen(destinos) {
    const activos = qActivos();
    if (!activos.length || !destinos.length) return 0;
    const m = mailResumen(activos);
    await transporte.sendMail({ from: MAIL_FROM, to: MAIL_FROM, bcc: destinos.join(', '), ...m });
    return destinos.length;
  }

  let ocupado = false;
  async function revisar() {
    if (!configurado || ocupado) return;
    const ahora = new Date();
    if (ahora.getDay() === 0 || ahora.getDay() === 6 || ahora.getHours() < MAIL_HORA) return;
    ocupado = true;
    try {
      // 1) Recordatorio a quien tiene el préstamo
      const pendientes = db.prepare(`${SQL_PRESTAMOS} WHERE p.devuelto_en IS NULL AND p.aviso_mail_en IS NULL AND date(p.salida) <= ?`).all(h.sumarDias(-DIAS_AVISO));
      for (const p of pendientes) {
        const email = db.prepare('SELECT email FROM usuarios WHERE id = ?').get(p.persona_id).email;
        if (emailValido((email || '').trim())) {
          try {
            await transporte.sendMail({ from: MAIL_FROM, to: email.trim(), ...mailPersonal(p) });
          } catch (e) {
            console.error(`No se pudo mandar el recordatorio del préstamo ${p.id}:`, e.message);
            continue; // se reintenta en la próxima vuelta
          }
          db.prepare("UPDATE prestamos SET aviso_mail_en = datetime('now','localtime') WHERE id = ?").run(p.id);
        } else {
          // Sin mail cargado: se marca para no revisarlo todos los días
          db.prepare("UPDATE prestamos SET aviso_mail_en = 'sin mail' WHERE id = ?").run(p.id);
        }
      }
      // 2) Resumen diario a los docentes
      const hoy = h.hoyISO();
      if (leer('resumen_mail_fecha') !== hoy) {
        await enviarResumen(qDestinatarios());
        guardar('resumen_mail_fecha', hoy);
      }
    } catch (e) {
      console.error('Error al mandar los avisos por mail:', e.message);
    } finally {
      ocupado = false;
    }
  }

  if (configurado) {
    console.log(`Avisos por mail activados (desde las ${MAIL_HORA} h, de lunes a viernes).`);
    setTimeout(revisar, 30 * 1000);
    setInterval(revisar, 10 * 60 * 1000);
  } else {
    console.log('Avisos por mail desactivados: falta SMTP_HOST / MAIL_FROM.');
  }

  return {
    configurado,
    destinatarios: qDestinatarios,
    ultimoResumen: () => leer('resumen_mail_fecha'),
    // Para el botón de prueba: manda el resumen ahora a una sola dirección
    async probar(email) {
      if (!configurado) throw new Error('El envío de mails no está configurado.');
      if (!emailValido(email)) throw new Error('Escribí un mail válido.');
      const activos = qActivos();
      const m = activos.length ? mailResumen(activos) : { subject: 'Prueba de mail', text: 'El envío de mails funciona. No hay préstamos activos ahora.' };
      await transporte.sendMail({ from: MAIL_FROM, to: email, ...m });
    },
  };
}

module.exports = { iniciarAvisos };
