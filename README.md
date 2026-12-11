# QuizForge - Full-Stack AI Quiz and Learning Platform

[![CI Pipeline](https://github.com/srivastavHimanshu4503/QuizForge/actions/workflows/ci.yml/badge.svg)](https://github.com/srivastavHimanshu4503/QuizForge/actions)
[![Tests](https://img.shields.io/badge/Tests-311%2F311%20Passing%20(32%20Suites)-brightgreen)](https://github.com/srivastavHimanshu4503/QuizForge)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**QuizForge** is a full-stack quiz and learning app. It uses an LLM to generate multiple-choice quizzes from a topic, a PDF, a web page or an image, and open-ended code review questions from a public GitHub repository. Around that it adds classrooms and assignments, live multiplayer quizzes, shared study rooms with a whiteboard, adaptive tests, flashcards, PDF certificates, SCORM export and passkey sign-in.

It is a single-server application backed by SQLite. See [Deployment limits](#7-deployment-limits) before running it for real users.

---

## 1. System Architecture

```text
quiz-forge/
├── packages/
│   └── shared/           # Zod schemas, data contracts & inferred TypeScript types
└── apps/
    ├── backend/          # Fastify v5 + Drizzle ORM + SQLite (WAL mode) + LLM provider layer
    └── frontend/         # React 19 + Vite 6 + Tailwind CSS
```

```mermaid
flowchart TD
    subgraph Client ["Frontend (React 19 + Vite 6 + Tailwind CSS)"]
        UI_DASH["Dashboard & History"]
        UI_AUTH["Passkeys (WebAuthn)"]
        UI_ARENA["Live Quiz Arena (WebSocket)"]
        UI_STUDY["Study Rooms (WebSocket whiteboard & chat)"]
        UI_CAT["Adaptive Tests (2-parameter IRT)"]
        UI_CODE["Code Review Quizzes"]
        UI_AUDIO["Voice Mode (Web Speech API)"]
        UI_FLASH["Flashcards (SM-2)"]
    end

    subgraph ReverseProxy ["Reverse Proxy (Nginx)"]
        NGINX["SPA routing, gzip, API and WebSocket proxy"]
    end

    subgraph BackendAPI ["Fastify v5 Backend (Port 4000)"]
        AUTH_R["/api/auth (password, passkeys, CAPTCHA, roles)"]
        QUIZ_R["/api/quizzes (generation, studio, adaptive)"]
        ATTEMPT_R["/api/attempts (answers, scoring, adaptive steps)"]
        ARENA_R["/api/arena (live sessions, WebSocket)"]
        STUDY_R["/api/study-rooms (whiteboard, WebSocket)"]
        CERT_R["/api/certificates (PDF certificates & verification)"]
        LMS_R["/api (SCORM export, psychometrics, LTI registry)"]
        HEALTH_R["/api/health (status; details for admins)"]
    end

    subgraph IngestionShield ["Input Checks"]
        SSRF["SSRF guard (DNS pre-resolve, private IP filter)"]
        MAGIC["Magic-byte file checks (PDF, PNG, JPEG, WebP)"]
        RATE["Fixed-window rate limits (in memory)"]
    end

    subgraph MultiLLM ["LLM Providers"]
        GEMINI["Google Gemini (default gemini-2.5-flash, vision)"]
        GROQ["Groq (default openai/gpt-oss-120b)"]
        NVIDIA["NVIDIA NIM (default meta/llama-3.3-70b-instruct)"]
        MOCK["Deterministic offline mock"]
    end

    Client --> NGINX
    NGINX --> BackendAPI
    BackendAPI --> IngestionShield
    BackendAPI --> MultiLLM
```

---

## 2. Features

| Feature | How it works |
| :--- | :--- |
| **PDF ingestion** | `pdf-parse` after a `%PDF-` magic-byte check. Parsing runs as a background job; the client polls `/api/jobs/:jobId`. |
| **URL ingestion** | Cheerio. Hostnames are resolved first and loopback, private (RFC 1918), CGNAT (RFC 6598) and link-local/cloud-metadata addresses are rejected. |
| **Image ingestion** | Vision-capable providers (Gemini, NVIDIA). PNG, JPEG and WebP headers are checked before upload. |
| **Code review quizzes** | Reads up to 6 files from a **public** GitHub repository through the GitHub API, asks the LLM for open-ended questions, and grades free-text answers against a rubric. Rate-limited per user. |
| **Classrooms & roles** | `student`, `teacher` and `admin` roles. Teachers create classrooms with 6-character join codes, assign multiple-choice quizzes with deadlines and attempt limits, remove students, replace a leaked join code, and export a CSV gradebook. Code review quizzes cannot be assigned yet. Admins can view any classroom, its roster, gradebook and heatmap; only the classroom's own teacher can change it. Public registration creates students only; teachers and admins are provisioned on the server. |
| **Quiz review studio** | Edit questions, choices and explanations; publish with a share link. A quiz that learners have attempted is locked; revise it through an editable copy. |
| **Focus tracking** | Counts window blur and tab-hidden events during a quiz, shows a warning, and records the count on the attempt. It does not use fullscreen mode or detect developer tools. |
| **Item analysis** | Per-question facility (share answering correctly) and point-biserial discrimination for the quiz owner, plus topic heatmaps for students and (from assignment attempts only) for teachers. |
| **PDF certificates & report cards** | `pdf-lib`. Certificates are issued at 70% or more. Each has a random 80-bit verification code that anyone can check at `/verify/:code`. The PDF is not digitally signed and states that it is not an accredited qualification. Its verification link uses `APP_BASE_URL` (or `CORS_ORIGIN`). |
| **Live quiz arena** | WebSocket sessions with 6-digit PINs. Scores are computed on the server from server time. |
| **Adaptive tests** | Two-parameter IRT (difficulty and discrimination). The next question maximizes Fisher information at the current ability estimate; only that question is accepted as the next answer. |
| **SCORM export** | JSZip packages for SCORM 1.2 or 2004 (4th edition) with `imsmanifest.xml` and an HTML player. |
| **LTI** | Admins can register LTI platforms. **Grade passback is not implemented** and returns `501`. |
| **Voice mode** | Browser text-to-speech reads questions; speech recognition, where the browser supports it, accepts spoken commands. |
| **Flashcards** | SM-2 scheduling. Decks can be built from your own quizzes, quizzes you have completed, or your missed questions. |
| **Study rooms** | Shared whiteboard (strokes, undo of your own strokes, clear), cursors, raise hand, chat and a shared question. The mute button only shares mute status; there is no audio or video. |
| **Passkeys** | WebAuthn registration and sign-in with discoverable credentials, and the WebAuthn Signal API to tell authenticators about deleted credentials. |
| **Password reset** | Single-use 30-minute links sent through Brevo. Only token hashes are stored, and a reset signs out every session. |
| **Security headers & limits** | Helmet on the API, `frame-ancestors 'none'` and related headers from Nginx, a 120 requests/min per-IP default limit with tighter limits on login, password reset, certificate verification and LLM routes. |
| **Deployment** | Multi-stage Docker images, Nginx in front of the SPA and API, route-level code splitting, GitHub Actions CI with unit and browser tests. |

---

## 3. API Directory

### Authentication & Passkeys (`/api/auth`)
- `POST /api/auth/register` - Create a student account.
- `POST /api/auth/login` - Sign in with email, password and CAPTCHA; sets an `HttpOnly` cookie.
- `POST /api/auth/logout` - Revoke the current session.
- `GET /api/auth/config` - Public login-page settings (whether demo accounts exist and password reset is available).
- `POST /api/auth/forgot-password` - Email a single-use, 30-minute reset link via Brevo (same response whether or not the account exists).
- `POST /api/auth/reset-password` - Set a new password from a reset link; signs out all existing sessions.
- `GET /api/auth/me` - Current user and role.
- `POST /api/auth/passkey/register-options` - WebAuthn registration options.
- `POST /api/auth/passkey/register-verify` - Verify attestation and save the passkey.
- `POST /api/auth/passkey/login-options` - Discoverable passkey assertion options.
- `POST /api/auth/passkey/login-verify` - Verify the assertion and sign in.
- `GET /api/auth/passkey/credentials` - List your passkeys.
- `PUT /api/auth/passkey/credentials/:id` - Rename a passkey.
- `DELETE /api/auth/passkey/credentials/:id` - Delete a passkey.

### Quizzes & Attempts (`/api/quizzes`, `/api/attempts`)
- `POST /api/quizzes/generate` - Generate a quiz from a topic.
- `POST /api/quizzes/generate/pdf` - Generate from an uploaded PDF (multipart).
- `POST /api/quizzes/generate/url` - Generate from a web page.
- `POST /api/quizzes/generate/image` - Generate from an image.
- `GET /api/jobs/:jobId` - Poll a background generation job.
- `GET /api/quizzes/:quizId/studio` - Review questions, answers and explanations.
- `PUT /api/quizzes/:quizId/studio` - Save edits (rejected with `409 QUIZ_HAS_ATTEMPTS` once learners have taken the quiz).
- `POST /api/quizzes/:quizId/duplicate` - Copy a quiz into a private, editable draft (use this to revise a locked quiz).
- `POST /api/quizzes/:quizId/publish` - Publish and create a share link.
- `GET /api/attempts/:attemptId` - Active attempt without answer keys.
- `PATCH /api/attempts/:attemptId/answers` - Autosave a choice.
- `POST /api/attempts/:attemptId/submit` - Finish the attempt and score it.

### Adaptive Tests (`/api/quizzes`, `/api/attempts`)
- `POST /api/quizzes/generate-adaptive` - Generate an item pool and start an adaptive attempt.
- `GET /api/attempts/:attemptId/adaptive-next` - Next question for the current ability estimate.
- `POST /api/attempts/:attemptId/adaptive-answer` - Answer the served question and update the estimate.
- `GET /api/attempts/:attemptId/adaptive-trajectory` - Ability estimate after each step.

### Code Review Quizzes (`/api/code-quizzes`)
- `POST /api/code-quizzes/generate` - Generate questions from a public GitHub repository (10 per hour per user).
- `GET /api/code-quizzes/attempts/:attemptId` - Active attempt.
- `POST /api/code-quizzes/attempts/:attemptId/answers` - Submit and grade an answer (30 per 10 minutes per user).
- `POST /api/code-quizzes/attempts/:attemptId/submit` - Finish the attempt.
- `GET /api/code-quizzes/attempts/:attemptId/results` - Results and rubric, after submission.

### Live Arena & Study Rooms (`/api/arena`, `/api/study-rooms`)
- `POST /api/arena/sessions` - Host creates a session.
- `POST /api/arena/join` - Join with a PIN and nickname.
- `GET /api/arena/:pin/state` - Lobby and scoreboard state.
- `POST /api/arena/:pin/start`, `/end-question`, `/next` - Host controls.
- `POST /api/arena/:pin/answer` - Player answers the current question.
- `GET /api/arena/ws` - WebSocket for live updates.
- `POST /api/study-rooms` - Create a study room.
- `GET /api/study-rooms/:roomIdOrCode` - Room details.
- `POST /api/study-rooms/:roomId/end` - Host ends the room.
- `GET /api/study-rooms/ws` - WebSocket for whiteboard, chat and cursors.

### Certificates, LMS & Analytics
- `GET /api/certificates/:attemptId/meta` - Certificate eligibility.
- `GET /api/certificates/:attemptId/pdf` - Download the certificate PDF.
- `GET /api/certificates/:attemptId/report-card` - Download the report card PDF (completed attempts only).
- `GET /api/certificates/verify/:code` - Public certificate check (20 per minute per IP).
- `GET /api/quizzes/:quizId/export/scorm?version=1.2|2004_4th` - Download a SCORM package.
- `GET /api/quizzes/:quizId/psychometrics` - Item analysis for the quiz owner.
- `GET|POST /api/lti/platforms` - List or register LTI platforms (admin).
- `POST /api/lti/grade-passback` - Not implemented; returns `501`.
- `GET /api/analytics/...` - Student and classroom heatmaps; `POST /api/analytics/remedial-quiz` generates practice on weak topics.

### Health (`/api/health`)
- `GET /api/health` - Public. Returns `ok` with 200, or `error` with 503 when the database does not respond. Used by the Docker healthcheck.
- `GET /api/health/details` - Admin only. Database status and latency, memory use, uptime and environment.

---

## 4. Default Demo Accounts

Demo accounts are created **in development and test only**. Production startup never creates them, and the login page hides the demo shortcuts there.

| Role | Email | Password | Display Name | Can |
| :--- | :--- | :--- | :--- | :--- |
| **Teacher** | `teacher@quizforge.dev` | `QuizForge2026!` | Prof. Alan Turing | Create classrooms, assign quizzes, use the review studio, host arenas. |
| **Student** | `student@quizforge.dev` | `QuizForge2026!` | Ada Lovelace | Join classrooms, take quizzes, play in arenas, join study rooms. |

---

## 5. Quick Start & Local Development

### Prerequisites
- **Node.js 22+**
- **pnpm 11.22.0**, pinned in `package.json`. Run `corepack enable` once and Corepack installs this exact version.

### Setup Instructions
```bash
# 1. Clone repository
git clone https://github.com/srivastavHimanshu4503/QuizForge.git
cd QuizForge

# 2. Install workspace dependencies
pnpm install

# 3. Configure environment
cp .env.example .env
# Edit .env with your GEMINI_API_KEY, GROQ_API_KEY, or NVIDIA_API_KEY.
# For password reset emails, also set BREVO_API_KEY and EMAIL_FROM_ADDRESS
# (a Brevo-verified sender). Without them, development prints reset links
# to the server log and production turns password reset off.
# GITHUB_TOKEN is optional and only raises GitHub API rate limits; private
# repositories are refused either way.

# 4. Run database migrations
pnpm db:migrate

# 5. Start development servers (demo accounts are created on startup outside production)
pnpm dev
```

- **Frontend:** `http://localhost:5173`
- **Backend API:** `http://localhost:4000`

### Automated Verification
```bash
# Run all 311 backend tests across 32 test files
pnpm test

# TypeScript typecheck across the monorepo
pnpm typecheck

# Browser tests (desktop and phone-sized Chromium) against an isolated
# backend, a throwaway SQLite database and the deterministic mock LLM.
# Passkey tests use Chromium's virtual authenticator.
# First run only: pnpm exec playwright install chromium
pnpm test:e2e

# Build frontend and backend production bundles
pnpm build
```

---

## 6. Production Docker Deployment

**[DEPLOY.md](DEPLOY.md)** is the step-by-step guide for a public server: HTTPS with automatic certificates (Caddy), settings, first teacher and admin accounts, backups and restore, and updates.

```bash
cp .env.production.example .env   # fill in your domain, JWT_SECRET and keys
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
```

- Without the HTTPS file, `docker compose up -d --build` serves the app at `http://localhost` for a local trial.
- SQLite data is stored in the `quizforge-data` volume. Back it up with `docker compose exec backend node dist/ops/backup.js`.
- The API isn't published on the host; it's only reachable through nginx.

---

## 7. Deployment Limits

- **Run one API process.** Live arena and study room connections, whiteboard strokes, background generation jobs, used-CAPTCHA tracking and rate-limit counters are held in process memory. Several replicas behind a load balancer would split rooms and allow CAPTCHA reuse, and a restart drops in-progress jobs and rooms.
- **SQLite** suits a single server with modest traffic. Back it up with the backup command in [DEPLOY.md](DEPLOY.md#5-backups); copying the file while the app runs can produce a corrupt copy.
- **LTI grade passback** is not implemented (`501`).
- **LLM output** grades code-review answers and writes quiz questions. Review generated quizzes in the studio before relying on them for assessment.

---

## 8. License

This project is licensed under the MIT License.
