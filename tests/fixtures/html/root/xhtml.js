// Classic script probe for XHTML documents. Browsers differ on external
// `type="module"` scripts in XML documents, so `.xhtml` uses a classic script.
const set = (id, text) => {
  const node = document.getElementById(id);
  if (node) node.textContent = text;
};

set('script', 'script: classic');

try {
  sessionStorage.setItem('mirador-xhtml', 'ok');
  set('storage', `storage: ${sessionStorage.getItem('mirador-xhtml')}`);
} catch (error) {
  set('storage', `storage: ${error.name}`);
}

fetch('./data.json', { cache: 'no-store' })
  .then((response) => response.json())
  .then((data) => set('fetch', `fetch: ${data.value}`))
  .catch((error) => set('fetch', `fetch: ${error.name}`));

fetch('./app.css', { cache: 'no-store' })
  .then((response) => {
    const type = response.headers.get('content-type') || '';
    return response.text().then((text) => ({
      ok: response.ok && type.startsWith('text/css') && text.includes('background'),
      type: `${response.status} ${type}`,
    }));
  })
  .then((result) => set('mime', `mime: ${result.ok ? 'ok' : result.type}`))
  .catch((error) => set('mime', `mime: ${error.name}`));

set('title', 'XHTML second origin ok');
