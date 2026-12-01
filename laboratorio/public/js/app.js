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
        if (btn.dataset.enviar && input.form) input.form.submit();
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

  // ---------- Importar: leer archivo ----------
  var archivo = document.getElementById('archivo-csv');
  if (archivo) {
    archivo.addEventListener('change', function () {
      var f = archivo.files[0];
      if (!f) return;
      var lector = new FileReader();
      lector.onload = function () {
        var txt = lector.result;
        // Excel en Windows suele guardar en Latin-1: si aparecen caracteres rotos, se relee así
        if (txt.indexOf('�') >= 0) {
          var l2 = new FileReader();
          l2.onload = function () { document.getElementById('contenido-csv').value = l2.result; };
          l2.readAsText(f, 'windows-1252');
        } else document.getElementById('contenido-csv').value = txt;
      };
      lector.readAsText(f, 'utf-8');
    });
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
