# ExamSim

Self-hosted exam creator and Pearson VUE-style exam simulator. Node.js + SQLite, no build step, one container.

**Features** – admin portal (users, exams, question editor, assignments, results, branding/logo/themes) · question types:
single answer, multiple answer (any number of options), drag & drop matching, ordering, image hotspots (rect/ellipse/polygon) ·
per-question weights scaled to a 1000-point score · CSV import with images, JSON exam export/import · timed exams with
server-enforced timer, autosave/resume, flag-for-review, review screen, score report, answer review · light/dark + colour schemes.

Default login: **admin / admin** (a warning shows until you change it).

## Run on a Debian VM with Docker
```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
git clone https://github.com/OWNER/REPO.git examsim && cd examsim
# edit docker-compose.yml: set the image to ghcr.io/OWNER/examsim:latest (lower-case)
sudo docker compose up -d
```
Open `http://<vm-ip>/`. Data (database + uploads) is in `./data` – back it up.

**Publishing builds from GitHub:** push this repo to GitHub; `.github/workflows/docker.yml` runs the tests and publishes
`ghcr.io/<owner>/<repo>:latest` on every push to `main` (make the package public, or `docker login ghcr.io` on the VM with a
read-only token). **Updating the VM:** `sudo docker compose pull && sudo docker compose up -d`.
For hands-off updates run Watchtower: `sudo docker run -d --name watchtower --restart unless-stopped -v /var/run/docker.sock:/var/run/docker.sock containrrr/watchtower --label-enable --interval 3600`.

## HTTPS
Put Caddy/nginx in front (e.g. Caddy: `exam.example.com { reverse_proxy 127.0.0.1:3000 }`), bind the app to
`127.0.0.1:3000:3000`, and set `TRUST_PROXY=true` and `COOKIE_SECURE=true`.

## Without Docker
```bash
sudo apt install -y nodejs npm   # Node 20+; or use NodeSource
npm ci --omit=dev && PORT=3000 DATA_DIR=./data node server/index.js
```

## Configuration (env)
`PORT` (3000) · `DATA_DIR` (./data) · `ADMIN_USER`/`ADMIN_PASSWORD` (first run only) · `SESSION_HOURS` (12) · `TRUST_PROXY` · `COOKIE_SECURE`.

## Development
`npm install && npm start` · `npm test` runs an end-to-end API test. Formats: see `docs/EXAM_FORMAT.md`.

## Security notes
Passwords hashed with scrypt; sessions are HttpOnly cookies; correct answers never leave the server during an exam; uploads are
verified by magic bytes (PNG/JPEG/GIF/WebP only, no SVG); strict CSP; login throttling. Change the default admin password.

## Roadmap: AI import module
Planned: upload PDF/HTML → LLM extracts questions and images → emits `examsim/1` JSON → existing import endpoint.
