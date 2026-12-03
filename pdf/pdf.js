/* testloop PDF 초록 뷰어
   - 400MB PDF도 보는 페이지만 Canvas로 그리고 이전 페이지는 메모리에서 놓아준다.
   - 초록 형광펜은 페이지 좌표(0~1 비율)로 저장해서 확대해도 같은 자리에 붙는다.
   - 칠하면 바로 AI(Gemini/OpenAI)에게 물어 개념을 띄우고, 키가 없으면 질문 복사.
*/
(function () {
  'use strict';

  var CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/';
  var LS_SETTINGS = 'testloop.pdf.settings.v1';
  var LS_DOC = 'testloop.pdf.doc.v1.';
  var LS_INDEX = 'testloop.pdf.index.v1';
  var LS_AI = 'testloop.pdf.ai.v1';
  var MAX_PIX = 12000000;

  var SYS = '너는 의과대학생의 국시 공부를 돕는 개념 설명 도우미다. 한국어로 답한다. 확인되지 않은 내용은 추측하지 말고 모른다고 적는다.';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var S = {
    doc: null,
    docKey: '',
    docName: '',
    docSize: 0,
    pageNum: 1,
    pageCount: 0,
    page: null,
    vp1: null,
    textItems: [],
    fitScale: 1,
    zoom: 1,
    viewerW: 0,
    renderId: 0,
    renderTask: null,
    openTok: 0,
    annotations: [],
    activeAnnId: '',
    mode: 'view',
    settings: { provider: 'gemini', key: '', model: '', auto: true },
    textCache: new Map(),
    hintShown: false,
    memoTimer: null,
    resizeTimer: null,
    loadPct: 0
  };

  var drag = null;
  var tempEl = null;
  var pointers = new Map();
  var panState = null;

  /* ---------------- 공통 유틸 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('#toastRoot');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2800);
  }

  function confirmAsk(msg) { try { return window.confirm(msg); } catch (e) { return false; } }

  function copyText(text, okMsg) {
    if (!text) { toast('복사할 내용이 없어요'); return; }
    var done = function () { toast(okMsg || '복사했어요'); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        try { legacyCopy(text); done(); } catch (e) { toast('복사하지 못했어요. 길게 눌러 직접 선택해 주세요.'); }
      });
    } else {
      try { legacyCopy(text); done(); } catch (e) { toast('복사하지 못했어요. 길게 눌러 직접 선택해 주세요.'); }
    }
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    var ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) throw new Error('copy failed');
  }

  function downloadFile(name, text, type) {
    try {
      var blob = new Blob([text], { type: type + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      toast('파일로 저장했어요');
    } catch (e) {
      toast('파일 저장이 안 돼요. 복사해서 붙여 주세요.');
    }
  }

  /* ---------------- 설정 ---------------- */
  function defaultModel(p) { return p === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash'; }
  function modelHint(p) {
    return p === 'openai' ? '예: gpt-4o-mini, gpt-4.1-mini' : '예: gemini-2.5-flash, gemini-2.5-pro';
  }

  function loadSettings() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(LS_SETTINGS) || 'null'); } catch (e) { s = null; }
    if (!s || typeof s !== 'object') s = {};
    S.settings = {
      provider: s.provider === 'openai' ? 'openai' : 'gemini',
      key: typeof s.key === 'string' ? s.key : '',
      model: typeof s.model === 'string' ? s.model : '',
      auto: s.auto !== false
    };
    if (!S.settings.model) S.settings.model = defaultModel(S.settings.provider);
  }

  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(S.settings)); } catch (e) {}
  }

  function modelLabel() {
    return (S.settings.provider === 'openai' ? 'OpenAI ' : 'Gemini ') + (S.settings.model || defaultModel(S.settings.provider));
  }

  /* ---------------- AI 캐시 ---------------- */
  function aiCacheLoad() {
    try { return JSON.parse(localStorage.getItem(LS_AI) || '{}') || {}; } catch (e) { return {}; }
  }
  function hkey(t) {
    var h = 5381;
    for (var i = 0; i < t.length; i++) h = ((h << 5) + h) ^ t.charCodeAt(i);
    return 'k' + (h >>> 0).toString(36) + '_' + t.length;
  }
  function aiCacheGet(text) {
    var o = aiCacheLoad()[hkey(text)];
    return o && o.a ? o : null;
  }
  function aiCachePut(text, answer, model) {
    var o = aiCacheLoad();
    o[hkey(text)] = { a: answer, t: Date.now(), m: model };
    var keys = Object.keys(o);
    if (keys.length > 200) {
      keys.sort(function (a, b) { return (o[a].t || 0) - (o[b].t || 0); });
      for (var i = 0; i < keys.length - 200; i++) delete o[keys[i]];
    }
    try { localStorage.setItem(LS_AI, JSON.stringify(o)); } catch (e) {}
  }

  /* ---------------- 문서 저장 ---------------- */
  function docKeyFor(file) {
    return encodeURIComponent(file.name) + '__' + file.size;
  }

  function cleanAnn(a) {
    return {
      id: a.id,
      page: a.page,
      rects: a.rects,
      text: a.text,
      memo: a.memo,
      concept: a.concept,
      conceptAt: a.conceptAt,
      conceptModel: a.conceptModel,
      conceptCached: a.conceptCached,
      img: a.img,
      createdAt: a.createdAt
    };
  }

  function normalizeAnn(a) {
    return {
      id: a.id || ('a' + Math.random().toString(36).slice(2)),
      page: a.page | 0,
      rects: Array.isArray(a.rects) ? a.rects : [],
      text: a.text || '',
      memo: a.memo || '',
      concept: a.concept || '',
      conceptAt: a.conceptAt || 0,
      conceptModel: a.conceptModel || '',
      conceptCached: !!a.conceptCached,
      img: a.img || '',
      createdAt: a.createdAt || 0
    };
  }

  function loadDocAnns(key) {
    try {
      var raw = localStorage.getItem(LS_DOC + key);
      if (!raw) return [];
      var obj = JSON.parse(raw);
      return Array.isArray(obj.anns) ? obj.anns.map(normalizeAnn) : [];
    } catch (e) { return []; }
  }

  function saveDoc() {
    if (!S.docKey) return;
    var payload = { name: S.docName, size: S.docSize, updated: Date.now(), anns: S.annotations.map(cleanAnn) };
    try {
      localStorage.setItem(LS_DOC + S.docKey, JSON.stringify(payload));
    } catch (e) {
      try {
        var slim = { name: S.docName, size: S.docSize, updated: Date.now(), anns: payload.anns.map(function (a) { var c = cleanAnn(a); c.img = ''; return c; }) };
        localStorage.setItem(LS_DOC + S.docKey, JSON.stringify(slim));
        toast('저장 공간이 부족해 영역 이미지는 빼고 저장했어요');
      } catch (e2) {
        toast('저장하지 못했어요. 내보내기로 백업해 주세요');
      }
    }
    touchIndex();
  }

  function saveSoon() {
    clearTimeout(S.memoTimer);
    S.memoTimer = setTimeout(saveDoc, 450);
  }

  function loadIndex() {
    try {
      var a = JSON.parse(localStorage.getItem(LS_INDEX) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }

  function touchIndex() {
    if (!S.docKey) return;
    var list = loadIndex().filter(function (x) { return x.key !== S.docKey; });
    list.unshift({ key: S.docKey, name: S.docName, size: S.docSize, count: S.annotations.length, updated: Date.now() });
    try { localStorage.setItem(LS_INDEX, JSON.stringify(list.slice(0, 12))); } catch (e) {}
    renderRecent();
  }

  function renderRecent() {
    var wrap = $('#recentWrap'), list = $('#recentList');
    if (!wrap || !list) return;
    var items = loadIndex().filter(function (x) { return (x.count | 0) > 0; })
      .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); }).slice(0, 5);
    wrap.hidden = items.length === 0;
    list.innerHTML = items.map(function (x) {
      return '<button class="recent-item" type="button"><b>' + esc(x.name) + '</b><span>주석 ' + (x.count | 0) + '개</span></button>';
    }).join('');
    $$('.recent-item', list).forEach(function (b) {
      b.addEventListener('click', function () {
        toast('같은 PDF 파일을 고르면 주석이 이어져요');
        $('#fileInput').click();
      });
    });
  }

  /* ---------------- 화면 상태 ---------------- */
  function showLoad(title, pct) {
    $('#loadBox').hidden = false;
    $('#lbTitle').textContent = title;
    setBar(pct);
  }
  function setBar(p) {
    p = Math.max(0, Math.min(1, p || 0));
    S.loadPct = p;
    $('#lbBar').style.width = (p * 100).toFixed(1) + '%';
    $('#lbPct').textContent = Math.round(p * 100) + '%';
  }
  function hideLoad() { $('#loadBox').hidden = true; }

  function showErr(msg) {
    var box = $('#errBox');
    if (!box) return;
    box.hidden = false;
    box.textContent = msg;
  }
  function hideErr() { var box = $('#errBox'); if (box) box.hidden = true; }

  function updateCounts() {
    var n = S.annotations.length;
    if ($('#annCount')) $('#annCount').textContent = String(n);
    if ($('#annCount2')) $('#annCount2').textContent = String(n);
  }

  function updateNav() {
    var pi = $('#pageInput');
    if (pi && document.activeElement !== pi) pi.value = String(S.pageNum);
    $('#pageCount').textContent = String(S.pageCount);
    $('#btnPrev').disabled = S.pageNum <= 1;
    $('#btnNext').disabled = S.pageNum >= S.pageCount;
    $('#zoomLabel').textContent = Math.round(S.zoom * 100) + '%';
  }

  /* ---------------- 파일 열기 ---------------- */
  function isPdf(file) {
    return !!file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
  }

  function readFileWithProgress(file, onp) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onprogress = function (e) {
        if (e && e.lengthComputable && e.total) onp(e.loaded / e.total);
      };
      fr.onload = function () {
        try { resolve(new Uint8Array(fr.result)); }
        catch (err) { reject(err); }
      };
      fr.onerror = function () { reject(fr.error || new Error('파일을 읽지 못했어요')); };
      fr.onabort = function () { reject(new Error('파일 읽기를 멈췄어요')); };
      fr.readAsArrayBuffer(file);
    });
  }

  function resetDocState() {
    S.page = null;
    S.vp1 = null;
    S.textItems = [];
    S.annotations = [];
    S.activeAnnId = '';
    S.pageNum = 1;
    S.pageCount = 0;
    S.zoom = 1;
    S.textCache.clear();
    if ($('#hlLayer')) $('#hlLayer').innerHTML = '';
    if ($('#textLayer')) $('#textLayer').innerHTML = '';
    if ($('#pdfCanvas')) { $('#pdfCanvas').width = 0; $('#pdfCanvas').height = 0; }
  }

  async function openFile(file) {
    if (!isPdf(file)) { toast('PDF 파일만 열 수 있어요'); return; }
    var tok = ++S.openTok;
    hideErr();
    $('#empty').hidden = true;
    $('#pageWrap').hidden = true;
    showLoad('PDF 여는 중', 0);
    try {
      var buf = await readFileWithProgress(file, function (p) {
        if (tok === S.openTok) showLoad(p < 1 ? 'PDF 읽는 중' : 'PDF 해석 중', p * 0.40);
      });
      if (tok !== S.openTok) return;
      if (!window.pdfjsLib) throw new Error('PDF 엔진을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.');
      showLoad('PDF 해석 중', 0.45);
      var task = window.pdfjsLib.getDocument({
        data: buf,
        cMapUrl: CDN + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: CDN + 'standard_fonts/',
        useSystemFonts: true
      });
      task.onProgress = function (d) {
        if (tok === S.openTok && d && d.total) showLoad('PDF 해석 중', 0.45 + 0.50 * (d.loaded / d.total));
      };
      var doc = await task.promise;
      if (tok !== S.openTok) { try { doc.destroy(); } catch (e) {} return; }

      if (S.doc) { try { S.doc.destroy(); } catch (e) {} }
      resetDocState();
      S.doc = doc;
      S.docName = file.name || 'PDF';
      S.docSize = file.size || 0;
      S.docKey = docKeyFor(file);
      S.pageCount = doc.numPages;
      S.annotations = loadDocAnns(S.docKey);

      $('#pageWrap').hidden = false;
      $('#pdfnav').hidden = false;
      $('#pageCount').textContent = String(S.pageCount);
      $('#pageInput').max = String(S.pageCount);
      document.title = S.docName + ' · PDF 초록 뷰어';
      updateCounts();
      renderList();
      renderConcept();
      updateNav();

      showLoad('첫 페이지 그리는 중', 0.97);
      await renderPage(1);
      if (tok !== S.openTok) return;
      hideLoad();
      touchIndex();
      if (S.annotations.length) toast('저장된 주석 ' + S.annotations.length + '개를 불러왔어요');
    } catch (err) {
      if (tok !== S.openTok) return;
      hideLoad();
      try { if (S.doc) S.doc.destroy(); } catch (e) {}
      S.doc = null;
      $('#empty').hidden = false;
      $('#pageWrap').hidden = true;
      $('#pdfnav').hidden = true;
      var msg = err && err.message ? err.message : 'PDF를 열지 못했어요';
      if (/memory|allocation/i.test(msg)) msg = '파일이 너무 커서 브라우저가 열지 못했어요. 20~50쪽씩 나눠서 열어 주세요.';
      showErr('PDF를 열지 못했어요. ' + msg);
      toast('PDF를 열지 못했어요');
    }
  }

  /* ---------------- 페이지 렌더 ---------------- */
  async function getTextContent(num, page) {
    if (S.textCache.has(num)) return S.textCache.get(num);
    var tc = await page.getTextContent({ includeMarkedContent: false });
    S.textCache.set(num, tc);
    if (S.textCache.size > 8) {
      var first = S.textCache.keys().next().value;
      S.textCache.delete(first);
    }
    return tc;
  }

  async function renderPage(num) {
    if (!S.doc) return;
    var rid = ++S.renderId;
    if (S.renderTask) { try { S.renderTask.cancel(); } catch (e) {} S.renderTask = null; }

    var canvas = $('#pdfCanvas'), wrap = $('#pageWrap'), tl = $('#textLayer'), hlLayer = $('#hlLayer');
    var oldPage = S.page;

    try {
      var page = await S.doc.getPage(num);
      if (rid !== S.renderId) return;
      S.page = page;
      var vp1 = page.getViewport({ scale: 1 });
      S.vp1 = vp1;

      var viewer = $('#viewer');
      var availW = Math.max(160, viewer.clientWidth - 24);
      S.viewerW = viewer.clientWidth;
      var fit = availW / vp1.width;
      S.fitScale = fit;
      var scale = fit * S.zoom;
      var vp = page.getViewport({ scale: scale });

      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var pw = vp.width * dpr, ph = vp.height * dpr;
      if (pw * ph > MAX_PIX) {
        var k = Math.sqrt(MAX_PIX / (pw * ph));
        dpr *= k; pw *= k; ph *= k;
      }
      canvas.width = Math.max(1, Math.round(pw));
      canvas.height = Math.max(1, Math.round(ph));
      canvas.style.width = vp.width + 'px';
      canvas.style.height = vp.height + 'px';
      wrap.style.width = vp.width + 'px';
      wrap.style.height = vp.height + 'px';
      tl.style.width = vp.width + 'px';
      tl.style.height = vp.height + 'px';
      tl.innerHTML = '';
      hlLayer.innerHTML = '';

      var ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      var task = page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
      });
      S.renderTask = task;
      try {
        await task.promise;
      } catch (e) {
        if (e && e.name === 'RenderingCancelledException') return;
        throw e;
      }
      if (rid !== S.renderId) return;
      S.renderTask = null;

      var tc = await getTextContent(num, page);
      if (rid !== S.renderId) return;
      S.textItems = buildTextItems(tc, vp1);

      try {
        tl.style.setProperty('--scale-factor', String(scale));
        if (window.pdfjsLib && typeof window.pdfjsLib.renderTextLayer === 'function') {
          await window.pdfjsLib.renderTextLayer({
            textContent: tc,
            textContentSource: tc,
            container: tl,
            viewport: vp,
            textDivs: []
          }).promise;
        }
      } catch (e) { /* 텍스트 레이어가 없어도 하이라이트는 된다 */ }
      if (rid !== S.renderId) return;

      drawHighlights();
      if (oldPage && oldPage !== page) { try { oldPage.cleanup(); } catch (e) {} }
      updateNav();

      if (num < S.pageCount) S.doc.getPage(num + 1).catch(function () {});
    } catch (err) {
      if (rid !== S.renderId) return;
      if (err && err.name === 'RenderingCancelledException') return;
      toast('페이지를 그리지 못했어요: ' + (err && err.message ? err.message : err));
    }
  }

  async function goPage(n, opts) {
    if (!S.doc) return;
    n = Math.max(1, Math.min(S.pageCount, (n | 0) || 1));
    if (n === S.pageNum && S.page && !(opts && opts.force)) { updateNav(); return; }
    S.pageNum = n;
    updateNav();
    var viewer = $('#viewer');
    if (!(opts && opts.keepScroll)) viewer.scrollTop = 0;
    await renderPage(n);
  }

  /* ---------------- 텍스트 기하 ---------------- */
  function buildTextItems(tc, vp1) {
    var out = [];
    var arr = (tc && tc.items) || [];
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (!it || typeof it.str !== 'string' || !it.str) continue;
      var tr = window.pdfjsLib.Util.transform(vp1.transform, it.transform);
      var h = Math.hypot(tr[2], tr[3]) || it.height || 10;
      var w = it.width || (it.str.length * h * 0.5);
      out.push({ str: it.str, x: tr[4], yBase: tr[5], w: w, h: h });
    }
    return out;
  }

  function boxOf(it) {
    return { x: it.x, y: it.yBase - it.h * 1.02, w: Math.max(it.w, 1), h: it.h * 1.22 };
  }

  function overlapArea(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    var h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return (w > 0 && h > 0) ? w * h : 0;
  }

  function itemsInRect(rect) {
    var out = [];
    for (var i = 0; i < S.textItems.length; i++) {
      var it = S.textItems[i];
      var b = boxOf(it);
      var ov = overlapArea(b, rect);
      var area = Math.max(1, b.w * b.h);
      var cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      var centerIn = cx > rect.x && cx < rect.x + rect.w && cy > rect.y && cy < rect.y + rect.h;
      if (ov / area > 0.25 || centerIn) out.push(it);
    }
    return out;
  }

  function lineItemsAt(pt) {
    var best = null, bestD = 1e9;
    for (var i = 0; i < S.textItems.length; i++) {
      var it = S.textItems[i];
      var b = boxOf(it);
      if (pt.x >= b.x - 4 && pt.x <= b.x + b.w + 4 && pt.y >= b.y - 4 && pt.y <= b.y + b.h + 4) {
        var d = Math.abs((b.y + b.h / 2) - pt.y) + Math.abs((b.x + b.w / 2) - pt.x) * 0.04;
        if (d < bestD) { bestD = d; best = it; }
      }
    }
    if (!best) return null;
    var tol = Math.max(best.h * 0.55, 2);
    var group = S.textItems.filter(function (x) { return Math.abs(x.yBase - best.yBase) <= tol; });
    group.sort(function (a, b) { return a.x - b.x; });
    var idx = group.indexOf(best);
    if (idx < 0) return [best];
    var keep = [best];
    var limit = Math.max(best.h * 2.4, 6);
    for (var j = idx - 1; j >= 0; j--) {
      var gapL = keep[0].x - (group[j].x + group[j].w);
      if (gapL > limit) break;
      keep.unshift(group[j]);
    }
    for (var k = idx + 1; k < group.length; k++) {
      var last = keep[keep.length - 1];
      var gapR = group[k].x - (last.x + last.w);
      if (gapR > limit) break;
      keep.push(group[k]);
    }
    return keep;
  }

  function unionBox(items) {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (var i = 0; i < items.length; i++) {
      var b = boxOf(items[i]);
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
    }
    if (x0 > x1) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function joinItems(items) {
    if (!items.length) return '';
    var sorted = items.slice().sort(function (a, b) {
      if (Math.abs(a.yBase - b.yBase) > Math.max(a.h, b.h) * 0.4) return a.yBase - b.yBase;
      return a.x - b.x;
    });
    var out = '', prev = null;
    for (var i = 0; i < sorted.length; i++) {
      var it = sorted[i];
      if (prev) {
        var sameLine = Math.abs(it.yBase - prev.yBase) <= Math.max(it.h, prev.h) * 0.4;
        if (!sameLine) out += '\n';
        else if (it.x - (prev.x + prev.w) > it.h * 0.30) out += ' ';
      }
      out += it.str;
      prev = it;
    }
    return out.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
  }

  function normRect(b, pad) {
    var W = S.vp1.width, H = S.vp1.height;
    var x = (b.x - pad) / W, y = (b.y - pad) / H;
    var w = (b.w + pad * 2) / W, h = (b.h + pad * 2) / H;
    x = Math.max(0, Math.min(1, x)); y = Math.max(0, Math.min(1, y));
    w = Math.max(0.001, Math.min(w, 1 - x));
    h = Math.max(0.001, Math.min(h, 1 - y));
    return { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) };
  }

  function pagePoint(e) {
    var c = $('#pdfCanvas');
    if (!c || !S.vp1) return null;
    var r = c.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: (e.clientX - r.left) / r.width * S.vp1.width,
      y: (e.clientY - r.top) / r.height * S.vp1.height
    };
  }

  /* ---------------- 하이라이트 ---------------- */
  function drawHighlights() {
    var layer = $('#hlLayer');
    if (!layer) return;
    layer.innerHTML = '';
    if (!S.vp1) return;
    var list = S.annotations.filter(function (a) { return a.page === S.pageNum; });
    for (var i = 0; i < list.length; i++) {
      var ann = list[i];
      for (var j = 0; j < ann.rects.length; j++) {
        var r = ann.rects[j];
        var el = document.createElement('div');
        el.className = 'hl' + (ann.id === S.activeAnnId ? ' on' : '');
        el.style.left = (r.x * 100) + '%';
        el.style.top = (r.y * 100) + '%';
        el.style.width = (r.w * 100) + '%';
        el.style.height = (r.h * 100) + '%';
        el.dataset.id = ann.id;
        el.title = (ann.text || '초록 표시').slice(0, 90);
        layer.appendChild(el);
      }
    }
  }

  function showTemp(pt) {
    tempEl = document.createElement('div');
    tempEl.className = 'temp-hl';
    updateTempEl(pt.x, pt.y, pt.x, pt.y);
    $('#hlLayer').appendChild(tempEl);
  }

  function updateTempEl(x0, y0, x1, y1) {
    if (!tempEl || !S.vp1) return;
    var x = Math.min(x0, x1) / S.vp1.width;
    var y = Math.min(y0, y1) / S.vp1.height;
    var w = Math.abs(x1 - x0) / S.vp1.width;
    var h = Math.abs(y1 - y0) / S.vp1.height;
    tempEl.style.left = (x * 100) + '%';
    tempEl.style.top = (y * 100) + '%';
    tempEl.style.width = (w * 100) + '%';
    tempEl.style.height = (h * 100) + '%';
  }

  function removeTemp() {
    if (tempEl && tempEl.parentNode) tempEl.parentNode.removeChild(tempEl);
    tempEl = null;
  }

  function cropDataUrl(r) {
    try {
      var c = $('#pdfCanvas');
      if (!c || !r || !S.vp1 || !c.width) return '';
      var sx = r.x * c.width, sy = r.y * c.height;
      var sw = Math.max(1, r.w * c.width), sh = Math.max(1, r.h * c.height);
      var k = Math.min(1, 900 / sw);
      var out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(sw * k));
      out.height = Math.max(1, Math.round(sh * k));
      var g = out.getContext('2d');
      g.drawImage(c, sx, sy, sw, sh, 0, 0, out.width, out.height);
      return out.toDataURL('image/jpeg', 0.72);
    } catch (e) { return ''; }
  }

  function addAnnotation(rects, text, source) {
    var ann = {
      id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      page: S.pageNum,
      rects: rects,
      text: (text || '').trim(),
      memo: '',
      concept: '',
      conceptAt: 0,
      conceptModel: '',
      conceptCached: false,
      img: '',
      createdAt: Date.now()
    };
    if (!ann.text) ann.img = cropDataUrl(rects[0]);

    var cached = ann.text ? aiCacheGet(ann.text) : null;
    if (cached) {
      ann.concept = cached.a;
      ann.conceptAt = cached.t || Date.now();
      ann.conceptModel = cached.m || '';
      ann.conceptCached = true;
    }

    S.annotations.push(ann);
    S.activeAnnId = ann.id;
    saveDoc();
    drawHighlights();
    updateCounts();
    renderList();
    setPanelTab('concept');
    openPanel('concept');
    renderConcept();

    if (!ann.text) toast('글자가 없는 영역이라 이미지로 개념을 물어봐요');
    if (!cached && S.settings.auto && S.settings.key) askAI(ann);
  }

  function findAnn(id) {
    for (var i = 0; i < S.annotations.length; i++) if (S.annotations[i].id === id) return S.annotations[i];
    return null;
  }
  function activeAnn() { return findAnn(S.activeAnnId); }

  function scrollToAnn(id) {
    var el = null;
    $$('#hlLayer .hl').forEach(function (e) { if (!el && e.dataset.id === id) el = e; });
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  }

  function selectAnn(id, opts) {
    var a = findAnn(id);
    if (!a) return;
    S.activeAnnId = id;
    updateCounts();
    drawHighlights();
    renderList();
    setPanelTab('concept');
    openPanel('concept');
    renderConcept();
    if (opts && opts.jump) {
      if (a.page !== S.pageNum) goPage(a.page).then(function () { scrollToAnn(id); });
      else setTimeout(function () { scrollToAnn(id); }, 30);
    }
  }

  /* ---------------- 포인터 (칠하기, 두 손가락 스크롤) ---------------- */
  function avgPoint() {
    var x = 0, y = 0, n = 0;
    pointers.forEach(function (p) { x += p.x; y += p.y; n++; });
    return n ? { x: x / n, y: y / n } : { x: 0, y: 0 };
  }

  function onPointerDown(e) {
    if (!S.doc || S.mode !== 'hl') return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2) {
      if (drag) { drag = null; removeTemp(); }
      var a = avgPoint();
      panState = { x: a.x, y: a.y, top: $('#viewer').scrollTop, left: $('#viewer').scrollLeft };
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var pt = pagePoint(e);
    if (!pt) return;
    if (e.cancelable) e.preventDefault();
    try { $('#pageWrap').setPointerCapture(e.pointerId); } catch (err) {}
    drag = { pid: e.pointerId, x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, cx: e.clientX, cy: e.clientY, moved: false };
    showTemp(pt);
  }

  function onPointerMove(e) {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2 && panState) {
      if (e.cancelable) e.preventDefault();
      var a = avgPoint();
      var v = $('#viewer');
      v.scrollTop = panState.top - (a.y - panState.y);
      v.scrollLeft = panState.left - (a.x - panState.x);
      return;
    }
    if (!drag || e.pointerId !== drag.pid) return;
    var pt = pagePoint(e);
    if (!pt) return;
    drag.x1 = pt.x; drag.y1 = pt.y;
    if (Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) > 6) drag.moved = true;
    if (drag.moved) {
      if (e.cancelable) e.preventDefault();
      updateTempEl(drag.x0, drag.y0, drag.x1, drag.y1);
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) panState = null;
    if (!drag || e.pointerId !== drag.pid) return;
    var d = drag;
    drag = null;
    removeTemp();
    try { $('#pageWrap').releasePointerCapture(d.pid); } catch (err) {}
    if (!S.vp1) return;

    if (!d.moved) {
      var line = lineItemsAt({ x: d.x0, y: d.y0 });
      if (!line || !line.length) { toast('글자 위를 톡 누르거나, 끌어서 칠해 보세요'); return; }
      addAnnotation([normRect(unionBox(line), 1)], joinItems(line), 'line');
      return;
    }
    var rect = {
      x: Math.min(d.x0, d.x1),
      y: Math.min(d.y0, d.y1),
      w: Math.abs(d.x1 - d.x0),
      h: Math.abs(d.y1 - d.y0)
    };
    if (rect.w < 4 || rect.h < 4) return;
    var items = itemsInRect(rect);
    addAnnotation([normRect(rect, 0)], joinItems(items), 'drag');
  }

  /* ---------------- AI ---------------- */
  function buildPrompt(ann) {
    var lines = [];
    lines.push('의대생이 PDF에서 초록 형광펜으로 칠한 부분이다.');
    lines.push(ann.text ? '표시한 부분: "' + ann.text + '"' : '글자가 없는 이미지 영역을 표시했다. 이미지를 보고 판단해줘.');
    if (ann.memo) lines.push('학생이 적은 메모: ' + ann.memo);
    lines.push('');
    lines.push('아래 네 항목으로만 짧게 정리해줘. 각 항목은 1~3줄, 번호나 불릿 없이.');
    lines.push('핵심 개념:');
    lines.push('다음 검사:');
    lines.push('1차 치료:');
    lines.push('함정:');
    lines.push('해당 없는 항목은 "해당 없음"이라고 써줘.');
    return lines.join('\n');
  }

  function apiMsg(data, status) {
    var m = (data && data.error && (data.error.message || data.error.status)) || '';
    if (status === 400 && /API key not valid|invalid api key/i.test(m)) return 'API 키가 올바르지 않아요. 설정에서 다시 확인해 주세요.';
    if (status === 401 || status === 403) return 'API 키 권한이 없어요. 설정에서 키를 확인해 주세요. (' + status + ')';
    if (status === 429) return '요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요. (429)';
    if (status === 404) return '모델 이름을 찾지 못했어요. 설정에서 모델을 확인해 주세요. (404)';
    return 'AI 오류 ' + status + (m ? ': ' + m : '');
  }

  async function callGemini(prompt, img, signal) {
    var s = S.settings;
    var model = (s.model || defaultModel('gemini')).trim();
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(s.key);
    var parts = [{ text: prompt }];
    if (img && img.indexOf('base64,') > 0) {
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: img.split('base64,')[1] } });
    }
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: parts }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 900 }
      }),
      signal: signal
    });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error(apiMsg(data, res.status));
    var cand = data && data.candidates && data.candidates[0];
    var txt = cand && cand.content && cand.content.parts
      ? cand.content.parts.map(function (p) { return p.text || ''; }).join('').trim()
      : '';
    if (!txt) {
      if (data && data.promptFeedback && data.promptFeedback.blockReason) {
        throw new Error('이 내용은 AI가 답할 수 없다고 했어요 (' + data.promptFeedback.blockReason + ')');
      }
      var reason = cand && cand.finishReason ? ' (' + cand.finishReason + ')' : '';
      throw new Error('답변이 비어 있어요' + reason);
    }
    return txt;
  }

  async function callOpenAI(prompt, img, signal) {
    var s = S.settings;
    var model = (s.model || defaultModel('openai')).trim();
    var content = prompt;
    if (img && img.indexOf('base64,') > 0) {
      content = [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: img } }];
    }
    var res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.key },
      body: JSON.stringify({
        model: model,
        messages: [{ role: 'system', content: SYS }, { role: 'user', content: content }],
        temperature: 0.4,
        max_tokens: 900
      }),
      signal: signal
    });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error(apiMsg(data, res.status));
    var choice = data && data.choices && data.choices[0];
    var txt = choice && choice.message ? String(choice.message.content || '').trim() : '';
    if (!txt) throw new Error('답변이 비어 있어요');
    return txt;
  }

  async function callAI(prompt, img) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 60000);
    try {
      if (S.settings.provider === 'openai') return await callOpenAI(prompt, img, ctrl.signal);
      return await callGemini(prompt, img, ctrl.signal);
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('응답이 늦어 그만뒀어요. 다시 시도해 주세요.');
      if (e && e.name === 'TypeError') throw new Error('AI 서버에 연결하지 못했어요. 인터넷이나 API 키를 확인해 주세요.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function askAI(ann) {
    if (!ann) return;
    if (!S.settings.key) { openSettings(); return; }
    if (ann._loading) return;
    ann._loading = true;
    ann._error = '';
    if (S.activeAnnId === ann.id) renderConcept();
    try {
      var ans = await callAI(SYS + '\n\n' + buildPrompt(ann), ann.img);
      var a = findAnn(ann.id);
      if (!a) return;
      a.concept = ans;
      a.conceptAt = Date.now();
      a.conceptModel = modelLabel();
      a.conceptCached = false;
      if (a.text) aiCachePut(a.text, ans, a.conceptModel);
      saveDoc();
      if (S.activeAnnId === a.id) renderConcept();
      renderList();
    } catch (err) {
      ann._error = (err && err.message) ? err.message : 'AI 요청에 실패했어요';
      if (S.activeAnnId === ann.id) renderConcept();
    } finally {
      ann._loading = false;
      if (S.activeAnnId === ann.id) renderConcept();
    }
  }

  /* ---------------- 패널 ---------------- */
  function openPanel(tab) {
    if (tab) setPanelTab(tab);
    $('#panel').classList.add('open');
  }
  function closePanel() { $('#panel').classList.remove('open'); }

  function setPanelTab(tab) {
    $$('.ptab').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
    $('#tabConcept').hidden = tab !== 'concept';
    $('#tabList').hidden = tab !== 'list';
    if (tab === 'list') renderList();
  }

  function questionText(ann) {
    var lines = [];
    lines.push('[PDF 초록] ' + (S.docName || 'PDF') + ' p.' + ann.page);
    if (ann.text) lines.push('표시한 부분: "' + ann.text + '"');
    else lines.push('표시한 부분: 글자가 없는 이미지 영역');
    if (ann.memo) lines.push('메모: ' + ann.memo);
    lines.push('');
    lines.push('이 부분의 핵심 개념, 다음 검사, 1차 치료, 함정을 알려줘.');
    return lines.join('\n');
  }

  function renderConcept() {
    var box = $('#tabConcept');
    if (!box) return;
    var ann = activeAnn();

    if (!S.doc) {
      box.innerHTML = '<div class="ph"><p>PDF를 열면 칠한 부분의 개념이 여기에 떠요.</p>' +
        '<p class="mini">파일은 기기 안에서만 열리고, 칠한 자리와 메모만 이 브라우저에 저장돼요.</p></div>';
      return;
    }
    if (!ann) {
      box.innerHTML = '<div class="ph">' +
        '<p>초록 형광펜으로 칠한 부분의 개념이 여기에 바로 떠요.</p>' +
        '<p class="mini">칠하는 순간 자동으로 정리되고, 메모를 덧붙이거나 질문을 복사해 갈 수 있어요.</p>' +
        '<button class="btn ' + (S.mode === 'hl' ? 'ghost' : 'primary') + '" data-act="toggle-hl">' +
        (S.mode === 'hl' ? '초록 모드 끄기' : '초록 모드 켜기') + '</button>' +
        '</div>';
      return;
    }

    var hasKey = !!S.settings.key;
    var ai = '';
    if (ann._loading) {
      ai = '<div class="ai-box"><div class="ai-load"><span class="spin"></span> 개념 정리 중...</div></div>';
    } else if (ann._error) {
      ai = '<div class="ai-box"><div class="ai-err">' + esc(ann._error) +
        '<button class="btn ghost sm" data-act="ask">다시 시도</button></div></div>';
    } else if (ann.concept) {
      ai = '<div class="ai-box"><div class="ai-head"><span class="badge">' +
        (ann.conceptCached ? '저장된 답변' : 'AI 개념') + '</span><span class="ai-meta">' +
        esc(ann.conceptModel || '') + '</span></div><div class="ans">' + esc(ann.concept) + '</div></div>';
    } else {
      ai = '<div class="ai-box"><div class="ai-empty"><span>' +
        (hasKey ? '이 부분의 개념을 물어볼 수 있어요.' : 'AI 키를 넣으면 칠하자마자 개념이 자동으로 떠요.') +
        '</span><button class="btn primary sm" data-act="' + (hasKey ? 'ask' : 'open-settings') + '">' +
        (hasKey ? '개념 묻기' : 'AI 키 넣기') + '</button></div></div>';
    }

    box.innerHTML =
      '<div class="quote"><b>p.' + ann.page + '</b>' + esc(ann.text || '(글자가 없는 영역)') + '</div>' +
      (ann.img ? '<img class="cropimg" src="' + ann.img + '" alt="칠한 영역">' : '') +
      '<label class="lbl" for="memoInput">메모</label>' +
      '<textarea class="memo" id="memoInput" placeholder="이 부분에 대한 메모를 적어 두세요">' + esc(ann.memo || '') + '</textarea>' +
      ai +
      '<div class="crow">' +
      '<button class="btn ghost sm" data-act="ask">' + (ann.concept ? '개념 다시 묻기' : '개념 묻기') + '</button>' +
      '<button class="btn ghost sm" data-act="copy-q">질문 복사</button>' +
      (ann.concept ? '<button class="btn ghost sm" data-act="copy-a">답변 복사</button>' : '') +
      '<button class="btn ghost sm danger" data-act="del">삭제</button>' +
      '</div>';
  }

  function renderList() {
    var box = $('#tabList');
    if (!box) return;
    if (!S.doc) {
      box.innerHTML = '<div class="list-empty">PDF를 열면 주석이 여기에 모여요.</div>';
      return;
    }
    if (!S.annotations.length) {
      box.innerHTML = '<div class="list-empty">아직 칠한 곳이 없어요. 초록 모드를 켜고 칠해 보세요.</div>';
      return;
    }
    var byPage = {};
    S.annotations.forEach(function (a) {
      if (!byPage[a.page]) byPage[a.page] = [];
      byPage[a.page].push(a);
    });
    var pages = Object.keys(byPage).map(Number).sort(function (a, b) { return a - b; });
    var html = '';
    pages.forEach(function (p) {
      html += '<div class="pg-group"><div class="pg-head">p.' + p + '</div>';
      byPage[p].forEach(function (a) {
        var bits = [];
        if (a.memo) bits.push('메모');
        if (a.concept) bits.push('개념');
        if (!a.text) bits.push('이미지');
        html += '<button class="ann-item' + (a.id === S.activeAnnId ? ' on' : '') + '" data-ann="' + a.id + '" type="button">' +
          '<span class="ann-q">' + esc(a.text || '(글자가 없는 영역)') + '</span>' +
          '<span class="ann-meta">' + (bits.length ? bits.join(', ') : '초록만') + '</span>' +
          '</button>';
      });
      html += '</div>';
    });
    box.innerHTML = html;
  }

  /* ---------------- 내보내기 ---------------- */
  function buildMarkdown() {
    var lines = [];
    lines.push('# PDF 초록 노트: ' + S.docName);
    lines.push('');
    lines.push('주석 ' + S.annotations.length + '개, ' + new Date().toLocaleString('ko-KR'));
    var byPage = {};
    S.annotations.forEach(function (a) {
      if (!byPage[a.page]) byPage[a.page] = [];
      byPage[a.page].push(a);
    });
    Object.keys(byPage).map(Number).sort(function (a, b) { return a - b; }).forEach(function (p) {
      lines.push('');
      lines.push('## p.' + p);
      byPage[p].forEach(function (a) {
        lines.push('');
        lines.push('> ' + (a.text || '(글자가 없는 영역)').replace(/\n/g, '\n> '));
        if (a.memo) { lines.push(''); lines.push('메모: ' + a.memo); }
        if (a.concept) { lines.push(''); lines.push('개념:'); lines.push(a.concept); }
      });
    });
    lines.push('');
    return lines.join('\n');
  }

  function buildJson() {
    return {
      name: S.docName,
      size: S.docSize,
      exportedAt: new Date().toISOString(),
      annotations: S.annotations.map(function (a) {
        return { page: a.page, rects: a.rects, text: a.text, memo: a.memo, concept: a.concept, conceptAt: a.conceptAt, createdAt: a.createdAt };
      })
    };
  }

  function safeBase() {
    return (S.docName || 'PDF').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  }

  function openExport() {
    if (!S.doc) { toast('먼저 PDF를 열어 주세요'); return; }
    var bg = openModal(
      '<div class="sheet-h"><h2>내보내기</h2><button class="iconbtn" data-close>✕</button></div>' +
      '<p class="hint">' + esc(S.docName) + ' 주석 ' + S.annotations.length + '개</p>' +
      '<div class="stack">' +
      '<button class="btn" data-ex="copy-md">마크다운 복사</button>' +
      '<button class="btn" data-ex="dl-md">마크다운 파일로 저장</button>' +
      '<button class="btn" data-ex="dl-json">JSON 파일로 저장</button>' +
      '<button class="btn danger" data-ex="clear">이 문서 주석 모두 지우기</button>' +
      '</div>' +
      '<p class="hint">마크다운을 복사해 노션에 붙이면 페이지별로 정리돼요.</p>'
    );
    bg.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ex]');
      if (!b) return;
      var act = b.dataset.ex;
      if (act === 'copy-md') copyText(buildMarkdown(), '마크다운을 복사했어요');
      else if (act === 'dl-md') downloadFile('PDF초록노트_' + safeBase() + '.md', buildMarkdown(), 'text/markdown');
      else if (act === 'dl-json') downloadFile('PDF초록노트_' + safeBase() + '.json', JSON.stringify(buildJson(), null, 2), 'application/json');
      else if (act === 'clear') {
        if (!S.annotations.length) { toast('지울 주석이 없어요'); return; }
        if (confirmAsk('이 문서의 주석 ' + S.annotations.length + '개를 모두 지울까요?')) {
          S.annotations = [];
          S.activeAnnId = '';
          saveDoc();
          drawHighlights();
          updateCounts();
          renderList();
          renderConcept();
          closeModal();
          toast('주석을 지웠어요');
        }
      }
    });
  }

  /* ---------------- 모달 ---------------- */
  function openModal(html) {
    var root = $('#modalRoot');
    root.innerHTML = '<div class="modal-bg"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
    var bg = $('.modal-bg', root);
    bg.addEventListener('click', function (e) { if (e.target === bg) closeModal(); });
    $$('[data-close]', bg).forEach(function (b) { b.addEventListener('click', closeModal); });
    return bg;
  }
  function closeModal() { $('#modalRoot').innerHTML = ''; }

  function openSettings() {
    var s = S.settings;
    var provider = s.provider;
    var bg = openModal(
      '<div class="sheet-h"><h2>AI 설정</h2><button class="iconbtn" data-close>✕</button></div>' +
      '<div class="field">' +
      '<label class="lbl">AI 제공자</label>' +
      '<div class="seg" id="segProvider">' +
      '<button type="button" data-v="gemini" class="' + (provider === 'gemini' ? 'on' : '') + '">Gemini</button>' +
      '<button type="button" data-v="openai" class="' + (provider === 'openai' ? 'on' : '') + '">OpenAI</button>' +
      '</div>' +
      '</div>' +
      '<div class="field">' +
      '<label class="lbl" for="setKey">API 키</label>' +
      '<div class="keyrow"><input id="setKey" type="password" autocomplete="off" spellcheck="false" placeholder="' +
      (provider === 'openai' ? 'sk-...' : 'AIza...') + '" value="' + esc(s.key) + '">' +
      '<button class="btn ghost sm" id="btnShowKey" type="button">보기</button></div>' +
      '<p class="hint">키는 이 기기 브라우저에만 저장되고, 개념을 물을 때만 해당 AI 회사로 보내요. 공개 주소라 브라우저를 같이 쓰는 사람은 볼 수 있어요.</p>' +
      '</div>' +
      '<div class="field">' +
      '<label class="lbl" for="setModel">모델</label>' +
      '<input id="setModel" type="text" autocomplete="off" spellcheck="false" value="' + esc(s.model) + '" placeholder="' + defaultModel(provider) + '">' +
      '<p class="hint" id="modelHint">' + modelHint(provider) + '</p>' +
      '</div>' +
      '<label class="chk"><input type="checkbox" id="setAuto"' + (s.auto ? ' checked' : '') + '> 하이라이트하면 자동으로 개념 묻기</label>' +
      '<div class="sheet-actions"><button class="btn primary" id="btnSaveSettings">저장</button><button class="btn ghost" id="btnClearKey">키 삭제</button></div>' +
      '<p class="hint">키 발급: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a> 또는 <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">OpenAI</a></p>'
    );

    $$('#segProvider button', bg).forEach(function (b) {
      b.addEventListener('click', function () {
        provider = b.dataset.v;
        $$('#segProvider button', bg).forEach(function (x) { x.classList.toggle('on', x.dataset.v === provider); });
        var mi = $('#setModel', bg);
        var cur = mi.value.trim();
        if (!cur || cur === defaultModel('gemini') || cur === defaultModel('openai')) mi.value = '';
        mi.placeholder = defaultModel(provider);
        $('#setKey', bg).placeholder = provider === 'openai' ? 'sk-...' : 'AIza...';
        $('#modelHint', bg).textContent = modelHint(provider);
      });
    });

    var keyInput = $('#setKey', bg);
    $('#btnShowKey', bg).addEventListener('click', function () {
      var isPw = keyInput.type === 'password';
      keyInput.type = isPw ? 'text' : 'password';
      this.textContent = isPw ? '가리기' : '보기';
    });

    $('#btnSaveSettings', bg).addEventListener('click', function () {
      var key = keyInput.value.trim();
      var model = $('#setModel', bg).value.trim();
      S.settings = {
        provider: provider,
        key: key,
        model: model || defaultModel(provider),
        auto: $('#setAuto', bg).checked
      };
      saveSettings();
      closeModal();
      toast(key ? 'AI 설정을 저장했어요' : '설정을 저장했어요. 키가 없으면 질문 복사로 쓸 수 있어요');
      renderConcept();
      var ann = activeAnn();
      if (ann && key && S.settings.auto && !ann.concept && !ann._loading) askAI(ann);
    });

    $('#btnClearKey', bg).addEventListener('click', function () {
      keyInput.value = '';
      S.settings.key = '';
      saveSettings();
      toast('키를 지웠어요');
      renderConcept();
    });
  }

  /* ---------------- 모드 / 이동 ---------------- */
  function setMode(m) {
    S.mode = m;
    document.body.classList.toggle('hl-mode', m === 'hl');
    var b = $('#btnMode');
    if (b) {
      b.classList.toggle('on', m === 'hl');
      b.setAttribute('aria-pressed', m === 'hl' ? 'true' : 'false');
    }
    if (!activeAnn()) renderConcept();
    if (m === 'hl' && !S.hintShown) {
      S.hintShown = true;
      toast('끌어서 칠하거나, 글자를 톡 누르면 그 줄이 칠해져요');
    }
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bind() {
    $('#btnOpen').addEventListener('click', function () { $('#fileInput').click(); });
    $('#btnOpen2').addEventListener('click', function () { $('#fileInput').click(); });
    $('#fileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) openFile(f);
    });

    $('#btnMode').addEventListener('click', function () { setMode(S.mode === 'hl' ? 'view' : 'hl'); });
    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnExport').addEventListener('click', openExport);

    $('#btnPanel').addEventListener('click', function () {
      if (window.innerWidth >= 900) { setPanelTab('list'); openPanel('list'); }
      else if ($('#panel').classList.contains('open')) closePanel();
      else openPanel('list');
    });
    $('#btnPanelClose').addEventListener('click', closePanel);
    $$('.ptab').forEach(function (b) {
      b.addEventListener('click', function () { setPanelTab(b.dataset.tab); });
    });

    $('#btnPrev').addEventListener('click', function () { goPage(S.pageNum - 1); });
    $('#btnNext').addEventListener('click', function () { goPage(S.pageNum + 1); });
    $('#btnZoomIn').addEventListener('click', function () { setZoom(S.zoom * 1.25); });
    $('#btnZoomOut').addEventListener('click', function () { setZoom(S.zoom / 1.25); });
    $('#pageInput').addEventListener('change', function () {
      var n = parseInt(this.value, 10);
      if (!isNaN(n)) goPage(n);
      else updateNav();
    });
    $('#pageInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { this.blur(); }
    });

    var wrap = $('#pageWrap');
    wrap.addEventListener('pointerdown', onPointerDown);
    wrap.addEventListener('pointermove', onPointerMove);
    wrap.addEventListener('pointerup', onPointerUp);
    wrap.addEventListener('pointercancel', onPointerUp);

    $('#hlLayer').addEventListener('click', function (e) {
      if (S.mode === 'hl') return;
      var el = e.target.closest('.hl');
      if (!el) return;
      selectAnn(el.dataset.id, { jump: false });
    });

    $('#panel').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.dataset.act;
      var ann = activeAnn();
      if (act === 'toggle-hl') setMode(S.mode === 'hl' ? 'view' : 'hl');
      else if (act === 'open-settings') openSettings();
      else if (act === 'ask') { if (ann) askAI(ann); }
      else if (act === 'copy-q') { if (ann) copyText(questionText(ann), '질문을 복사했어요. 로또에게 붙여 주세요'); }
      else if (act === 'copy-a') { if (ann && ann.concept) copyText(ann.concept, '답변을 복사했어요'); }
      else if (act === 'del') {
        if (!ann) return;
        if (confirmAsk('이 초록과 메모를 지울까요?')) {
          S.annotations = S.annotations.filter(function (a) { return a.id !== ann.id; });
          if (S.activeAnnId === ann.id) S.activeAnnId = '';
          saveDoc();
          drawHighlights();
          updateCounts();
          renderList();
          renderConcept();
          toast('지웠어요');
        }
      }
    });

    $('#tabConcept').addEventListener('input', function (e) {
      if (e.target && e.target.id === 'memoInput') {
        var ann = activeAnn();
        if (!ann) return;
        ann.memo = e.target.value;
        saveSoon();
        renderList();
      }
    });

    $('#tabList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-ann]');
      if (b) selectAnn(b.dataset.ann, { jump: true });
    });

    // 드래그 앤 드롭
    var viewer = $('#viewer');
    ['dragenter', 'dragover'].forEach(function (ev) {
      viewer.addEventListener(ev, function (e) {
        if (!e.dataTransfer) return;
        e.preventDefault();
        viewer.classList.add('dragover');
      });
    });
    viewer.addEventListener('dragleave', function (e) {
      if (e.target === viewer) viewer.classList.remove('dragover');
    });
    viewer.addEventListener('drop', function (e) {
      e.preventDefault();
      viewer.classList.remove('dragover');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) openFile(f);
    });

    document.addEventListener('keydown', function (e) {
      if ($('#modalRoot').innerHTML) { if (e.key === 'Escape') closeModal(); return; }
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (!S.doc) return;
      if (e.key === 'ArrowLeft') goPage(S.pageNum - 1);
      else if (e.key === 'ArrowRight') goPage(S.pageNum + 1);
      else if (e.key === 'h' || e.key === 'H') setMode(S.mode === 'hl' ? 'view' : 'hl');
    });

    window.addEventListener('resize', function () {
      if (!S.doc) return;
      clearTimeout(S.resizeTimer);
      S.resizeTimer = setTimeout(function () {
        if (!S.doc) return;
        if (Math.abs($('#viewer').clientWidth - S.viewerW) > 4) renderPage(S.pageNum);
      }, 240);
    });

    window.addEventListener('beforeunload', function () {
      clearTimeout(S.memoTimer);
      saveDoc();
    });

    setInterval(function () {
      if (S.doc) { clearTimeout(S.memoTimer); saveDoc(); }
    }, 30000);
  }

  function setZoom(z) {
    z = Math.max(0.4, Math.min(4, z));
    if (Math.abs(z - 1) < 0.01) z = 1;
    S.zoom = z;
    updateNav();
    if (S.doc) renderPage(S.pageNum);
  }

  /* ---------------- 시작 ---------------- */
  function init() {
    loadSettings();
    if (!window.pdfjsLib) {
      showErr('PDF 엔진을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.');
    } else {
      try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = CDN + 'build/pdf.worker.min.js'; } catch (e) {}
    }
    bind();
    renderRecent();
    renderList();
    renderConcept();
    updateNav();
    if (/[?&]debug=1/.test(location.search)) {
      window.__pdf = S;
      window.__pdfTest = {
        itemsInRect: function (r) { return itemsInRect(r).map(function (i) { return i.str; }); },
        joinItems: joinItems,
        normRect: normRect,
        lineItemsAt: function (x, y) { var l = lineItemsAt({ x: x, y: y }); return l ? l.map(function (i) { return i.str; }) : null; }
      };
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
