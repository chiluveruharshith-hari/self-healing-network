# Self-Healing Network

A FastAPI backend and React dashboard for exploring a small network topology,
comparing routes, estimating link risk, simulating packets, and recovering from
link failures.

## Project structure

- `backend/main.py` manages the in-memory topology and exposes the API.
- `backend/requirements.txt` lists the Python dependencies.
- `frontend/` contains the React, TypeScript, and Vite dashboard.

## Default topology

The backend starts with three PCs, three switches, and three routers. PCs are
the route endpoints; switches connect each PC to its subnet's router, and the
routers provide alternate paths:

```mermaid
flowchart LR
  PC1 --- SW1 --- R1
  R1 --- R2 --- SW2 --- PC2
  R1 --- R3 --- SW3 --- PC3
  R2 --- R3
```

The router links are R1–R2 (10 ms), R1–R3 (8 ms), and R2–R3 (12 ms). The
dashboard initially compares routes between PC1 and PC2; its source and
destination can be selected from the available PCs.

## Routing and risk

- **Normal route:** Dijkstra's shortest path using link latency, excluding
  failed links.
- **Predicted safer route:** Dijkstra's path using a per-link composite cost.
  The cost is `0.6 × (link latency / maximum configured link latency) + 0.4 ×
  (link risk / 100)`. It is shown when it differs from the normal route.
- **Recovery route:** the shortest available route after failed links are
  excluded. The API includes this route while any link is marked failed.

Active link risk is deterministic and rule-based:

```text
min(2 × latency_ms, 50) + max((100 - bandwidth_mbps) × 0.5, 0)
```

The active score is capped at 99. Failed links have a score of 100 and are
reported separately as failed. Active risk levels are Low (< 30), Moderate
(30–< 50), High (50–< 75), and Critical (75–99).

## API

The FastAPI interactive documentation is available at
`http://127.0.0.1:8000/docs` while the backend is running.

| Endpoint | Purpose |
| --- | --- |
| `GET /topology` | Get devices, links, and failed-link state. |
| `GET /topology/pcs` | List available PCs/hosts. |
| `POST /topology/device` | Add a PC, switch, or router. |
| `POST /topology/link` | Add a link or update its latency and bandwidth. |
| `POST /topology/reset` | Restore the default topology. |
| `GET /routes?source=PC1&target=PC2` | Get normal, predicted, and recovery route options. Both endpoints must be PCs. |
| `GET /simulate?source=PC1&target=PC2&packet_count=10&loss_rate=0` | Simulate packet delivery over the active shortest-latency route. |
| `POST /link/fail?source=R1&target=R2` | Mark a link as failed. |
| `POST /link/restore?source=R1&target=R2` | Restore a failed link. |
| `GET /risk` | Get rule-based risk scores for links. |
| `GET /failed-links` | List currently failed links. |

Device and link creation accept JSON request bodies. For example:

```json
{"id":"PC4","type":"pc","ip":"192.168.4.10","subnet":"192.168.4.0/24"}
```

```json
{"source":"PC1","target":"SW1","latency":2,"bandwidth":100}
```

## Run locally

Use Python and Node.js/npm. Start the backend from the project root:

```powershell
cd backend
python -m venv ..\.venv
..\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn main:app --reload
```

In a second terminal, start the frontend:

```powershell
cd frontend
npm install
npm run dev
```

Open the Vite URL printed in the terminal, normally `http://localhost:5173`.
The dashboard connects to the API at `http://127.0.0.1:8000`.

Useful frontend commands (run from `frontend/`):

```text
npm run build   # Create a production build
npm run preview # Preview the production build locally
```

## Notes

The topology and failed-link state are stored in backend process memory and
reset when the backend restarts. Risk scores are rule-based rather than learned
from historical telemetry, and packet loss is randomized using the requested
loss rate.
