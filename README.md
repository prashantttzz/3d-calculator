<img src="assets/icon.svg" width="64" height="64" alt="">

# 3D print quote calculator

Upload a customer's model (STL, 3MF, OBJ or STEP), pick material, quality, strength and quantity,
and get a price. Filament jobs are **sliced with PrusaSlicer**, so weight and print time are the
same numbers your slicer gives.

Drop **several files at once** for one order: each file is sliced and priced on its own, and the
quote shows every file's price plus the combined total. Setup and the minimum order count once,
parts in the same material share build plates, and the quantity discount uses the total number
of pieces. Material and quality apply to all files by default; switch that off to set each file
separately.

Send the result to your customer as a **branded PDF** (your logo, colour, contact, quote number,
valid-until date and a 3D thumbnail) or a **share link**. Set these up in Settings → Quote & brand.
Share links carry the quote inside the URL (nothing is stored on the server), so they work forever
but are a snapshot: the quote number lets you check a price against your own records.
You choose how much of the price customers see: the total only, a short breakdown, or a full one
(material, printing, electricity, handling…) with your margin folded into each line.

## Run it

Needs Node 20+ and PrusaSlicer (`sudo apt install prusa-slicer` on Ubuntu/Debian).

```bash
npm install
npm run dev        # app on http://localhost:5173 + slicer server on :8787
```

For real use (one process serves the app and the API):

```bash
npm run build
HOST=0.0.0.0 npm start          # http://<this-computer>:8787
```

Or with Docker (PrusaSlicer included): `docker build -t print-quote . && docker run -p 8787:8787 print-quote`

| Setting (env var) | Default | What it does |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Use `HOST=0.0.0.0` to reach it from other devices |
| `MAX_UPLOAD_MB` | `2048` | Largest file accepted |
| `MAX_JOBS` | `2` | Slicer runs at the same time (each big model uses a lot of RAM) |
| `SLICE_TIMEOUT_S` | `1200` | Stop a slice that takes longer than this |
| `MODEL_TTL_HOURS` | `24` | Uploaded models are deleted after this long unused |
| `SLICER_BIN` | `prusa-slicer` | Path to the PrusaSlicer binary |
| `SLICER_THREADS` | auto (`1` in Docker) | Threads per slicer run. Fewer threads use less memory |
| `SLICER_MEMORY_MB` | off (`390` in Docker) | Stop a slicer run whose own memory (not counting shared program files) grows past this, with a clear error, instead of the host killing the server |
| `SLICE_RESOLUTION` / `GCODE_RESOLUTION` | `0.05` / `0.025` | Outline and G-code simplification in mm. Cuts slicer memory ~30% and time ~50%; weight and time change by under 0.2% |

## Hosting (Vercel + Render)

| Part | Where | URL |
|---|---|---|
| Web app | Vercel project `print-quote` | https://print-quote-nine.vercel.app |
| Slicer server | Render service `print-quote-slicer` (Docker, free plan, Singapore) | https://print-quote-slicer.onrender.com |

Both redeploy automatically on every push to `main`.

- Vercel env: `VITE_API_URL=https://print-quote-slicer.onrender.com`
- Render env: `ALLOWED_ORIGINS=https://print-quote-nine.vercel.app`, `MAX_UPLOAD_MB=100`, `MAX_JOBS=1`, `MODEL_TTL_HOURS=6`
  (add any custom domain to `ALLOWED_ORIGINS`, comma separated)
- Free plan: the server sleeps after 15 idle minutes (first request waits ~1 min) and has a small
  CPU share, so a detailed model takes 1–2 min to slice. Starter/Standard plans are much faster.

## How big a file can it handle?

Default limit: **2 GB**, which you can change with `MAX_UPLOAD_MB`. The server streams uploads straight to disk, so the file size
itself isn't the problem. **RAM for the slicer is the limit: roughly 4–5× the STL size.**

Measured on a 12-core machine:

| STL size | Triangles | Read + slice | Peak RAM |
|---|---|---|---|
| 200 MB | 4 M | ~30 s | 1.7 GB |
| 1 GB | 20 M | ~2.5 min | 4.3 GB |

The 3D preview in the browser is turned off for files over 150 MB (the price still works).
Real customer files are almost always under 50 MB.

## How the price is worked out

1. **Weight & time**
   - Filament: PrusaSlicer slices the model with your profile plus the customer's layer
     height, infill, supports and material. Its speed is capped by the lower of the printer's
     and the material's max flow (mm³/s), and the time is then corrected by the printer's
     *print time adjustment* (how far your real prints are from the slicer's estimate).
   - Resin: weight from the model's exact volume plus supports; time = layers × seconds per layer
     (parts sharing a plate print together).
2. **Cost** = material (grams × price per gram) + printer time + electricity + labour (setup + handling + finishing)
   + finishing supplies + failed-print buffer.
3. **Price** = cost + profit margin, × turnaround, − quantity discount, topped up to the minimum
   order, + tax.

All rates live in **Settings**, saved in the browser (Backup → Export to move them).

**Exact numbers for your printer:** in PrusaSlicer use *File → Export → Export Config* and upload
the `.ini` under **Settings → Slicer**. Until then a built-in generic profile is used.
Uploaded profiles can't run commands on the server (`post_process` is removed).

If the slicer server can't be reached, the app falls back to a rough estimate and says so.
