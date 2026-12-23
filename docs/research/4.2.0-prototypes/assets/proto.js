/* mirador 4.2.0 原型 · 共享审阅逻辑（不是产品代码） */
(function () {
  const params = new URLSearchParams(location.search);
  if (params.has('capture')) document.documentElement.classList.add('capture');

  const initialTheme = params.get('theme') === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = initialTheme;

  function setParam(name, value) {
    const url = new URL(location.href);
    if (value === null || value === undefined || value === '') url.searchParams.delete(name);
    else url.searchParams.set(name, value);
    history.replaceState(null, '', url);
  }

  function setTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    setParam('theme', next === 'dark' ? 'dark' : null);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = next === 'dark' ? '浅色' : '深色';
    return next;
  }

  function wireTheme(button) {
    if (!button) return;
    button.textContent = document.documentElement.dataset.theme === 'dark' ? '浅色' : '深色';
    button.addEventListener('click', () => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }

  /* 等字体与首帧稳定后执行，避免截图/量测碰到 fallback 字体。 */
  function whenReady(fn) {
    const run = () => requestAnimationFrame(() => requestAnimationFrame(fn));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(run, run);
    else window.addEventListener('load', run, { once: true });
  }

  window.Proto = {
    params,
    get(name, fallback) {
      const value = params.get(name);
      return value === null ? fallback : value;
    },
    has(name) { return params.has(name); },
    setParam,
    setTheme,
    wireTheme,
    whenReady,
  };
})();
