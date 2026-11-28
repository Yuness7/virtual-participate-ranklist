/* RankLand VP — 按 srk 数据在本地回放榜单 */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };

  var state = {
    srk: null,
    teams: [],
    problems: [],
    allSols: [],      // 全部提交，按时间升序
    filter: 'all',    // all | official | unofficial
    search: '',       // 队伍搜索关键词，命中的置顶
    style: 'icpc',    // 赛制：ccpc（未解锁显示 ?，按解锁顺序）| icpc（按题号）—— 由数据自动判断
    theme: 'light',   // 视觉风格：light | dark
    layout: 'xcpcio', // 布局：xcpcio（字母题号 + 独立学校列）| replay（带圈数字 + 队伍合成一列）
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

  /* 布局切换：xcpcio（字母题号 + 独立学校列 + Dirt/SE）| replay（带圈数字 + 队伍合成一列 + 深色） */
  function setLayout(l) {
    state.layout = (l === 'replay') ? 'replay' : 'xcpcio';
    state.theme = state.layout === 'replay' ? 'dark' : 'light';
    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    document.body.classList.toggle('layout-replay', state.layout === 'replay');
    document.querySelectorAll('#theme-group button').forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-layout') === state.layout);
    });
    try { localStorage.setItem('rlboard.layout', state.layout); } catch (e) {}
    if (state.srk) render(true);
  }

  /* 第 n 题的带圈数字：①..⑳，超出用普通数字 */
  function circled(n) {
    return (n >= 1 && n <= 20) ? String.fromCharCode(0x245F + n) : String(n);
  }

  /* xcpcio 官方气球配色（来源 xcpcio/board-data gen_config.py）
     board.xcpcio.com 用的是不透明实色，这里同样去掉了 alpha */
  var BALLOON_COLORS = [
    { bg: 'rgb(189, 14, 14)', fg: '#fff' },    // A 深红
    { bg: 'rgb(255, 144, 228)', fg: '#000' },  // B 粉
    { bg: 'rgb(245, 245, 245)', fg: '#000' },  // C 白
    { bg: 'rgb(38, 185, 60)', fg: '#fff' },    // D 绿
    { bg: 'rgb(239, 217, 9)', fg: '#000' },    // E 黄
    { bg: 'rgb(243, 88, 20)', fg: '#fff' },    // F 橙
    { bg: 'rgb(12, 76, 138)', fg: '#fff' },    // G 深蓝
    { bg: 'rgb(156, 155, 155)', fg: '#fff' },  // H 灰
    { bg: 'rgb(4, 154, 115)', fg: '#fff' },    // I 青绿
    { bg: 'rgb(159, 19, 236)', fg: '#fff' },   // J 紫
    { bg: 'rgb(42, 197, 202)', fg: '#fff' },   // K 青
    { bg: 'rgb(142, 56, 54)', fg: '#fff' },    // L 棕
    { bg: 'rgb(0, 0, 0)', fg: '#fff' }         // M 黑
  ];

  function problemColor(i) {
    return BALLOON_COLORS[i % BALLOON_COLORS.length];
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

    // 同步布局按钮
    document.querySelectorAll('#theme-group button').forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-layout') === state.layout);
    });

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

      // Dirt：AC 题目的总提交里，有多少是无效提交
      var attempts = 0;
      for (var ci3 = 0; ci3 < cells.length; ci3++) {
        if (cells[ci3].st === 'AC') attempts += cells[ci3].tries;
      }
      var dirt = (attempts > 0 && solved > 0)
        ? Math.floor((attempts - solved) * 100 / attempts) : 0;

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

    // 列宽：题目列固定，Team 列吃掉剩余宽度
    var REPLAY = state.layout === 'replay';
    var nProb = state.problems.length;
    var cw = $('#board-scroll').clientWidth || 1200;
    var fixedW, teamW, colsHtml;
    if (REPLAY) {
      fixedW = 56 + 56 + 70 + nProb * 62;
      teamW = Math.max(140, cw - fixedW);
      colsHtml = '<col style="width:56px"><col style="width:' + teamW + 'px">' +
                 '<col style="width:56px"><col style="width:70px">';
    } else {
      fixedW = 64 + 140 + 64 + 88 + nProb * 46 + 44 + 44;
      teamW = Math.max(120, cw - fixedW);
      colsHtml = '<col style="width:64px"><col style="width:140px">' +
                 '<col style="width:' + teamW + 'px">' +
                 '<col style="width:64px"><col style="width:88px">';
    }
    var probColW = REPLAY ? 62 : 46;
    for (var ci = 0; ci < nProb; ci++) colsHtml += '<col style="width:' + probColW + 'px">';
    if (!REPLAY) colsHtml += '<col style="width:44px"><col style="width:44px">';
    $('#colgroup').innerHTML = colsHtml;
    $('#board').style.width = (fixedW + teamW) + 'px';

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
          headHtml += '<th style="width:62px" data-pi="' + pi2 + '" title="' +
            esc(tipTxt) + '"><span class="hnum">' + computed.acCount[pi2] + '</span></th>';
        } else {
          headHtml += '<th style="width:62px" data-pi="' + pi2 + '" class="concealed" title="尚未公开">' +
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
          show = cell.tries + '/' + Math.floor((cell.lastT || 0) / 60);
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

      var trCls = 'team-row' + (r.isPinned ? ' pinned' : '');
      if (REPLAY) {
        return '<tr class="' + trCls + '">' +
          '<td class="stnd ' + (r.medal || band) + '">' + r.rank + '</td>' +
          '<td class="stnd ' + band + ' team-col">' +
            '<div class="tn">' + (r.team.official ? '' : '<span class="star">★</span>') +
              esc(r.team.name) + '</div>' +
            '<div class="to">' + esc(r.team.org) + '</div>' +
          '</td>' +
          '<td class="stnd ' + band + '">' + r.solved + '</td>' +
          '<td class="stnd ' + band + '">' + r.penalty + '</td>' +
          cells +
          '</tr>';
      }
      return '<tr class="' + trCls + '">' +
        '<td class="stnd ' + (r.medal || band) + '">' + r.rank + '</td>' +
        '<td class="stnd ' + band + ' org-cell">' + esc(r.team.org) + '</td>' +
        '<td class="stnd ' + band + ' team-cell"><span class="team-line">' +
          (r.team.official ? '' : '<span class="star">★</span>') +
          '<span class="team-name">' + esc(r.team.name) + '</span>' +
        '</span></td>' +
        '<td class="stnd ' + band + '">' + r.solved + '</td>' +
        '<td class="stnd ' + band + '">' + r.penalty + '</td>' +
        cells +
        '<td class="stnd ' + band + ' dim">' + r.dirt + '%</td>' +
        '<td class="stnd ' + band + ' dim">' + r.se.toFixed(2) + '</td>' +
        '</tr>';
    }).join('');

    $('#tbody').innerHTML = html;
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

    document.querySelectorAll('#theme-group button').forEach(function (b) {
      b.onclick = function () {
        setLayout(b.getAttribute('data-layout'));
      };
    });

    var searchInput = $('#team-search');
    if (searchInput) {
      searchInput.oninput = function () {
        state.search = searchInput.value;
        render(true);
      };
    }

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
