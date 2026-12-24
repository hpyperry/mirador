import http from 'node:http';

// #215: post a password to the internal unlock endpoint (never in the URL).
export async function unlockArchive(base, target, password, cookie) {
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}/_archive?__mirador=archive`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ path: target, query: '', password }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  const setCookie = res.headers.get('set-cookie') || '';
  return {
    status: res.status,
    json,
    text,
    res,
    setCookie,
    cookie: setCookie ? setCookie.split(';')[0] : cookie || '',
  };
}

// WHATWG URL normalizes literal `..` segments before fetch sends them, so use
// a raw HTTP request to exercise the server's own archive path validation.
export function rawPathStatus(server, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.port, path, method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
