# Biblioteca Proa

Sistema web para prestar libros de la biblioteca a estudiantes y registrar el retiro de kits y herramientas de robótica. Todo se maneja escaneando el código de barras de cada ítem.

## Qué hace

- **Escanear**: con un lector USB (funciona como teclado) o con la cámara del celular. Si el ítem está disponible se presta o retira; si está afuera, se registra la devolución.
- **Libros**: un docente o administración se lo presta a un estudiante. Si el estudiante no está registrado, se lo da de alta en el mismo momento (se puede leer el código del DNI con la cámara para completar nombre, apellido y DNI).
- **Kits y herramientas**: solo los docentes los retiran (quedan a su nombre). Administración puede registrar el retiro a nombre de un docente.
- **Roles**
  - *Administración*: carga el inventario, agrega docentes, estudiantes y otros administradores, importa planillas.
  - *Docente*: presta libros, retira kits, registra devoluciones y estudiantes nuevos.
  - *Estudiante*: si administración le pone contraseña, entra con su DNI y ve sus préstamos.
- Vencimientos, historial por ítem y por persona, descarga de planilla (CSV para Excel), importación de inventario/estudiantes/docentes desde CSV.
- Con el lector USB no hace falta hacer clic en ningún campo: en cualquier pantalla, si pasás un código, abre el ítem.

## Instalar en Coolify

> Ahora esta app vive en `laboratorio/` dentro del repositorio de la escuela y se publica junto con la página usando el `docker-compose.yml` de la raíz (ver el `README.md` de la raíz). Lo que sigue sirve si se la quiere publicar sola, con el *Build Pack* **Dockerfile** y *Base Directory* `/laboratorio`.

1. Subí este código a un repositorio de GitHub (puede ser privado).
2. En Coolify: **New Resource → Public/Private Repository**, elegí el repo y como *Build Pack* elegí **Docker Compose** (usa `docker-compose.yml`).
3. En **Environment Variables** definí al menos:
   - `ADMIN_PASSWORD`: contraseña del primer administrador (usuario `admin`, o el que pongas en `ADMIN_USUARIO`).
   - `SESSION_SECRET`: un texto largo al azar (opcional; si no se pone se genera uno y se guarda en la base).
4. Asigná el dominio al servicio `app` (puerto 3000) con **https**. La cámara del celular solo funciona con https.
5. Deploy. Entrá con `admin` y la contraseña que pusiste, y cambiala desde *Mi cuenta*.

Los datos (base SQLite) quedan en el volumen `biblioteca-datos`, montado en `/app/data`, así que sobreviven a cada deploy. Para hacer un respaldo alcanza con copiar ese volumen (`biblioteca.db`).

También se puede usar el *Build Pack* **Dockerfile**: en ese caso agregá un *Persistent Storage* con destino `/app/data`.

### Variables

| Variable | Para qué | Por defecto |
|---|---|---|
| `ADMIN_USUARIO` / `ADMIN_PASSWORD` | Primer administrador (solo se usa con la base vacía) | `admin` / obligatoria en compose |
| `SESSION_SECRET` | Firma de las sesiones | se genera solo |
| `NOMBRE_INSTITUCION` | Nombre que aparece arriba | Biblioteca Proa |
| `PRESTAMO_DIAS_LIBRO` | Días para devolver un libro | 14 |
| `PRESTAMO_DIAS_KIT` | Días para devolver un kit/herramienta | 7 |
| `TZ` | Zona horaria | America/Argentina/Buenos_Aires |

## Correr en una PC (sin Docker)

Necesita Node.js 22.13 o más nuevo.

```bash
npm install
ADMIN_PASSWORD=algo-seguro npm start
# abrir http://localhost:3000
```

## Cómo está hecho

- Node.js + Express, vistas con EJS, sin frameworks del lado del navegador.
- Base de datos SQLite usando el módulo que trae Node (`node:sqlite`), sin dependencias compiladas.
- Lectura por cámara con [html5-qrcode](https://github.com/mebjas/html5-qrcode) (EAN-13, EAN-8, UPC, Code 128, Code 39, ITF, Codabar, QR y PDF417 para el DNI).

```
src/server.js         rutas y reglas (quién puede prestar o retirar qué)
src/db.js             tablas
views/                pantallas
public/js/app.js      cámara, lector USB y buscador de estudiantes
public/css/app.css    estilos
```
