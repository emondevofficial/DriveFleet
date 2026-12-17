# DriveFleet — Full-Stack Car Rental & Fleet Management Platform

> **Live App URL (AI Studio):** https://ais-dev-czybo6ssm3zitimft5lpux-871771166656.asia-east1.run.app  
> **Shared App URL:** https://ais-pre-czybo6ssm3zitimft5lpux-871771166656.asia-east1.run.app

DriveFleet is a full-stack car rental and fleet management platform where users can explore vehicles, inspect vehicle specifications, create reservations, manage personal bookings, and list or update their own fleet inventory with authenticated access control.

---

## Key Features

- **Real-Time Fleet Discovery & Filtering:** Search vehicles by model, brand, or pickup location (`$regex` matching) and filter by vehicle category (`$in` matching) and availability across live database records.
- **Google OAuth 2.0 & Email/Password Authentication:** Register and sign in securely using `bcryptjs` password hashing or verified Google OAuth 2.0 (`google-auth-library` ID token verification + PKCE + CSRF state cookies), with explicit password confirmation when linking Google Sign-In to an existing local account.
- **HTTPOnly Cookie JWT Sessions & Reload Persistence:** Authentication tokens are issued as signed JWTs in `HttpOnly; SameSite` cookies with server-side JTI revocation on logout (`POST /api/auth/logout`), keeping logged-in users authenticated when reloading private routes (`/add-car`, `/my-cars`, `/my-bookings`).
- **Authoritative Server-Side Booking Engine:** Prevents date overlaps on confirmed reservations, computes rental duration, driver fee, and `totalPrice` strictly on the server from database rates, and atomically increments `booking_count` using MongoDB `$inc`.
- **Ownership-Protected Host Fleet CRUD:** Authenticated hosts can publish new vehicle listings, edit pricing/availability/details, and delete listings with strict server-side owner verification (`403 Forbidden` for non-owners) and safe input validation.
- **Responsive Light/Dark Interface:** Built with React 19, Tailwind CSS v4, custom confirmation modals, and toast notifications (zero `window.alert` dialogs and zero seeded demo records).

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Vite, Lucide React
- **Backend:** Express (`server.ts`), Helmet, `express-rate-limit`, `cookie-parser`
- **Database:** MongoDB (`mongodb` official driver when `MONGODB_URI` is configured; empty local JSON fallback `/tmp/drivefleet-data.json` when unset)
- **Authentication & Security:** `google-auth-library`, `jsonwebtoken` (HS256 + JTI revocation), `bcryptjs`, PKCE + SHA-256 cookie-bound OAuth state, strict Origin/CSRF checks, and recursive NoSQL operator filtering

---

## Environment Variables

Copy `.env.example` to `.env` and supply your environment credentials (never commit real secrets):

```env
APP_URL="https://ais-dev-czybo6ssm3zitimft5lpux-871771166656.asia-east1.run.app"
MONGODB_URI=
MONGODB_DB_NAME=drivefleet
JWT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
DISABLE_HMR=true
```

### Google Cloud OAuth Setup

Add these Authorized Redirect URIs in Google Cloud Console under **APIs & Services -> Credentials -> OAuth 2.0 Client IDs**:

- `https://drive-fleet-iota.vercel.app/auth/callback`
- `https://ais-dev-czybo6ssm3zitimft5lpux-871771166656.asia-east1.run.app/auth/callback`
- `https://ais-pre-czybo6ssm3zitimft5lpux-871771166656.asia-east1.run.app/auth/callback`

---

## Local Development & Production

```bash
# Install dependencies
npm install

# Run full-stack Express + Vite dev server on port 3000
npm run dev

# Type-check client and server TypeScript
npm run lint

# Build production client bundle
npm run build

# Start production server (serves Express API + dist/ SPA)
npm start
```

---

## API Overview

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server health, DB mode, and OAuth config status |
| `POST` | `/api/auth/register` | Public | Create email/password account (`bcryptjs`) |
| `POST` | `/api/auth/login` | Public | Authenticate and set `HttpOnly` session cookie |
| `GET` | `/api/auth/me` | Auth | Verify active session and return user profile |
| `POST` | `/api/auth/logout` | Public/Auth | Revoke JWT `jti` and clear session cookie |
| `GET` | `/api/auth/google/url` | Public | Generate Google OAuth PKCE authorization URL |
| `GET` | `/auth/callback` | Public | Exchange code, verify ID token, issue session |
| `POST` | `/api/auth/google/token` | Public | Verify Google ID token directly |
| `POST` | `/api/auth/google/link` | Pending Link | Link Google account after password confirmation |
| `GET` | `/api/cars` | Public | Query listings (`search`, `type`, `availability`) |
| `GET` | `/api/cars/stats` | Public | Live vehicle and booking counts |
| `GET` | `/api/cars/mine` | Auth | List vehicles created by signed-in user |
| `GET` | `/api/cars/:id` | Public | Fetch single vehicle listing details |
| `POST` | `/api/cars` | Auth | Create new vehicle listing |
| `PATCH` | `/api/cars/:id` | Owner | Update owned vehicle fields |
| `DELETE` | `/api/cars/:id` | Owner | Delete owned vehicle listing |
| `GET` | `/api/bookings/mine` | Auth | Fetch bookings for signed-in user |
| `POST` | `/api/bookings` | Auth | Create reservation with server-computed pricing |
| `PATCH` | `/api/bookings/:id/cancel` | Owner | Cancel an active reservation |
