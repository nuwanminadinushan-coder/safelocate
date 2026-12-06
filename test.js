// End-to-end API test: node test.js
const assert = require('assert');
const http = require('http');
const { server } = require('./server');

const req = (port, method, path, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ port, method, path, headers: data ? { 'Content-Type': 'application/json' } : {} }, (res) => {
    let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s ? JSON.parse(s) : null, headers: res.headers }));
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});

server.listen(0, async () => {
  const port = server.address().port;
  try {
    // validation
    assert.equal((await req(port, 'POST', '/api/sessions', {})).status, 400);

    const c = await req(port, 'POST', '/api/sessions', { requester: 'Dinushan', note: 'Where are you?', minutes: 60 });
    assert.equal(c.status, 201);
    const { shareToken, viewToken } = c.body;
    assert.notEqual(shareToken, viewToken);

    // share link cannot read viewer data; viewer token cannot post locations
    assert.equal((await req(port, 'GET', `/api/share/${viewToken}`)).status, 404);
    assert.equal((await req(port, 'POST', `/api/share/${viewToken}/location`, { lat: 1, lng: 1 })).status, 404);

    const info = await req(port, 'GET', `/api/share/${shareToken}`);
    assert.equal(info.body.requester, 'Dinushan');
    assert.equal(info.body.last, undefined, 'share endpoint must not leak location');

    // SSE: collect events
    const events = [];
    const sse = http.get({ port, path: `/api/view/${viewToken}/events` }, (res) => {
      assert.equal(res.headers['content-type'].startsWith('text/event-stream'), true);
      res.on('data', (c) => events.push(c.toString()));
    });
    await new Promise((r) => setTimeout(r, 100));

    assert.equal((await req(port, 'POST', `/api/share/${shareToken}/location`, { lat: 200, lng: 0 })).status, 400);
    const p = await req(port, 'POST', `/api/share/${shareToken}/location`, { lat: 6.1395, lng: 80.1063, accuracy: 12.4 });
    assert.equal(p.status, 200);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(events.join('').includes('event: location'), 'viewer gets live update');

    const snap = await req(port, 'GET', `/api/view/${viewToken}`);
    assert.equal(snap.body.status, 'sharing');
    assert.equal(snap.body.last.lat, 6.1395);

    // stop erases location
    await req(port, 'POST', `/api/share/${shareToken}/stop`);
    const after = await req(port, 'GET', `/api/view/${viewToken}`);
    assert.equal(after.body.status, 'stopped');
    assert.equal(after.body.last, null);
    assert.equal(after.body.path.length, 0);
    assert.equal((await req(port, 'POST', `/api/share/${shareToken}/location`, { lat: 6, lng: 80 })).status, 410);

    // requester delete removes the session
    assert.equal((await req(port, 'DELETE', `/api/view/${viewToken}`)).status, 200);
    assert.equal((await req(port, 'GET', `/api/view/${viewToken}`)).status, 404);

    // pages + headers
    const page = await new Promise((r) => http.get({ port, path: `/s/${shareToken}` }, r));
    assert.equal(page.statusCode, 200);
    assert.ok(page.headers['content-security-policy']);
    const trav = await new Promise((r) => http.get({ port, path: '/../server.js' }, r));
    assert.notEqual(trav.statusCode, 200);

    sse.destroy();
    console.log('All tests passed');
    process.exit(0);
  } catch (e) { console.error(e); process.exit(1); }
});
