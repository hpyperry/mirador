/* mirador 4.2.0 原型 · loading 页面控制器（不是产品代码） */
(function () {
  'use strict';
  var DATA = window.PROTO_LOADING;
  var root = document.getElementById('loadingRoot');
  var toast = document.getElementById('protoToast');
  var currentId = Proto.get('scene', 'extract');
  if (!DATA.byId(currentId) || (currentId !== 'error' && currentId !== DATA.byId(currentId).id)) currentId = 'extract';

  function esc(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function sceneOf(id) {
    return id === 'error' ? DATA.error : DATA.byId(id);
  }

  function reduceRequested() {
    return Proto.has('reduced') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  if (reduceRequested()) document.documentElement.classList.add('reduce-motion');

  function progressHtml(scene) {
    if (!scene.progress || scene.progress === 'none') return '';
    if (scene.progress === 'indeterminate') {
      return '<div class="loading-progress is-indeterminate" role="progressbar" aria-label="进度" aria-valuetext="进行中">' +
        '<div class="loading-progress-track"><div class="loading-progress-fill"></div></div></div>';
    }
    var pct = Math.round(scene.progress.value * 100);
    return '<div class="loading-progress" role="progressbar" aria-label="' + esc(scene.progress.label || '进度') + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '">' +
      '<div class="loading-progress-track"><div class="loading-progress-fill" style="width:' + pct + '%"></div></div></div>';
  }

  function overlayHtml(scene) {
    var stage = scene.error ? DATA.errorStage : scene.svg;
    var cancel = scene.cancel
      ? '<button class="loading-cancel" type="button" data-loading-cancel="1">' + esc(scene.cancelLabel || '取消') + '</button>'
      : '';
    return '<div class="loading-overlay" id="loadingOverlay" data-dock="' + (scene.dock || 'center') + '" data-tone="' + (scene.error ? 'error' : 'busy') + '">' +
      '<div class="loading-card" role="status" aria-live="polite" aria-atomic="true">' +
        '<div class="loading-stage" data-scene="' + esc(scene.id) + '" aria-hidden="true">' + stage + '</div>' +
        '<div class="loading-body">' +
          '<p class="loading-message">' + esc(scene.title) + '</p>' +
          '<p class="loading-detail">' + esc(scene.detail) + '</p>' +
          progressHtml(scene) +
        '</div>' +
        cancel +
      '</div>' +
    '</div>';
  }

  function syncMocks(scene) {
    var mock = scene.mock || 'dir';
    Array.prototype.forEach.call(document.querySelectorAll('[data-mock]'), function (el) {
      el.hidden = el.getAttribute('data-mock') !== mock;
    });
  }

  function syncButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-scene-btn]'), function (btn) {
      var on = btn.getAttribute('data-scene-btn') === currentId;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function hideToast() { toast.hidden = true; }

  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(hideToast, 2400);
  }

  function render(id, opts) {
    opts = opts || {};
    currentId = id === 'error' ? 'error' : DATA.byId(id).id;
    var scene = sceneOf(currentId);
    syncMocks(scene);
    root.innerHTML = overlayHtml(scene);
    syncButtons();
    if (opts.updateUrl !== false) Proto.setParam('scene', currentId);

    var cancel = root.querySelector('[data-loading-cancel]');
    if (cancel) {
      cancel.addEventListener('click', function () {
        if (scene.error) {
          root.innerHTML = '';
          showToast('已关闭错误提示（原型）。');
        } else {
          root.innerHTML = '';
          showToast('已取消：文件夹打包没有开始（原型演示）。');
        }
      });
    }
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-scene-btn]'), function (btn) {
    btn.addEventListener('click', function () {
      render(btn.getAttribute('data-scene-btn'));
    });
  });

  document.getElementById('replay').addEventListener('click', function () {
    render(currentId, { updateUrl: false });
  });

  var reducedToggle = document.getElementById('reducedToggle');
  function syncReducedBtn() {
    var on = document.documentElement.classList.contains('reduce-motion');
    reducedToggle.classList.toggle('is-active', on);
    reducedToggle.setAttribute('aria-pressed', String(on));
  }
  reducedToggle.addEventListener('click', function () {
    document.documentElement.classList.toggle('reduce-motion');
    syncReducedBtn();
  });
  syncReducedBtn();

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var scene = sceneOf(currentId);
    if (!scene.cancel || !root.firstElementChild) return;
    event.preventDefault();
    root.innerHTML = '';
    showToast(scene.error ? '已关闭错误提示（Esc）。' : '已取消：文件夹打包没有开始（Esc）。');
  });

  Proto.wireTheme(document.getElementById('themeToggle'));

  function freezeAt(ms) {
    document.getAnimations().forEach(function (animation) {
      try { animation.pause(); animation.currentTime = ms; } catch (error) { /* ignore */ }
    });
  }

  // 首屏：渲染当前场景；capture 模式下可用 ?freeze=<ms> 定格代表帧。
  render(currentId, { updateUrl: false });

  Proto.whenReady(function () {
    if (Proto.has('freeze')) freezeAt(Number(Proto.get('freeze', '900')));
    document.documentElement.classList.add('ready');
  });

  window.__loadingProto = {
    show: function (id) { render(id); },
    current: function () { return currentId; },
    freezeAt: freezeAt,
  };
})();
