# Guardian

One person can see another's camera, microphone or location, only after both register and the other person says yes. People sign in with their email.

## Run it

    node server.js

Open http://localhost:4310. To try both sides on one computer, open http://127.0.0.1:4310 in a second tab and sign in with a different email. Sign-in codes show on screen in this test version. Data is kept in `data/db.json`.

Tests: `npm test`

## Put it online (free)

See **DEPLOY.md** for step-by-step instructions (Render + Brevo email). In short:

1. Email codes: set `BREVO_API_KEY` and `MAIL_FROM` (a free Brevo account). Until then the server refuses to start on a public address, because codes shown on screen would let anyone sign in as anyone.
2. HTTPS: browsers allow the camera only on https addresses. Render gives https automatically; set `HTTPS=1` so the cookie is marked secure.
3. Storage: on a host with no permanent disk (Render free), set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (a free Upstash database). The whole dataset is stored there as one value, so accounts and sign-ins survive restarts. Without it, data is kept only in `data/db.json` on local disk.
4. TURN server: phones on different networks often can't connect directly. Set `ICE_SERVERS` to a JSON list from a TURN provider.
5. A privacy policy, and advice on the rules for children's data where you operate.
