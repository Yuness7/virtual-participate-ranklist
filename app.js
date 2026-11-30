/* RankLand VP — 按 srk 数据在本地回放榜单 */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };

  var state = {
    srk: null,
    teams: [],
    problems: [],
    problemColors: [],  // 本题比赛的题目配色（按比赛标识随机）
    allSols: [],      // 全部提交，按时间升序
    filter: 'all',    // all | official | unofficial
    search: '',       // 队伍搜索关键词，命中的置顶
    style: 'icpc',    // 赛制：ccpc（未解锁显示 ?，按解锁顺序）| icpc（按题号）—— 由数据自动判断
    theme: 'light',   // 视觉风格：light | dark
    layout: 'xcpcio', // 布局：xcpcio（字母题号 + 独立学校列）| replay（带圈数字 + 队伍合成一列）
    myTeam: null,     // 我的队伍：{ name, org, cells: [{t, fails}], solved, penalty }
    selected: null,   // 当前展开时间线的队伍 idx
    unlockAt: [],     // 每题解锁时刻（秒）
    duration: 0,      // 秒
    frozenFrom: null, // 封榜起点（秒），null 表示无封榜
    T: 0,
    playing: false,
    speed: 1,
    lastTick: 0,
    lastRenderT: -1,
    lastSubCount: -1,
    rafId: 0
  };

  /* ==================== 工具 ==================== */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* srk 的文本字段可能是多语言对象：{fallback, "zh-CN", "en-US", ...} */
  function textOf(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'object') {
      return v['zh-CN'] || v.zh || v['en-US'] || v.en || v.fallback || '';
    }
    return String(v);
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function toSec(v) {
    if (v == null) return 0;
    if (Array.isArray(v)) {
      var n = Number(v[0]) || 0, u = v[1];
      if (u === 'min') return n * 60;
      if (u === 'h') return n * 3600;
      if (u === 'ms') return Math.floor(n / 1000);
      return n;
    }
    return Number(v) || 0;
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return pad(h) + ':' + pad(m) + ':' + pad(s);
  }

  function toast(msg, isErr) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.className = 'toast'; }, 2800);
  }

  /* 布局切换：经典 / 深色 / 分题榜 / 趋势 */
  function setLayout(l) {
    var next = (l === 'replay' || l === 'perproblem') ? l : 'xcpcio';
    state.layout = next;
    state.theme = (next === 'replay') ? 'dark' : 'light';
    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    document.body.classList.toggle('layout-replay', next === 'replay');
    document.body.classList.toggle('layout-alt', next === 'perproblem');
    document.querySelectorAll('#layout-picker .lp-item').forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-layout') === next);
    });
    try { localStorage.setItem('rlboard.layout', next); } catch (e) {}
    if (state.srk) render(true);
  }

  /* 第 n 题的带圈数字：①..⑳，超出用普通数字 */
  function circled(n) {
    return (n >= 1 && n <= 20) ? String.fromCharCode(0x245F + n) : String(n);
  }

  /* xcpcio 官方气球配色（来源 xcpcio/board-data gen_config.py）
     board.xcpcio.com 用的是不透明实色，这里同样去掉了 alpha */
  /* ==================== 题目配色：每场比赛重新分配 ==================== */
  // 16 个沿色环铺开的色相。用「比赛标识」做种子洗牌 + 最远点贪心，
  // 所以同一场比赛刷新时颜色不变（截图前后一致），不同比赛则完全不同。
  var PROB_HUES = [2, 22, 40, 58, 84, 112, 140, 166, 186, 204, 220, 240, 262, 286, 312, 336];

  function hashStr(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h;
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hueDist(a, b) {
    var d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  function pickHues(n, seed) {
    var L = PROB_HUES.length;
    var rnd = mulberry32(seed);
    var order = [];
    for (var i = 0; i < L; i++) order.push(i);
    for (var k = L - 1; k > 0; k--) {
      var j = Math.floor(rnd() * (k + 1));
      var tmp = order[k]; order[k] = order[j]; order[j] = tmp;
    }
    var picked = [order[0]];
    while (picked.length < n && picked.length < L) {
      var best = -1, bestScore = -1;
      for (var a = 0; a < L; a++) {
        if (picked.indexOf(order[a]) !== -1) continue;
        var d = Infinity;
        for (var b = 0; b < picked.length; b++) {
          var dd = hueDist(PROB_HUES[order[a]], PROB_HUES[picked[b]]);
          if (dd < d) d = dd;
        }
        // 距离上叠 ±25% 抖动：纯最远点会收敛到同一组色，加了抖动才能每场都换
        var score = d * (0.75 + rnd() * 0.5);
        if (score > bestScore) { bestScore = score; best = order[a]; }
      }
      picked.push(best);
    }
    return picked.map(function (i) { return PROB_HUES[i]; });
  }

  function buildProblemColors(n, seed) {
    var hues = pickHues(n, seed), out = [];
    for (var i = 0; i < n; i++) {
      var hue = hues[i % hues.length];
      var vivid = i % 2 === 0;   // 相邻两题一深一浅，多一层区分
      out.push({
        bg: 'hsl(' + hue + ',' + (vivid ? 88 : 66) + '%,' + (vivid ? 87 : 78) + '%)',
        fg: 'hsl(' + hue + ',' + (vivid ? 82 : 72) + '%,' + (vivid ? 29 : 21) + '%)',
        dot: 'hsl(' + hue + ',72%,52%)'
      });
    }
    return out;
  }

  function problemColor(i) {
    var arr = state.problemColors;
    if (arr && arr.length) return arr[i % arr.length];
    return { bg: '#e5e7eb', fg: '#374151', dot: '#9ca3af' };
  }

  /* 判题状态 → 样式类（颜色对齐 xcpcio 的 Status 筛选） */
  function resultClass(r) {
    r = String(r || '').toUpperCase();
    if (r === 'AC' || r === 'FB') return 'ac';   // FB 也是一次通过，统一按 AC 显示
    if (r === 'WA') return 'wa';
    if (r === 'CE') return 'ce';
    if (r === 'MLE') return 'mle';
    if (r === 'TLE') return 'tle';
    if (r === 'RE' || r === 'RTE') return 're';
    if (r === 'PE') return 'pe';
    if (r === 'OLE') return 'ole';
    if (r === 'IE') return 'ie';
    return 'other';
  }

  /* 每题的解锁时刻：CCPC 新赛制下，AC 队数达标的那一刻；都不达标则封榜时解禁 */
  function computeUnlockTimes() {
    var n = state.problems.length;
    var at = [];
    for (var i = 0; i < n; i++) at.push(null);
    if (!state.reveal) {
      return state.problems.map(function () { return 0; });   // ICPC：0 秒即全解锁
    }
    var threshold = Math.min(state.reveal.count, state.reveal.ratio * state.teams.length);
    var seen = [];
    for (var z = 0; z < n; z++) seen.push({});
    var done = 0;
    for (var k = 0; k < state.allSols.length && done < n; k++) {
      var s = state.allSols[k];
      if (s.result !== 'AC' && s.result !== 'FB') continue;
      if (seen[s.pi][s.ti]) continue;
      seen[s.pi][s.ti] = 1;
      var cnt = Object.keys(seen[s.pi]).length;
      if (cnt >= threshold && at[s.pi] === null) {
        at[s.pi] = s.t;
        done++;
      }
    }
    var fallback = state.frozenFrom !== null ? state.frozenFrom : Infinity;
    for (var j = 0; j < n; j++) if (at[j] === null) at[j] = fallback;
    return at;
  }

  /* 题目列的展示顺序：CCPC 按解锁先后追加，ICPC 按题号 */
  function problemOrder() {
    var order = [];
    for (var i = 0; i < state.problems.length; i++) order.push(i);
    if (state.style === 'ccpc') {
      order.sort(function (a, b) {
        var da = state.unlockAt[a], db = state.unlockAt[b];
        if (da !== db) return da - db;
        return a - b;
      });
    }
    return order;
  }

  /* ==================== 数据装载 ==================== */
  function loadData(srk) {
    state.srk = srk;
    var contest = srk.contest || {};

    state.problems = (srk.problems || []).map(function (p) {
      return { alias: textOf(p.alias) || '?', title: textOf(p.title) };
    });

    // 用比赛标识做种子：同一场比赛刷新不变，不同比赛完全不同
    var seedKey = (contest.title || '') + '|' + (contest.startAt || '') + '|' +
      (contest.duration || '') + '|' + state.problems.length;
    state.problemColors = buildProblemColors(state.problems.length, hashStr(seedKey));

    state.duration = toSec(contest.duration) || 0;
    var frozen = toSec(contest.frozenDuration) || 0;
    state.frozenFrom = frozen > 0 ? Math.max(0, state.duration - frozen) : null;

    // 赛制：ICPC 基础规则 + 可能的 CCPC 新赛制（题目按通过数逐步揭晓）
    var sorter = srk.sorter || {};
    var scfg = sorter.config || {};
    state.penaltyPerWrong = scfg.penalty ? Math.round(toSec(scfg.penalty) / 60) : 20;
    state.reveal = null;
    var extList = scfg.extendedAlgorithms || [];
    for (var ei = 0; ei < extList.length; ei++) {
      var alg = String(extList[ei].algorithm || '').toUpperCase();
      if (alg.indexOf('CCPC') === 0) {
        var th = (extList[ei].config || {}).problemRevealAcceptedThreshold || {};
        state.reveal = {
          name: extList[ei].algorithm,
          count: Number(th.count) || 50,
          ratio: Number(th.ratio) || 0.2
        };
        break;
      }
    }
    state.contestType = state.reveal ? state.reveal.name : (sorter.algorithm || 'ICPC');

    // 奖牌比例：series 里的 ratio 是「每段占比」（金 10%、银 20%、铜 30%），需累加
    state.medalRatios = null;
    var series = srk.series || [];
    for (var se = 0; se < series.length; se++) {
      var srule = series[se].rule || {};
      var sopts = srule.options || {};
      if (sopts.ratio && Array.isArray(sopts.ratio.value)) {
        state.medalRatios = sopts.ratio.value.map(Number);
        break;
      }
    }

    state.teams = (srk.rows || []).map(function (row, idx) {
      var u = row.user || {};
      var statuses = (row.statuses || []).map(function (st) {
        if (!st) return [];
        var sols = (st.solutions || []).map(function (s) {
          return { t: toSec(s.time), result: s.result };
        });
        // 有些数据只在 statuses 上给最终结果，没有 solutions
        if (!sols.length && st.result) {
          sols.push({ t: toSec(st.time), result: st.result });
        }
        sols.sort(function (a, b) { return a.t - b.t; });
        return sols;
      });
      return {
        idx: idx,
        id: (u.id != null ? String(u.id) : textOf(u.name)),
        name: textOf(u.name) || '?',
        org: textOf(u.organization),
        official: u.official !== false,
        statuses: statuses
      };
    });

    // 预计算全部提交，按时间升序（供左侧「最近提交」流）
    state.allSols = [];
    for (var ti = 0; ti < state.teams.length; ti++) {
      var sts = state.teams[ti].statuses;
      for (var pi = 0; pi < sts.length; pi++) {
        for (var si = 0; si < sts[pi].length; si++) {
          var so = sts[pi][si];
          state.allSols.push({ t: so.t, ti: ti, pi: pi, result: so.result });
        }
      }
    }
    state.allSols.sort(function (a, b) { return a.t - b.t; });

    // 榜单风格与每题解锁时刻
    state.style = state.reveal ? 'ccpc' : 'icpc';
    state.unlockAt = computeUnlockTimes();

    // 默认布局：CCPC 用回放，ICPC 用 xcpcio（顶部按钮仍可手动切换）
    var dftLayout = state.reveal ? 'replay' : 'xcpcio';
    state.layout = dftLayout;
    state.theme = dftLayout === 'replay' ? 'dark' : 'light';
    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    document.body.classList.toggle('layout-replay', state.layout === 'replay');

    // 全场一血顺序：每题最早的 AC 记为一血，再把所有一血按时间编号
    state.fbOrder = {};
    var fbs = [];
    for (var po = 0; po < state.problems.length; po++) {
      var best = null;
      for (var to = 0; to < state.teams.length; to++) {
        var ss = state.teams[to].statuses[po] || [];
        for (var so = 0; so < ss.length; so++) {
          if (ss[so].result === 'AC' || ss[so].result === 'FB') {
            if (!best || ss[so].t < best.t) best = { ti: to, t: ss[so].t };
            break;
          }
        }
      }
      if (best) fbs.push({ pi: po, ti: best.ti, t: best.t });
    }
    fbs.sort(function (a, b) { return a.t - b.t; });
    for (var fo = 0; fo < fbs.length; fo++) {
      state.fbOrder[fbs[fo].pi + '-' + fbs[fo].ti] = fo + 1;
    }

    // 表头 + 元信息
    $('#meta-title').textContent = textOf(contest.title) || '未命名比赛';
    var subParts = [];
    if (contest.startAt) subParts.push(contest.startAt.replace('T', ' ').slice(0, 19));
    subParts.push(state.teams.length + ' 支队伍');
    subParts.push(state.problems.length + ' 道题');
    if (state.duration) subParts.push('时长 ' + Math.round(state.duration / 60) + ' 分钟');
    if (state.frozenFrom !== null) subParts.push('封榜 ' + Math.round((state.duration - state.frozenFrom) / 60) + ' 分钟');
    $('#meta-sub').textContent = subParts.join(' · ');

    $('#meta').hidden = false;
    $('#board-wrap').hidden = false;
    $('#empty').hidden = true;
    $('#hud').hidden = false;
    $('#side').hidden = false;

    var cntOfficial = state.teams.filter(function (t) { return t.official; }).length;
    document.querySelector('[data-cnt="all"]').textContent = state.teams.length;
    document.querySelector('[data-cnt="official"]').textContent = cntOfficial;
    document.querySelector('[data-cnt="unofficial"]').textContent = state.teams.length - cntOfficial;

    $('#clock-total').textContent = fmtClock(state.duration);
    var seek = $('#seek');
    seek.max = String(Math.max(1, state.duration));
    seek.value = '0';

    state.T = 0;
    state.lastSubCount = -1;
    state.lastRenderT = -1;

    setPlaying(false);
    updateClock();
    render(true);
  }

  function buildHead() {
    var thead = $('#thead');
    var html = '<tr><th style="width:64px">Place</th>' +
      '<th style="width:140px">Organization</th>' +
      '<th>Team</th>' +
      '<th style="width:64px">Solved</th>' +
      '<th style="width:88px">Penalty</th>';
    state.problems.forEach(function (p, i) {
      var pc = problemColor(i);
      html += '<th style="width:46px;background-color:' + pc.bg + ';color:' + pc.fg +
        '" data-pi="' + i + '" title="' + esc(p.alias + ' · ' + p.title) + '">' +
        '<div class="cell"><div>' + esc(p.alias) + '</div>' +
        '<div class="acnum">-</div></div></th>';
    });
    html += '<th style="width:44px">Dirt</th><th style="width:44px">SE</th></tr>';
    thead.innerHTML = html;
  }

  /* ==================== 核心：按时间 T 计算 ==================== */
  function computeAt(T) {
    var res = [];
    var firstAc = {};
    var frozen = state.frozenFrom;
    // 封榜只在比赛进行中有效；拉到终点（T == duration）时解榜，显示最终排名
    var isFrozen = frozen !== null && T > frozen && T < state.duration;
    var baseT = isFrozen ? frozen : T;   // 封榜后榜单冻结在封榜时刻

    // 队伍筛选（只影响榜单显示与排名，不影响 CCPC 揭晓阈值的分母）
    var pool = state.teams;
    if (state.filter === 'official') {
      pool = pool.filter(function (t) { return t.official; });
    } else if (state.filter === 'unofficial') {
      pool = pool.filter(function (t) { return !t.official; });
    }

    for (var i = 0; i < pool.length; i++) {
      var team = pool[i];
      var solved = 0, penalty = 0;
      var cells = [];

      for (var pi = 0; pi < state.problems.length; pi++) {
        var sols = team.statuses[pi] || [];
        var acT = null, fails = 0, lastFailT = 0;
        for (var k = 0; k < sols.length; k++) {
          var s = sols[k];
          if (s.t > baseT) break;
          // FB = First Blood，也是一次通过
          if (s.result === 'AC' || s.result === 'FB') { acT = s.t; break; }
          fails++;
          lastFailT = s.t;
        }

        var cell;
        if (acT !== null) {
          solved++;
          var minute = Math.floor(acT / 60);
          penalty += minute + fails * state.penaltyPerWrong;
          if (firstAc[pi] === undefined || acT < firstAc[pi]) firstAc[pi] = acT;
          cell = { st: 'AC', tries: fails + 1, minute: minute, acT: acT };
        } else if (fails > 0) {
          cell = { st: 'WA', tries: fails, lastT: lastFailT };
        } else {
          cell = { st: 'NONE' };
        }

        // 封榜后的新提交：未 AC 的题显示 "?"，下方带截至当前的提交次数
        if (isFrozen && cell.st !== 'AC') {
          var hasNew = false, totalSubs = 0;
          for (var q = 0; q < sols.length; q++) {
            if (sols[q].t <= T) {
              totalSubs++;
              if (sols[q].t > frozen) hasNew = true;
            }
          }
          if (hasNew) cell = { st: 'FROZEN', tries: totalSubs };
        }
        cells.push(cell);
      }

      // Dirt：总提交里有多少是无效的（含没 AC 的题，不能只算 AC 的）
      var allSubs = 0;
      for (var ci3 = 0; ci3 < cells.length; ci3++) {
        if (cells[ci3].st === 'AC' || cells[ci3].st === 'WA') allSubs += cells[ci3].tries;
      }
      var dirt = (allSubs > 0) ? Math.floor((allSubs - solved) * 100 / allSubs) : 0;

      res.push({ team: team, solved: solved, penalty: penalty, cells: cells, dirt: dirt });
    }

    // 排序：过题多优先，罚时少优先，同分保持原始顺序
    res.sort(function (a, b) {
      if (b.solved !== a.solved) return b.solved - a.solved;
      if (a.penalty !== b.penalty) return a.penalty - b.penalty;
      return a.team.idx - b.team.idx;
    });

    var rank = 0, prevKey = null;
    for (var j = 0; j < res.length; j++) {
      var key = res[j].solved + '|' + res[j].penalty;
      if (j === 0 || key !== prevKey) rank = j + 1;
      prevKey = key;
      res[j].rank = rank;
    }

    // 正式队伍内排名（奖牌划分用；打星队不占名次）
    var oi = 0;
    for (var oj = 0; oj < res.length; oj++) {
      if (res[oj].team.official) {
        oi++;
        res[oj].officialRank = oi;
      } else {
        res[oj].officialRank = null;
      }
    }

    // 每题 AC 队数
    var acCount = new Array(state.problems.length).fill(0);
    for (var ai = 0; ai < res.length; ai++) {
      var rc = res[ai].cells;
      for (var ap = 0; ap < rc.length; ap++) {
        if (rc[ap].st === 'AC') acCount[ap]++;
      }
    }

    // 题目是否已解锁（统一由 unlockAt 决定，ICPC 全部为 0）
    var revealed = [];
    for (var rp = 0; rp < state.problems.length; rp++) {
      revealed[rp] = state.unlockAt[rp] <= T;
    }

    // SE：解出题目的"稀有度"评分（队伍数与全榜通过数的对比）
    var totalN = res.length || 1;
    for (var si2 = 0; si2 < res.length; si2++) {
      var acc = 0, tot = 0;
      for (var sp = 0; sp < res[si2].cells.length; sp++) {
        if (res[si2].cells[sp].st === 'AC') {
          acc++;
          tot += acCount[sp];
        }
      }
      res[si2].se = (acc === 0) ? 0 : Math.round((acc * totalN - tot) / totalN / acc * 100) / 100;
    }

    return { rows: res, firstAc: firstAc, acCount: acCount, revealed: revealed };
  }

  function countSubsAt(T) {
    var c = 0;
    for (var i = 0; i < state.teams.length; i++) {
      var sts = state.teams[i].statuses;
      for (var p = 0; p < sts.length; p++) {
        var sols = sts[p];
        for (var k = 0; k < sols.length; k++) {
          if (sols[k].t <= T) c++;
        }
        if (sols.length && sols[sols.length - 1].t > T) break;
      }
    }
    return c;
  }

  /* ==================== 分题榜（按题目分组，不按队伍排名） ==================== */
  function renderPerProblem(computed, T) {
    var rows = computed.rows;
    var order = problemOrder();
    var parts = [];

    order.forEach(function (pi) {
      var meta = state.problems[pi];
      var isOpen = computed.revealed[pi];
      var pc = problemColor(pi);

      var solvers = [];
      if (isOpen) {
        rows.forEach(function (r) {
          var c = r.cells[pi];
          if (c && c.st === 'AC') solvers.push({ row: r, cell: c });
        });
      }
      solvers.sort(function (a, b) { return a.cell.acT - b.cell.acT; });

      var alias = isOpen ? meta.alias : '?';
      var titleTxt = isOpen ? (meta.title || meta.alias) : '尚未公开';

      var listHtml;
      if (!isOpen) {
        listHtml = '<div class="pp-empty">题目尚未公开</div>';
      } else if (!solvers.length) {
        listHtml = '<div class="pp-empty">还没有队伍通过</div>';
      } else {
        listHtml = solvers.map(function (s, i) {
          var isFb = i === 0;
          return '<div class="pp-row' + (s.row.isMe ? ' me' : '') + '">' +
            '<span class="pp-idx' + (isFb ? ' fb' : '') + '">' + (i + 1) + '</span>' +
            '<span class="pp-team">' +
              (s.row.team.official ? '' : '<span class="star">★</span>') +
              esc(s.row.team.name) +
            '</span>' +
            '<span class="pp-org">' + esc(s.row.team.org) + '</span>' +
            '<span class="pp-min">' + s.cell.minute + "'</span>" +
            (s.cell.tries > 1
              ? '<span class="pp-wa">+' + (s.cell.tries - 1) + '</span>'
              : '<span class="pp-wa zero">—</span>') +
            '</div>';
        }).join('');
      }

      parts.push('<section class="pp-card">' +
        '<header class="pp-head">' +
          '<span class="pp-alias" style="background:' +
            (isOpen ? pc.bg : '#9aa4b2') + ';color:' + (isOpen ? pc.fg : '#fff') + '">' +
            esc(alias) + '</span>' +
          '<span class="pp-title" title="' + esc(titleTxt) + '">' + esc(titleTxt) + '</span>' +
          '<span class="pp-stat">' + solvers.length + ' 队</span>' +
        '</header>' +
        '<div class="pp-list">' + listHtml + '</div>' +
        '</section>');
    });

    $('#alt-view').innerHTML = '<div class="pp-grid">' + parts.join('') + '</div>';
  }

  /* ==================== 行内时间线：分段条 + 气球 ==================== */
  function hm(sec) {
    var tm = Math.floor((Number(sec) || 0) / 60);
    var h = Math.floor(tm / 60), m = tm % 60;
    return h + ':' + (m < 10 ? '0' : '') + m;
  }

  // PTA 风格气球：上宽下窄的水滴形 + 细灰描边 + 平滑的左→右→左绳
  function balloonSvg(color) {
    var ink = '#8a8a8a';
    return '<svg class="bsvg" viewBox="0 0 12 17" aria-hidden="true">' +
      '<path d="M5.7 0.2 C7.75 0.15 9.65 1.25 9.95 3.05 C10.05 4.9 9.0 7.2 7.1 9.2 ' +
      'C6.7 9.55 6.15 9.82 5.65 9.85 C5.15 9.82 4.6 9.55 4.2 9.2 ' +
      'C2.2 7.2 1.82 4.9 1.98 3.05 C2.28 1.3 3.85 0.22 5.7 0.2 Z" ' +
      'fill="' + color + '" stroke="' + ink + '" stroke-width="0.6" stroke-linejoin="round"/>' +
      '<path d="M5.7 9.75 l-0.55 0.9 h1.1 z" fill="' + color + '" stroke="' + ink +
      '" stroke-width="0.4" stroke-linejoin="round"/>' +
      '<path d="M5.7 10.6 C4.15 11.45 4.05 12.35 5.9 12.9 C7.75 13.45 7.6 14.5 4.85 16.2" ' +
      'fill="none" stroke="' + ink + '" stroke-width="0.6" stroke-linecap="round"/>' +
      '</svg>';
  }

  function timelineRowHtml(row, T, span, animated, revealed) {
    var items = [];
    for (var pi = 0; pi < row.cells.length; pi++) {
      // CCPC 新赛制：未揭晓的题不能暴露别人的通过情况
      if (revealed && revealed[pi] === false) continue;
      var c = row.cells[pi];
      if (c && c.st === 'AC') items.push({ pi: pi, t: c.acT, minute: c.minute });
    }
    items.sort(function (a, b) { return a.t - b.t; });
    var dur = state.duration || 1;

    if (!items.length) {
      return '<tr class="tl-row' + (animated ? '' : ' open') + '"><td colspan="' + span + '">' +
        '<div class="tl-panel"><div class="tl-empty">这段时间还没有通过任何题目</div></div>' +
        '</td></tr>';
    }

    var segs = '', balls = '', prev = 0;
    items.forEach(function (it, idx) {
      var x0 = (prev / dur) * 100;
      var x1 = (Math.min(it.t, dur) / dur) * 100;
      var col = problemColor(it.pi).dot;
      var alias = state.problems[it.pi].alias;
      if (x1 > x0) {
        segs += '<div class="tl-seg" style="left:' + x0.toFixed(3) + '%;width:' +
          (x1 - x0).toFixed(3) + '%;background:' + col + '"></div>';
      }
      balls += '<div class="balloon" style="left:' + x1.toFixed(3) + '%;--c:' + col +
        ';--i:' + idx + '">' + balloonSvg(col) +
        '<span class="bt">' + esc(alias) + '</span></div>';
      prev = it.t;
    });

    return '<tr class="tl-row' + (animated ? '' : ' open') + '"><td colspan="' + span + '">' +
      '<div class="tl-panel">' +
        '<div class="tl-balls">' + balls + '</div>' +
        '<div class="tl-bar">' + segs + '</div>' +
        '<div class="tl-scale"><span>0:00</span><span>' + hm(dur) + '</span></div>' +
      '</div></td></tr>';
  }

  /* ==================== 渲染 ==================== */
  function render(force) {
    var T = state.T;
    var isFrozen = state.frozenFrom !== null && T > state.frozenFrom && T < state.duration;
    $('#frozen-tag').classList.toggle('on', isFrozen);

    var subCount = countSubsAt(T);
    if (!force && subCount === state.lastSubCount && Math.abs(T - state.lastRenderT) < 1) return;
    state.lastSubCount = subCount;
    state.lastRenderT = T;

    var computed = computeAt(T);
    var rows = computed.rows;
    var firstAc = computed.firstAc;

    // 把我的队伍插进榜单并重新排名
    if (state.myTeam && (state.myTeam.solved > 0 || state.myTeam.cells.length)) {
      var mt = state.myTeam;
      var mtLive = mt.live !== false;   // 默认跟随时间轴
      // 封榜期间自己的提交也不计入排名，等结束后才结算（和普通队伍一致）
      var mtCap = T;
      if (state.frozenFrom !== null && T >= state.frozenFrom) mtCap = state.frozenFrom;
      if (T >= state.duration) mtCap = state.duration;
      var mtCells = [];
      var mtSolved = 0, mtPenalty = 0;
      for (var mc = 0; mc < state.problems.length; mc++) {
        var cm = mt.cells[mc];
        if (!cm) { mtCells.push({ st: 'NONE' }); continue; }
        // 只有罚时没有通过：只用于展示，不计成绩
        if (cm.t === null) {
          mtCells.push({ st: 'WA', tries: cm.fails });
          continue;
        }
        if (mtLive && cm.t * 60 > mtCap) {
          // 封榜期间提交的题：显示 ? + 提交次数，等结束才揭晓
          if (cm.t * 60 <= T) {
            mtCells.push({ st: 'FROZEN', tries: cm.fails + 1 });
          } else {
            mtCells.push({ st: 'NONE' });
          }
          continue;
        }
        mtCells.push({ st: 'AC', tries: cm.fails + 1, minute: cm.t, acT: cm.t * 60, lastT: 0 });
        mtSolved++;
        mtPenalty += cm.t + cm.fails * (state.penaltyPerWrong || 20);
      }
      if (!mtLive) { mtSolved = mt.solved; mtPenalty = mt.penalty; }
      // live 模式下没有任何通过，就不入榜（避免 0 分垫底干扰视线）
      if (mtSolved > 0) {
        rows.push({
          team: { idx: -1, name: mt.name, org: mt.org, official: true, isMe: true },
          solved: mtSolved,
          penalty: mtPenalty,
          cells: mtCells,
          officialRank: null,
          dirt: 0,
          se: 0,
          isMe: true,
          medal: null,
          rank: 0
        });
        rows.sort(function (a, b) {
          if (b.solved !== a.solved) return b.solved - a.solved;
          return a.penalty - b.penalty;
        });
        var rk2 = 0, pk2 = null;
        for (var ri3 = 0; ri3 < rows.length; ri3++) {
          var k2 = rows[ri3].solved + '|' + rows[ri3].penalty;
          if (ri3 === 0 || k2 !== pk2) rk2 = ri3 + 1;
          pk2 = k2;
          rows[ri3].rank = rk2;
        }
      }
    }

    // 队伍搜索：命中的行整体提到最前面（内部仍按名次排）
    var kw = state.search.trim().toLowerCase();
    var hitCount = 0;
    if (kw) {
      var hit = [], miss = [];
      for (var ri = 0; ri < rows.length; ri++) {
        var rw = rows[ri];
        var inName = rw.team.name.toLowerCase().indexOf(kw) >= 0;
        var inOrg = String(rw.team.org || '').toLowerCase().indexOf(kw) >= 0;
        if (inName || inOrg) { rw.isPinned = true; hit.push(rw); }
        else { rw.isPinned = false; miss.push(rw); }
      }
      hitCount = hit.length;
      rows = hit.concat(miss);
    } else {
      for (var ri2 = 0; ri2 < rows.length; ri2++) rows[ri2].isPinned = false;
    }
    var scEl = $('#search-count');
    if (scEl) scEl.textContent = kw ? (hitCount + ' 队命中') : '';

    // 奖牌划分：金 10% / 银再 20% / 铜再 30%，累计前 60% 有奖
    var officialTotal = 0;
    for (var mt = 0; mt < rows.length; mt++) {
      if (rows[mt].team.official) officialTotal++;
    }
    var ratios = state.medalRatios || [0.1, 0.2, 0.3];
    var accPct = 0;
    var bounds = [];
    for (var rj = 0; rj < ratios.length; rj++) {
      // 用整数百分比累加，避免 0.1+0.2=0.30000000000000004 这类浮点误差
      accPct += Math.round(ratios[rj] * 100);
      bounds.push(Math.ceil(officialTotal * accPct / 100));
    }
    var goldN = bounds[0] || 0;
    var silverN = bounds[1] || 0;
    var bronzeN = bounds[2] || 0;
    for (var mj = 0; mj < rows.length; mj++) {
      var rm = rows[mj];
      rm.medal = null;
      if (rm.officialRank == null) continue;
      if (rm.officialRank <= goldN) rm.medal = 'gold';
      else if (rm.officialRank <= silverN) rm.medal = 'silver';
      else if (rm.officialRank <= bronzeN) rm.medal = 'bronze';
    }

    // 非表格视图：分题榜 / 趋势
    if (state.layout === 'perproblem') {
      $('#board-scroll').hidden = true;
      $('#alt-view').hidden = false;
      renderPerProblem(computed, T);
      renderFeed(T, computed.revealed);
      return;
    }
    $('#board-scroll').hidden = false;
    $('#alt-view').hidden = true;

    // 列宽：题目列固定，Team 列吃掉剩余宽度
    var REPLAY = state.layout === 'replay';
    var nProb = state.problems.length;
    var cw = $('#board-scroll').clientWidth || 1200;
    var fixedW, teamW, colsHtml, probColW;
    if (REPLAY) {
      // 回放布局：题目列给足宽度（82px），超出容器就横向滚动
      probColW = 82;
      teamW = 200;
      fixedW = 56 + 56 + 70 + nProb * probColW;
      colsHtml = '<col style="width:56px"><col style="width:' + teamW + 'px">' +
                 '<col style="width:56px"><col style="width:70px">';
    } else {
      fixedW = 64 + 140 + 64 + 88 + nProb * 46 + 44 + 44;
      teamW = Math.max(120, cw - fixedW);
      probColW = 46;
      colsHtml = '<col style="width:64px"><col style="width:140px">' +
                 '<col style="width:' + teamW + 'px">' +
                 '<col style="width:64px"><col style="width:88px">';
    }
    for (var ci = 0; ci < nProb; ci++) colsHtml += '<col style="width:' + probColW + 'px">';
    if (!REPLAY) colsHtml += '<col style="width:44px"><col style="width:44px">';
    $('#colgroup').innerHTML = colsHtml;
    // 回放布局允许超出容器（横向滚动），xcpcio 布局仍撑满
    var totalW = fixedW + teamW;
    $('#board').style.width = (REPLAY ? Math.max(cw, totalW) : totalW) + 'px';

    // 表头：按当前顺序重建（CCPC 解锁后会新增列，所以要整体重建）
    var order = problemOrder();
    var headHtml = '<tr>';
    if (REPLAY) {
      headHtml += '<th style="width:56px">排名</th><th>队名与学校</th>' +
        '<th style="width:56px">通过</th><th style="width:70px">时间</th>';
    } else {
      headHtml += '<th style="width:64px">Place</th>' +
        '<th style="width:140px">Organization</th><th>Team</th>' +
        '<th style="width:64px">Solved</th><th style="width:88px">Penalty</th>';
    }
    for (var hi = 0; hi < order.length; hi++) {
      var pi2 = order[hi];
      var isOpen = computed.revealed[pi2];
      var pc = problemColor(pi2);
      var tipTxt = isOpen
        ? (state.problems[pi2].alias + ' · ' + state.problems[pi2].title)
        : '尚未公开';
      if (REPLAY) {
        // 回放风格：已解锁显示通过人数，未解锁放一个空圆角框占位
        if (isOpen) {
          headHtml += '<th style="width:' + probColW + 'px" data-pi="' + pi2 + '" title="' +
            esc(tipTxt) + '"><span class="hnum">' + computed.acCount[pi2] + '</span></th>';
        } else {
          headHtml += '<th style="width:' + probColW + 'px" data-pi="' + pi2 + '" class="concealed" title="尚未公开">' +
            '<span class="hbox"></span></th>';
        }
      } else {
        var aliasTxt = isOpen ? state.problems[pi2].alias : '?';
        var numTxt = isOpen ? computed.acCount[pi2] : '?';
        headHtml += '<th style="width:46px;' +
          (isOpen ? 'background-color:' + pc.bg + ';color:' + pc.fg : '') +
          '" data-pi="' + pi2 + '"' + (isOpen ? '' : ' class="concealed"') +
          ' title="' + esc(tipTxt) + '">' +
          '<div class="cell"><div>' + esc(aliasTxt) + '</div>' +
          '<div class="acnum">' + numTxt + '</div></div></th>';
      }
    }
    if (!REPLAY) headHtml += '<th style="width:44px">Dirt</th><th style="width:44px">SE</th>';
    headHtml += '</tr>';
    $('#thead').innerHTML = headHtml;

    // 斑马纹：按 solved 分带
    var distinct = [];
    rows.forEach(function (r) {
      if (distinct.indexOf(r.solved) < 0) distinct.push(r.solved);
    });
    distinct.sort(function (a, b) { return b - a; });
    var bandMap = {};
    distinct.forEach(function (v, i) { bandMap[v] = i; });

    var html = rows.map(function (r, i) {
      var band = 'stand' + (bandMap[r.solved] % 2) + (i % 2);
      var cells = order.map(function (pi) {
        var cell = r.cells[pi];
        var isOpen = computed.revealed[pi];

        // 回放风格：圆角胶囊 = 题号方块 + 数值
        if (REPLAY) {
          function pill(tagText, tagBg, tagFg, valText, cls, badge) {
            return '<td class="stnd rp-cell"><div class="pill ' + cls + '">' +
              (badge || '') +
              '<span class="tag" style="background:' + tagBg + ';color:' + tagFg + '">' +
              esc(tagText) + '</span>' +
              '<span class="val">' + valText + '</span></div></td>';
          }
          var openPc = problemColor(pi);
          var tagFg = (pi % 13 === 2) ? '#111' : '#fff';   // 白/黄底用黑字
          if (!isOpen) {
            // 未解锁：题号显示为 ?，但通过与否仍然可见
            if (cell.st === 'AC') {
              // 未解锁的题不标一血，避免额外泄露信息
              return pill('?', '#3a4250', '#9aa6b6',
                cell.tries + '/' + cell.minute, 'hid');
            }
            if (cell.st === 'WA') {
              return pill('?', '#3a4250', '#9aa6b6',
                '<span class="xk"></span>' + cell.tries, 'hid bad');
            }
            return '<td class="stnd rp-cell"><div class="pill hid pill-q">' +
              '<span class="tag" style="background:#3a4250;color:#9aa6b6">?</span></div></td>';
          }
          if (cell.st === 'AC') {
            var fb = state.fbOrder[pi + '-' + r.team.idx];
            var bd = fb ? '<span class="ac-badge">' + fb + '</span>' : '';
            return pill(state.problems[pi].alias, openPc.bg, tagFg,
              cell.tries + '/' + cell.minute, 'ac', bd);
          }
          if (cell.st === 'WA') {
            return pill(state.problems[pi].alias, openPc.bg, tagFg,
              '<span class="xk"></span>' + cell.tries, 'bad');
          }
          if (cell.st === 'FROZEN') {
            return pill(state.problems[pi].alias, openPc.bg, tagFg,
              '?' + (cell.tries || ''), 'fz');
          }
          return '<td class="stnd rp-cell"><div class="pill hid">' +
            '<span class="tag" style="background:#3a4250;color:#9aa6b6">?</span></div></td>';
        }

        // xcpcio 风格
        if (!isOpen) {
          return '<td class="stnd concealed"><div class="cell"></div></td>';
        }
        var cls, sign = '', show = '';
        if (cell.st === 'AC') {
          var isFirst = firstAc[pi] !== undefined && cell.acT <= firstAc[pi];
          cls = isFirst ? 'first-solve' : 'correct';
          sign = '+';
          show = cell.tries + '/' + cell.minute;
        } else if (cell.st === 'WA') {
          cls = 'incorrect';
          sign = '-';
          show = cell.tries + (cell.lastT ? '/' + Math.floor(cell.lastT / 60) : '');
        } else if (cell.st === 'FROZEN') {
          // 封榜：问号后空一格跟次数，单行显示
          return '<td class="stnd pending"><div class="cell"><div>? ' +
            (cell.tries || '') + '</div></div></td>';
        } else {
          cls = 'unattempted';
        }
        return '<td class="stnd ' + cls + '"><div class="cell"><div>' + sign +
          '</div><div>' + show + '</div></div></td>';
      }).join('');

      var trCls = 'team-row' + (r.isPinned ? ' pinned' : '') + (r.isMe ? ' my-team' : '') + (state.selected === r.team.idx ? ' sel' : '');
      var rowHtml;
      if (REPLAY) {
        rowHtml = '<tr class="' + trCls + '" data-idx="' + r.team.idx + '">' +
          '<td class="stnd ' + (r.medal || band) + '">' + r.rank + '</td>' +
          '<td class="stnd ' + band + ' team-col">' +
            '<div class="tn">' + (r.team.official ? '' : '<span class="star">★</span>') +
              esc(r.team.name) + (r.isMe ? '<span class="my-tag">我</span>' : '') + '</div>' +
            '<div class="to">' + esc(r.team.org) + '</div>' +
          '</td>' +
          '<td class="stnd ' + band + '">' + r.solved + '</td>' +
          '<td class="stnd ' + band + '">' + r.penalty + '</td>' +
          cells +
          '</tr>';
      } else {
        rowHtml = '<tr class="' + trCls + '" data-idx="' + r.team.idx + '">' +
          '<td class="stnd ' + (r.medal || band) + '">' + r.rank + '</td>' +
          '<td class="stnd ' + band + ' org-cell">' + esc(r.team.org) + '</td>' +
          '<td class="stnd ' + band + ' team-cell"><span class="team-line">' +
            (r.team.official ? '' : '<span class="star">★</span>') +
            '<span class="team-name">' + esc(r.team.name) + '</span>' +
            (r.isMe ? '<span class="my-tag">我</span>' : '') +
          '</span></td>' +
          '<td class="stnd ' + band + '">' + r.solved + '</td>' +
          '<td class="stnd ' + band + '">' + r.penalty + '</td>' +
          cells +
          '<td class="stnd ' + band + ' dim">' + r.dirt + '%</td>' +
          '<td class="stnd ' + band + ' dim">' + r.se.toFixed(2) + '</td>' +
          '</tr>';
      }
      if (state.selected === r.team.idx) {
        rowHtml += timelineRowHtml(r, T, REPLAY ? (4 + nProb) : (7 + nProb), false, computed.revealed);
      }
      return rowHtml;
    }).join('');

    $('#tbody').innerHTML = html;
    state.rowsCache = rows;
    state.computedCache = computed;
    renderFeed(T, computed.revealed);
  }

  /* 左侧「最近提交」流：取当前时刻之前最近的若干条 */
  function renderFeed(T, revealed) {
    var feed = $('#feed');
    if (!feed) return;
    var picks = [];
    for (var i = state.allSols.length - 1; i >= 0; i--) {
      var s = state.allSols[i];
      if (s.t > T) continue;
      picks.push(s);
      if (picks.length >= 60) break;
    }
    if (!picks.length) {
      feed.innerHTML = '<div class="feed-empty">还没有提交</div>';
      var c0 = $('#feed-count');
      if (c0) c0.textContent = '';
      return;
    }
    var frozenNow = state.frozenFrom !== null && T > state.frozenFrom && T < state.duration;
    feed.innerHTML = picks.map(function (s) {
      var team = state.teams[s.ti];
      var prob = state.problems[s.pi];
      var mm = Math.floor(s.t / 60), ss = s.t % 60;
      // 未揭晓的题不能暴露题号
      var isRev = !revealed || revealed[s.pi];
      var probHtml;
      if (isRev) {
        var pc = problemColor(s.pi);
        probHtml = '<span class="fi-prob" style="background-color:' + pc.bg +
          ';color:' + pc.fg + '">' + esc(prob ? prob.alias : '?') + '</span>';
      } else {
        probHtml = '<span class="fi-prob hidden-prob" title="该题尚未公开">?</span>';
      }
      // 封榜之后的提交，结果不公开
      var resHtml;
      if (frozenNow && s.t > state.frozenFrom) {
        resHtml = '<span class="fi-res unk" title="封榜中，结果未公开">?</span>';
      } else {
        var label = String(s.result || '').toUpperCase();
        if (label === 'FB') label = 'AC';        // 一血当普通通过
        else if (label === 'RTE') label = 'RE';  // 统一显示 RE
        else if (!label) label = '?';
        resHtml = '<span class="fi-res ' + resultClass(s.result) + '">' +
          esc(label) + '</span>';
      }
      return '<div class="fi">' +
        '<span class="fi-time">' + pad(mm) + ':' + pad(ss) + '</span>' +
        '<span class="fi-team">' + esc(team ? team.name : '?') + '</span>' +
        probHtml +
        resHtml +
        '</div>';
    }).join('');
    var c1 = $('#feed-count');
    if (c1) c1.textContent = picks.length + ' 条';
  }

  /* ==================== 播放控制 ==================== */
  function updateClock() {
    $('#clock-cur').textContent = fmtClock(state.T);
    var seek = $('#seek');
    if (document.activeElement !== seek) seek.value = String(Math.floor(state.T));
    $('#play-icon').setAttribute('d', state.playing
      ? 'M5 3h4v14H5zM11 3h4v14h-4z'
      : 'M5 3l12 7-12 7z');
  }

  function setPlaying(on) {
    state.playing = on;
    if (on) {
      state.lastTick = performance.now();
      cancelAnimationFrame(state.rafId);
      state.rafId = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(state.rafId);
    }
    updateClock();
  }

  function tick(now) {
    if (!state.playing) return;
    var dt = (now - state.lastTick) / 1000;
    state.lastTick = now;
    state.T = Math.min(state.duration, state.T + dt * state.speed);
    updateClock();
    render(false);

    if (state.T >= state.duration) {
      setPlaying(false);
      toast('比赛结束');
      return;
    }
    state.rafId = requestAnimationFrame(tick);
  }

  function seekTo(sec) {
    state.T = Math.max(0, Math.min(state.duration, sec));
    updateClock();
    render(true);
  }

  /* ==================== 我的队伍 ==================== */
  function buildMyTeamForm() {
    var mt = state.myTeam || { name: '', org: '', cells: [] };
    $('#mt-name').value = mt.name || '';
    $('#mt-org').value = mt.org || '';
    $('#mt-live').checked = (mt.live !== false);
    $('#mt-probs').innerHTML = state.problems.map(function (p, i) {
      var c = (mt.cells || [])[i];
      var val = c ? (c.fails ? (c.t + '/' + c.fails) : String(c.t)) : '';
      return '<div class="mt-prob"><span class="alias">' + esc(p.alias) + '</span>' +
        '<input data-pi="' + i + '" value="' + esc(val) + '" placeholder="—" inputmode="numeric">' +
        '<button type="button" class="mt-now" data-pi="' + i + '" title="用当前时间（保留罚时）">⏱</button>' +
        '<button type="button" class="mt-wa" data-pi="' + i + '" title="罚时 +1">+1</button>' +
        '</div>';
    }).join('');
    updateMyTeamSummary();
  }

  function readMyTeamForm() {
    var name = $('#mt-name').value.trim() || '我的队伍';
    var org = $('#mt-org').value.trim();
    var live = $('#mt-live') ? $('#mt-live').checked : true;
    var cells = [];
    var penalty = 0, solved = 0;
    $('#mt-probs').querySelectorAll('input').forEach(function (inp) {
      var raw = inp.value.trim();
      if (!raw) return;
      // 允许 /2 这种写法：只有罚时没有通过，只影响展示不计成绩
      var m = raw.match(/^(\d*)(?:\/(\d+))?$/);
      if (!m) return;
      var hasT = m[1] !== '';
      var hasWa = m[2] !== undefined;
      if (!hasT && !hasWa) return;
      var pi = Number(inp.getAttribute('data-pi'));
      var fails = hasWa ? Number(m[2]) : 0;
      if (hasT) {
        var t = Number(m[1]);
        cells[pi] = { t: t, fails: fails };
        penalty += t + fails * (state.penaltyPerWrong || 20);
        solved++;
      } else {
        // 只有 WA，不通过
        cells[pi] = { t: null, fails: fails };
      }
    });
    return { name: name, org: org, cells: cells, solved: solved, penalty: penalty, live: live };
  }

  function updateMyTeamSummary() {
    var mt = readMyTeamForm();
    var el = $('#mt-summary');
    if (!el) return;
    el.textContent = mt.solved
      ? (mt.solved + ' 题 · 罚时 ' + mt.penalty)
      : '还没填通过时间';
  }

  function openMyTeam() {
    if (!state.problems.length) { toast('先加载一场比赛', true); return; }
    buildMyTeamForm();
    $('#myteam-modal').hidden = false;
  }

  function closeMyTeam() {
    $('#myteam-modal').hidden = true;
  }

  /* ==================== 加载（纯前端，直连 RankLand） ==================== */
  function findSrkUrl(html) {
    var text = String(html || '')
      .replace(/\\u002F/g, '/')
      .replace(/\\\//g, '/');
    var m = text.match(/https?:\/\/[^"'\s<>]*\.srk\.json[^"'\s<>]*/i);
    return m ? m[0] : null;
  }

  function fetchSrk(input) {
    var url = String(input || '').trim();
    if (!url) return Promise.reject(new Error('请输入榜单地址'));

    // 1) 直接是 srk.json
    if (/\.srk\.json(\?|$)/i.test(url)) {
      return fetch(url, { credentials: 'omit' })
        .then(function (r) {
          if (!r.ok) throw new Error('数据下载失败 ' + r.status);
          return r.json();
        });
    }

    // 2) 只给了 slug，补成榜单页地址
    var pageUrl = url;
    if (!/^https?:\/\//i.test(url)) {
      pageUrl = 'https://rl.algoux.cn/ranklist/' + url.replace(/^\/+/, '');
    }

    // 3) 抓页面，正则找 srk 链接
    return fetch(pageUrl, { credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('页面打不开 ' + r.status);
        return r.text();
      })
      .then(function (html) {
        var srkUrl = findSrkUrl(html);
        if (!srkUrl) throw new Error('页面里没找到榜单数据，确认是榜单页吗');
        return fetch(srkUrl, { credentials: 'omit' });
      })
      .then(function (r) {
        if (!r.ok) throw new Error('数据下载失败 ' + r.status);
        return r.json();
      });
  }

  function doLoad() {
    var url = $('#url').value.trim();
    if (!url) { toast('先粘贴一个 RankLand 榜单地址', true); return; }
    if (!/^https?:\/\//.test(url) && !/^[a-zA-Z0-9_-]+$/.test(url)) {
      toast('地址要以 http(s):// 开头，或直接填榜单 slug', true); return;
    }

    $('#load').disabled = true;
    $('#load').textContent = '加载中…';
    localStorage.setItem('rlboard.url', url);

    fetchSrk(url)
      .then(function (srk) {
        loadData(srk);
        toast('已加载：' + textOf((srk.contest || {}).title));
      })
      .catch(function (e) {
        toast('加载失败：' + e.message, true);
      })
      .finally(function () {
        $('#load').disabled = false;
        $('#load').textContent = '加载';
      });
  }

  /* 首页的「最近更新」快捷入口（同样直连） */
  function loadRecent() {
    fetch('https://rl.algoux.cn/search', { credentials: 'omit' })
      .then(function (r) { return r.text(); })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var arts = doc.querySelectorAll('article.rankland-search-list-item');
        var items = [];
        for (var i = 0; i < arts.length && items.length < 16; i++) {
          var a = arts[i].querySelector("a[href^='/ranklist/']");
          if (!a) continue;
          var href = a.getAttribute('href') || '';
          var slug = href.split('/ranklist/')[1];
          if (!slug) continue;
          slug = slug.replace(/\/+$/, '');
          var txt = arts[i].textContent.replace(/\s+/g, ' ');
          var m = txt.match(/创建于\s*(\d{4}-\d{2}-\d{2}[ \d:]*)/);
          items.push({
            slug: slug,
            title: a.textContent.trim(),
            updated: m ? m[1].trim() : '',
            url: 'https://rl.algoux.cn/ranklist/' + slug
          });
        }
        renderRecent(items);
      })
      .catch(function () { /* 拉不到就只保留手动输入 */ });
  }

  function renderRecent(items) {
    if (!items || !items.length) return;
    var list = $('#recent-list');
    list.innerHTML = items.map(function (it) {
      return '<button class="recent-item" data-url="' + esc(it.url) + '">' +
        '<span class="ri-title">' + esc(it.title) + '</span>' +
        '<span class="ri-time">' + esc(it.updated) + '</span>' +
        '</button>';
    }).join('');
    list.querySelectorAll('.recent-item').forEach(function (b) {
      b.onclick = function () {
        $('#url').value = b.getAttribute('data-url');
        doLoad();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
    $('#recent').hidden = false;
  }

  /* ==================== 绑定 ==================== */
  function bindUI() {
    $('#load').onclick = doLoad;
    $('#url').onkeydown = function (e) { if (e.key === 'Enter') doLoad(); };

    $('#play').onclick = function () {
      if (!state.srk) return;
      if (state.T >= state.duration) { state.T = 0; render(true); }
      setPlaying(!state.playing);
    };

    $('#reset').onclick = function () {
      setPlaying(false);
      seekTo(0);
    };

    $('#seek').oninput = function (e) {
      seekTo(Number(e.target.value));
    };

    var speedBtns = document.querySelectorAll('#speed-group button');
    speedBtns.forEach(function (b) {
      b.onclick = function () {
        state.speed = Number(b.getAttribute('data-speed')) || 1;
        speedBtns.forEach(function (x) { x.classList.toggle('active', x === b); });
      };
    });

    document.querySelectorAll('.filter-btn').forEach(function (btn) {
      btn.onclick = function () {
        state.filter = btn.getAttribute('data-filter');
        document.querySelectorAll('.filter-btn').forEach(function (x) {
          x.classList.toggle('active', x === btn);
        });
        render(true);
      };
    });

    var searchInput = $('#team-search');
    if (searchInput) {
      searchInput.oninput = function () {
        state.search = searchInput.value;
        render(true);
      };
    }

    // 点行展开时间线（插入 + 动画，不重建整表）
    $('#tbody').onclick = function (e) {
      var tr = e.target.closest ? e.target.closest('tr.team-row') : null;
      if (!tr) return;
      var idx = Number(tr.getAttribute('data-idx'));
      if (isNaN(idx)) return;

      var prev = $('#tbody tr.tl-row');
      var sameRow = (state.selected === idx);

      if (prev) {
        prev.classList.remove('open');
        var dead = prev;
        setTimeout(function () { if (dead.parentNode) dead.parentNode.removeChild(dead); }, 240);
      }
      document.querySelectorAll('#tbody tr.team-row.sel').forEach(function (x) {
        x.classList.remove('sel');
      });
      if (sameRow) { state.selected = null; return; }

      state.selected = idx;
      tr.classList.add('sel');

      var row = null, cache = state.rowsCache || [];
      for (var i = 0; i < cache.length; i++) {
        if (cache[i].team.idx === idx) { row = cache[i]; break; }
      }
      if (!row) return;

      tr.insertAdjacentHTML('afterend',
        timelineRowHtml(row, state.T, tr.children.length, true,
          state.computedCache ? state.computedCache.revealed : null));
      var fresh = tr.nextElementSibling;
      requestAnimationFrame(function () {
        if (fresh && fresh.isConnected) fresh.classList.add('open');
      });
    };

    // 设置面板
    $('#settings-btn').onclick = function () {
      document.querySelectorAll('#layout-picker .lp-item').forEach(function (x) {
        x.classList.toggle('active', x.getAttribute('data-layout') === state.layout);
      });
      $('#settings-modal').hidden = false;
    };
    $('#settings-close').onclick = function () { $('#settings-modal').hidden = true; };
    $('#settings-modal').onclick = function (e) {
      if (e.target === this) this.hidden = true;
    };
    $('#layout-picker').onclick = function (e) {
      var b = e.target.closest ? e.target.closest('.lp-item') : null;
      if (!b) return;
      var layout = b.getAttribute('data-layout');
      var name = b.querySelector('.lp-name');
      setLayout(layout);
      $('#settings-modal').hidden = true;
      toast('榜单格式：' + (name ? name.textContent : layout));
    };

    // 我的队伍
    $('#myteam-btn').onclick = openMyTeam;
    $('#myteam-close').onclick = closeMyTeam;
    $('#myteam-modal').onclick = function (e) {
      if (e.target === this) closeMyTeam();
    };
    $('#mt-probs').oninput = updateMyTeamSummary;
    $('#mt-probs').onclick = function (e) {
      var t = e.target;
      var nowBtn = t.closest ? t.closest('.mt-now') : null;
      var waBtn = t.closest ? t.closest('.mt-wa') : null;
      var btn = nowBtn || waBtn;
      if (!btn) return;
      var pi = btn.getAttribute('data-pi');
      var inp = this.querySelector('input[data-pi="' + pi + '"]');
      if (!inp) return;

      var m = inp.value.trim().match(/^(\d*)(?:\/(\d+))?$/);
      var curT = (m && m[1] !== '') ? Number(m[1]) : null;
      var curWa = (m && m[2]) ? Number(m[2]) : 0;

      if (nowBtn) {
        // 只更新时间，保留已有的罚时次数
        var tNew = Math.floor(state.T / 60);
        inp.value = tNew + (curWa > 0 ? '/' + curWa : '');
      } else {
        // 罚时 +1；还没填时间就只记罚时（表示没过这题）
        if (curT === null) {
          inp.value = '/' + (curWa + 1);
        } else {
          inp.value = curT + '/' + (curWa + 1);
        }
      }
      updateMyTeamSummary();
    };
    $('#mt-live').onchange = function () {
      if (state.myTeam) {
        state.myTeam.live = $('#mt-live').checked;
        render(true);
      }
    };
    $('#mt-name').oninput = updateMyTeamSummary;
    $('#myteam-save').onclick = function () {
      var mt = readMyTeamForm();
      if (!mt.solved) { toast('至少填一题的通过时间', true); return; }
      state.myTeam = mt;
      closeMyTeam();
      render(true);
      toast('已加入榜单：' + mt.name);
    };
    $('#myteam-clear').onclick = function () {
      state.myTeam = null;
      buildMyTeamForm();
      closeMyTeam();
      render(true);
      toast('已移除我的队伍');
    };

    document.addEventListener('keydown', function (e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
      else if (e.key === 'ArrowRight') seekTo(state.T + 60);
      else if (e.key === 'ArrowLeft') seekTo(state.T - 60);
      else if (e.key === 'r' || e.key === 'R') $('#reset').click();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindUI();
    var last = localStorage.getItem('rlboard.url');
    if (last) $('#url').value = last;
    setLayout(localStorage.getItem('rlboard.layout') || 'xcpcio');
    loadRecent();
  });
})();
