# Dikte

A single-page app for Indonesian speech recognition using Angular 20.3.28 and the browser’s speech service. See the transcript update as you speak for up to two minutes of active listening, then edit or copy it. Recognition requires an internet connection. The browser can send microphone audio to its speech service. The app keeps the editable transcript in the current tab.

## Run locally

Use Node.js 24 and npm.

```sh
npm ci
npm start
```

Open `http://localhost:4200`. Run `npm test` for the dictation session tests and `npm run build` to produce the static site in `dist/speechtotext-sample/browser`.

## Deploy to Vercel

From the project directory, sign in with the Vercel CLI and deploy to production. On the first deploy, choose your Vercel account or team and create or link a project. [Vercel CLI deployment guide](https://vercel.com/docs/projects/deploy-from-cli)

```sh
npx vercel login
npx vercel deploy --prod
```

`vercel.json` configures Vercel to build with `npm run build` and serve `dist/speechtotext-sample/browser` over HTTPS. The app needs no Vercel environment variables. Use the production URL printed by the CLI for the phone checks below.

## Verify on a phone

Serve the production output from a trusted HTTPS URL. For LAN development, run the command below with a certificate trusted by the phone and valid for the address used in its browser. Use that address in place of `localhost` on the phone.

```sh
npm start -- --host 0.0.0.0 --ssl --ssl-cert path/to/cert.pem --ssl-key path/to/key.pem
```

Run these checks on physical phones using current iPhone Safari and Android Chrome. Record the OS and browser versions with the results.

1. Tap **Mulai dikte**, allow the browser prompts, and say “Selamat pagi. Saya sedang mencoba dikte Bahasa Indonesia.” Check that text appears before you tap **Berhenti**, then edit it and copy it with **Salin**.
2. Dictate, pause until the browser ends listening, then use **Lanjutkan** to continue the same session when the button appears. Verify the transcript contains both parts and the timer retains its remaining time. Speak a recognizable phrase near the end of the two-minute allowance and check that it appears after the timer stops the session.
3. Background the page or lock the phone after speaking a phrase. Return to the browser and check the words the service finalized before the interruption.
4. Deny recognition or microphone permission and check the recovery message. Disconnect during a session and check the network message. Reconnect, resume when offered, and verify that the transcript includes the words received before the disconnect.

Android Chrome can end recognition after a pause even when the page requests continuous recognition. The app waits for **Lanjutkan** before listening again. [Browser compatibility](https://caniuse.com/mdn-api_speechrecognition_continuous)
