# Escuela PRoA

Un solo repositorio con las dos aplicaciones de la escuela:

| Carpeta | Qué es | Dominio |
|---|---|---|
| `pagina/` | Página de la escuela (React en `principal/`, API Node en `back/`, MySQL) | proatecnicasf.com.ar y api.proatecnicasf.com.ar |
| `laboratorio/` | Préstamos de libros y kits de robótica (Node + SQLite). Ver `laboratorio/README.md` | laboratorio.proatecnicasf.com.ar |

Todo se levanta con `docker-compose.yml` (4 servicios: `db`, `backend`, `frontend`, `laboratorio`).

## Correr en la PC

Necesita Docker (o Podman con `podman.socket` activo).

```bash
cp .env.example .env      # la primera vez; ya trae COMPOSE_FILE para usar docker-compose.local.yml
docker compose up -d --build
```

| Qué | URL |
|---|---|
| Página de la escuela | http://localhost:8080 |
| API de la página | http://localhost:3001 |
| Laboratorio (préstamos) | http://localhost:3000 (usuario `admin`, contraseña `ADMIN_PASSWORD` del `.env`) |

Para apagar: `docker compose down` (los datos quedan en los volúmenes; `docker compose down -v` los borra).

Sin Docker también se puede trabajar en cada parte por separado: `cd laboratorio && npm install && ADMIN_PASSWORD=algo npm run dev`, o `cd pagina/principal && npm install && npm run dev`.

## Publicar en Coolify

1. Subí este repositorio a GitHub.
2. En Coolify: **New Resource → Repository**, *Build Pack* **Docker Compose**, archivo `docker-compose.yml`.
3. Cargá las variables de `.env.example` en **Environment Variables**, **sin** la línea `COMPOSE_FILE`. Obligatorias: `ADMIN_PASSWORD`, `JWT_SECRET`, `DB_PASSWORD`, `DB_ROOT_PASSWORD`.
4. Los dominios se eligen con `DOMINIO_PAGINA`, `DOMINIO_API` y `DOMINIO_LABORATORIO` (por defecto los de proatecnicasf.com.ar). No hace falta ponerlos en la pantalla de dominios de Coolify: las etiquetas de Traefik del compose ya enrutan cada dominio con https. Los registros DNS de los tres dominios tienen que apuntar al servidor.
5. Si la página ya estaba publicada desde el repo `Pagina-ProA`, detené ese recurso antes de desplegar este (usan los mismos nombres de router de Traefik). Ojo: este recurso arranca con volúmenes nuevos, así que la base MySQL de la página hay que pasarla (dump y restore) si tiene datos.

## La página viene del repo de Ana

`pagina/` es una copia (git subtree) de la rama `dev` de https://github.com/AnaDuarte18/Pagina-ProA, con su historial. Para traer los cambios nuevos:

```bash
git subtree pull --prefix=pagina https://github.com/AnaDuarte18/Pagina-ProA.git dev
```

El `pagina/docker-compose.yml` original queda ahí pero no se usa: el que vale es el de la raíz.
