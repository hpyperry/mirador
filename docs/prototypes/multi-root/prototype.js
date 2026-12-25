// 多 root 挂载首页 · 设计原型交互（一次性，非产品代码）。
// 只做“进入挂载”的提示和 ?theme=dark 预览；没有真实目录数据。
(() => {
  const toast = document.getElementById('mp-toast');
  let toastTimer = 0;

  document.querySelectorAll('.mp-tile').forEach((tile) => {
    tile.addEventListener('click', (event) => {
      event.preventDefault();
      toast.textContent = `原型：这里会进入「${tile.dataset.enter}」的现有目录页`;
      toast.classList.add('is-show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('is-show'), 2200);
    });
  });

  if ((new URLSearchParams(location.search).get('theme') || '') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  }
})();
