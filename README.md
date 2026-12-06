# SafeLocate

A mobile-friendly web app for consent-based location sharing.

- **Number lookup.** Pick a country code and enter a phone number. The app shows the country, line type (mobile or landline), the region for landlines, and the network the number range was assigned to. It outlines that country or region on the map. This is all read from the number itself, in the browser. It does **not** show the person's location.
- **Secure share link.** Create a private link and send it by WhatsApp, SMS, or the phone's share sheet. The number you looked up is filled in for you.
- **Consent-only GPS.** The person opens the link and sees who is asking and for how long. Their location is only sent if they tap **Share** *and* their device's location permission allows it.
- **Real-time updates.** The live position, accuracy circle and trail stream to your map over Server-Sent Events. Updates go out every 3 seconds, or straight away after a 15 m move.
- **Privacy built in.** Sharing lasts 15 minutes to 8 hours. The person can stop at any time, and closing the page also stops it. Locations stay in memory only and are erased when sharing ends. There is no database, no accounts and no analytics. The share and view links use separate tokens, so the share link can't read anything.

## Run locally

```bash
node server.js        # Node 18+, no npm install needed
# open http://localhost:3000
npm test              # API end-to-end tests
```

Browsers only allow geolocation over **HTTPS** (`localhost` is the exception). To test on two phones, deploy the app or use a tunnel such as `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`.

## Deploy (free options)

- **Render / Railway / Fly.io:** create a Node web service from this folder. The start command is `node server.js`, and the service gives you HTTPS automatically.
- **VPS:** run with `pm2 start server.js` behind Nginx with Let's Encrypt. For SSE, set `proxy_buffering off;`.

Run a **single instance**. Sessions live in memory. To scale out, move the `sessions` Map to Redis and use Redis pub/sub for the broadcasts.

## Files

| File | Purpose |
|---|---|
| `server.js` | HTTP server, REST API, SSE stream, expiry sweep, rate limit, security headers |
| `public/index.html`, `app.js` | Requester UI: lookup, link creation, live map |
| `public/share.html`, `share.js` | Consent page opened by the person sharing |
| `public/numberinfo.js` | Carrier prefix and area-code tables (Sri Lanka included; add more countries here) |
| `public/privacy.html` | Plain-language privacy page |

## Using Google Maps instead of OpenStreetMap

The app uses Leaflet with OpenStreetMap/CARTO tiles, so you don't need an API key. To switch to Google Maps, load the Maps JavaScript API with your key. Then replace `L.map` / `L.marker` / `L.circle` / `L.polyline` with `google.maps.Map`, `Marker`, `Circle` and `Polyline`, and add `https://maps.googleapis.com` and `https://maps.gstatic.com` to the CSP in `server.js`. The "Open in Google Maps" button already works without a key.

## Carrier accuracy

Carrier names come from the number's original prefix allocation. A ported number may now be on a different network. For live carrier data, you need a paid HLR/number-intelligence API (e.g. Twilio Lookup), called from the server with your key.

## Legal

Show the privacy page, never track anyone without their knowledge, and follow your local data-protection law (in Sri Lanka, the Personal Data Protection Act No. 9 of 2022).
