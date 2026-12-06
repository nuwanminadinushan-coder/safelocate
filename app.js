import {
  parsePhoneNumberFromString,
  getCountries,
  getCountryCallingCode,
  AsYouType,
} from 'https://cdn.jsdelivr.net/npm/libphonenumber-js@1.11.18/max/+esm';
import { carrierFor, regionFor, TYPE_LABELS, flagEmoji } from './numberinfo.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'safelocate.activeSession';
const store = {
  get() { try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch {} },
  clear() { try { localStorage.removeItem(STORE_KEY); } catch {} },
};

// ---------------- Map ----------------
const map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView([7.87, 80.77], 7);
const tiles = {
  light: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
  dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
};
const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
L.tileLayer(dark ? tiles.dark : tiles.light, {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
}).addTo(map);

const areaLayer = L.layerGroup().addTo(map);
const liveLayer = L.layerGroup().addTo(map);
let liveMarker = null, accuracyCircle = null, trail = null, lastPoint = null, followLive = true;
const setLegend = (html) => { $('legend').innerHTML = html; };

// ---------------- Country select ----------------
const displayNames = new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' });
const countries = getCountries()
  .map((cc) => ({ cc, name: displayNames.of(cc) || cc, code: getCountryCallingCode(cc) }))
  .sort((a, b) => a.name.localeCompare(b.name));
const sel = $('country');
for (const c of countries) {
  const o = document.createElement('option');
  o.value = c.cc;
  o.textContent = `${flagEmoji(c.cc)} ${c.name} +${c.code}`;
  sel.appendChild(o);
}
const guess = (navigator.language || '').split('-')[1]?.toUpperCase();
sel.value = countries.some((c) => c.cc === guess) ? guess : 'LK';
// show short label once picked, full list when open
const shortLabel = () => {
  for (const o of sel.options) {
    const c = countries.find((x) => x.cc === o.value);
    o.textContent = o.selected ? `${flagEmoji(c.cc)} +${c.code}` : `${flagEmoji(c.cc)} ${c.name} +${c.code}`;
  }
};
const longLabel = () => {
  for (const o of sel.options) {
    const c = countries.find((x) => x.cc === o.value);
    o.textContent = `${flagEmoji(c.cc)} ${c.name} +${c.code}`;
  }
};
sel.addEventListener('focus', longLabel);
sel.addEventListener('mousedown', longLabel);
sel.addEventListener('blur', shortLabel);
sel.addEventListener('change', () => { shortLabel(); sel.blur(); });
shortLabel();

// Format as you type
$('phone').addEventListener('input', (e) => {
  const v = e.target.value;
  if (v.startsWith('+')) return; // let full international numbers through untouched
  const formatted = new AsYouType(sel.value).input(v);
  if (formatted.length >= v.length) e.target.value = formatted;
});

// ---------------- Lookup ----------------
let currentNumber = null;

$('lookupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const raw = $('phone').value.trim();
  const err = $('lookupError');
  err.classList.add('hidden');
  const pn = parsePhoneNumberFromString(raw, raw.startsWith('+') ? undefined : sel.value);
  if (!pn || !pn.isPossible()) {
    err.textContent = 'That doesn’t look like a valid phone number for the selected country.';
    err.classList.remove('hidden');
    return;
  }
  const cc = pn.country || sel.value;
  if (pn.country && pn.country !== sel.value) { sel.value = pn.country; shortLabel(); }
  const nsn = pn.nationalNumber;
  const type = pn.getType();
  const carrier = carrierFor(cc, nsn);
  const region = regionFor(cc, nsn, type);
  currentNumber = { e164: pn.number, cc, region, intl: pn.formatInternational() };

  $('rNumber').textContent = pn.formatInternational() + (pn.isValid() ? '' : '  (unverified range)');
  $('rCountry').textContent = `${flagEmoji(cc)} ${displayNames.of(cc) || cc}`;
  $('rRegion').textContent = region || (type === 'MOBILE' ? 'Nationwide (mobile)' : 'Not available');
  $('rType').textContent = TYPE_LABELS[type] || 'Unknown';
  $('rCarrier').textContent = carrier || 'Not available';
  $('lookupResult').classList.remove('hidden');

  showArea(cc, region);
  updateSendLinks();
});

async function showArea(cc, region) {
  areaLayer.clearLayers();
  const country = displayNames.of(cc) || cc;
  const params = new URLSearchParams({ format: 'json', limit: '1' });
  if (region) { params.set('city', region); params.set('countrycodes', cc.toLowerCase()); }
  else params.set('country', country);
  setLegend(`Finding ${region ? region + ', ' : ''}${country}…`);
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { 'Accept-Language': 'en' } });
    const [hit] = await r.json();
    if (!hit) throw new Error('none');
    const [s, n, w, e] = hit.boundingbox.map(Number);
    const bounds = L.latLngBounds([s, w], [n, e]);
    L.rectangle(bounds, { color: '#0d9488', weight: 2, dashArray: '6 6', fillOpacity: 0.08 }).addTo(areaLayer);
    if (!lastPoint) map.fitBounds(bounds, { padding: [30, 30] });
    setLegend(`<b>${region ? region + ', ' : ''}${country}</b> — area linked to the number. <i>Not the person’s location.</i>`);
  } catch {
    setLegend(`<b>${country}</b> — area linked to the number. <i>Not the person’s location.</i>`);
  }
}

// ---------------- Share request ----------------
$('requestForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('requestError');
  err.classList.add('hidden');
  $('createBtn').disabled = true;
  try {
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requester: $('requester').value,
        note: $('note').value,
        minutes: Number($('minutes').value),
        contactLabel: currentNumber?.intl || '',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create link');
    const session = {
      viewToken: data.viewToken,
      shareUrl: `${location.origin}/s/${data.shareToken}`,
      requester: $('requester').value.trim(),
      note: $('note').value.trim(),
      contact: currentNumber,
    };
    store.set(session);
    startSession(session);
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
  } finally {
    $('createBtn').disabled = false;
  }
});

function shareMessage(s) {
  const hi = s.note ? `${s.note}\n\n` : '';
  return `${hi}${s.requester} is asking you to share your location via SafeLocate. Open this private link to choose whether to share (you can stop anytime):\n${s.shareUrl}`;
}

function updateSendLinks() {
  const s = store.get();
  if (!s) return;
  const msg = shareMessage(s);
  const num = (s.contact || currentNumber)?.e164;
  const digits = num ? num.replace(/\D/g, '') : '';
  $('waBtn').href = `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
  $('smsBtn').href = `sms:${num || ''}${/iPhone|iPad/.test(navigator.userAgent) ? '&' : '?'}body=${encodeURIComponent(msg)}`;
}

$('copyBtn').addEventListener('click', async () => {
  const input = $('shareUrl');
  try { await navigator.clipboard.writeText(input.value); }
  catch { input.select(); document.execCommand('copy'); }
  $('copyBtn').textContent = 'Copied';
  setTimeout(() => ($('copyBtn').textContent = 'Copy'), 1500);
});

$('nativeShareBtn').addEventListener('click', async () => {
  const s = store.get();
  if (!s) return;
  if (navigator.share) {
    try { await navigator.share({ title: 'Share your location', text: shareMessage(s), url: s.shareUrl }); } catch {}
  } else {
    $('copyBtn').click();
  }
});

// ---------------- Live view ----------------
let es = null, expiresAt = null, lastTs = null;

function startSession(s) {
  $('requestForm').classList.add('hidden');
  $('sendBox').classList.remove('hidden');
  $('liveCard').classList.remove('hidden');
  $('shareUrl').value = s.shareUrl;
  updateSendLinks();
  connect(s.viewToken);
}

function connect(viewToken) {
  es?.close();
  es = new EventSource(`/api/view/${viewToken}/events`);
  es.addEventListener('status', (ev) => applySnapshot(JSON.parse(ev.data)));
  es.addEventListener('location', (ev) => {
    const d = JSON.parse(ev.data);
    setStatus(d.status);
    plot(d.last, true);
  });
  es.onerror = async () => {
    // If the session no longer exists, stop retrying
    const r = await fetch(`/api/view/${viewToken}`).catch(() => null);
    if (r && r.status === 404) { es.close(); resetSession('This request has ended.'); }
  };
}

function applySnapshot(snap) {
  expiresAt = snap.expiresAt;
  setStatus(snap.status);
  if (snap.path?.length) {
    trail?.remove();
    trail = L.polyline(snap.path, { color: '#0d9488', weight: 4, opacity: 0.5 }).addTo(liveLayer);
  }
  if (snap.last) plot(snap.last, false);
  if (!snap.last && (snap.status !== 'pending' && snap.status !== 'sharing')) clearLive();
  tick();
}

function setStatus(status) {
  const pill = $('statusPill');
  pill.className = 'status-pill ' + (status === 'sharing' ? 'live' : status === 'pending' ? 'pending' : 'ended');
  const labels = {
    pending: ['Waiting', 'Waiting for them to open the link and allow location access.'],
    sharing: ['Live', 'They are sharing their location with you. Updates arrive in real time.'],
    stopped: ['Stopped', 'They stopped sharing. Their location has been erased from the server.'],
    expired: ['Expired', 'The sharing period ended. The location data has been erased.'],
    cancelled: ['Ended', 'You ended this request.'],
  };
  const [label, sub] = labels[status] || ['—', ''];
  $('statusText').textContent = label;
  $('liveSub').textContent = sub;
  if (status !== 'pending' && status !== 'sharing') {
    $('cancelBtn').textContent = 'New request';
  }
}

function plot(p, animate) {
  if (!p) return;
  lastPoint = p;
  lastTs = p.ts;
  const ll = [p.lat, p.lng];
  if (!liveMarker) {
    liveMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="live-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) })
      .addTo(liveLayer);
    accuracyCircle = L.circle(ll, { radius: p.accuracy || 0, color: '#0d9488', weight: 1, fillOpacity: 0.12 }).addTo(liveLayer);
    if (!trail) trail = L.polyline([], { color: '#0d9488', weight: 4, opacity: 0.5 }).addTo(liveLayer);
  } else {
    liveMarker.setLatLng(ll);
    accuracyCircle.setLatLng(ll).setRadius(p.accuracy || 0);
  }
  if (animate) trail.addLatLng(ll);
  if (followLive) map.setView(ll, Math.max(map.getZoom(), 16), { animate: true });

  $('lAccuracy').textContent = p.accuracy != null ? `± ${p.accuracy} m` : '—';
  $('lSpeed').textContent = p.speed != null ? `${(p.speed * 3.6).toFixed(1)} km/h` : '—';
  $('lCoords').textContent = `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
  const g = $('gmapsBtn');
  g.href = `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
  g.classList.remove('hidden');
  setLegend(`<b>Live GPS</b> shared with consent${p.accuracy ? ` · accuracy ± ${p.accuracy} m` : ''}`);
  tick();
}

function clearLive() {
  liveLayer.clearLayers();
  liveMarker = accuracyCircle = trail = lastPoint = null;
  ['lAccuracy', 'lSpeed', 'lCoords', 'lUpdated'].forEach((id) => ($(id).textContent = '—'));
  $('gmapsBtn').classList.add('hidden');
}

map.on('dragstart', () => { followLive = false; });
$('centerBtn').addEventListener('click', () => {
  followLive = true;
  if (lastPoint) map.setView([lastPoint.lat, lastPoint.lng], 16);
});

$('cancelBtn').addEventListener('click', async () => {
  const s = store.get();
  const active = $('statusPill').classList.contains('live') || $('statusPill').classList.contains('pending');
  if (s && active) {
    await fetch(`/api/view/${s.viewToken}`, { method: 'DELETE' }).catch(() => {});
  }
  resetSession();
});

function resetSession(msg) {
  es?.close(); es = null;
  store.clear();
  clearLive();
  expiresAt = lastTs = null;
  $('liveCard').classList.add('hidden');
  $('sendBox').classList.add('hidden');
  $('requestForm').classList.remove('hidden');
  $('cancelBtn').textContent = 'End request';
  setLegend(msg || 'Look up a number or start a share request.');
}

const rel = (ms) => {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};
function tick() {
  $('lUpdated').textContent = lastTs ? `${rel(Date.now() - lastTs)} ago` : '—';
  $('lExpires').textContent = expiresAt ? (expiresAt > Date.now() ? `in ${rel(expiresAt - Date.now())}` : 'ended') : '—';
}
setInterval(tick, 1000);

// Restore an active request after refresh
const saved = store.get();
if (saved?.viewToken) {
  fetch(`/api/view/${saved.viewToken}`).then((r) => {
    if (r.ok) { currentNumber = saved.contact; $('requester').value = saved.requester; startSession(saved); }
    else store.clear();
  }).catch(() => {});
}
