/* Biblioteca Proa — lógica del navegador: escáner por cámara, lector USB, búsqueda de personas */
(function () {
  'use strict';

  // ---------- Confirmaciones ----------
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.dataset && f.dataset.confirmar && !window.confirm(f.dataset.confirmar)) e.preventDefault();
  });

  // ---------- Cámara ----------
  var modal = document.getElementById('camara');
  var lector = null;
  var alLeer = null;

  function formatos(conDni) {
    var F = window.Html5QrcodeSupportedFormats;
    if (!F) return undefined;
    var lista = [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.QR_CODE];
    if (conDni) lista = [F.PDF_417];
    return lista;
  }

  function vibrar() { try { navigator.vibrate && navigator.vibrate(80); } catch (e) {} }

  function abrirCamara(opciones, callback) {
    if (!window.Html5Qrcode) { alert('El lector todavía se está cargando. Probá de nuevo en un segundo.'); return; }
    if (!window.isSecureContext) {
      alert('La cámara solo funciona si la página se abre con https://. Revisá la dirección.');
      return;
    }
    alLeer = callback;
    document.getElementById('camara-titulo').textContent = opciones.titulo || 'Apuntá al código de barras';
    document.getElementById('camara-ayuda').textContent = opciones.ayuda || 'Mantené el código dentro del recuadro, con buena luz.';
    modal.hidden = false;
    document.body.classList.add('sin-scroll');
    lector = new window.Html5Qrcode('camara-lector', { formatsToSupport: formatos(opciones.dni), verbose: false, useBarCodeDetectorIfSupported: true });
    var ancho = Math.min(window.innerWidth - 40, 420);
    var caja = opciones.dni ? { width: ancho, height: Math.round(ancho * 0.45) } : { width: ancho, height: Math.round(ancho * 0.5) };
    lector.start({ facingMode: 'environment' }, { fps: 12, qrbox: caja, aspectRatio: 1.333 }, function (texto) {
      if (!alLeer) return;
      var cb = alLeer;
      alLeer = null;
      vibrar();
      cerrarCamara().then(function () { cb(texto); });
    }, function () {}).catch(function (err) {
      cerrarCamara();
      alert('No se pudo abrir la cámara. Revisá que le hayas dado permiso al navegador.\n\n' + (err && err.message ? err.message : err));
    });
  }

  function cerrarCamara() {
    modal.hidden = true;
    document.body.classList.remove('sin-scroll');
    var l = lector;
    lector = null;
    if (l) {
      return l.stop().catch(function () {}).then(function () { try { l.clear(); } catch (e) {} });
    }
    return Promise.resolve();
  }
  if (modal) {
    document.getElementById('camara-cerrar').addEventListener('click', function () { alLeer = null; cerrarCamara(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) { alLeer = null; cerrarCamara(); } });
  }

  // Botones de cámara para códigos de barras de libros/kits
  document.querySelectorAll('[data-camara]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var input = document.getElementById(btn.dataset.camara);
      abrirCamara({}, function (texto) {
        input.value = texto.trim();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (btn.dataset.enviar && input.form) {
          if (input.form.requestSubmit) input.form.requestSubmit(); else input.form.submit();
        }
        else input.focus();
      });
    });
  });

  // ---------- DNI argentino (código PDF417 del frente) ----------
  function titulo(s) {
    return String(s || '').trim().toLowerCase().replace(/(^|[\s'-])(\S)/g, function (m, a, b) { return a + b.toUpperCase(); });
  }
  function leerDni(texto) {
    var p = String(texto).split('@');
    if (p.length < 5) return null;
    if (p[0] === '') {
      // Formato viejo: @DNI@EJEMPLAR@...@APELLIDO@NOMBRE@...
      return { dni: p[1].replace(/\D/g, ''), apellido: titulo(p[4]), nombre: titulo(p[5]) };
    }
    // Formato nuevo: TRAMITE@APELLIDO@NOMBRE@SEXO@DNI@...
    return { apellido: titulo(p[1]), nombre: titulo(p[2]), dni: String(p[4]).replace(/\D/g, '') };
  }

  document.querySelectorAll('[data-camara-dni]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      abrirCamara({ dni: true, titulo: 'Leé el código del DNI', ayuda: 'Es el código rectangular grande del frente del DNI. Acercalo bien y con luz.' }, function (texto) {
        var d = leerDni(texto);
        if (!d || !d.dni) { alert('No pude leer los datos de ese código. Probá de nuevo o cargalos a mano.'); return; }
        // Si estamos en el préstamo: primero buscamos si ya existe
        var buscador = document.getElementById('buscar-persona');
        if (buscador) {
          buscarPersonas(d.dni).then(function (filas) {
            if (filas.length === 1 && filas[0].dni === d.dni) {
              cambiarModo('buscar');
              elegirPersona(filas[0]);
            } else {
              cambiarModo('nuevo');
              completarNuevo(d);
            }
          });
        } else {
          completarNuevo(d);
        }
      });
    });
  });

  function completarNuevo(d) {
    var n = document.getElementById('nuevo_nombre');
    var a = document.getElementById('nuevo_apellido');
    var dn = document.getElementById('nuevo_dni');
    if (n) n.value = d.nombre || '';
    if (a) a.value = d.apellido || '';
    if (dn) dn.value = d.dni || '';
  }

  // ---------- Préstamo: buscar o registrar estudiante ----------
  var formPrestar = document.getElementById('form-prestar');
  var personaId = document.getElementById('persona_id');
  var resultados = document.getElementById('resultados');
  var elegido = document.getElementById('elegido');
  var buscador = document.getElementById('buscar-persona');

  function cambiarModo(modo) {
    if (!formPrestar) return;
    document.getElementById('modo').value = modo;
    formPrestar.querySelectorAll('.pestana').forEach(function (b) { b.classList.toggle('activa', b.dataset.modo === modo); });
    formPrestar.querySelectorAll('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== modo; });
    ['nuevo_nombre', 'nuevo_apellido', 'nuevo_dni'].forEach(function (id) { document.getElementById(id).required = modo === 'nuevo'; });
    if (modo === 'nuevo') document.getElementById('nuevo_nombre').focus();
    else if (buscador && !personaId.value) buscador.focus();
  }

  function buscarPersonas(q) {
    return fetch('/api/personas?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : []; })
      .catch(function () { return []; });
  }

  function texto(el, t) { el.textContent = t; return el; }

  function elegirPersona(p) {
    personaId.value = p.id;
    resultados.innerHTML = '';
    elegido.hidden = false;
    elegido.innerHTML = '';
    var nombre = document.createElement('strong');
    texto(nombre, p.apellido + ', ' + p.nombre);
    var info = document.createElement('span');
    info.className = 'gris';
    texto(info, [p.rol === 'docente' ? 'Docente' : 'Estudiante', p.curso, p.dni ? 'DNI ' + p.dni : ''].filter(Boolean).join(' · ') +
      (p.activos ? ' · ya tiene ' + p.activos + ' en préstamo' : ''));
    var cambiar = document.createElement('button');
    cambiar.type = 'button';
    cambiar.className = 'btn btn-chico btn-sec';
    texto(cambiar, 'Cambiar');
    cambiar.addEventListener('click', function () {
      personaId.value = '';
      elegido.hidden = true;
      buscador.value = '';
      buscador.focus();
    });
    elegido.append(nombre, info, cambiar);
    if (buscador) buscador.value = '';
  }

  if (formPrestar) {
    formPrestar.querySelectorAll('.pestana').forEach(function (b) {
      b.addEventListener('click', function () { cambiarModo(b.dataset.modo); });
    });
    var espera = null;
    var ultima = '';
    buscador.addEventListener('input', function () {
      clearTimeout(espera);
      var q = buscador.value.trim();
      if (q.length < 2) { resultados.innerHTML = ''; return; }
      espera = setTimeout(function () {
        ultima = q;
        buscarPersonas(q).then(function (filas) {
          if (ultima !== q) return;
          resultados.innerHTML = '';
          if (!filas.length) {
            var v = document.createElement('div');
            v.className = 'resultado-vacio';
            v.append('No encontré a nadie. ');
            var link = document.createElement('button');
            link.type = 'button';
            link.className = 'link';
            texto(link, 'Registrarlo ahora');
            link.addEventListener('click', function () {
              cambiarModo('nuevo');
              if (/^\d{6,9}$/.test(q.replace(/\D/g, '')) && /^[\d.\s]+$/.test(q)) document.getElementById('nuevo_dni').value = q.replace(/\D/g, '');
              else {
                var partes = q.split(/\s+/);
                document.getElementById('nuevo_apellido').value = titulo(partes[0] || '');
                document.getElementById('nuevo_nombre').value = titulo(partes.slice(1).join(' '));
              }
            });
            v.append(link);
            resultados.append(v);
            return;
          }
          filas.forEach(function (p) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'resultado';
            var n = document.createElement('strong');
            texto(n, p.apellido + ', ' + p.nombre);
            var i = document.createElement('span');
            i.className = 'gris';
            texto(i, [p.rol === 'docente' ? 'Docente' : '', p.curso, p.dni ? 'DNI ' + p.dni : ''].filter(Boolean).join(' · '));
            b.append(n, i);
            b.addEventListener('click', function () { elegirPersona(p); });
            resultados.append(b);
          });
        });
      }, 200);
    });
    buscador.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var primero = resultados.querySelector('.resultado');
        if (primero) primero.click();
      }
    });
    formPrestar.addEventListener('submit', function (e) {
      if (document.getElementById('modo').value === 'buscar' && !personaId.value) {
        e.preventDefault();
        alert('Elegí a quién se le presta el libro, o registrá un estudiante nuevo.');
        buscador.focus();
      }
    });
    if (buscador) setTimeout(function () { buscador.focus(); }, 50);
  }

  // ---------- Formulario de persona: mostrar campos según rol ----------
  var formPersona = document.getElementById('form-persona');
  if (formPersona) {
    var actualizar = function () {
      var r = formPersona.querySelector('input[name=rol]:checked') || formPersona.querySelector('input[name=rol]');
      var rol = r ? r.value : 'estudiante';
      formPersona.querySelectorAll('[data-solo]').forEach(function (el) { el.hidden = el.dataset.solo !== rol; });
    };
    formPersona.addEventListener('change', actualizar);
    actualizar();
  }

  // ---------- Importar: leer archivo (CSV o Excel) ----------
  var archivo = document.getElementById('archivo-csv');
  if (archivo) {
    var contenido = document.getElementById('contenido-csv');
    var archivoEstado = document.getElementById('archivo-estado');
    var avisarArchivo = function (t) { archivoEstado.textContent = t; archivoEstado.hidden = !t; };
    archivo.addEventListener('change', function () {
      var f = archivo.files[0];
      avisarArchivo('');
      if (!f) return;
      if (/\.xlsx$/i.test(f.name)) {
        avisarArchivo('Leyendo el Excel…');
        f.arrayBuffer().then(excelACsv).then(function (r) {
          contenido.value = r.csv;
          avisarArchivo('Se leyeron ' + r.filas + ' filas de la hoja «' + r.hoja + '». Revisá que estén bien y tocá Importar.');
        }).catch(function (e) {
          avisarArchivo('No pude leer ese Excel (' + (e && e.message ? e.message : e) + '). Probá guardarlo como CSV.');
        });
        return;
      }
      var lector = new FileReader();
      lector.onload = function () {
        var txt = lector.result;
        // Excel en Windows suele guardar en Latin-1: si aparecen caracteres rotos, se relee así
        if (txt.indexOf('�') >= 0) {
          var l2 = new FileReader();
          l2.onload = function () { contenido.value = l2.result; };
          l2.readAsText(f, 'windows-1252');
        } else contenido.value = txt;
      };
      lector.readAsText(f, 'utf-8');
    });
  }

  // Un .xlsx es un zip con XML adentro. Se lee la primera hoja y se pasa a CSV con ';'.
  function excelACsv(buf) {
    var bytes = new Uint8Array(buf);
    var dv = new DataView(buf);
    var fin = -1;
    for (var i = bytes.length - 22; i >= 0 && i > bytes.length - 70000; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { fin = i; break; }
    }
    if (fin < 0) return Promise.reject(new Error('no es un archivo .xlsx'));
    var entradas = {};
    var p = dv.getUint32(fin + 16, true);
    var n = dv.getUint16(fin + 10, true);
    var dec = new TextDecoder();
    for (var k = 0; k < n; k++) {
      var nombreLen = dv.getUint16(p + 28, true);
      var nombre = dec.decode(bytes.subarray(p + 46, p + 46 + nombreLen));
      entradas[nombre] = { metodo: dv.getUint16(p + 10, true), tam: dv.getUint32(p + 20, true), local: dv.getUint32(p + 42, true) };
      p += 46 + nombreLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    function leer(nombre) {
      var e = entradas[nombre];
      if (!e) return Promise.resolve(null);
      var ini = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
      var datos = bytes.subarray(ini, ini + e.tam);
      if (e.metodo === 0) return Promise.resolve(dec.decode(datos));
      if (!window.DecompressionStream) return Promise.reject(new Error('el navegador es muy viejo'));
      var flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(flujo).text();
    }
    var xml = function (t) { return new DOMParser().parseFromString(t, 'application/xml'); };
    var porTag = function (nodo, tag) { return Array.prototype.slice.call(nodo.getElementsByTagNameNS('*', tag)); };
    var textoDe = function (nodo) { return porTag(nodo, 't').map(function (t) { return t.textContent; }).join(''); };
    return Promise.all([leer('xl/workbook.xml'), leer('xl/_rels/workbook.xml.rels'), leer('xl/sharedStrings.xml')]).then(function (r) {
      var libro = xml(r[0]);
      var hoja = porTag(libro, 'sheet')[0];
      if (!hoja) throw new Error('no tiene hojas');
      var rid = hoja.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || hoja.getAttribute('r:id');
      var rel = porTag(xml(r[1]), 'Relationship').filter(function (x) { return x.getAttribute('Id') === rid; })[0];
      var destino = rel.getAttribute('Target').replace(/^\//, '');
      if (destino.indexOf('xl/') !== 0) destino = 'xl/' + destino;
      var compartidos = r[2] ? porTag(xml(r[2]), 'si').map(textoDe) : [];
      return leer(destino).then(function (t) {
        var filas = [];
        porTag(xml(t), 'row').forEach(function (row) {
          var fila = [];
          porTag(row, 'c').forEach(function (c) {
            var col = 0;
            (c.getAttribute('r') || '').replace(/^[A-Z]+/, function (letras) {
              for (var j = 0; j < letras.length; j++) col = col * 26 + letras.charCodeAt(j) - 64;
              return '';
            });
            col = col ? col - 1 : fila.length;
            var v = porTag(c, 'v')[0];
            var tipo = c.getAttribute('t');
            var val = '';
            if (tipo === 's') val = v ? compartidos[Number(v.textContent)] || '' : '';
            else if (tipo === 'inlineStr') val = textoDe(c);
            else if (v) val = tipo ? v.textContent : String(Number(v.textContent));
            while (fila.length < col) fila.push('');
            fila[col] = val;
          });
          if (fila.some(function (x) { return String(x).trim(); })) filas.push(fila);
        });
        var csv = filas.map(function (f) {
          return f.map(function (x) {
            x = String(x).replace(/\r?\n/g, ' ');
            return /[;"]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
          }).join(';');
        }).join('\n');
        return { csv: csv, filas: Math.max(filas.length - 1, 0), hoja: hoja.getAttribute('name') };
      });
    });
  }

  // ---------- Asignar códigos a libros que no tienen ----------
  // Cada fila se guarda sin recargar la página y el cursor pasa a la siguiente.
  document.querySelectorAll('form[data-asignar]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var input = form.querySelector('input[name=codigo]');
      var estado = form.querySelector('.lc-estado');
      var codigo = input.value.trim();
      if (!codigo) return;
      estado.textContent = 'Guardando…';
      estado.className = 'lc-estado';
      fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ codigo: codigo }),
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (j.error) {
          estado.textContent = j.error;
          estado.className = 'lc-estado lc-error';
          input.select();
          return;
        }
        var li = form.closest('li');
        li.classList.add('lc-listo');
        form.querySelectorAll('input, button').forEach(function (el) { el.disabled = true; });
        estado.textContent = 'Listo';
        estado.className = 'lc-estado lc-ok';
        var cuenta = document.getElementById('sin-codigo-cuenta');
        if (cuenta) {
          var pend = document.querySelectorAll('.lista-codigos li:not(.lc-listo)').length;
          cuenta.textContent = pend ? 'Quedan ' + pend + ' en esta lista' : 'Listo, no quedan libros en esta lista';
        }
        var sig = li.nextElementSibling;
        while (sig && sig.classList.contains('lc-listo')) sig = sig.nextElementSibling;
        if (sig) sig.querySelector('input[name=codigo]').focus();
      }).catch(function () {
        estado.textContent = 'No se pudo guardar. Revisá la conexión.';
        estado.className = 'lc-estado lc-error';
      });
    });
  });

  // ---------- Datos del libro: ISBN, foto y lectura de texto (OCR) ----------
  var formItem = document.getElementById('form-item');
  if (formItem) iniciarDatosLibro(formItem);

  function iniciarDatosLibro(form) {
    var $ = function (id) { return document.getElementById(id); };
    var codigo = $('codigo-item');
    var campos = {
      titulo: $('f-titulo'), autor: $('f-autor'), editorial: $('f-editorial'), isbn: $('f-isbn'),
      anio: $('f-anio'), descripcion: $('f-descripcion'), portada: $('f-portada'),
    };
    var NOMBRES = { titulo: 'título', autor: 'autor', editorial: 'editorial', anio: 'año' };
    var estado = $('datos-libro-estado');
    var lineasBox = $('lineas-ocr');
    var fotoInput = $('foto-libro');
    var ultimoBuscado = '';

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
    }
    function esLibro() {
      var r = form.querySelector('input[name=tipo]:checked');
      return !r || r.value === 'libro';
    }
    function actualizarTipo() {
      var libro = esLibro();
      form.querySelectorAll('[data-solo-libro]').forEach(function (el) { el.hidden = !libro; });
    }
    form.addEventListener('change', function (e) { if (e.target.name === 'tipo') actualizarTipo(); });
    actualizarTipo();

    function mostrarEstado(html, clase) {
      estado.hidden = false;
      estado.className = 'datos-libro-estado' + (clase ? ' estado-' + clase : '');
      estado.innerHTML = html;
    }

    // ISBN: acepta ISBN-13 (978/979) o ISBN-10 y devuelve el ISBN-13, o null
    function normalizarIsbn(texto) {
      var s = String(texto || '').toUpperCase().replace(/[^0-9X]/g, '');
      var i, suma;
      if (/^97[89]\d{10}$/.test(s)) {
        for (suma = 0, i = 0; i < 13; i++) suma += Number(s[i]) * (i % 2 ? 3 : 1);
        return suma % 10 === 0 ? s : null;
      }
      if (/^\d{9}[\dX]$/.test(s)) {
        for (suma = 0, i = 0; i < 10; i++) suma += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
        if (suma % 11) return null;
        var base = '978' + s.slice(0, 9);
        for (suma = 0, i = 0; i < 12; i++) suma += Number(base[i]) * (i % 2 ? 3 : 1);
        return base + ((10 - (suma % 10)) % 10);
      }
      return null;
    }

    // Completa un campo solo si está vacío. Devuelve true si lo completó.
    function completar(nombre, valor, origen) {
      var el = campos[nombre];
      valor = String(valor || '').trim();
      if (!el || !valor || el.value.trim()) return false;
      el.value = valor;
      el.classList.add('autocompletado');
      el.dataset.ocr = origen || '';
      if (nombre === 'portada') mostrarPortada(valor);
      return true;
    }
    form.addEventListener('input', function (e) {
      e.target.classList.remove('autocompletado');
      delete e.target.dataset.ocr;
    });

    function mostrarPortada(url) {
      $('portada-img').src = url;
      $('portada-prev').hidden = !url;
    }
    $('portada-quitar').addEventListener('click', function () { campos.portada.value = ''; mostrarPortada(''); });

    function resumen(texto) {
      var faltan = ['titulo', 'autor', 'editorial', 'anio'].filter(function (k) { return !campos[k].value.trim(); })
        .map(function (k) { return NOMBRES[k]; });
      if (faltan.length) texto += ' Quedó sin completar: <b>' + faltan.join(', ') + '</b>. Podés cargarlo ahora o guardar igual y completarlo más adelante.';
      else texto += ' Revisá que esté bien y guardá.';
      return texto;
    }

    // ---------- Búsqueda por ISBN ----------
    function buscarIsbn(texto) {
      var isbn = normalizarIsbn(texto);
      if (!isbn) { mostrarEstado('Ese número no parece un ISBN válido. Revisalo.', 'error'); return Promise.resolve(false); }
      ultimoBuscado = isbn;
      if (!campos.isbn.value.trim()) { campos.isbn.value = isbn; }
      mostrarEstado('Buscando los datos del ISBN ' + isbn + '…', 'cargando');
      return fetch('/api/isbn/' + isbn, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
        .then(function (j) {
          if (!j.encontrado) {
            mostrarEstado(j.sinConexion
              ? 'No pude conectarme con los catálogos de libros. Probá de nuevo en un rato, sacale una foto a la tapa o cargá los datos a mano.'
              : 'No encontré el ISBN ' + isbn + ' en los catálogos (pasa con varios libros de editoriales chicas). Probá sacarle una foto a la tapa o a la página del copyright, o cargá los datos a mano.', 'aviso');
            return false;
          }
          var d = j.datos, puestos = [], distintos = [];
          ['titulo', 'autor', 'editorial', 'anio', 'portada', 'descripcion'].forEach(function (k) {
            if (completar(k, d[k], 'isbn')) puestos.push(k);
            else if (NOMBRES[k] && d[k] && campos[k].value.trim().toLowerCase() !== String(d[k]).trim().toLowerCase()) distintos.push(NOMBRES[k] + ' («' + esc(d[k]) + '»)');
          });
          var txt = 'Encontré el libro en ' + esc(j.fuentes.join(' y ')) + '.';
          if (!puestos.length && !distintos.length) txt = 'Los datos del catálogo coinciden con lo que ya estaba cargado.';
          if (distintos.length) txt += ' No cambié lo que ya estaba escrito en ' + distintos.join(', ') + '.';
          mostrarEstado(resumen(txt), 'ok');
          return true;
        })
        .catch(function (e) { mostrarEstado('No se pudo buscar el ISBN: ' + esc(e.message), 'error'); return false; });
    }

    function probarCodigo() {
      var isbn = normalizarIsbn(codigo.value);
      if (esLibro() && isbn && isbn !== ultimoBuscado) buscarIsbn(isbn);
    }
    // El lector USB termina con Enter: en este campo no guardamos, buscamos los datos y pasamos al título
    codigo.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      probarCodigo();
      campos.titulo.focus();
    });
    codigo.addEventListener('change', probarCodigo);
    codigo.addEventListener('input', function () { if (normalizarIsbn(codigo.value)) setTimeout(probarCodigo, 400); });
    // Al abrir el formulario con un ISBN como código (por ejemplo, después de escanear un libro nuevo)
    if (esLibro() && !campos.titulo.value.trim() && normalizarIsbn(codigo.value)) probarCodigo();
    else if (esLibro() && !campos.titulo.value.trim() && normalizarIsbn(campos.isbn.value)) buscarIsbn(campos.isbn.value);

    $('btn-buscar-isbn').addEventListener('click', function () {
      var v = campos.isbn.value.trim() || codigo.value.trim();
      if (!v) { mostrarEstado('Escribí o escaneá el ISBN primero.', 'aviso'); campos.isbn.focus(); return; }
      buscarIsbn(v);
    });
    campos.isbn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); if (campos.isbn.value.trim()) buscarIsbn(campos.isbn.value); }
    });

    $('btn-escanear-isbn').addEventListener('click', function () {
      abrirCamara({ titulo: 'Escaneá el código del libro', ayuda: 'Es el código de barras de la contratapa; arriba suele decir ISBN.' }, function (texto) {
        var isbn = normalizarIsbn(texto);
        if (!isbn) { mostrarEstado('Leí «' + esc(texto) + '», pero no es un ISBN. Probá sacarle una foto a la tapa.', 'aviso'); return; }
        if (!codigo.value.trim()) codigo.value = isbn;
        campos.isbn.value = isbn;
        buscarIsbn(isbn);
      });
    });

    // ---------- Foto del libro ----------
    $('btn-foto-libro').addEventListener('click', function () { fotoInput.click(); });
    fotoInput.addEventListener('change', function () {
      var f = fotoInput.files[0];
      fotoInput.value = '';
      if (f) procesarFoto(f);
    });

    // Achica la foto (las del celular son enormes) y la deja en un canvas
    function prepararImagen(file) {
      return new Promise(function (ok, mal) {
        var img = new Image();
        var url = URL.createObjectURL(file);
        img.onload = function () {
          var max = 2000;
          var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * k);
          c.height = Math.round(img.naturalHeight * k);
          var cx = c.getContext('2d');
          cx.imageSmoothingQuality = 'high';
          cx.drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          ok(c);
        };
        img.onerror = function () { URL.revokeObjectURL(url); mal(new Error('No pude abrir la foto.')); };
        img.src = url;
      });
    }

    function codigoEnFoto(canvas) {
      if (!window.Html5Qrcode) return Promise.resolve(null);
      return new Promise(function (ok) { canvas.toBlob(ok, 'image/jpeg', 0.92); }).then(function (blob) {
        if (!blob) return null;
        var F = window.Html5QrcodeSupportedFormats;
        var l = new window.Html5Qrcode('lector-foto', { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128], verbose: false, useBarCodeDetectorIfSupported: true });
        var archivo = new File([blob], 'foto.jpg', { type: 'image/jpeg' });
        var limpiarLector = function () { try { l.clear(); } catch (e) {} };
        return l.scanFile(archivo, false).then(function (t) { limpiarLector(); return t; }, function () { limpiarLector(); return null; });
      });
    }

    function procesarFoto(file) {
      lineasBox.hidden = true;
      lineasBox.innerHTML = '';
      mostrarEstado('Mirando la foto…', 'cargando');
      prepararImagen(file).then(function (canvas) {
        return codigoEnFoto(canvas).then(function (texto) {
          var isbn = texto && normalizarIsbn(texto);
          if (!isbn) return leerTexto(canvas);
          if (!codigo.value.trim()) codigo.value = isbn;
          campos.isbn.value = isbn;
          return buscarIsbn(isbn).then(function (ok) { if (!ok) return leerTexto(canvas); });
        });
      }).catch(function (e) { mostrarEstado(esc(e.message || e), 'error'); });
    }

    // ---------- Lectura de texto con tesseract.js (se carga recién cuando hace falta) ----------
    var cargaTesseract = null;
    var worker = null;
    function cargarTesseract() {
      if (window.Tesseract) return Promise.resolve();
      if (!cargaTesseract) {
        cargaTesseract = new Promise(function (ok, mal) {
          var s = document.createElement('script');
          s.src = '/static/vendor/tesseract/tesseract.min.js';
          s.onload = ok;
          s.onerror = function () { cargaTesseract = null; mal(new Error('No se pudo cargar el lector de texto.')); };
          document.head.appendChild(s);
        });
      }
      return cargaTesseract;
    }
    function obtenerWorker() {
      if (!worker) {
        worker = cargarTesseract().then(function () {
          return window.Tesseract.createWorker('spa', 1, {
            workerPath: '/static/vendor/tesseract/worker.min.js',
            corePath: '/static/vendor/tesseract-core',
            langPath: '/static/vendor/tesseract-idioma',
            logger: function (m) {
              if (m.status === 'recognizing text') mostrarEstado('Leyendo el texto de la foto… ' + Math.round(m.progress * 100) + '%', 'cargando');
              else if (m.status) mostrarEstado('Preparando el lector de texto (la primera vez tarda un poco)…', 'cargando');
            },
          });
        });
        worker.catch(function () { worker = null; });
      }
      return worker;
    }

    var LETRA = /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g;
    var RE_EDITORIAL = /\b(editorial|ediciones|editores|edicions|editora|ed\.)\s/i;
    function esMayuscula(t) {
      var l = t.match(LETRA) || [];
      return l.length > 2 && l.filter(function (c) { return c === c.toUpperCase(); }).length / l.length > 0.8;
    }
    function tipoOracion(t) { return esMayuscula(t) ? t.charAt(0) + t.slice(1).toLowerCase() : t; }
    function tipoNombre(t) {
      return esMayuscula(t) ? t.toLowerCase().replace(/(^|[\s'.-])(\S)/g, function (m, a, b) { return a + b.toUpperCase(); }) : t;
    }

    function extraerLineas(data, factor) {
      var out = [];
      factor = factor || 1;
      var agregar = function (texto, alto, y, conf, x0, x1) {
        var t = String(texto || '').replace(/\s+/g, ' ').replace(/^[^\wÁÉÍÓÚÑáéíóúñ¿¡«"©(]+|[^\wÁÉÍÓÚÑáéíóúñ?!»".)]+$/g, '').trim();
        var letras = (t.match(LETRA) || []).length;
        if (letras < 2 || letras / t.length < 0.45 || conf < 45) return;
        out.push({ texto: t, alto: alto * factor, y: y * factor, conf: conf, x0: (x0 || 0) * factor, x1: (x1 || 1e6) * factor });
      };
      (data.blocks || []).forEach(function (b) {
        (b.paragraphs || []).forEach(function (p) {
          (p.lines || []).forEach(function (l) { agregar(l.text, l.bbox ? l.bbox.y1 - l.bbox.y0 : 0, l.bbox ? l.bbox.y0 : 0, l.confidence, l.bbox && l.bbox.x0, l.bbox && l.bbox.x1); });
        });
      });
      if (!out.length && data.text) data.text.split('\n').forEach(function (t, i) { agregar(t, 0, i, 100); });
      return out;
    }

    function buscarIsbnEnTexto(texto) {
      var re = /(?:ISBN(?:-1[03])?[:\s]*)?(97[89][\d\s-]{10,17}|\d[\d\s-]{8,12}[\dXx])/gi, m;
      var conEtiqueta = /ISBN/i.test(texto);
      while ((m = re.exec(texto))) {
        var n = normalizarIsbn(m[1]);
        if (n && (conEtiqueta || /^97[89]/.test(m[1]))) return n;
      }
      return null;
    }

    // Adivina título (la letra más grande), autor, editorial y año. Todo queda marcado para revisar.
    function adivinar(lineas, texto) {
      var puestos = [];
      var anio = texto.match(/(?:©|\(c\)|copyright|edici[oó]n|impreso|impresi[oó]n|dep[oó]sito)[^\n]{0,60}?\b(19[4-9]\d|20[0-4]\d)\b/i);
      if (anio && completar('anio', anio[1], 'auto')) puestos.push('anio');
      var ed = lineas.filter(function (l) { return RE_EDITORIAL.test(l.texto + ' ') && l.texto.length < 60; })[0];
      if (ed && completar('editorial', tipoNombre(ed.texto.replace(/^(editorial|ed\.)\s*/i, '').trim() || ed.texto), 'auto')) puestos.push('editorial');

      var altos = lineas.map(function (l) { return l.alto; }).filter(Boolean).sort(function (a, b) { return a - b; });
      if (altos.length < 2) return puestos;
      var mediana = altos[Math.floor(altos.length / 2)];
      var max = altos[altos.length - 1];
      if (max < mediana * 1.3) return puestos; // texto parejo (página interior): no se adivina el título
      var titulo = [], ultimoIdx = -2, idxTitulo = [];
      lineas.forEach(function (l, i) {
        if (l.alto >= max * 0.75 && !RE_EDITORIAL.test(l.texto + ' ') && (ultimoIdx < 0 || i === ultimoIdx + 1)) {
          titulo.push(l.texto); idxTitulo.push(i); ultimoIdx = i;
        }
      });
      if (titulo.length && completar('titulo', tipoOracion(titulo.join(' ')), 'auto')) puestos.push('titulo');
      // Autor: una línea corta tipo "Nombre Apellido", que no sea el título
      var RE_NOMBRE = /^[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ.'-]+(?:\s+(?:de|del|la|y)?\s*[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ.'-]+){1,3}$/;
      var autor = lineas.filter(function (l, i) {
        return idxTitulo.indexOf(i) < 0 && l.alto >= mediana && !RE_EDITORIAL.test(l.texto + ' ') && RE_NOMBRE.test(tipoNombre(l.texto));
      })[0];
      if (autor && completar('autor', tipoNombre(autor.texto), 'auto')) puestos.push('autor');
      return puestos;
    }

    function mostrarLineas(lineas) {
      if (!lineas.length) return;
      var html = '<p class="lineas-ocr-tit"><b>Texto que encontré en la foto.</b> Tocá un botón para pasar esa línea a un campo:</p><ul>';
      lineas.forEach(function (l, i) {
        html += '<li><span class="linea-texto">' + esc(l.texto) + '</span><span class="linea-botones">' +
          '<button type="button" class="btn btn-chico btn-sec" data-linea="' + i + '" data-campo="titulo">Título</button>' +
          '<button type="button" class="btn btn-chico btn-sec" data-linea="' + i + '" data-campo="autor">Autor</button>' +
          '<button type="button" class="btn btn-chico btn-sec" data-linea="' + i + '" data-campo="editorial">Editorial</button>' +
          (/\b(1[5-9]|20)\d\d\b/.test(l.texto) ? '<button type="button" class="btn btn-chico btn-sec" data-linea="' + i + '" data-campo="anio">Año</button>' : '') +
          '</span></li>';
      });
      html += '</ul><button type="button" class="link" data-cerrar-lineas>Listo, ocultar</button>';
      lineasBox.innerHTML = html;
      lineasBox.hidden = false;
      lineasBox.onclick = function (e) {
        var b = e.target.closest('button');
        if (!b) return;
        if (b.hasAttribute('data-cerrar-lineas')) { lineasBox.hidden = true; return; }
        var el = campos[b.dataset.campo];
        var t = lineas[Number(b.dataset.linea)].texto;
        var campo = b.dataset.campo;
        if (campo === 'anio') t = (t.match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || '';
        else if (campo === 'titulo') t = tipoOracion(t);
        else t = tipoNombre(t);
        // Si el campo ya se llenó tocando otra línea, se agrega (títulos o autores en dos renglones)
        if (el.dataset.ocr === 'toque' && el.value.trim() && campo !== 'anio') el.value = el.value.trim() + (campo === 'titulo' ? ' ' : ', ') + (campo === 'titulo' ? t.toLowerCase() : t);
        else el.value = t;
        el.dataset.ocr = 'toque';
        el.classList.add('autocompletado');
      };
    }

    function achicar(canvas, max) {
      var k = max / Math.max(canvas.width, canvas.height);
      if (k >= 1) return null;
      var c = document.createElement('canvas');
      c.width = Math.round(canvas.width * k);
      c.height = Math.round(canvas.height * k);
      var cx = c.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(canvas, 0, 0, c.width, c.height);
      return c;
    }
    // Junta lo leído en las distintas pasadas: si una línea ocupa el mismo lugar que otra, queda la más confiable
    function sumarLinea(l) {
      var lineas = sumarLinea.lista;
      for (var i = 0; i < lineas.length; i++) {
        var o = lineas[i];
        var solapa = Math.min(o.y + o.alto, l.y + l.alto) - Math.max(o.y, l.y);
        var solapaX = Math.min(o.x1, l.x1) - Math.max(o.x0, l.x0);
        if (solapa > Math.min(o.alto, l.alto) * 0.5 && solapaX > 0) {
          if (l.conf > o.conf) lineas[i] = l;
          return;
        }
      }
      lineas.push(l);
    }

    function leerTexto(canvas) {
      mostrarEstado('Preparando el lector de texto…', 'cargando');
      var w, lineas = [], texto = '', isbn = null;
      return obtenerWorker()
        .then(function (wk) { w = wk; return w.recognize(canvas, { rotateAuto: true }, { blocks: true, text: true }); })
        .then(function (res) {
          var data = res.data || {};
          texto = data.text || '';
          lineas = extraerLineas(data, 1);
          sumarLinea.lista = lineas;
          isbn = buscarIsbnEnTexto(texto);
          if (isbn) return buscarIsbn(isbn);
          // Las letras muy grandes (el título en la tapa) se leen mejor con la foto más chica
          return [1000, 600].reduce(function (prom, max) {
            return prom.then(function () {
              var chica = achicar(canvas, max);
              if (!chica) return;
              return w.recognize(chica, { rotateAuto: true }, { blocks: true, text: true }).then(function (r2) {
                texto += '\n' + ((r2.data && r2.data.text) || '');
                extraerLineas(r2.data || {}, canvas.height / chica.height).forEach(sumarLinea);
              });
            });
          }, Promise.resolve()).then(function () {
            lineas = sumarLinea.lista;
            lineas.sort(function (a, b) { return a.y - b.y; });
            return false;
          });
        })
        .then(function (encontrado) {
          if (!lineas.length) {
            mostrarEstado('No pude leer texto en la foto. Probá de nuevo con más luz, de frente y sin reflejos, o cargá los datos a mano.', 'aviso');
            return;
          }
          mostrarLineas(lineas);
          if (encontrado) return;
          var puestos = adivinar(lineas, texto);
          var txt = puestos.length
            ? 'Leí la foto y completé ' + puestos.map(function (k) { return NOMBRES[k]; }).join(', ') + ' (marcado en verde: revisalo).'
            : 'Leí la foto, pero no pude saber qué es cada cosa.';
          if (isbn) txt = 'Encontré el ISBN ' + isbn + ' en la foto pero no está en los catálogos. ' + txt;
          mostrarEstado(resumen(txt + ' Abajo tenés el texto para pasar lo que falte.'), puestos.length ? 'ok' : 'aviso');
        })
        .catch(function (e) { mostrarEstado('No se pudo leer la foto: ' + esc(e && e.message ? e.message : e), 'error'); });
    }
  }

  // ---------- Lector USB en cualquier pantalla ----------
  // Los lectores USB "escriben" el código muy rápido y terminan con Enter.
  // Si eso pasa fuera de un campo de texto, vamos directo a buscar el código.
  if (document.body.dataset.escaneoGlobal) {
    var buffer = '';
    var ultimoTiempo = 0;
    var inicio = 0;
    document.addEventListener('keydown', function (e) {
      var t = e.target;
      var enCampo = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (enCampo || e.ctrlKey || e.altKey || e.metaKey) { buffer = ''; return; }
      var ahora = Date.now();
      if (ahora - ultimoTiempo > 80) { buffer = ''; inicio = ahora; }
      ultimoTiempo = ahora;
      if (e.key === 'Enter') {
        var dur = ahora - inicio;
        if (buffer.length >= 4 && dur < buffer.length * 60) {
          e.preventDefault();
          window.location.href = '/escanear?codigo=' + encodeURIComponent(buffer);
        }
        buffer = '';
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    });
  }
})();
