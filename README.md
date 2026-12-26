# Footboard (FootRead)

Aplicación de scouting y analítica de fútbol con datos de Transfermarkt y StatsBomb.

- **Visión general** (`/overview`): KPIs, distribución por posición y edad, y rankings de valor de mercado y oportunidades de scouting. Cada ranking carga más jugadores al desplazarse. La referencia por comparables es una heurística de mercado, no una predicción de ML.
- **Partidos** (`/matches`): catálogo de replays con búsqueda por equipo, filtros por competición y eventos, y orden por fecha.
- **Centro de partido** (`/live/:matchId`): marcador, cronología, mapa de tiros y evolución del xG cuando hay eventos registrados. Se actualiza mediante consultas REST periódicas. Socket.IO queda pendiente.

## Reproductor de partidos (consola)

`api/scripts/replay.js` inyecta en la base de datos los eventos de un partido real de StatsBomb como si ocurrieran en directo. Inicia sesión en la API con `REPLAY_EMAIL` y `REPLAY_PASSWORD` (del `.env` de la raíz), recibe un JWT y envía cada evento con `POST /api/matches/:matchId/events` y la cabecera `Authorization: Bearer <token>`. La API lo guarda en MongoDB y calcula el xG de cada tiro.

```bash
cd api
npm run replay -- --match=3869685                                   # ritmo del partido, x60
npm run replay -- --match=3869685 --types=shot,foul --interval=2000 # solo tiros y faltas, uno cada 2 s
npm run replay -- --match=3869685 --limit=10 --loop=3 --reset       # 10 eventos, tres vueltas
```

| Parámetro | Qué hace |
| --- | --- |
| `--match=<id>` | Partido de StatsBomb (obligatorio). Lee `data/statsbomb_open_data/events/<id>.json` o `--file` |
| `--speed=<n>` | Acelera el reloj del partido: 60 reproduce 90 minutos en 90 segundos (por defecto 60) |
| `--interval=<ms>` | Envía a ritmo fijo, un evento cada `ms` milisegundos, en lugar del ritmo del partido |
| `--types=<lista>` | Solo estos tipos: `shot`, `own-goal`, `foul`, `bad-behaviour`, `substitution`, `key-pass` (por defecto, todos) |
| `--limit=<n>` | Solo los primeros `n` eventos seleccionados |
| `--loop[=<n>]` | Repite `n` vueltas, o hasta Ctrl+C sin número; cada vuelta vacía el partido antes de enviar |
| `--reset` | Vacía los eventos guardados del partido antes de empezar |
| `--api=<url>` | API de destino (por defecto `API_URL` o `http://localhost:3000/api`) |

Con `npm run replay:agent` el reproductor queda a la espera de órdenes de la web (reproducir, pausar, velocidad, reinicio) por Socket.IO.

