# CareerLaunch

**CareerLaunch** is an AI-powered student and early-career opportunity discovery, verification, and career readiness platform built with **Next.js 16 (App Router)**, **Prisma + PostgreSQL**, **Groq AI**, and **BullMQ + Redis**.

Instead of acting as a static job board, CareerLaunch connects **live verified job ingestion**, **deterministic eligibility & skill matching**, **resume-aware AI skill gap coaching**, **ATS resume scoring**, **role-specific mock interviews**, and **application tracking** into one closed-loop student workflow.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Clients["Frontend (Next.js App Router)"]
        MKT["Marketing & Explore Jobs (/opportunities)"]
        STU["Student Portal (/student/*)"]
        ADM["Admin Console (/admin/*)"]
    end

    subgraph WebServer["Next.js Server & API Routes"]
        API["REST API (/api/student/*, /api/opportunities/*, /api/admin/*)"]
        MATCH["Matching Engine (matchingService)"]
        SG["Skill Gap Engine (skillGapAnalyzer)"]
        ATS["ATS Analyzer (resumeAtsAnalyzer)"]
        INT["Interview Coach (interviewPrepService)"]
        SUM["Role Summarizer (opportunityAiAnalyzer)"]
        EXT["Resume Extractor (pdf-parse / mammoth)"]
        CACHE["In-Memory Caches (Requirements 1h, Narratives 15m)"]
    end

    subgraph DataAndAI["Data & AI"]
        PG["PostgreSQL (Prisma ORM)"]
        GROQ["Groq Cloud LLM (Server-Side)"]
    end

    subgraph Background["Background Pipeline (Workers & Schedulers)"]
        ING["Job Ingestion Scheduler (Greenhouse Daily / Adzuna Weekly)"]
        SWEEP["Freshness & Expiry Sweeper (Every 5m)"]
        REDIS["Redis + BullMQ Queues"]
        VER["Verification Scheduler & Worker (Every 60s)"]
        ENR["AI Enrichment Worker (Concurrency 5)"]
    end

    Clients --> API
    API --> MATCH
    API --> SG
    API --> ATS
    API --> INT
    API --> SUM
    SG --> EXT
    ATS --> EXT
    SG <--> CACHE
    ATS <--> CACHE
    MATCH --> PG
    SG --> GROQ
    ATS --> GROQ
    INT --> GROQ
    SUM --> GROQ

    ING --> PG
    SWEEP --> PG
    VER <--> REDIS
    ENR <--> REDIS
    VER --> PG
    ENR --> GROQ
    ENR --> PG
```

---

## How Each Core Feature Works

### 1. Personalized Matching & Eligibility Engine

Every opportunity is scored deterministically out of **100 points** across four dimensions in `matchingService`:

```mermaid
flowchart TD
    IN["Student Profile + Skills + Interests + Preferences + Opportunity"] --> GATE{"Hard Eligibility Check (Degree, Branch, Grad Year, CGPA)"}
    GATE -- "Fails Criteria" --> INEL["Band: INELIGIBLE (Explains Exact Reasons)"]
    GATE -- "Passes Criteria" --> SCORE["Compute 4-Dimension Score (0-100)"]
    SCORE --> D1["Skills Fit (0-40 pts)"]
    SCORE --> D2["Role Alignment (0-30 pts)"]
    SCORE --> D3["Academic Fit (0-15 pts)"]
    SCORE --> D4["Preferences: Location & Mode (0-15 pts)"]
    D1 & D2 & D3 & D4 --> BAND{"Match Band"}
    BAND -- "75 - 100" --> STRONG["STRONG_MATCH"]
    BAND -- "50 - 74" --> MOD["MODERATE_MATCH"]
    BAND -- "10 - 49" --> GROWTH["GROWTH_MATCH"]
```

---

### 2. Skill Gap Analysis Engine

The Skill Gap engine combines **deterministic math** (so scores and skill lists never hallucinate or fluctuate) with **Groq AI qualitative coaching** grounded in your uploaded resume, projects, and internship descriptions.

```mermaid
flowchart TD
    REQ["GET /api/student/skill-gap?opportunityId=..."] --> STEP1["1. getFixedJobRequirements (Cached 1h per opportunityId)"]
    STEP1 --> REQS["Canonical requiredSkills (4-10) & preferredSkills (0-6)"]

    REQ --> STEP2["2. Load Profile Skills + Project Technologies"]
    REQS & STEP2 --> COMP["3. Deterministic Set Comparison (normalizeSkillKey + SKILL_ALIASES + Substring >= 6 chars)"]

    COMP --> LISTS["Matched Skills | Missing Core Skills | Bonus Differentiators"]
    COMP --> SKSCORE["Skills Score (0-40): 34 * reqRatio + up to 6 prefBonus"]

    REQ --> RES["4. Extract Active Resume (loadStudentResume + pdf-parse/mammoth)"]
    RES & LISTS & SKSCORE --> GROQ["5. Groq Coaching Call (Cached 15m by user + opp + matchedCount + resumeStamp)"]
    GROQ -- "Fallback if offline" --> DET["buildDeterministicNarrative"]
    GROQ --> OUT["Strengths (Proof -> Role), [Core]/[Bonus] Gaps, Sprint Action Plan, Role Alignment Score (0-30)"]
```

**Key Design Details (`src/lib/services/ai/skillGapAnalyzer.ts`):**
- **Fixed Baseline:** Required/preferred skills for a job are extracted and cached once per `opportunityId` (`1 hour` TTL) so adding a skill to your profile never shifts the target goalpost.
- **Smart Skill Normalization:** Handles aliases (`js` → `javascript`, `dsa` → `datastructuresalgorithms`, `englishcommunication` → `communication`, `restapi`/`restfulapis` → `restapi`, `aws`, `gcp`, `ml`, `ai`, `oop`, `mssql`, `tailwind`) and substring overlap for longer skill names.
- **Project Tech Credit:** Automatically counts `student.projects[].technologies` alongside `student.skills`.
- **Interactive Profile Updates:** Clicking `+` on any missing skill lets you add it as **Technical** or **Non-Technical** (`POST /api/student/skills`) and immediately re-calculates the gap score and refreshes the narrative cache.
- **Action Plan Checklist:** Each step shows its sprint timeframe (`1-2 days`, `1 weekend`, `1-2 weeks`), target skill (`Closes: ...`), and concrete deliverable (`Outcome: ...`), with completion persisted per role in `localStorage`.

---

### 3. ATS Resume Check

The ATS Resume Check evaluates your actual uploaded `.pdf`, `.docx`, or `.txt` resume against the **exact same canonical job requirements** used by Skill Gap Analysis.

```mermaid
flowchart TD
    START["GET /api/student/resume-ats?opportunityId=..."] --> LOAD["Load Active Resume (Prisma / db.json)"]
    LOAD -- "No Resume" --> UPLOAD["Prompt Quick Upload (.pdf / .docx / .txt)"]
    LOAD --> PARSE["Extract Plain Text (pdf-parse / mammoth)"]
    PARSE -- "< 15 words" --> ERR["422: Scanned/Unreadable PDF"]
    PARSE --> REQS["Fetch Canonical Skills (getFixedJobRequirements)"]

    REQS & PARSE --> KW["Weighted Keyword Match (Required = 2x, Preferred = 1x) using 1/2/3-word N-grams + Aliases"]
    PARSE --> HYG["5 ATS Hygiene Checks (30 pts total)"]

    HYG --> H1["Contact & Portfolio Links"]
    HYG --> H2["Quantified Impact & Metrics"]
    HYG --> H3["Standard ATS Sections"]
    HYG --> H4["One-Page Word Balance (200-900 words)"]
    HYG --> H5["Action Verbs & Layout Parsability"]

    KW & HYG --> FINAL["Final ATS Score = round(keywordMatchRate * 0.7 + hygieneScore)"]
    PARSE & KW --> AI["Groq ATS Coach (Cached 15m): Honest Bullet Rewrites ([X%] placeholders) + Keyword Placement Guide + Role Tips"]
```

**Key Safeguards (`src/lib/services/ai/resumeAtsAnalyzer.ts`):**
- **No Fabricated Metrics:** Groq and deterministic rewrites use `[X%]` / `[N+]` placeholders when your resume lacks a metric so you never accidentally paste fake numbers.
- **Honest Keyword Placement:** Separates missing keywords into **`Add to Resume`** (already implied in an existing project/role) vs. **`Build Proof First`** (do not claim without hands-on proof).
- **Short-Skill Boundary Protection:** Uses word-boundary regex for short skills (`<= 4` chars) so `"Java"` does not false-match `"JavaScript"`.

---

### 4. Role-Specific Mock Interview Prep

```mermaid
sequenceDiagram
    participant U as Student UI (/student/interview-prep)
    participant API as /api/student/interview-prep
    participant DB as Prisma / Profile & Opportunity
    participant AI as Groq AI

    U->>API: GET ?opportunityId=...
    API->>DB: Load student profile, projects, experience + job details
    API->>AI: Generate 6-8 Technical, Project Deep-Dive & Behavioral questions
    AI-->>U: Questions + "What they're testing" + Talking Points + Sample Outlines

    U->>API: POST (question + student draft answer)
    API->>AI: Evaluate answer against role & question rubric
    AI-->>U: Score (0-10) + Strengths + Improvements + Polished Example Answer
```

---

### 5. AI Role Summary on Job Details

For long job descriptions on `/opportunities/[id]`, `/api/opportunities/[id]/summary` uses Groq (with an intelligent sentence-scoring deterministic fallback) to return:
- **Overview:** Concise 1–2 sentence role summary
- **What You'll Do:** Up to 4 role responsibilities
- **Key Requirements:** Up to 4 candidate qualifications

---

### 6. Automated Job Ingestion, Verification & Freshness Pipeline

```mermaid
flowchart LR
    GH["Greenhouse India (Daily)"] --> ING["Ingestion Engine (Normalize & Deduplicate)"]
    ADZ["Adzuna India (Weekly, Quota-Guarded)"] --> ING
    ING --> DB["PostgreSQL (Opportunity + OpportunitySource)"]

    DB --> SCHED["Verification Scheduler (Every 60s)"]
    SCHED --> BULL["Redis / BullMQ Queue"]
    BULL --> WORK["Verification Worker (Check Live URLs & ATS APIs)"]
    WORK --> DB

    DB --> SWEEP["Freshness Sweeper (Every 5m)"]
    SWEEP -- "6h / 24h / 48h unverified" --> STALE["Mark STALE"]
    SWEEP -- "Deadline passed" --> EXP["Mark EXPIRED + Notify Students"]
```

---

## Tech Stack

- **Framework:** Next.js `16.4.5` (App Router, Turbopack), React `19.3`, TypeScript `5`
- **Styling & UI:** Tailwind CSS `4`, Radix UI, Lucide Icons, Motion (Botanical Pine & Sage design system)
- **Database & ORM:** PostgreSQL with Prisma `5` (`@prisma/client`)
- **AI / LLM:** Groq SDK (`groq-sdk`) with Zod (`zod`) schema validation and deterministic fallbacks
- **Background Queues:** Redis (`ioredis`) + BullMQ (`bullmq`)
- **Resume Parsing:** `pdf-parse` (PDF) and `mammoth` (DOCX)
- **Auth & Security:** Session-based authentication, role-based access control (`student` / `admin`), email verification, password reset, rate limiting, and `bcryptjs`

---

## Project Structure

```text
careerLaunch/
├── prisma/
│   └── schema.prisma                  # PostgreSQL data models (35+ models)
├── scripts/                           # Ingestion & test alias helper scripts
├── src/
│   ├── app/
│   │   ├── (marketing)/               # Landing page & /for-students
│   │   ├── (auth)/                    # Login, register, verify-email, password reset
│   │   ├── (student)/student/         # Dashboard, recommended, saved, skill-gap,
│   │   │                              # interview-prep, applications, assessments, profile
│   │   ├── (admin)/admin/             # Admin dashboard, sources, verifications, moderation, users
│   │   ├── opportunities/             # Explore jobs & job detail pages
│   │   ├── p/student/[id]/            # Public student portfolio
│   │   └── api/                       # REST API routes (auth, student, opportunities, admin)
│   ├── components/                    # Shared UI primitives (ui/), navbar, sidebar, cards
│   ├── lib/
│   │   ├── queue/                     # Redis & BullMQ queue setup
│   │   └── services/
│   │       ├── ai/                    # Skill gap, ATS resume, interview prep, role summary
│   │       ├── matching/              # Deterministic candidate-opportunity matching
│   │       ├── connectors/            # Greenhouse, Lever, Ashby, deduplication, enrichment
│   │       ├── verification/          # Freshness manager, lifecycle, source health, scheduler
│   │       ├── student/               # Profile, extended profile, resume sync
│   │       └── notifications/         # Deadline & expiry notification services
│   └── workers/                       # Standalone background schedulers & BullMQ workers
├── tests/                             # Cross-account isolation tests
├── docker-compose.redis.yml           # Optional local Redis container for BullMQ
└── .env.example                       # Environment variable template
```

---

## Getting Started

### Prerequisites
- **Node.js** 20+
- **PostgreSQL** database
- **Groq API Key** (optional — AI features fall back to deterministic logic if omitted)
- **Redis** (optional — only required for async BullMQ verification/enrichment workers)

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```env
DATABASE_URL="postgresql://user:password@localhost:5432/careerlaunch?schema=public"
REDIS_URL="redis://localhost:6379"
GROQ_API_KEY="gsk_your_groq_api_key_here"
GROQ_MODEL="llama-3.3-70b-versatile"
FEATURE_AI_ENRICHMENT="true"
WORKER_CONCURRENCY="5"
```

### 3. Push Database Schema & Run Web App
```bash
npx prisma generate
npx prisma db push
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

> **Note:** All student & AI features run directly inside `npm run dev` without needing Redis.

---

## Available Scripts

| Script | Description |
| :--- | :--- |
| `npm run dev` | Start the Next.js development server (Turbopack) |
| `npm run build` | Push Prisma schema (if `DATABASE_URL` is set) and build for production |
| `npm run start` | Start the production Next.js server |
| `npm run lint` | Run ESLint |
| `npm test` | Run service unit & integration tests |
| `npm run test:isolation` | Run cross-account security isolation tests |
| `npm run ingest:real` | Run a one-off job ingestion pass |
| `npm run scheduler:ingestion` | Run the automated job ingestion scheduler *(no Redis required)* |
| `npm run sweeper:freshness` | Run the freshness & deadline expiry sweeper *(no Redis required)* |
| `npm run scheduler:verification` | Run the BullMQ verification scheduler *(requires Redis)* |
| `npm run worker:verification` | Run the BullMQ verification worker *(requires Redis)* |
| `npm run worker:enrichment` | Run the BullMQ AI enrichment worker *(requires Redis)* |
