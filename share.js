const $ = (id) => document.getElementById(id);
const shareToken = location.pathname.split('/').filter(Boolean)[1];
const api = `/api/share/${encodeURIComponent(shareToken || '')}`;

const show = (id) => {
  for (const s of ['loading', 'invalid', 'ask', 'sharing', 'done']) $(s).classList.toggle('hidden', s !== id);
};
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

let info = null, watchId = null, wakeLock = null, map = null, marker = null, circle = null;
let lastSent = 0, lastLatLng = null, pending = null;

async function load() {
  if (!shareToken) return show('invalid');
  try {
    const r = await fetch(api);
    if (!r.ok) return show('invalid');
    info = await r.json();
  } catch { return show('invalid'); }

  if (info.status !== 'pending' && info.status !== 'sharing') {
    $('invalidMsg').textContent = info.status === 'expired'
      ? 'This request has expired.'
      : 'This request has ended.';
    return show('invalid');
  }
  for (const id of ['who', 'who2', 'who3']) $(id).textContent = info.requester;
  $('until').textContent = $('until2').textContent = fmtTime(info.expiresAt);
  if (info.note) { $('noteBox').textContent = `“${info.note}”`; $('noteBox').classList.remove('hidden'); }
  show('ask');
}

$('shareBtn').addEventListener('click', () => {
  const err = $('shareErr');
  err.classList.add('hidden');
  if (!('geolocation' in navigator)) {
    err.textContent = 'This browser does not support location sharing.';
    return err.classList.remove('hidden');
  }
  if (!window.isSecureContext) {
    err.textContent = 'Location sharing needs a secure (https) connection.';
    return err.classList.remove('hidden');
  }
  $('shareBtn').disabled = true;
  $('shareBtn').textContent = 'Waiting for permission…';
  // This call triggers the device's own permission prompt.
  watchId = navigator.geolocation.watchPosition(onPosition, onGeoError, {
    enableHighAccuracy: true, maximumAge: 5000, timeout: 30000,
  });
});

$('declineBtn').addEventListener('click', async () => {
  await fetch(`${api}/stop`, { method: 'POST' }).catch(() => {});
  $('doneTitle').textContent = 'Request declined';
  $('doneMsg').textContent = 'Nothing was shared. You can close this page.';
  show('done');
});

function onGeoError(e) {
  const err = $('shareErr');
  const msg = {
    1: 'Location permission was denied. To share, allow location for this site in your browser settings, then try again.',
    2: 'Your location could not be determined. Check that location services are on.',
    3: 'Getting your location took too long. Try again outdoors or with Wi-Fi on.',
  }[e.code] || 'Could not get your location.';
  if (!$('sharing').classList.contains('hidden') && e.code !== 1) return; // transient while sharing
  stopWatching();
  err.textContent = msg;
  err.classList.remove('hidden');
  $('shareBtn').disabled = false;
  $('shareBtn').textContent = 'Share my live location';
  show('ask');
}

function onPosition(pos) {
  const c = pos.coords;
  const p = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, heading: c.heading, speed: c.speed };
  if ($('sharing').classList.contains('hidden')) startSharingUI(p);
  updateMini(p);
  queueSend(p);
}

function startSharingUI(p) {
  show('sharing');
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([p.lat, p.lng], 16);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Tiles &copy; Esri',
  }).addTo(map);
  marker = L.marker([p.lat, p.lng], {
    icon: L.divIcon({ className: '', html: '<div class="live-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  }).addTo(map);
  circle = L.circle([p.lat, p.lng], { radius: p.accuracy || 0, color: '#0d9488', weight: 1, fillOpacity: 0.12 }).addTo(map);
  requestWakeLock();
}

function updateMini(p) {
  if (!map) return;
  marker.setLatLng([p.lat, p.lng]);
  circle.setLatLng([p.lat, p.lng]).setRadius(p.accuracy || 0);
  map.panTo([p.lat, p.lng]);
  $('acc').textContent = p.accuracy ? `± ${Math.round(p.accuracy)} m` : '—';
}

// Throttle: send at most every 3 s, or immediately after moving > 15 m
function distance(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function queueSend(p) {
  const elapsed = Date.now() - lastSent;
  const moved = lastLatLng ? distance(lastLatLng, p) : Infinity;
  if (elapsed >= 3000 || moved > 15) return send(p);
  pending = p;
  setTimeout(() => { if (pending) { const q = pending; pending = null; send(q); } }, 3000 - elapsed);
}
async function send(p) {
  lastSent = Date.now();
  lastLatLng = p;
  pending = null;
  try {
    const r = await fetch(`${api}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
    if (r.status === 410 || r.status === 404) return finish('Sharing has ended', 'The request expired or was ended by the requester. Your location has been erased.');
    $('sent').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    $('sent').textContent = 'Offline — retrying';
  }
}

function stopWatching() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
}

function finish(title, msg) {
  stopWatching();
  $('doneTitle').textContent = title;
  $('doneMsg').textContent = msg;
  show('done');
}

$('stopBtn').addEventListener('click', async () => {
  stopWatching();
  await fetch(`${api}/stop`, { method: 'POST' }).catch(() => {});
  finish('Sharing stopped', 'Your location is no longer being shared and has been erased from the server.');
});

// Closing the page stops sharing
window.addEventListener('pagehide', () => {
  if (watchId != null) navigator.sendBeacon?.(`${api}/stop`);
});

async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && watchId != null) requestWakeLock();
});

// Auto-stop at expiry
setInterval(() => {
  if (info && watchId != null && Date.now() > info.expiresAt) {
    fetch(`${api}/stop`, { method: 'POST' }).catch(() => {});
    finish('Sharing ended', 'The sharing period is over. Your location has been erased.');
  }
}, 5000);

load();
