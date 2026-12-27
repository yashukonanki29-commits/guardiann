# Putting Guardian online — simple steps (free)

People sign in with their **email**. The sign-in code is sent to their inbox.
No phone texts, no payment, no business registration.

Three free accounts to make:
1. **Render** — gives the app a home on the internet.
2. **Brevo** — sends the sign-in code by email (free: 300 emails a day).
3. **Upstash** — free online storage, so people stay signed in even when the app restarts.

---

## Part A — Put the code on GitHub

Render reads your code from **GitHub**.

1. Make a free account at **github.com**.
2. Make a new repository called `guardian`. Keep it Private.
3. Upload the Guardian files into it (drag them into the "upload files" page).

(If you already did this earlier, just upload the new files over the old ones.)

---

## Part B — Make the email sender (Brevo)

1. Make a free account at **brevo.com**.
2. Verify your own email when it asks (this becomes the "from" address).
3. Go to **Settings → Senders & Domains → Senders**, and make sure your email is
   listed and shows a green **verified** tick. If not, add it and click the link Brevo emails you.
4. Go to **Settings → SMTP & API → API Keys** → **Generate a new API key**.
   Copy it and keep it safe (like a password).

You now have two things:
- your **API key**
- your **verified email address** (the "from" address)

---

## Part B2 — Make the storage (Upstash)

This keeps everyone's accounts safe when the app restarts.

1. Make a free account at **upstash.com** (you can sign in with Google).
2. Click **Create Database** → give it a name like `guardian` → pick the region
   closest to you → **Create**. (The free plan is fine.)
3. On the database page, find the section called **REST API**.
4. Copy these two values (keep them safe, like passwords):
   - **UPSTASH_REDIS_REST_URL** — a web address starting with `https://`
   - **UPSTASH_REDIS_REST_TOKEN** — a long secret

---

## Part C — Turn it on in Render

1. Make an account at **render.com** (you can sign in with GitHub or email).
2. Click **New** → **Web Service** → connect GitHub → pick your `guardian` repo.
3. Settings (type them if a box is empty):
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** **Free**
4. Open **Environment Variables** and add these:

   | Key | Value |
   |---|---|
   | `HOST` | `0.0.0.0` |
   | `HTTPS` | `1` |
   | `BREVO_API_KEY` | *(paste your Brevo API key)* |
   | `MAIL_FROM` | *(your verified Brevo email)* |
   | `UPSTASH_REDIS_REST_URL` | *(paste from Upstash)* |
   | `UPSTASH_REDIS_REST_TOKEN` | *(paste from Upstash)* |

5. Click **Create / Deploy**. Wait a few minutes.
6. Render gives you a web address like **https://guardian.onrender.com** — your live site.

If `BREVO_API_KEY` is missing, the app **won't start** on purpose — that's the safety
lock, so nobody can sign in as someone else while codes are unprotected.

---

## Part D — Try it

1. On your phone, open your Render web address. Sign up with your **email** — the code
   arrives in your inbox.
2. The other person opens the same address on *their* phone and signs up with *their* email.
3. One sends a request; the other taps **Allow** and picks what to share.

It only works when the other person agrees on their own phone.

---

## Good to know
- **Render free plan** sleeps when unused and wakes on the next visit (first open may take
  ~30 seconds). A small paid plan (~$7/month) keeps it always on.
- **Accounts now survive restarts** because the data is kept in Upstash. People stay signed
  in for about a year, so they won't be logged out when the app sleeps or restarts.
- **Brevo free** sends 300 emails a day — plenty for a few people.
- **Codes going to spam?** Tell testers to check their spam folder the first time.
- **A video relay (TURN)** is only needed if camera sharing fails between two different
  networks. Services like **metered.ca** have a free tier — ask me and I'll add it.
