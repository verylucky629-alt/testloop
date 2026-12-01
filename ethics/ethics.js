/* 의료윤리 56문항 퀴즈 */
(function () {
  'use strict';

  var DATA = window.ETHICS_QUIZ;
  var app = document.getElementById('app');
  var toastRoot = document.getElementById('toast-root');
  var ICON = {
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M6.5 15H5.5A1.5 1.5 0 0 1 4 13.5v-8A1.5 1.5 0 0 1 5.5 4h8A1.5 1.5 0 0 1 15 5.5v1"/></svg>'
  };

  if (!DATA) {
    app.innerHTML = '<div style="padding:48px 24px;text-align:center;font-weight:700">문항 데이터를 불러오지 못했어요. 새로고침해 주세요.</div>';
    return;
  }

  /* ---------- 데이터 준비 ---------- */
  var ALL = [];
  var byId = {};
  DATA.days.forEach(function (d) {
    d.questions.forEach(function (q) {
      q.day = d.day;
      q.dayTitle = d.title;
      ALL.push(q);
      byId[q.id] = q;
    });
  });

  var MODES = DATA.days.map(function (d) {
    return {
      key: 'd' + d.day,
      short: 'Day ' + d.day,
      title: d.title,
      date: d.date,
      ids: d.questions.map(function (q) { return q.id; })
    };
  });

  var TYPE_LABEL = { mc: '객관식', short: '단답형', essay: '서술형' };

  /* ---------- 저장 ---------- */
  var LS_KEY = 'ethics-quiz-v1';
  var store = loadStore();

  function loadStore() {
    try {
      var s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (s && typeof s === 'object') return { q: s.q || {}, last: s.last || {} };
    } catch (e) { /* 무시 */ }
    return { q: {}, last: {} };
  }
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (e) { /* 저장 불가 시 무시 */ }
  }
  function rec(id) { return store.q[id] || {}; }
  function setRec(id, patch) {
    var next = Object.assign({}, store.q[id], patch);
    store.q[id] = next;
    save();
  }

  /* ---------- 도우미 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function trunc(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }
  function allIds() { return ALL.map(function (q) { return q.id; }); }

  function reviewIds() {
    return ALL.filter(function (q) {
      var r = rec(q.id);
      return r.review === true || r.st === 'wrong';
    }).map(function (q) { return q.id; });
  }

  function modeById(mid) {
    if (mid === 'all') return { key: 'all', short: '전체', title: '', ids: allIds() };
    if (mid === 'review') return { key: 'review', short: '오답·다시 보기', title: '모아풀기', ids: reviewIds() };
    for (var i = 0; i < MODES.length; i++) if (MODES[i].key === mid) return MODES[i];
    return MODES[0];
  }

  function statsFor(ids) {
    var right = 0, wrong = 0, rev = 0, unans = 0;
    ids.forEach(function (id) {
      var r = rec(id);
      if (r.st === 'right') right++;
      else if (r.st === 'wrong') wrong++;
      else unans++;
      if (r.review) rev++;
    });
    return {
      total: ids.length, right: right, wrong: wrong, rev: rev, unans: unans,
      answered: ids.length - unans,
      pct: ids.length ? Math.round(((ids.length - unans) / ids.length) * 100) : 0
    };
  }

  function modeLabel(m) { return m.short + (m.title ? ' ' + m.title : ''); }

  function dday() {
    var ex = new Date(DATA.exam.datetime);
    var now = new Date();
    var e = Date.UTC(ex.getFullYear(), ex.getMonth(), ex.getDate());
    var n = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    var d = Math.round((e - n) / 86400000);
    if (d > 0) return 'D-' + d;
    if (d === 0) return 'D-DAY';
    return 'D+' + (-d);
  }

  function examDateText() {
    var ex = new Date(DATA.exam.datetime);
    var mm = ex.getMonth() + 1, dd = ex.getDate();
    var hh = ex.getHours(), mi = ex.getMinutes();
    return ex.getFullYear() + '. ' + mm + '. ' + dd + '. ' + (hh < 10 ? '0' + hh : hh) + ':' + (mi < 10 ? '0' + mi : mi);
  }

  /* ---------- 화면 상태 ---------- */
  var view = { name: 'home' };

  function startMode(mid) {
    var m = modeById(mid);
    if (!m.ids.length) { toast('모아풀 문항이 없어요.'); return; }
    var idx = 0;
    if (mid !== 'review') {
      var last = store.last[mid];
      if (typeof last === 'number' && last >= 0 && last < m.ids.length) idx = last;
    }
    view = { name: 'quiz', mid: mid, ids: m.ids.slice(), idx: idx };
    render(true);
  }

  /* ---------- 홈 ---------- */
  function homeHTML() {
    var s = statsFor(allIds());
    var okW = s.right ? (s.right / s.total) * 100 : 0;
    var badW = s.wrong ? (s.wrong / s.total) * 100 : 0;
    var revOnly = Math.max(0, s.rev - countReviewAlsoWrong());
    var revW = revOnly ? (revOnly / s.total) * 100 : 0;

    var dayCards = MODES.map(function (m) {
      var d = statsFor(m.ids);
      var isDone = d.answered === d.total;
      return '' +
        '<button class="day-card' + (isDone ? ' done' : '') + '" data-act="start" data-mode="' + m.key + '">' +
          '<span class="day-num">D<b>' + (m.key.slice(1)) + '</b></span>' +
          '<span class="day-body">' +
            '<span class="day-title">' + esc(m.title) + '</span>' +
            '<span class="day-sub">' + m.ids.length + '문항' + (d.wrong ? ' · 틀림 ' + d.wrong : '') + (d.rev ? ' · 다시 보기 ' + d.rev : '') + '</span>' +
          '</span>' +
          '<span class="day-right">' +
            '<span class="day-count">' + d.answered + '/' + d.total + '</span>' +
            '<span class="mini-bar"><i style="width:' + d.pct + '%"></i></span>' +
          '</span>' +
          '<span class="chev">›</span>' +
        '</button>';
    }).join('');

    var reviewCount = reviewIds().length;

    return '' +
      '<div class="topbar">' +
        '<a class="tb-back" href="../">‹ 문제 트레이너</a>' +
        '<div class="grow"></div>' +
        copyBtn('home-copy') +
      '</div>' +
      '<div class="hero">' +
        '<span class="hero-eyebrow">의료윤리 과정형성평가</span>' +
        '<h1>⚖️ 의료윤리 56문항</h1>' +
        '<p>' + examDateText() + ' 시험 <span class="dday">' + dday() + '</span> · 2020·2021·2022·2025 기출 정답 기준</p>' +
      '</div>' +

      '<div class="sum-card">' +
        '<div class="sum-row">' +
          '<div class="r"><b>' + s.right + '</b><span>정답</span></div>' +
          '<div class="w"><b>' + s.wrong + '</b><span>틀림</span></div>' +
          '<div class="v"><b>' + s.rev + '</b><span>다시 보기</span></div>' +
          '<div><b>' + s.unans + '</b><span>미풀이</span></div>' +
        '</div>' +
        '<div class="bar">' +
          '<span class="seg-ok" style="width:' + okW + '%"></span>' +
          '<span class="seg-bad" style="width:' + badW + '%"></span>' +
          '<span class="seg-rev" style="width:' + revW + '%"></span>' +
        '</div>' +
        '<div class="sum-foot">56문항 중 ' + s.answered + '문항 풀이 (' + s.pct + '%)</div>' +
      '</div>' +

      '<div class="sec">일차별 학습 <small>시험까지 하루 한 세트</small></div>' +
      dayCards +

      '<div class="sec">전체 <small>한 번에 돌리기</small></div>' +
      '<button class="wide-btn primary" data-act="start" data-mode="all">전체 56문항 풀기 <small>' + statsFor(allIds()).answered + '/' + ALL.length + '</small></button>' +
      '<button class="wide-btn star" data-act="start" data-mode="review"' + (reviewCount ? '' : ' disabled') + '>오답·다시 보기 모아풀기 <small>' + reviewCount + '문항</small></button>' +
      '<button class="wide-btn soft" data-act="copy" data-scope="home">' + ICON.copy + ' 로또에게 결과 보내기</button>' +

      '<div class="foot-row">' +
        '<button class="link-btn" data-act="reset">진도·오답 기록 초기화</button>' +
        '<span style="font-size:11.5px;color:var(--muted);font-weight:650">기록은 이 기기에만 저장돼요</span>' +
      '</div>' +
      '<div class="home-foot">객관식은 선지를 누르면 바로 정답·해설이 뜨고, 단답형·서술형은 모범답안을 보고 [맞았음] 또는 [틀렸음]을 직접 고르면 돼요. 헷갈린 문항은 [다시 보기]로 모아 둘 수 있어요.</div>';
  }

  function countReviewAlsoWrong() {
    return ALL.filter(function (q) { var r = rec(q.id); return r.review && r.st === 'wrong'; }).length;
  }

  function copyBtn() {
    return '<button class="tb-btn" data-act="copy" data-scope="view" aria-label="결과 복사">' + ICON.copy + '결과 복사</button>';
  }

  /* ---------- 문제 ---------- */
  function quizHTML() {
    var m = modeById(view.mid);
    var ids = view.ids;
    var idx = Math.min(view.idx, ids.length - 1);
    var q = byId[ids[idx]];
    if (!q) { view = { name: 'home' }; return homeHTML(); }
    var r = rec(q.id);
    var answered = r.st === 'right' || r.st === 'wrong';
    var isLast = idx === ids.length - 1;
    var prog = Math.round(((idx + 1) / ids.length) * 100);

    return '' +
      '<div class="topbar">' +
        '<button class="tb-back" data-act="home">‹ 홈</button>' +
        '<div class="grow"><div class="tb-title">' + esc(m.short) + '<small>' + (idx + 1) + '/' + ids.length + '</small></div></div>' +
        copyBtn() +
      '</div>' +
      '<div class="progress"><i style="width:' + prog + '%"></i></div>' +
      '<div class="q-wrap"><div class="card">' +
        '<div class="q-meta">' +
          '<span class="badge ' + q.type + '">' + TYPE_LABEL[q.type] + '</span>' +
          '<span class="axis">' + esc(q.axis) + '</span>' +
          '<span class="src">' + esc(q.source) + '</span>' +
        '</div>' +
        '<div class="q-meta" style="margin-top:-4px">' +
          '<button class="review-btn' + (r.review ? ' on' : '') + '" data-act="toggle-review">' + (r.review ? '★ 다시 보기 등록됨' : '☆ 다시 보기') + '</button>' +
          (answered ? '<button class="review-btn" data-act="retry">↻ 다시 풀기</button>' : '') +
          (answered ? '<span class="badge ' + (r.st === 'right' ? 'mc' : 'short') + '" style="' + (r.st === 'right' ? 'background:var(--ok-weak);color:var(--ok)' : 'background:var(--bad-weak);color:var(--bad)') + '">' + (r.st === 'right' ? '맞음' : '틀림') + '</span>' : '') +
          '<span style="margin-left:auto;font-size:11.5px;font-weight:750;color:var(--muted)">' + esc(m.short) + ' ' + (idx + 1) + '번째</span>' +
        '</div>' +
        '<div class="q-text">' + esc(q.question) + '</div>' +
        questionBodyHTML(q, r) +
      '</div></div>' +

      '<div class="nav-row">' +
        '<button class="nb" data-act="prev"' + (idx === 0 ? ' disabled' : '') + '>이전</button>' +
        '<button class="nb ' + (isLast ? 'next-done' : 'primary') + '" data-act="next">' + (isLast ? '결과 보기' : '다음') + '</button>' +
      '</div>' +
      '<div class="jump"><button data-act="result">여기까지 결과 보기</button></div>';
  }

  function questionBodyHTML(q, r) {
    if (q.type === 'mc') return mcHTML(q, r);
    return selfAnswerHTML(q, r);
  }

  function mcHTML(q, r) {
    var ans = Number(q.answer);
    var picked = typeof r.picked === 'number' ? r.picked : null;
    var done = picked !== null;

    var choices = q.choices.map(function (c, i) {
      var n = i + 1;
      var cls = 'choice';
      var mark = '';
      if (done) {
        if (n === ans) { cls += ' correct'; mark = '✓'; }
        else if (n === picked) { cls += ' wrong'; mark = '✕'; }
        else cls += ' dim';
      }
      return '<button class="' + cls + '"' + (done ? ' disabled' : '') + ' data-act="pick" data-n="' + n + '">' +
        '<span class="num">' + n + '</span>' +
        '<span class="txt">' + esc(c) + '</span>' +
        (mark ? '<span class="mark">' + mark + '</span>' : '') +
        '</button>';
    }).join('');

    var fb = '';
    if (done) {
      fb = picked === ans
        ? '<div class="feedback ok">✓ 정답이에요</div>'
        : '<div class="feedback bad">✕ 틀렸어요. 정답은 ' + ans + '번</div>';
    }

    var explain = done
      ? '<div class="explain"><span class="ans-chip">정답 ' + ans + '번</span><h4>해설</h4><p>' + esc(q.explain) + '</p></div>'
      : '';

    return '<div class="choices">' + choices + '</div>' + fb + explain;
  }

  function selfAnswerHTML(q, r) {
    var revealed = !!r.revealed;
    var text = r.text || '';
    var graded = r.st === 'right' || r.st === 'wrong';

    var input = '<div class="answer-area">' +
      '<textarea data-input="text" placeholder="' + (q.type === 'essay' ? '서술형 답안을 여기에 쓰세요. 핵심 키워드를 문장으로 이어 쓰면 좋아요.' : '답을 입력하세요.') + '" enterkeyhint="done">' + esc(text) + '</textarea>' +
      (revealed ? '' : '<button class="check-btn" data-act="reveal">정답 확인</button>') +
      '</div>';

    var model = '';
    if (revealed) {
      model = '<div class="model-answer">' +
        '<h4>모범답안</h4><p>' + esc(q.answer) + '</p>' +
        (text.trim() ? '<div class="my-answer"><h4>내가 쓴 답</h4><p>' + esc(text) + '</p></div>' : '') +
        '</div>' +
        '<div class="self-row">' +
          '<button class="ok' + (r.st === 'right' ? ' on' : '') + '" data-act="self" data-v="right">맞았음</button>' +
          '<button class="bad' + (r.st === 'wrong' ? ' on' : '') + '" data-act="self" data-v="wrong">틀렸음, 다시 보기</button>' +
        '</div>' +
        (graded ? '<div class="self-note">' + (r.st === 'right' ? '맞음으로 기록했어요. 바꾸려면 다시 눌러요.' : '틀린 문항으로 기록하고 다시 보기에 담았어요.') + '</div>' : '<div class="self-note">모범답안과 비교해 직접 골라 주세요.</div>');
    }

    var explain = (revealed || graded)
      ? '<div class="explain"><h4>해설</h4><p>' + esc(q.explain) + '</p></div>'
      : '';

    return input + model + explain;
  }

  /* ---------- 결과 ---------- */
  function resultHTML() {
    var m = modeById(view.mid);
    var ids = view.ids;
    var s = statsFor(ids);
    var pct = s.total ? Math.round((s.right / s.total) * 100) : 0;
    var wrong = ids.filter(function (id) { return rec(id).st === 'wrong'; });
    var rev = ids.filter(function (id) { return rec(id).review; });

    /* 축별 */
    var axisMap = {};
    ids.forEach(function (id) {
      var q = byId[id], r = rec(id);
      if (!axisMap[q.axis]) axisMap[q.axis] = { a: 0, r: 0 };
      if (r.st === 'right' || r.st === 'wrong') {
        axisMap[q.axis].a++;
        if (r.st === 'right') axisMap[q.axis].r++;
      }
    });
    var axisRows = DATA.axes.filter(function (ax) { return axisMap[ax]; }).map(function (ax) {
      var d = axisMap[ax];
      var p = d.a ? Math.round((d.r / d.a) * 100) : 0;
      return '<div class="axis-row' + (d.a && p < 60 ? ' low' : '') + '">' +
        '<span class="an">' + esc(ax) + '</span>' +
        '<span class="ab"><i style="width:' + p + '%"></i></span>' +
        '<span class="av">' + (d.a ? d.r + '/' + d.a : '–') + '</span>' +
        '</div>';
    }).join('');

    var wrongHTML = wrong.length
      ? '<div class="sec">틀린 문항 <small>누르면 그 문제로 가요</small></div><div class="wrong-list">' +
        wrong.map(function (id) {
          var q = byId[id], r = rec(id);
          var detail;
          if (q.type === 'mc') {
            detail = '내 답 ' + (r.picked ? r.picked + '번' : '미선택') + ' · 정답 ' + q.answer + '번 · ' + esc(trunc(q.choices[Number(q.answer) - 1], 34));
          } else {
            detail = '주관식 자가채점 틀림 · ' + esc(trunc(q.answer, 40));
          }
          return '<button class="wrong-item" data-act="goto" data-id="' + id + '">' +
            '<span class="wn">' + id + '</span>' +
            '<span class="wb"><span class="wt">' + esc(trunc(q.question, 70)) + '</span><span class="wd">' + detail + '</span></span>' +
            '<span class="wc">›</span>' +
            '</button>';
        }).join('') + '</div>'
      : '<div class="empty-note">틀린 문항이 없어요. 이대로면 좋겠네요.</div>';

    var revHTML = rev.length
      ? '<div class="sec">다시 보기 <small>' + rev.length + '문항</small></div><div class="chips">' +
        rev.map(function (id) { return '<button class="chip" data-act="goto" data-id="' + id + '">' + id + '</button>'; }).join('') +
        '</div>'
      : '';

    return '' +
      '<div class="topbar">' +
        '<button class="tb-back" data-act="back-quiz">‹ 문제로</button>' +
        '<div class="grow"><div class="tb-title">결과<small>' + esc(m.short) + '</small></div></div>' +
        copyBtn() +
      '</div>' +

      '<div class="result-hero' + (s.wrong === 0 && s.unans === 0 && s.total ? ' perfect' : '') + '">' +
        '<div class="mode-name">' + esc(modeLabel(m)) + ' · ' + s.total + '문항</div>' +
        '<div class="score">' + s.right + '<small> / ' + s.total + '</small></div>' +
        '<div class="pct">' + pct + '%</div>' +
        '<div class="meta">' + s.answered + '문항 풀이 · 틀림 ' + s.wrong + ' · 미응답 ' + s.unans + ' · 다시 보기 ' + s.rev + '</div>' +
      '</div>' +

      (axisRows ? '<div class="axis-table">' + axisRows + '</div>' : '') +

      '<div style="height:14px"></div>' +
      wrongHTML + revHTML +

      '<div style="height:16px"></div>' +
      '<button class="wide-btn primary" data-act="copy" data-scope="view">' + ICON.copy + ' 로또에게 결과 보내기 (복사)</button>' +
      '<button class="wide-btn star" data-act="start" data-mode="review">오답·다시 보기 모아풀기</button>' +
      '<button class="wide-btn" data-act="home">홈으로</button>';
  }

  /* ---------- 복사 ---------- */
  function wrongLine(id) {
    var q = byId[id], r = rec(id);
    if (q.type === 'mc') {
      var mine = typeof r.picked === 'number'
        ? r.picked + '번 "' + trunc(q.choices[r.picked - 1], 32) + '"'
        : '미선택';
      return '- ' + id + ' [' + q.axis + '] 내 답 ' + mine + ', 정답 ' + q.answer + '번 "' + trunc(q.choices[Number(q.answer) - 1], 32) + '"';
    }
    var myText = (r.text || '').trim() ? '내 답 "' + trunc(r.text, 70) + '"' : '내 답 없음';
    return '- ' + id + ' [' + q.axis + '] 주관식 자가채점 틀림, ' + myText + ', 모범답안 "' + trunc(q.answer, 90) + '"';
  }

  function summaryText(mid, ids) {
    var m = modeById(mid);
    var s = statsFor(ids);
    var pct = s.total ? Math.round((s.right / s.total) * 100) : 0;
    var wrong = ids.filter(function (id) { return rec(id).st === 'wrong'; });
    var rev = ids.filter(function (id) { return rec(id).review; });
    var lines = [];

    if (mid === 'home') {
      var a = statsFor(allIds());
      var apct = Math.round((a.right / a.total) * 100);
      lines.push('[의료윤리 56문항] 전체 진도');
      lines.push('맞음 ' + a.right + ', 틀림 ' + a.wrong + ', 미풀이 ' + a.unans + ', 다시 보기 ' + a.rev + ' (56문항 중 ' + a.answered + '문항 풀이)');
      lines.push('정답률 ' + apct + '% (맞음 ' + a.right + '/' + a.answered + ' 풀이)');
      if (wrong.length) {
        lines.push('틀린 문항 ' + wrong.length + '개');
        wrong.forEach(function (id) { lines.push(wrongLine(id)); });
      }
      if (rev.length) lines.push('다시 보기 ' + rev.length + '개: ' + rev.join(', '));
      lines.push('시험 ' + examDateText() + ' ' + dday());
      return lines.join('\n');
    }

    lines.push('[의료윤리 퀴즈 결과]');
    lines.push('모드: ' + modeLabel(m) + ' (' + s.total + '문항)');
    lines.push('점수: ' + s.right + '/' + s.total + ' (' + pct + '%)' + (s.unans ? ', 미응답 ' + s.unans : ''));
    if (wrong.length) {
      lines.push('틀린 문항 ' + wrong.length + '개');
      wrong.forEach(function (id) { lines.push(wrongLine(id)); });
    } else {
      lines.push('틀린 문항 없음');
    }
    if (rev.length) lines.push('다시 보기 ' + rev.length + '개: ' + rev.join(', '));

    var allStats = statsFor(allIds());
    lines.push('전체 진도: 56문항 중 ' + allStats.answered + '문항 풀이, 맞음 ' + allStats.right + ', 틀림 ' + allStats.wrong + ', 다시 보기 ' + allStats.rev);
    return lines.join('\n');
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;';
      document.body.appendChild(ta);
      var range = document.createRange();
      range.selectNodeContents(ta);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ta.setSelectionRange(0, text.length);
      ta.focus();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (sel) sel.removeAllRanges();
      return ok;
    } catch (e) { return false; }
  }

  function copyResult(scope, mid, ids) {
    var text = (scope === 'home') ? summaryText('home', allIds()) : summaryText(mid, ids);
    var done = false;
    var finish = function (ok) {
      if (ok) toast('결과를 복사했어요. 로또에게 붙여넣으면 돼요.');
      else openSheet(text);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        finish(true);
      }).catch(function () {
        finish(legacyCopy(text));
      });
    } else {
      finish(legacyCopy(text));
    }
  }

  function openSheet(text) {
    var back = document.createElement('div');
    back.className = 'sheet-back';
    back.innerHTML = '<div class="sheet"><h3>복사할 내용</h3><p>자동 복사가 막혀 있어요. 아래 글자를 길게 눌러 전체 선택 후 복사해 주세요.</p>' +
      '<textarea readonly></textarea><button class="close">닫기</button></div>';
    var ta = back.querySelector('textarea');
    ta.value = text;
    document.body.appendChild(back);
    setTimeout(function () { ta.focus(); ta.select(); }, 60);
    back.addEventListener('click', function (e) {
      if (e.target === back || e.target.classList.contains('close')) document.body.removeChild(back);
    });
  }

  var toastTimer = null;
  function toast(msg) {
    toastRoot.innerHTML = '<div class="toast">' + esc(msg) + '</div>';
    var el = toastRoot.firstChild;
    requestAnimationFrame(function () { el.classList.add('show'); });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () { toastRoot.innerHTML = ''; }, 220);
    }, 2400);
  }

  /* ---------- 렌더 ---------- */
  function render(scrollTop) {
    if (view.name === 'home') app.innerHTML = homeHTML();
    else if (view.name === 'quiz') app.innerHTML = quizHTML();
    else app.innerHTML = resultHTML();
    if (scrollTop) window.scrollTo(0, 0);
  }

  /* ---------- 이벤트 ---------- */
  app.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    var m;

    if (act === 'start') {
      startMode(el.getAttribute('data-mode'));
      return;
    }

    if (act === 'home') {
      view = { name: 'home' };
      render(true);
      return;
    }

    if (act === 'back-quiz') {
      if (view.mid) {
        m = modeById(view.mid);
        view = { name: 'quiz', mid: view.mid, ids: view.ids, idx: Math.min(view.idx || 0, view.ids.length - 1) };
      } else {
        view = { name: 'home' };
      }
      render(true);
      return;
    }

    if (act === 'prev' || act === 'next') {
      var last = view.ids.length - 1;
      if (act === 'prev') {
        view.idx = Math.max(0, view.idx - 1);
        rememberIdx();
        render(true);
      } else if (view.idx >= last) {
        showResult();
      } else {
        view.idx = view.idx + 1;
        rememberIdx();
        render(true);
      }
      return;
    }

    if (act === 'pick') {
      var q = currentQ();
      if (!q || q.type !== 'mc') return;
      var r = rec(q.id);
      if (typeof r.picked === 'number') return;
      var n = Number(el.getAttribute('data-n'));
      var right = String(n) === String(q.answer);
      setRec(q.id, { picked: n, st: right ? 'right' : 'wrong', ts: Date.now() });
      if (!right) { /* 틀린 문항은 자동으로 다시 보기에 담지 않음 (사용자가 고름) */ }
      render(false);
      return;
    }

    if (act === 'reveal') {
      var q2 = currentQ();
      if (!q2) return;
      var ta = app.querySelector('textarea[data-input="text"]');
      if (ta) setRec(q2.id, { text: ta.value });
      setRec(q2.id, { revealed: true });
      render(false);
      return;
    }

    if (act === 'self') {
      var q3 = currentQ();
      if (!q3) return;
      var v = el.getAttribute('data-v');
      var patch = { self: v, st: v === 'right' ? 'right' : 'wrong', ts: Date.now() };
      if (v === 'wrong') patch.review = true;
      setRec(q3.id, patch);
      render(false);
      return;
    }

    if (act === 'toggle-review') {
      var q4 = currentQ();
      if (!q4) return;
      var cur = rec(q4.id).review === true;
      setRec(q4.id, { review: !cur });
      render(false);
      return;
    }

    if (act === 'retry') {
      var q5 = currentQ();
      if (!q5) return;
      var prev = rec(q5.id);
      store.q[q5.id] = { review: prev.review === true, text: prev.text || '' };
      save();
      render(false);
      toast('다시 풀 수 있게 비웠어요.');
      return;
    }

    if (act === 'result') {
      showResult();
      return;
    }

    if (act === 'goto') {
      var id = el.getAttribute('data-id');
      var pos = view.ids.indexOf(id);
      if (pos === -1) {
        var gm = modeById(view.mid);
        view.ids = gm.ids.slice();
        pos = view.ids.indexOf(id);
      }
      if (pos === -1) {
        view.ids = allIds();
        pos = view.ids.indexOf(id);
      }
      view.name = 'quiz';
      view.idx = Math.max(0, pos);
      rememberIdx();
      render(true);
      return;
    }

    if (act === 'copy') {
      var scope = el.getAttribute('data-scope');
      if (scope === 'home') { copyResult('home'); return; }
      if (view.name === 'quiz') {
        copyResult('view', view.mid, view.ids);
      } else if (view.name === 'result') {
        copyResult('view', view.mid, view.ids);
      } else {
        copyResult('home');
      }
      return;
    }

    if (act === 'reset') {
      if (window.confirm('이 기기에 저장된 진도, 오답, 다시 보기 기록을 모두 지울까요? 되돌릴 수 없어요.')) {
        store = { q: {}, last: {} };
        save();
        view = { name: 'home' };
        render(true);
        toast('기록을 지웠어요.');
      }
      return;
    }
  });

  app.addEventListener('input', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-input') === 'text') {
      var q = currentQ();
      if (q) setRec(q.id, { text: t.value });
    }
  });

  function currentQ() {
    if (view.name !== 'quiz') return null;
    return byId[view.ids[view.idx]] || null;
  }

  function rememberIdx() {
    if (view.mid && view.mid !== 'review') {
      store.last[view.mid] = view.idx;
      save();
    }
  }

  function showResult() {
    var m = modeById(view.mid);
    var ids = view.ids.slice();
    view = { name: 'result', mid: view.mid, ids: ids, idx: view.idx || 0 };
    render(true);
  }

  /* ---------- 시작 ---------- */
  render(false);
})();
