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
- **Datos del libro con la cámara**: al cargar o editar un libro, si el código es el ISBN se buscan solos título, autor, editorial, año y tapa (Open Library y Google Books). También se puede escanear el ISBN o **sacarle una foto al libro**: primero se busca el código de barras en la foto; si no hay, se lee el texto (tapa o página del copyright) con OCR en el mismo celular, se detecta el ISBN si aparece y si no se completan los campos que se puedan reconocer. Lo que no se detecta queda vacío.
- **Libros incompletos**: un ítem se puede guardar solo con el código. Los libros sin título o autor aparecen en *Catálogo › Libros con datos incompletos* y en un aviso del inicio, para completarlos después.
- **Libros sin código de barras**: un libro puede estar cargado solo con su número de inventario y su marbete (por ejemplo, al importar el catálogo). Esos libros aparecen en *Catálogo › Asignar códigos*: se le pega la etiqueta al libro, se lo busca por inventario, título o marbete y se pasa el lector en su casillero; se guarda solo y salta al siguiente. También se puede escanear una etiqueta nueva desde cualquier pantalla y elegir a qué libro corresponde. En el campo de escanear se puede escribir el número de inventario para abrir el libro.
- **Importar el Excel del catálogo**: en *Importar* se puede elegir directamente el `.xlsx` (se lee la primera hoja). Reconoce las columnas `Inventario`, `Título`, `Autor`, `Categoría` y `Etiqueta` (marbete). Si un inventario ya está cargado, la fila se saltea, así que importar dos veces no duplica. Si un libro ya estaba cargado con el mismo título pero sin inventario, se le agregan el inventario y el marbete.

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
| `PRESTAMO_DIAS_AVISO` | Días afuera a partir de los cuales un préstamo aparece en el aviso del inicio | 15 |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Servidor de correo para los avisos por mail (con Gmail: smtp.gmail.com, 587, la cuenta y una contraseña de aplicación). Sin `SMTP_HOST` no se mandan mails | — |
| `MAIL_FROM` | Remitente de los mails, por ejemplo `Biblioteca Proa <biblioteca@...>` | `SMTP_USER` |
| `MAIL_HORA` | Desde qué hora se mandan los avisos (lunes a viernes) | 8 |
| `APP_URL` | Dirección de la app, para el link en los mails | — |
| `TZ` | Zona horaria | America/Argentina/Buenos_Aires |
| `GOOGLE_BOOKS_API_KEY` | Opcional. Clave de la API de Google Books para buscar libros por ISBN. Sin clave se usa Open Library y Google sin clave (que a veces rechaza por cupo) | vacía |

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
- Lectura de texto en fotos con [tesseract.js](https://github.com/naptha/tesseract.js) (corre en el navegador; el motor y el idioma español se sirven desde la propia app, no hace falta internet para eso).
- Lectura por cámara con [html5-qrcode](https://github.com/mebjas/html5-qrcode) (EAN-13, EAN-8, UPC, Code 128, Code 39, ITF, Codabar, QR y PDF417 para el DNI).

```
src/server.js         rutas y reglas (quién puede prestar o retirar qué)
src/isbn.js           búsqueda de datos de libros por ISBN
src/db.js             tablas
views/                pantallas
public/js/app.js      cámara, lector USB y buscador de estudiantes
public/css/app.css    estilos
```
