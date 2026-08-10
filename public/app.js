// Claude Arena leaderboard - vanilla JS, no build step.
// This file only RENDERS whatever /api/board returns; it never computes
// points, ranks, or tiers itself.

(function () {
  'use strict';

  var WINDOW_LABELS = {
    yesterday: 'Yesterday',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
    all: 'All time',
    season: 'This Season',
  };

  var DEFAULT_WINDOW = '7d';

  var TIER_COLORS = {
    Bronze: 'var(--tier-bronze)',
    Silver: 'var(--tier-silver)',
    Gold: 'var(--tier-gold)',
    Platinum: 'var(--tier-platinum)',
    Diamond: 'var(--tier-diamond)',
    Legendary: 'var(--tier-legendary)',
  };
  var TIER_ORDER = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Legendary'];

  var PRODUCT_META = {
    claude_code: { emoji: '💻', label: 'Claude Code' },
    chat: { emoji: '💬', label: 'Chat' },
    cowork: { emoji: '🤝', label: 'Cowork' },
    api: { emoji: '🔌', label: 'API' },
    console: { emoji: '🖥️', label: 'Console' },
  };

  var AVATAR_PALETTE = ['#6d5ef8', '#ff5fa2', '#21d4b4', '#f7a440', '#4f8cff', '#e5484d', '#22b8cf', '#a463f2'];

  var REFRESH_MS = 30000;
  var FRESHNESS_TICK_MS = 30000;

  var state = {
    me: null,
    currentWindow: null,
    availableWindows: [],
    generatedAt: null,
    dataThroughAt: null,
    prevSnapshot: new Map(),
    lastTopUserId: undefined, // undefined = "not rendered yet" (distinct from null = "no #1")
    lastMembers: [],
    season: null,
    // nextMilestone lives on the `all`-window member entry only. Cached here
    // so the personal card can show it regardless of which window is
    // currently selected.
    myNextMilestone: null,
    // Team-vs-team standings (GET /api/teams, fetched alongside the board).
    lastTeams: [],
    lastTopTeamId: undefined, // undefined = "not rendered yet" (distinct from null = "no #1")
    tmsAvailable: null,
    tmsThrough: null,
    view: 'players', // 'players' | 'teams' | 'tms'
    tmsSubView: 'status', // 'status' | 'teams' (sub-nav within the tms view)
    // Phase 2B - Quests + Company Goal. All optional; absent on older
    // payloads, in which case the related UI stays hidden.
    quests: [],
    goal: null,
  };

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, html) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatCompact(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return '—';
    var abs = Math.abs(n);
    if (abs >= 1e9) return trimZero(n / 1e9) + 'B';
    if (abs >= 1e6) return trimZero(n / 1e6) + 'M';
    if (abs >= 1e3) return trimZero(n / 1e3) + 'K';
    return String(Math.round(n));
  }

  function trimZero(n) {
    return n.toFixed(1).replace(/\.0$/, '');
  }

  function formatPoints(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return '—';
    return Math.round(n).toLocaleString();
  }

  function initialsFor(member) {
    if (member.initials) return member.initials.slice(0, 2).toUpperCase();
    var name = member.name || member.email || '?';
    var parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function hashColor(str) {
    var h = 0;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) {
      h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return AVATAR_PALETTE[Math.abs(h) % AVATAR_PALETTE.length];
  }

  function tierColor(tier) {
    return TIER_COLORS[tier] || 'var(--neutral)';
  }

  function productMeta(key) {
    return PRODUCT_META[key] || { emoji: '⚙️', label: key };
  }

  // Any signed-in viewer can open anyone's profile - it's read-only, same
  // performance info already visible in aggregate on the board.
  function canOpenProfile(member) {
    return Boolean(state.me && member);
  }

  function avatarNode(member, sizeClass) {
    var span = el('span', 'avatar' + (sizeClass ? ' ' + sizeClass : ''));
    span.style.background = hashColor(member.userId || member.email || member.name);
    span.textContent = initialsFor(member);
    span.title = member.name || member.email || '';
    return span;
  }

  async function fetchJSON(url) {
    var res = await fetch(url, { credentials: 'same-origin' });
    if (res.status === 401) {
      var err = new Error('unauthorized');
      err.unauthorized = true;
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      var reqErr = new Error('request failed: ' + res.status);
      reqErr.status = res.status;
      throw reqErr;
    }
    return res.json();
  }

  function animateNumber(node, from, to, formatter, duration) {
    duration = duration || 700;
    var start = null;
    from = Number.isFinite(from) ? from : 0;
    to = Number.isFinite(to) ? to : 0;

    function step(ts) {
      if (!start) start = ts;
      var t = Math.min(1, (ts - start) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      var value = from + (to - from) * eased;
      node.textContent = formatter(value);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------------
  // Theme toggle
  // ---------------------------------------------------------------------

  function effectiveTheme() {
    var override = document.documentElement.getAttribute('data-theme');
    if (override === 'dark' || override === 'light') return override;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function updateThemeIcon() {
    var btn = $('theme-toggle');
    if (!btn) return;
    btn.textContent = effectiveTheme() === 'dark' ? '☀️' : '🌙';
  }

  function wireThemeToggle() {
    updateThemeIcon();
    var btn = $('theme-toggle');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('arena-theme', next);
      updateThemeIcon();
    });
  }

  // ---------------------------------------------------------------------
  // Topbar user chip
  // ---------------------------------------------------------------------

  function renderUserChip(me) {
    var avatar = $('user-avatar');
    var name = $('user-name');
    if (avatar) {
      avatar.textContent = initialsFor({ name: me.name, email: me.email });
    }
    if (name) {
      name.textContent = me.name || me.email;
    }
    var adminLink = $('admin-link');
    if (adminLink) {
      adminLink.classList.toggle('hidden', !me.isAdmin);
    }
    // TMS tab is admin-only - never shown to regular users, and the data
    // endpoint it calls (/api/admin/members) is separately enforced
    // server-side regardless of this client-side hide.
    var tmsBtn = $('view-tms-btn');
    if (tmsBtn) {
      tmsBtn.classList.toggle('hidden', !me.isAdmin);
    }
  }

  function wireUserChipLogout() {
    var chip = $('user-chip');
    if (!chip) return;
    chip.addEventListener('click', function () {
      window.location.href = '/auth/logout';
    });
  }

  // ---------------------------------------------------------------------
  // State screens
  // ---------------------------------------------------------------------

  function showOnly(idToShow) {
    ['warmup-state', 'skeleton-state', 'main-content'].forEach(function (id) {
      var node = $(id);
      if (!node) return;
      node.classList.toggle('hidden', id !== idToShow);
    });
  }

  // ---------------------------------------------------------------------
  // Window select
  // ---------------------------------------------------------------------

  function buildWindowSelect(keys) {
    var sel = $('window-select');
    sel.innerHTML = '';
    keys.forEach(function (k) {
      var opt = el('option');
      opt.value = k;
      opt.textContent = WINDOW_LABELS[k] || k;
      sel.appendChild(opt);
    });
  }

  function wireWindowSelect() {
    var sel = $('window-select');
    sel.addEventListener('change', async function () {
      var val = sel.value;
      localStorage.setItem('arena-window', val);
      state.currentWindow = val;
      state.lastTopUserId = undefined; // treat as a fresh view of a different window
      state.prevSnapshot = new Map();
      try {
        var payload = await fetchBoard(val);
        if (payload.warmingUp) {
          showOnly('warmup-state');
          return;
        }
        renderBoard(payload);
        fetchMyProgress();
      } catch (e) {
        handleFetchError(e);
      }
      try {
        await fetchTeamsPage(val);
      } catch (e) {
        // Teams are a secondary view - never block the main board on this.
      }
    });
  }

  // ---------------------------------------------------------------------
  // Freshness note
  // ---------------------------------------------------------------------

  function formatAbsolute(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function updateFreshnessText() {
    var node = $('updated-ago');
    var dot = $('freshness-dot');
    if (node && state.generatedAt) {
      var ms = Date.now() - new Date(state.generatedAt).getTime();
      var mins = Math.round(ms / 60000);
      var text;
      if (mins < 1) text = 'Just now';
      else if (mins < 60) text = mins + (mins === 1 ? ' minute ago' : ' minutes ago');
      else text = Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm ago';
      node.textContent = text;

      // Collector pushes every ~15 min - green while on schedule, amber if
      // it's missed a cycle or two, red if it's been silent for an hour+
      // (screen locked, PC off, etc. - see the auto-start setup notes).
      if (dot) {
        dot.classList.remove('freshness-dot-ok', 'freshness-dot-warn', 'freshness-dot-stale');
        if (mins < 20) dot.classList.add('freshness-dot-ok');
        else if (mins < 60) dot.classList.add('freshness-dot-warn');
        else dot.classList.add('freshness-dot-stale');
      }
    }

    var asOfNode = $('data-as-of');
    if (asOfNode) {
      var asOfSource = state.dataThroughAt || state.generatedAt;
      asOfNode.textContent = formatAbsolute(asOfSource) || '—';
    }
  }

  // ---------------------------------------------------------------------
  // Podium
  // ---------------------------------------------------------------------

  function renderPodium(top3) {
    var container = $('podium');
    container.innerHTML = '';

    top3.forEach(function (member) {
      if (!member) return;
      var rank = member.rank;
      var slot = el('div', 'podium-slot rank-' + rank);

      if (rank === 1) {
        slot.appendChild(el('div', 'podium-crown', '👑'));
      }
      slot.appendChild(el('div', 'podium-medal', rank === 1 ? '🥇' : rank === 2 ? '🥈' : '🥉'));

      var clickable = canOpenProfile(member);
      var identity = el(clickable ? 'button' : 'div', 'podium-identity' + (clickable ? ' profile-clickable' : ''));
      if (clickable) {
        identity.type = 'button';
        identity.addEventListener('click', function () {
          openProfile(member.userId);
        });
      }

      var avatarWrap = el('div', 'podium-avatar-wrap');
      avatarWrap.appendChild(avatarNode(member, rank === 1 ? 'podium-1' : 'podium-23'));
      identity.appendChild(avatarWrap);

      identity.appendChild(el('div', 'podium-name', escapeHtml(member.name || member.email)));
      slot.appendChild(identity);

      var pointsNode = el('div', 'podium-points', '0');
      slot.appendChild(pointsNode);

      if (member.tier) {
        var chip = el('span', 'tier-chip', escapeHtml(member.tier));
        chip.style.background = tierColor(member.tier);
        slot.appendChild(chip);
      }

      if (Array.isArray(member.questsCompleted) && member.questsCompleted.length) {
        var podiumQuestsWrap = el('div', 'podium-quests');
        member.questsCompleted.forEach(function (q) {
          podiumQuestsWrap.appendChild(questChip(q));
        });
        slot.appendChild(podiumQuestsWrap);
      }

      container.appendChild(slot);

      var prev = state.prevSnapshot.get(member.userId);
      animateNumber(pointsNode, prev ? prev.points : 0, member.points, formatPoints);
    });

    var newTop = top3[0] ? top3[0].userId : null;
    if (newTop && newTop !== state.lastTopUserId && window.fireConfetti) {
      window.fireConfetti();
    }
    state.lastTopUserId = newTop;
  }

  // ---------------------------------------------------------------------
  // Your card
  // ---------------------------------------------------------------------

  function renderYourCard(members) {
    var wrap = $('your-card-wrap');
    wrap.innerHTML = '';

    var me =
      state.me &&
      members.find(function (m) {
        return m.email && m.email.toLowerCase() === state.me.email.toLowerCase();
      });

    var card = el('section', 'your-card');

    if (!me) {
      card.innerHTML =
        '<div class="your-card-stats">' +
        '<div class="your-card-row1"><span class="your-card-rank">No activity for you in this window yet</span></div>' +
        '<div class="progress-label">Use Claude a bit and check back after the next push.</div>' +
        '</div>';
      wrap.appendChild(card);
      return;
    }

    var clickable = canOpenProfile(me);
    var identity = el(clickable ? 'button' : 'div', 'your-card-identity' + (clickable ? ' profile-clickable' : ''));
    if (clickable) {
      identity.type = 'button';
      identity.addEventListener('click', function () {
        openProfile(me.userId);
      });
    }
    identity.appendChild(avatarNode(me, 'lg'));
    identity.appendChild(el('div', '', '<strong>' + escapeHtml(me.name || me.email) + '</strong>'));
    card.appendChild(identity);

    var stats = el('div', 'your-card-stats');
    var row1 = el('div', 'your-card-row1');
    row1.appendChild(el('span', 'your-card-rank', '#' + (me.rank ?? '—') + ' overall'));
    var pointsEl = el('span', 'your-card-points', '0');
    row1.appendChild(pointsEl);
    if (me.tier) {
      var chip = el('span', 'tier-chip', escapeHtml(me.tier));
      chip.style.background = tierColor(me.tier);
      row1.appendChild(chip);
    }
    if (me.streakDays) {
      row1.appendChild(el('span', 'streak', '🔥 ' + me.streakDays + '-day streak'));
    }
    stats.appendChild(row1);

    var progress = computeTierProgress(me, members);
    var track = el('div', 'progress-track');
    var fill = el('div', 'progress-fill');
    fill.style.width = '0%';
    track.appendChild(fill);
    stats.appendChild(track);
    stats.appendChild(el('div', 'progress-label', escapeHtml(progress.label)));
    requestAnimationFrame(function () {
      fill.style.width = progress.pct + '%';
    });

    card.appendChild(stats);

    renderHygieneNote(card, me);

    var questsWrap = el('div', 'your-card-badges');
    (me.questsCompleted || []).forEach(function (q) {
      questsWrap.appendChild(questChip(q));
    });
    card.appendChild(questsWrap);

    // nextMilestone lives on the `all`-window member entry. When we're
    // already viewing `all`, take it straight off `me` (and refresh the
    // cache); otherwise fall back to the cached copy fetched separately (see
    // fetchMyProgress) so it still shows up on whatever window is open.
    var nextMilestone;
    if (state.currentWindow === 'all') {
      nextMilestone = me.nextMilestone || null;
      state.myNextMilestone = nextMilestone;
    } else {
      nextMilestone = state.myNextMilestone || null;
    }
    renderMilestone(card, nextMilestone);

    wrap.appendChild(card);

    var prev = state.prevSnapshot.get(me.userId);
    animateNumber(pointsEl, prev ? prev.points : 0, me.points, formatPoints);
  }

  // Achievement tags now live in the profile modal only (see
  // renderProfileModal) — this just renders the "next milestone" progress
  // bar, still shown inline on the leaderboard.
  function renderMilestone(card, nextMilestone) {
    if (nextMilestone && typeof nextMilestone.target === 'number' && nextMilestone.target > 0) {
      var current = typeof nextMilestone.current === 'number' ? nextMilestone.current : 0;
      var pct = Math.max(2, Math.min(100, (current / nextMilestone.target) * 100));
      var msWrap = el('div', 'milestone-wrap');
      var msTrack = el('div', 'progress-track');
      var msFill = el('div', 'progress-fill');
      msFill.style.width = '0%';
      msTrack.appendChild(msFill);
      msWrap.appendChild(msTrack);
      msWrap.appendChild(
        el(
          'div',
          'progress-label',
          escapeHtml(formatPoints(current) + ' / ' + formatPoints(nextMilestone.target) + ' to ' + (nextMilestone.label || 'next milestone'))
        )
      );
      card.appendChild(msWrap);
      requestAnimationFrame(function () {
        msFill.style.width = pct + '%';
      });
    }
  }

  // ---------------------------------------------------------------------
  // Champion banner / Rising star / Hall of Fame
  // ---------------------------------------------------------------------

  function updateSpotlightRowVisibility() {
    var row = $('spotlight-row');
    if (!row) return;
    var championVisible = !$('champion-banner').classList.contains('hidden');
    var risingVisible = !$('rising-star-card').classList.contains('hidden');
    row.classList.toggle('hidden', !championVisible && !risingVisible);
  }

  function renderChampionBanner(champion, seasonMeta) {
    var node = $('champion-banner');
    if (!node) return;
    node.innerHTML = '';
    if (!champion) {
      node.classList.add('hidden');
      return;
    }
    node.classList.remove('hidden');
    node.appendChild(avatarNode(champion, 'lg'));
    var info = el('div', 'champion-info');
    var titleText = '👑 Season Champion' + (seasonMeta && seasonMeta.label ? ' — ' + seasonMeta.label : '');
    info.appendChild(el('div', 'champion-title', escapeHtml(titleText)));
    info.appendChild(el('div', 'champion-name', escapeHtml(champion.name || champion.email || 'Unknown')));
    info.appendChild(el('div', 'champion-points', formatPoints(champion.points) + ' pts'));
    node.appendChild(info);
  }

  function renderRisingStar(risingStar) {
    var node = $('rising-star-card');
    if (!node) return;
    node.innerHTML = '';
    if (!risingStar) {
      node.classList.add('hidden');
      return;
    }
    node.classList.remove('hidden');
    node.appendChild(avatarNode(risingStar, 'md'));
    var gain = risingStar.rankGain || 0;
    var text =
      '🚀 Rising Star — ' +
      (risingStar.name || 'Someone') +
      ' climbed ' +
      gain +
      (gain === 1 ? ' spot' : ' spots') +
      ' this week (#' +
      risingStar.fromRank +
      ' → #' +
      risingStar.toRank +
      ')';
    node.appendChild(el('div', 'rising-star-text', escapeHtml(text)));
  }

  function renderHallOfFame(list) {
    var section = $('hall-of-fame');
    var listNode = $('hof-list');
    var countNode = $('hof-count');
    var caret = document.querySelector('#hof-toggle .hof-caret');
    if (!section || !listNode) return;

    if (!Array.isArray(list) || list.length === 0) {
      section.classList.add('hidden');
      listNode.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    if (countNode) countNode.textContent = '(' + list.length + ')';

    listNode.innerHTML = '';
    list.forEach(function (entry) {
      var row = el('div', 'hof-row');
      row.appendChild(el('div', 'hof-season', escapeHtml(entry.label || entry.seasonId || '')));
      row.appendChild(el('div', 'hof-champ', '🏆 ' + escapeHtml(entry.championName || entry.championEmail || 'Unknown')));
      row.appendChild(el('div', 'hof-points', formatPoints(entry.points)));
      listNode.appendChild(row);
    });

    // Collapse by default once the list gets long; short lists start open.
    var shouldCollapse = list.length > 3;
    listNode.classList.toggle('hidden', shouldCollapse);
    if (caret) caret.textContent = shouldCollapse ? '▾' : '▴';
  }

  function wireHallOfFameToggle() {
    var btn = $('hof-toggle');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var listNode = $('hof-list');
      var caret = btn.querySelector('.hof-caret');
      if (!listNode) return;
      var willShow = listNode.classList.contains('hidden');
      listNode.classList.toggle('hidden', !willShow);
      if (caret) caret.textContent = willShow ? '▴' : '▾';
    });
  }

  function updateSeasonOptionTooltip(seasonMeta) {
    var sel = $('window-select');
    if (!sel) return;
    var opt = sel.querySelector('option[value="season"]');
    if (opt && seasonMeta && seasonMeta.label) {
      opt.title = seasonMeta.label;
    }
  }

  // ---------------------------------------------------------------------
  // Company Goal meter
  // ---------------------------------------------------------------------

  function formatMetricValue(metric, value) {
    if (value === null || value === undefined || Number.isNaN(value)) return '—';
    if (metric === 'tokens') return formatCompact(value);
    return formatPoints(value);
  }

  var METRIC_LABELS = {
    requests: 'requests',
    tokens: 'tokens',
    activityPoints: 'activity points',
    tms_completed: 'TMS tasks completed',
    tms_updates: 'TMS updates',
  };

  function metricLabel(metric) {
    return METRIC_LABELS[metric] || metric;
  }

  // A `pct`/`progress` value from the collector may arrive as either a
  // fraction (0-1) or an already-scaled percentage (0-100). Normalize
  // defensively so either shape renders correctly, and fall back to
  // computing it ourselves from value/target when it's missing entirely.
  function normalizePct(pct, value, target) {
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      var scaled = pct <= 1 ? pct * 100 : pct;
      return Math.max(0, Math.min(100, scaled));
    }
    if (typeof value === 'number' && typeof target === 'number' && target > 0) {
      return Math.max(0, Math.min(100, (value / target) * 100));
    }
    return 0;
  }

  function renderGoalMeter(goal) {
    var section = $('goal-meter');
    if (!section) return;
    if (!goal || !goal.enabled) {
      section.classList.add('hidden');
      return;
    }
    section.classList.remove('hidden');

    var pct = normalizePct(goal.pct, goal.current, goal.target);
    var celebrating = pct >= 100;
    section.classList.toggle('goal-meter-complete', celebrating);

    var labelNode = $('goal-meter-label');
    if (labelNode) labelNode.textContent = (celebrating ? '🎉 ' : '🎯 ') + (goal.label || 'Company Goal');

    var windowNode = $('goal-meter-window');
    if (windowNode) windowNode.textContent = windowLabelFor(goal.window) || '';

    var numbersNode = $('goal-meter-numbers');
    if (numbersNode) {
      numbersNode.textContent =
        formatMetricValue(goal.metric, goal.current) + ' / ' + formatMetricValue(goal.metric, goal.target) + ' ' + metricLabel(goal.metric);
    }

    var pctNode = $('goal-meter-pct');
    if (pctNode) pctNode.textContent = Math.round(pct) + '%';

    var fill = $('goal-meter-fill');
    if (fill) {
      requestAnimationFrame(function () {
        fill.style.width = pct + '%';
      });
    }
  }

  // ---------------------------------------------------------------------
  // Active Quests
  // ---------------------------------------------------------------------

  function questProgressRow(entry, quest, isMe) {
    var row = el('div', 'quest-progress-row' + (isMe ? ' quest-progress-row-me' : ''));
    var pct = normalizePct(entry.progress, entry.value, quest.target);
    var nameEl = el('span', 'quest-progress-name');
    nameEl.textContent = (entry.completed ? '✓ ' : '') + (entry.name || entry.department || 'Unknown');
    row.appendChild(nameEl);
    var track = el('div', 'progress-track quest-progress-track');
    var fill = el('div', 'progress-fill');
    fill.style.width = '0%';
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', 'quest-progress-value', formatMetricValue(quest.metric, entry.value)));
    requestAnimationFrame(function () {
      fill.style.width = pct + '%';
    });
    return row;
  }

  function renderQuestCard(quest) {
    var card = el('div', 'quest-card' + (quest.active === false ? ' quest-card-inactive' : ''));

    var head = el('div', 'quest-card-head');
    var titleEl = el('div', 'quest-card-title', escapeHtml(quest.title || 'Quest'));
    head.appendChild(titleEl);
    if (quest.bonusPoints) {
      head.appendChild(el('span', 'quest-bonus-chip', '+' + formatPoints(quest.bonusPoints) + ' pts'));
    }
    card.appendChild(head);

    if (quest.description) {
      card.appendChild(el('div', 'quest-card-desc', escapeHtml(quest.description)));
    }

    var caption =
      metricLabel(quest.metric).replace(/^./, function (c) { return c.toUpperCase(); }) +
      ' · target ' +
      formatMetricValue(quest.metric, quest.target) +
      ' · ' +
      windowLabelFor(quest.window || 'season') +
      ' · ' +
      (quest.scope === 'team' ? 'Team' : 'Individual');
    card.appendChild(el('div', 'quest-card-caption', escapeHtml(caption)));

    var progress = (quest.progress && quest.progress) || {};
    var completedCount = typeof progress.completedCount === 'number' ? progress.completedCount : 0;
    card.appendChild(el('div', 'quest-card-completed', '🏁 ' + completedCount + ' completed'));

    if (quest.scope === 'team') {
      var teamRows = Array.isArray(progress.team) ? progress.team : [];
      if (teamRows.length) {
        var teamWrap = el('div', 'quest-progress-list');
        teamRows
          .slice()
          .sort(function (a, b) {
            return normalizePct(b.progress, b.value, quest.target) - normalizePct(a.progress, a.value, quest.target);
          })
          .forEach(function (entry) {
            teamWrap.appendChild(questProgressRow(entry, quest, false));
          });
        card.appendChild(teamWrap);
      }
    } else {
      var individualRows = Array.isArray(progress.individual) ? progress.individual : [];
      var meEntry = null;
      if (state.me) {
        meEntry = individualRows.find(function (entry) {
          var entryName = (entry.name || '').toLowerCase();
          var entryEmail = (entry.email || '').toLowerCase();
          var myName = (state.me.name || '').toLowerCase();
          var myEmail = (state.me.email || '').toLowerCase();
          return (entryEmail && entryEmail === myEmail) || (entryName && entryName === myName);
        });
      }
      if (meEntry) {
        var myWrap = el('div', 'quest-progress-list quest-progress-mine');
        myWrap.appendChild(questProgressRow(meEntry, quest, true));
        card.appendChild(myWrap);
      }

      var top = individualRows
        .slice()
        .sort(function (a, b) {
          return normalizePct(b.progress, b.value, quest.target) - normalizePct(a.progress, a.value, quest.target);
        })
        .slice(0, 3)
        .filter(function (entry) {
          return !meEntry || entry !== meEntry;
        });
      if (top.length) {
        var topWrap = el('div', 'quest-top-list');
        topWrap.appendChild(el('div', 'quest-top-title', 'Top progress'));
        top.forEach(function (entry) {
          var line = el('div', 'quest-top-row');
          line.appendChild(el('span', '', (entry.completed ? '✓ ' : '') + escapeHtml(entry.name || 'Unknown')));
          line.appendChild(el('span', '', formatMetricValue(quest.metric, entry.value)));
          topWrap.appendChild(line);
        });
        card.appendChild(topWrap);
      }
    }

    return card;
  }

  function renderQuests(quests) {
    var section = $('quests-section');
    var listNode = $('quests-list');
    if (!section || !listNode) return;

    var active = Array.isArray(quests) ? quests.filter(function (q) { return q && q.active !== false; }) : [];
    state.quests = active;

    if (!active.length) {
      section.classList.add('hidden');
      listNode.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    listNode.innerHTML = '';
    active.forEach(function (quest) {
      listNode.appendChild(renderQuestCard(quest));
    });
  }

  function questChip(q) {
    var chip = el('span', 'quest-chip', escapeHtml(q.emoji || '🎯'));
    if (q.title) chip.setAttribute('data-tip', q.title);
    return chip;
  }

  function computeTierProgress(me, members) {
    var idx = TIER_ORDER.indexOf(me.tier);
    if (idx === -1) {
      return { pct: 8, label: me.tier ? me.tier : 'Unranked - keep going' };
    }
    var next = TIER_ORDER[idx + 1];
    if (!next) {
      return { pct: 100, label: 'Top tier — ' + me.tier + ' 🎉' };
    }
    var candidates = members.filter(function (m) {
      return m.tier === next && typeof m.points === 'number';
    });
    if (candidates.length === 0) {
      return { pct: 55, label: 'Climbing toward ' + next };
    }
    var target = Math.min.apply(
      null,
      candidates.map(function (m) {
        return m.points;
      })
    );
    var pct = target > 0 ? Math.max(4, Math.min(100, (me.points / target) * 100)) : 100;
    return { pct: pct, label: formatPoints(me.points) + ' / ~' + formatPoints(target) + ' to ' + next };
  }

  // ---------------------------------------------------------------------
  // TMS Hygiene helpers
  // ---------------------------------------------------------------------

  var HYGIENE_RATINGS = { good: true, watch: true, poor: true };

  function hygieneClass(rating) {
    return HYGIENE_RATINGS[rating] ? rating : null;
  }

  function hygieneDot(rating) {
    var cls = hygieneClass(rating);
    if (!cls) return null;
    var dot = el('span', 'hygiene-dot ' + cls);
    dot.setAttribute(
      'title',
      cls === 'good' ? 'TMS hygiene: good' : cls === 'watch' ? 'TMS hygiene: watch' : 'TMS hygiene: poor'
    );
    return dot;
  }

  function ontopofitBadge(member) {
    if (!member || !member.ontopofit) return null;
    var span = el('span', 'ontopofit-badge', escapeHtml(member.ontopofit));
    span.setAttribute('title', 'On Top of It — TMS hygiene is spotless');
    return span;
  }

  function renderHygieneNote(card, me) {
    if (state.tmsAvailable === false) {
      card.appendChild(el('div', 'hygiene-note unavailable', 'TMS stats temporarily unavailable'));
      return;
    }

    var hygiene = me && me.hygiene;
    var cls = hygiene && hygieneClass(hygiene.rating);
    if (cls === 'good') {
      card.appendChild(el('div', 'hygiene-note good', '✅ On top of TMS'));
    } else if (cls === 'watch' || cls === 'poor') {
      var overdue = Number(hygiene.overdue) || 0;
      var stale = Number(hygiene.stale) || 0;
      var text =
        'You have ' +
        overdue +
        ' overdue and ' +
        stale +
        ' stale TMS tasks — clear them to climb';
      card.appendChild(el('div', 'hygiene-note ' + cls, escapeHtml(text)));
    }

    if (me && me.tms && typeof me.tms.completedCount === 'number') {
      card.appendChild(el('div', 'tms-completed-stat', '✅ ' + me.tms.completedCount.toLocaleString() + ' TMS tasks completed'));
    }
  }

  function renderTmsFootnote(payload) {
    var node = $('tms-footnote');
    if (!node) return;
    if (payload.tmsAvailable === false) {
      node.textContent = 'TMS stats temporarily unavailable';
      node.classList.remove('hidden');
      return;
    }
    if (payload.tmsThrough) {
      var formatted = formatAbsolute(payload.tmsThrough) || payload.tmsThrough;
      node.textContent = 'TMS data as of ' + formatted;
      node.classList.remove('hidden');
      return;
    }
    node.classList.add('hidden');
  }

  // ---------------------------------------------------------------------
  // Team-vs-Team standings (real org hierarchy, Claude-only scoring -
  // see leaderboard-dashboard-main/src/teams.js. TMS hygiene is a later
  // phase, merged into these same team objects rather than a separate
  // parallel system).
  // ---------------------------------------------------------------------

  function windowLabelFor(key) {
    if (!key) return '';
    return WINDOW_LABELS[key] || key;
  }

  // Mirrors renderPodium() for players: top 3 teams, crown + confetti for
  // #1. Each slot is clickable - toggles a members list in the shared panel
  // below the podium (an accordion: click again to close, click a different
  // team to switch straight to it).
  function renderTeamPodium(top3) {
    var container = $('team-podium');
    var expandPanel = $('team-podium-members');
    if (!container) return;
    container.innerHTML = '';
    if (expandPanel) {
      expandPanel.innerHTML = '';
      expandPanel.classList.add('hidden');
      expandPanel.dataset.teamId = '';
    }

    top3.forEach(function (team) {
      if (!team) return;
      var rank = team.rank;
      var slot = el('button', 'podium-slot team-podium-slot rank-' + rank);
      slot.type = 'button';

      if (rank === 1) {
        slot.appendChild(el('div', 'podium-crown', '👑'));
      }
      slot.appendChild(el('div', 'podium-medal', rank === 1 ? '🥇' : rank === 2 ? '🥈' : '🥉'));

      var avatarWrap = el('div', 'podium-avatar-wrap');
      avatarWrap.appendChild(el('div', 'avatar team-podium-avatar' + (rank === 1 ? ' podium-1' : ' podium-23'), '🏳️'));
      slot.appendChild(avatarWrap);

      slot.appendChild(el('div', 'podium-name', escapeHtml(team.name)));
      var orgChip = orgTag(team.org);
      if (orgChip) slot.appendChild(orgChip);
      if (team.tl && team.tl.name) {
        slot.appendChild(el('div', 'podium-team-tl', escapeHtml(team.tl.name + "'s Team")));
      }
      slot.appendChild(el('div', 'podium-points', formatPoints(team.score)));

      slot.addEventListener('click', function () {
        if (!expandPanel) return;
        var alreadyOpenForThisTeam = expandPanel.dataset.teamId === team.id && !expandPanel.classList.contains('hidden');
        document.querySelectorAll('.team-podium-slot').forEach(function (s) {
          s.classList.remove('expanded');
        });
        if (alreadyOpenForThisTeam) {
          expandPanel.classList.add('hidden');
          expandPanel.dataset.teamId = '';
          return;
        }
        expandPanel.innerHTML = '';
        (team.members || []).forEach(function (m) {
          expandPanel.appendChild(renderTeamMemberRow(m));
        });
        expandPanel.dataset.teamId = team.id;
        expandPanel.classList.remove('hidden');
        slot.classList.add('expanded');
      });

      container.appendChild(slot);
    });

    var newTop = top3[0] ? top3[0].id : null;
    if (newTop && newTop !== state.lastTopTeamId && window.fireConfetti) {
      window.fireConfetti();
    }
    state.lastTopTeamId = newTop;
  }

  async function fetchTeamsPage(windowKey) {
    var url = windowKey ? '/api/teams?window=' + encodeURIComponent(windowKey) : '/api/teams';
    var data = await fetchJSON(url);
    renderTeamsPage(data);
  }

  function renderTeamChampionBanner(team) {
    var node = $('team-champion-banner');
    if (!node) return;
    node.innerHTML = '';
    if (!team) {
      node.classList.add('hidden');
      return;
    }
    node.classList.remove('hidden');
    node.appendChild(el('div', 'champion-emoji-avatar', '🏆'));
    var info = el('div', 'champion-info');
    info.appendChild(el('div', 'champion-title', 'Season Champion Team'));
    info.appendChild(el('div', 'champion-name', escapeHtml(team.name)));
    info.appendChild(el('div', 'champion-points', formatPoints(team.score) + ' pts'));
    node.appendChild(info);
  }

  function renderRisingTeamCard(team) {
    var node = $('team-rising-card');
    if (!node) return;
    node.innerHTML = '';
    if (!team) {
      node.classList.add('hidden');
      return;
    }
    node.classList.remove('hidden');
    node.appendChild(el('div', 'rising-emoji-avatar', '🚀'));
    var gain = team.rankGain || 0;
    // Always Season-standings-based (this week's competition), independent
    // of whichever window is selected below - spelled out explicitly so the
    // rank numbers here are never mistaken for the currently-selected
    // window's ranking.
    var text =
      'Rising Team — ' +
      (team.name || 'A team') +
      ' climbed ' +
      gain +
      (gain === 1 ? ' spot' : ' spots') +
      ' this week (Season standings: #' +
      team.fromRank +
      ' → #' +
      team.toRank +
      ')';
    node.appendChild(el('div', 'rising-star-text', escapeHtml(text)));
  }

  function renderTeamHallOfWeek(list) {
    var section = $('team-hall-of-week');
    var listNode = $('team-hof-list');
    var countNode = $('team-hof-count');
    var caret = document.querySelector('#team-hof-toggle .hof-caret');
    if (!section || !listNode) return;

    if (!Array.isArray(list) || list.length === 0) {
      section.classList.add('hidden');
      listNode.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    if (countNode) countNode.textContent = '(' + list.length + ')';

    listNode.innerHTML = '';
    list.forEach(function (entry) {
      var row = el('div', 'hof-row');
      row.appendChild(el('div', 'hof-season', escapeHtml(entry.label || entry.seasonId || '')));
      row.appendChild(el('div', 'hof-champ', '🏆 ' + escapeHtml(entry.teamName || 'Unknown')));
      row.appendChild(el('div', 'hof-points', formatPoints(entry.score)));
      listNode.appendChild(row);
    });

    var shouldCollapse = list.length > 3;
    listNode.classList.toggle('hidden', shouldCollapse);
    if (caret) caret.textContent = shouldCollapse ? '▾' : '▴';
  }

  function wireTeamHallOfWeekToggle() {
    var btn = $('team-hof-toggle');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var listNode = $('team-hof-list');
      var caret = btn.querySelector('.hof-caret');
      if (!listNode) return;
      var willShow = listNode.classList.contains('hidden');
      listNode.classList.toggle('hidden', !willShow);
      if (caret) caret.textContent = willShow ? '▴' : '▾';
    });
  }

  function renderTeamStatsRow(teams) {
    var row = $('team-stats-row');
    if (!row) return;
    row.innerHTML = '';
    if (!teams.length) {
      row.classList.add('hidden');
      return;
    }
    row.classList.remove('hidden');
    var totals = teams.reduce(
      function (acc, t) {
        acc.activeMembers += t.activeMembers;
        acc.totalMembers += t.totalMembers;
        acc.requests += t.requests;
        acc.tokens += t.tokens;
        acc.score += t.score;
        return acc;
      },
      { activeMembers: 0, totalMembers: 0, requests: 0, tokens: 0, score: 0 }
    );

    row.appendChild(statBlock('Active Members', totals.activeMembers + ' / ' + totals.totalMembers));
    row.appendChild(statBlock('Total Requests', totals.requests.toLocaleString()));
    row.appendChild(statBlock('Total Tokens', formatCompact(totals.tokens)));
    row.appendChild(statBlock('Total Score', formatPoints(totals.score)));
  }

  function teamMoveIndicator(delta) {
    if (delta == null) return { cls: 'move-flat', text: '–' };
    if (delta > 0) return { cls: 'move-up', text: '▲' + delta };
    if (delta < 0) return { cls: 'move-down', text: '▼' + Math.abs(delta) };
    return { cls: 'move-flat', text: '–' };
  }

  // Several team names repeat across the two orgs (e.g. "Full Stack" exists
  // under both Adiance and VMukti) - this disambiguates them everywhere a
  // team name is shown.
  function orgTag(org) {
    if (!org) return null;
    var label = org === 'adiance' ? 'Adiance' : org === 'vmukti' ? 'VMukti' : org;
    return el('span', 'org-tag org-tag-' + org, escapeHtml(label));
  }

  function renderTeamMemberRow(member) {
    var clickable = canOpenProfile(member);
    var row = el(clickable ? 'button' : 'div', 'team-member-row' + (clickable ? ' profile-clickable' : ''));
    if (clickable) {
      row.type = 'button';
      row.addEventListener('click', function () {
        openProfile(member.userId);
      });
    }
    row.appendChild(avatarNode(member));
    var nameWrap = el('div', 'team-member-name-wrap');
    nameWrap.appendChild(el('div', 'team-member-name', escapeHtml(member.name || member.email || 'Unknown')));
    if (member.tier) {
      var chip = el('span', 'tier-chip team-member-tier', escapeHtml(member.tier));
      chip.style.background = tierColor(member.tier);
      nameWrap.appendChild(chip);
    }
    row.appendChild(nameWrap);
    row.appendChild(el('div', 'team-member-points', formatPoints(member.points)));
    return row;
  }

  function renderTeamRow(team) {
    var row = el('div', 'team-row');

    var header = el('button', 'team-row-header');
    header.type = 'button';

    var rankNode = el(
      'div',
      'team-rank',
      team.rank <= 3 ? (team.rank === 1 ? '🥇' : team.rank === 2 ? '🥈' : '🥉') : '#' + team.rank
    );
    header.appendChild(rankNode);

    var move = teamMoveIndicator(team.delta);
    header.appendChild(el('div', 'move-indicator ' + move.cls, move.text));

    var identity = el('div', 'team-identity');
    var nameLine = el('div', 'team-name-line');
    nameLine.appendChild(el('span', 'team-name', escapeHtml(team.name)));
    var orgChip = orgTag(team.org);
    if (orgChip) nameLine.appendChild(orgChip);
    identity.appendChild(nameLine);
    var metaBits = [];
    if (team.tl && team.tl.name) metaBits.push('TL: ' + team.tl.name);
    if (team.mostActiveMember && team.mostActiveMember.name) metaBits.push('⭐ ' + team.mostActiveMember.name);
    if (metaBits.length) identity.appendChild(el('div', 'team-meta', escapeHtml(metaBits.join(' · '))));
    header.appendChild(identity);

    var stats = el('div', 'team-row-stats');
    stats.appendChild(el('div', 'team-stat-cell', team.activeMembers + '/' + team.totalMembers + '<span>active</span>'));
    stats.appendChild(el('div', 'team-stat-cell', team.requests.toLocaleString() + '<span>reqs</span>'));
    stats.appendChild(el('div', 'team-stat-cell', formatCompact(team.tokens) + '<span>tok</span>'));
    header.appendChild(stats);

    header.appendChild(el('div', 'team-score', formatPoints(team.score) + '<span>score</span>'));
    header.appendChild(el('span', 'team-caret', '▾'));

    var membersWrap = el('div', 'team-members hidden');
    (team.members || []).forEach(function (m) {
      membersWrap.appendChild(renderTeamMemberRow(m));
    });

    header.addEventListener('click', function () {
      var willShow = membersWrap.classList.contains('hidden');
      membersWrap.classList.toggle('hidden', !willShow);
      header.classList.toggle('expanded', willShow);
    });

    row.appendChild(header);
    row.appendChild(membersWrap);
    return row;
  }

  // `rest` = teams beyond the podium's top 3 (may be empty with a small
  // roster); `hasAnyTeams` decides the empty-state, based on the FULL list
  // so a small org (<=3 teams, all shown on the podium) isn't mistaken for
  // "no team activity."
  function renderTeamsList(rest, hasAnyTeams) {
    var container = $('teams-list');
    var listSection = $('teams-list-section');
    var emptyState = $('teams-empty-state');
    if (!container) return;

    container.innerHTML = '';
    if (!hasAnyTeams) {
      if (listSection) listSection.classList.add('hidden');
      if (emptyState) emptyState.classList.remove('hidden');
      return;
    }
    if (listSection) listSection.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');

    rest.forEach(function (t) {
      container.appendChild(renderTeamRow(t));
    });
  }

  function renderTeamsPage(data) {
    var toggle = $('view-toggle');
    if (!data || data.warmingUp) return;
    if (toggle) toggle.classList.remove('hidden');

    var teams = Array.isArray(data.teams) ? data.teams : [];
    state.lastTeams = teams;

    var noteNode = $('teams-window-note');
    if (noteNode) noteNode.textContent = windowLabelFor(data.window);

    renderTeamChampionBanner(data.championTeam || null);
    renderRisingTeamCard(data.risingTeam || null);
    var championVisible = !$('team-champion-banner').classList.contains('hidden');
    var risingVisible = !$('team-rising-card').classList.contains('hidden');
    var spotlightRow = $('team-spotlight-row');
    if (spotlightRow) spotlightRow.classList.toggle('hidden', !championVisible && !risingVisible);

    renderTeamHallOfWeek(data.hallOfWeek || []);
    renderTeamPodium(teams.slice(0, 3));
    renderTeamStatsRow(teams);
    renderTeamsList(teams.slice(3), teams.length > 0);

    // Re-apply the currently selected view rather than unconditionally
    // showing teams-view - this runs on every periodic refresh, so without
    // this a later refresh would silently re-reveal teams-view even while
    // the Players tab is active.
    setActiveView(state.view);
  }

  // ---------------------------------------------------------------------
  // TMS task status (admin-only tab) - same team rosters as the Teams tab,
  // with each Claude-using member's real TMS task counts + hygiene rating.
  // /api/admin/members is already requireAdmin-protected server-side, so
  // this is safe even though it's called from the public board's script.
  // ---------------------------------------------------------------------

  function tmsHygieneRating(overdue, stale) {
    var total = (overdue || 0) + (stale || 0);
    if (total === 0) return 'good';
    if (total <= 5) return 'watch';
    return 'poor';
  }

  function tmsStatCell(label, value) {
    var cell = el('div', 'tms-stat-cell');
    cell.appendChild(el('div', 'tms-stat-value', String(value || 0)));
    cell.appendChild(el('div', 'tms-stat-label', label));
    return cell;
  }

  function renderTmsMemberRow(member, fullMember) {
    var row = el('div', 'tms-member-row');
    row.appendChild(avatarNode(member));
    row.appendChild(el('div', 'tms-member-name', escapeHtml(member.name || member.email || 'Unknown')));

    var hasTmsRecord = fullMember && Array.isArray(fullMember.department) && fullMember.department.length > 0;
    if (!hasTmsRecord) {
      row.appendChild(el('div', 'tms-no-record', 'No TMS record'));
      return row;
    }

    var tms = fullMember.tms || {};
    var stats = el('div', 'tms-member-stats');
    stats.appendChild(tmsStatCell('Created', tms.createdCount));
    stats.appendChild(tmsStatCell('Completed', tms.completedCount));
    stats.appendChild(tmsStatCell('Updated', tms.updatedCount));
    stats.appendChild(tmsStatCell('On-time', tms.onTimeCompletions));
    stats.appendChild(tmsStatCell('Overdue', tms.overdueCount));
    stats.appendChild(tmsStatCell('Stale', tms.staleCount));
    row.appendChild(stats);

    var rating = tmsHygieneRating(tms.overdueCount, tms.staleCount);
    var icon = rating === 'good' ? '✅' : rating === 'watch' ? '⚠️' : '🔴';
    var label = rating.charAt(0).toUpperCase() + rating.slice(1);
    row.appendChild(el('span', 'hygiene-chip ' + rating, icon + ' ' + label));
    return row;
  }

  function renderTmsOverview(teams, membersByEmail) {
    var container = $('tms-list');
    if (!container) return;
    container.innerHTML = '';

    if (!teams.length) {
      container.innerHTML = '<div class="profile-modal-status">No teams to show yet.</div>';
      return;
    }

    teams.forEach(function (team) {
      var card = el('div', 'tms-team-card');
      var header = el('div', 'tms-team-header');
      var nameLine = el('div', 'team-name-line');
      nameLine.appendChild(el('span', 'team-name', escapeHtml(team.name)));
      var orgChip = orgTag(team.org);
      if (orgChip) nameLine.appendChild(orgChip);
      header.appendChild(nameLine);
      card.appendChild(header);

      var rows = el('div', 'tms-member-rows');
      (team.members || []).forEach(function (m) {
        var fullMember = membersByEmail[String(m.email || '').toLowerCase()];
        rows.appendChild(renderTmsMemberRow(m, fullMember));
      });
      card.appendChild(rows);

      container.appendChild(card);
    });
  }

  var tmsOverviewLoadedOnce = false;

  async function fetchTmsOverview() {
    var container = $('tms-list');
    // Only show the loading placeholder on the very first load. This runs
    // every ~30s in the background (see refreshBoard/REFRESH_MS) to keep
    // data real-time - re-showing "Loading…" every cycle would flash the
    // whole section blank on a visible timer, which reads as the page
    // reloading. A background refresh should swap in fresh content quietly,
    // with the previous content staying on screen until it does.
    if (container && !tmsOverviewLoadedOnce) {
      container.innerHTML = '<div class="profile-modal-status">Loading TMS status…</div>';
    }
    try {
      // Always the `all` window's team rosters here, independent of
      // whatever Claude-usage window the board happens to have selected -
      // TMS task status isn't a "did they use Claude in this window"
      // concept, so someone with zero Claude activity in a short window
      // (e.g. Yesterday) must still show up here if they have real TMS data.
      var teamsResp = await fetchJSON('/api/teams?window=all');
      var membersResp = await fetchJSON('/api/admin/members');
      var membersByEmail = {};
      (membersResp.members || []).forEach(function (m) {
        membersByEmail[String(m.email || '').toLowerCase()] = m;
      });
      renderTmsOverview(Array.isArray(teamsResp.teams) ? teamsResp.teams : [], membersByEmail);
      tmsOverviewLoadedOnce = true;
    } catch (e) {
      if (container && !tmsOverviewLoadedOnce) {
        container.innerHTML = '<div class="profile-modal-status">Could not load TMS status.</div>';
      }
    }
  }

  // ---------------------------------------------------------------------
  // TMS Performance Tracking (admin-only) - combines Claude usage (requests)
  // with TMS task stats into a performance status + trend, both for
  // individuals and for teams. Sits above the existing team task-status
  // cards within the same #tms-view tab (same admin-only gating).
  // ---------------------------------------------------------------------

  function perfStatusChip(category) {
    if (!category) category = { id: 'not_enough_data', label: 'Not Enough Data', emoji: '⚪' };
    return el('span', 'perf-status ' + category.id, category.emoji + ' ' + category.label);
  }

  function perfTrendChip(trend) {
    if (!trend) return null;
    var arrow = trend.id === 'improving' ? '▲' : trend.id === 'declining' ? '▼' : trend.id === 'stable' ? '▬' : '·';
    return el('span', 'perf-trend ' + trend.id, arrow + ' ' + trend.label);
  }

  // One member's performance row - used nested inside its team's card
  // (Individual Employees was merged into Teams: each team card now shows
  // its own people directly underneath it, instead of a separate flat list).
  function renderPerfIndividualRow(row) {
    var el1 = el('div', 'perf-individual-row');
    el1.appendChild(avatarNode(row));
    var nameCol = el('div', 'perf-name-col');
    nameCol.appendChild(el('div', 'tms-member-name', escapeHtml(row.name || row.email || 'Unknown')));
    nameCol.appendChild(perfStatusChip(row.category));
    el1.appendChild(nameCol);

    var stats = el('div', 'tms-member-stats');
    stats.appendChild(tmsStatCell('Requests', row.requests));
    stats.appendChild(tmsStatCell('Score', row.points));
    stats.appendChild(tmsStatCell('Created', row.tms.createdCount));
    stats.appendChild(tmsStatCell('Completed', row.tms.completedCount));
    stats.appendChild(tmsStatCell('Overdue', row.tms.overdueCount));
    stats.appendChild(tmsStatCell('Stale', row.tms.staleCount));
    el1.appendChild(stats);

    var trendChip = perfTrendChip(row.trend);
    if (trendChip) el1.appendChild(trendChip);

    return el1;
  }

  function renderTeamPerformance(teams) {
    var container = $('perf-team-list');
    if (!container) return;
    container.innerHTML = '';

    var list = Array.isArray(teams) ? teams.slice() : [];
    if (!list.length) {
      container.innerHTML = '<div class="profile-modal-status">No team data to show yet.</div>';
      return;
    }

    var order = { needs_support: 0, needs_attention: 1, efficient_contributor: 2, excellent: 3, not_enough_data: 4 };
    list.sort(function (a, b) {
      var oa = order[a.category ? a.category.id : 'not_enough_data'];
      var ob = order[b.category ? b.category.id : 'not_enough_data'];
      if (oa !== ob) return oa - ob;
      return (b.requests || 0) - (a.requests || 0);
    });

    list.forEach(function (team) {
      var card = el('div', 'perf-team-card');
      var header = el('div', 'tms-team-header');
      var nameLine = el('div', 'team-name-line');
      nameLine.appendChild(el('span', 'team-name', escapeHtml(team.name)));
      var orgChip = orgTag(team.org);
      if (orgChip) nameLine.appendChild(orgChip);
      nameLine.appendChild(perfStatusChip(team.category));
      var trendChip = perfTrendChip(team.trend);
      if (trendChip) nameLine.appendChild(trendChip);
      header.appendChild(nameLine);
      card.appendChild(header);

      var stats = el('div', 'tms-member-stats perf-team-stats');
      stats.appendChild(tmsStatCell('Requests', team.requests));
      stats.appendChild(tmsStatCell('Score', team.score));
      stats.appendChild(tmsStatCell('Created', team.tms.createdCount));
      stats.appendChild(tmsStatCell('Completed', team.tms.completedCount));
      stats.appendChild(tmsStatCell('Overdue', team.tms.overdueCount));
      stats.appendChild(tmsStatCell('Stale', team.tms.staleCount));
      card.appendChild(stats);

      var memberRows = el('div', 'perf-team-members');
      var members = Array.isArray(team.members) ? team.members : [];
      if (members.length) {
        members.forEach(function (m) {
          memberRows.appendChild(renderPerfIndividualRow(m));
        });
      } else {
        memberRows.appendChild(el('div', 'tms-no-record', 'No employees with Claude activity in this window.'));
      }
      card.appendChild(memberRows);

      container.appendChild(card);
    });
  }

  var perfOverviewLoadedOnce = false;

  async function fetchPerformanceOverview() {
    var teamContainer = $('perf-team-list');
    // Same "quiet background refresh" rule as fetchTmsOverview: only show
    // the loading placeholder on the very first load, never on the ~30s
    // periodic re-fetches that follow - those should update the numbers
    // without ever flashing the section blank.
    if (!perfOverviewLoadedOnce && teamContainer) {
      teamContainer.innerHTML = '<div class="profile-modal-status">Loading performance data…</div>';
    }
    try {
      // Claude usage side follows whichever window is selected on the main
      // board (same as Players/Teams) - task counts stay a fixed rolling
      // 30-day snapshot regardless (see the legend box for why).
      var url = state.currentWindow
        ? '/api/admin/performance?window=' + encodeURIComponent(state.currentWindow)
        : '/api/admin/performance';
      var resp = await fetchJSON(url);
      var windowLabel = windowLabelFor(resp.window) || 'Admin only';
      var teamNote = $('perf-team-window-note');
      if (teamNote) teamNote.textContent = 'Admin only · Claude usage for ' + windowLabel + ' · tasks: latest 30-day snapshot';
      renderTeamPerformance(Array.isArray(resp.teams) ? resp.teams : []);
      perfOverviewLoadedOnce = true;
    } catch (e) {
      if (teamContainer && !perfOverviewLoadedOnce) {
        teamContainer.innerHTML = '<div class="profile-modal-status">Could not load performance data.</div>';
      }
    }
  }

  function setActiveView(view) {
    state.view = view;
    var playersView = $('players-view');
    var teamsView = $('teams-view');
    var tmsView = $('tms-view');
    var playersBtn = $('view-players-btn');
    var teamsBtn = $('view-teams-btn');
    var tmsBtn = $('view-tms-btn');
    if (playersView) playersView.classList.toggle('hidden', view !== 'players');
    if (teamsView) teamsView.classList.toggle('hidden', view !== 'teams');
    if (tmsView) tmsView.classList.toggle('hidden', view !== 'tms');
    if (playersBtn) {
      playersBtn.classList.toggle('active', view === 'players');
      playersBtn.setAttribute('aria-selected', String(view === 'players'));
    }
    if (teamsBtn) {
      teamsBtn.classList.toggle('active', view === 'teams');
      teamsBtn.setAttribute('aria-selected', String(view === 'teams'));
    }
    if (tmsBtn) {
      tmsBtn.classList.toggle('active', view === 'tms');
      tmsBtn.setAttribute('aria-selected', String(view === 'tms'));
    }
    var fab = $('jump-fab');
    if (fab && view !== 'players') fab.classList.add('hidden');

    // Always re-fetch fresh from /api/admin/members on every activation - no
    // "only load once" caching. setActiveView('tms') runs both on an
    // explicit tab click AND on every ~30s board auto-refresh while this
    // tab stays open (see renderTeamsPage's "re-apply the current view"
    // call), so the numbers shown are never older than the dashboard's
    // current data - the same real API-sourced data every other tab uses.
    if (view === 'tms') {
      fetchTmsOverview();
      fetchPerformanceOverview();
    }
  }

  function wireViewToggle() {
    var playersBtn = $('view-players-btn');
    var teamsBtn = $('view-teams-btn');
    var tmsBtn = $('view-tms-btn');
    if (playersBtn) playersBtn.addEventListener('click', function () { setActiveView('players'); });
    if (teamsBtn) teamsBtn.addEventListener('click', function () { setActiveView('teams'); });
    if (tmsBtn) tmsBtn.addEventListener('click', function () { setActiveView('tms'); });
  }

  // Sub-navigation within the TMS tab: Task Status / Individual Employees /
  // Teams. Purely a visibility toggle - all three sections' data is already
  // fetched fresh whenever the TMS tab itself is (re)activated (see
  // setActiveView), so switching sub-tabs never needs its own fetch.
  function setTmsSubView(view) {
    state.tmsSubView = view;
    var sections = { status: $('tms-sub-status'), teams: $('tms-sub-teams') };
    Object.keys(sections).forEach(function (key) {
      if (sections[key]) sections[key].classList.toggle('hidden', key !== view);
    });
    var buttons = document.querySelectorAll('.tms-subnav-btn');
    buttons.forEach(function (btn) {
      var isActive = btn.getAttribute('data-tms-sub') === view;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
  }

  function wireTmsSubnav() {
    var buttons = document.querySelectorAll('.tms-subnav-btn');
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setTmsSubView(btn.getAttribute('data-tms-sub'));
      });
    });
  }

  // ---------------------------------------------------------------------
  // Ranked list
  // ---------------------------------------------------------------------

  function renderList(rest) {
    var container = $('list-section');
    container.innerHTML = '';

    rest.forEach(function (member) {
      var isMe = state.me && member.email && member.email.toLowerCase() === state.me.email.toLowerCase();
      var prev = state.prevSnapshot.get(member.userId);
      var changed = prev && (prev.rank !== member.rank || prev.points !== member.points);

      var row = el('div', 'list-row' + (isMe ? ' is-me' : '') + (changed ? ' flash' : ''));
      row.dataset.userId = member.userId || '';

      row.appendChild(el('div', 'rank-num', String(member.rank ?? '—')));

      var delta = member.delta || 0;
      var moveClass = delta > 0 ? 'move-up' : delta < 0 ? 'move-down' : 'move-flat';
      var moveText = delta > 0 ? '▲' + delta : delta < 0 ? '▼' + Math.abs(delta) : '–';
      row.appendChild(el('div', 'move-indicator ' + moveClass, moveText));

      var clickable = canOpenProfile(member);
      var identity = el(clickable ? 'button' : 'div', 'row-identity' + (clickable ? ' profile-clickable' : ''));
      if (clickable) {
        identity.type = 'button';
        identity.addEventListener('click', function () {
          openProfile(member.userId);
        });
      }
      identity.appendChild(avatarNode(member));

      var nameWrap = el('div', 'row-name-wrap');
      var nameLine = el('div', 'row-name');
      var hygieneRating = member.hygiene && member.hygiene.rating;
      var dot = hygieneDot(hygieneRating);
      if (dot) nameLine.appendChild(dot);
      nameLine.appendChild(document.createTextNode(member.name || member.email || 'Unknown'));
      var badge = ontopofitBadge(member);
      if (badge) nameLine.appendChild(badge);
      if (isMe) nameLine.appendChild(el('span', 'you-tag', 'YOU'));
      nameWrap.appendChild(nameLine);

      var metaLine = el('div', 'row-meta');
      if (member.tier) {
        var chip = el('span', 'tier-chip', escapeHtml(member.tier));
        chip.style.background = tierColor(member.tier);
        metaLine.appendChild(chip);
      }
      var secondaryBits = [];
      if (typeof member.requests === 'number') secondaryBits.push(member.requests.toLocaleString() + ' reqs');
      if (typeof member.tokens === 'number') secondaryBits.push(formatCompact(member.tokens) + ' tok');
      if (typeof member.netSpend === 'number') secondaryBits.push('$' + member.netSpend.toFixed(2));
      if (secondaryBits.length) {
        metaLine.appendChild(el('span', 'row-secondary', secondaryBits.join(' · ')));
      }
      if (Array.isArray(member.questsCompleted) && member.questsCompleted.length) {
        var questsWrap = el('span', 'row-badges');
        member.questsCompleted.forEach(function (q) {
          questsWrap.appendChild(questChip(q));
        });
        metaLine.appendChild(questsWrap);
      }
      nameWrap.appendChild(metaLine);
      identity.appendChild(nameWrap);
      row.appendChild(identity);

      // grid-template-columns has 5 tracks: rank, move, avatar+name (identity
      // spans two implicit columns via its own flex layout), points.
      var pointsEl = el('div', 'row-points', '0');
      row.appendChild(pointsEl);

      container.appendChild(row);
      animateNumber(pointsEl, prev ? prev.points : member.points, member.points, formatPoints, prev ? 700 : 0);

      if (changed) {
        setTimeout(function () {
          row.classList.remove('flash');
        }, 1700);
      }
    });
  }

  function updateJumpFab(members) {
    var fab = $('jump-fab');
    if (!state.me) {
      fab.classList.add('hidden');
      return;
    }
    var meIdx = members.findIndex(function (m) {
      return m.email && m.email.toLowerCase() === state.me.email.toLowerCase();
    });
    if (meIdx === -1 || meIdx < 3) {
      fab.classList.add('hidden');
      return;
    }
    fab.classList.remove('hidden');
  }

  function wireJumpFab() {
    var fab = $('jump-fab');
    if (!fab) return;
    fab.addEventListener('click', function () {
      if (!state.me) return;
      var rows = document.querySelectorAll('.list-row');
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].classList.contains('is-me')) {
          rows[i].scrollIntoView({ behavior: 'smooth', block: 'center' });
          rows[i].classList.add('flash');
          setTimeout(function (r) {
            return function () {
              r.classList.remove('flash');
            };
          }(rows[i]), 1700);
          break;
        }
      }
    });
  }

  // ---------------------------------------------------------------------
  // Board fetch + render orchestration
  // ---------------------------------------------------------------------

  async function fetchBoard(windowKey) {
    var url = windowKey ? '/api/board?window=' + encodeURIComponent(windowKey) : '/api/board';
    return fetchJSON(url);
  }

  // nextMilestone lives only on the `all`-window member entry. When the
  // viewer isn't currently looking at `all`, fetch it separately so the
  // personal card can still show it, then re-render just that card with the
  // last-known members list (cheap, no data recompute).
  async function fetchMyProgress() {
    if (!state.me) return;
    if (state.currentWindow === 'all') return; // already have it inline
    if (state.availableWindows.indexOf('all') === -1) return;
    try {
      var allPayload = await fetchBoard('all');
      var meAll = (allPayload.members || []).find(function (m) {
        return m.email && m.email.toLowerCase() === state.me.email.toLowerCase();
      });
      state.myNextMilestone = (meAll && meAll.nextMilestone) || null;
      if (state.lastMembers && state.lastMembers.length) {
        renderYourCard(state.lastMembers);
      }
    } catch (e) {
      // Milestone progress is decorative - never block the board on this.
    }
  }

  function renderBoard(payload) {
    showOnly('main-content');

    var titleNode = $('board-title');
    if (titleNode && payload.boardTitle) {
      titleNode.textContent = payload.boardTitle;
      if (document.title.indexOf('Admin') === -1) document.title = payload.boardTitle;
    }

    state.generatedAt = payload.generatedAt;
    state.dataThroughAt = payload.dataThroughAt;
    updateFreshnessText();

    // Season / champion / rising star / hall-of-fame - all optional fields
    // on the response, rendered regardless of which window is selected.
    // Absent on older payloads, in which case these all no-op to hidden.
    state.season = payload.season || null;
    renderChampionBanner(payload.champion || null, state.season);
    renderRisingStar(payload.risingStar || null);
    updateSpotlightRowVisibility();
    renderHallOfFame(payload.hallOfFame || []);
    updateSeasonOptionTooltip(state.season);

    // TMS hygiene indicators. Optional; absent on older payloads, in which
    // case renderTmsFootnote hides the footer note. Team standings are
    // fetched/rendered separately - see fetchTeamsPage().
    state.tmsAvailable = payload.tmsAvailable ?? null;
    state.tmsThrough = payload.tmsThrough ?? null;
    renderTmsFootnote(payload);

    // Phase 2B - Company Goal meter + Active Quests. Optional; absent on
    // older payloads, in which case both render as hidden.
    state.goal = payload.goal || null;
    renderGoalMeter(state.goal);
    renderQuests(payload.quests || []);

    var pill = $('coverage-pill');
    if (payload.coverage === 'partial') {
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }

    var members = (payload.members || []).slice().sort(function (a, b) {
      var ra = a.rank ?? Number.MAX_SAFE_INTEGER;
      var rb = b.rank ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
    state.lastMembers = members;

    var emptyState = $('empty-state');
    var podium = $('podium');
    var listSection = $('list-section');
    var yourCardWrap = $('your-card-wrap');

    if (members.length === 0) {
      emptyState.classList.remove('hidden');
      podium.classList.add('hidden');
      listSection.classList.add('hidden');
      yourCardWrap.classList.add('hidden');
      $('jump-fab').classList.add('hidden');
      state.prevSnapshot = new Map();
      return;
    }

    emptyState.classList.add('hidden');
    podium.classList.remove('hidden');
    listSection.classList.remove('hidden');
    yourCardWrap.classList.remove('hidden');

    renderPodium(members.slice(0, 3));
    renderYourCard(members);
    renderList(members.slice(3));
    updateJumpFab(members);

    var snapshot = new Map();
    members.forEach(function (m) {
      snapshot.set(m.userId, { rank: m.rank, points: m.points });
    });
    state.prevSnapshot = snapshot;
  }

  function handleFetchError(e) {
    if (e && e.unauthorized) {
      window.location.href = '/login';
    }
  }

  async function loadBoard() {
    var initial;
    try {
      initial = await fetchBoard(null);
    } catch (e) {
      return handleFetchError(e);
    }

    if (initial.warmingUp) {
      showOnly('warmup-state');
      // Still poll periodically in case the first push lands while the tab is open.
      setInterval(async function () {
        try {
          var again = await fetchBoard(null);
          if (!again.warmingUp) {
            window.location.reload();
          }
        } catch (e) {
          handleFetchError(e);
        }
      }, REFRESH_MS);
      return;
    }

    state.availableWindows = initial.availableWindows || [];
    buildWindowSelect(state.availableWindows);
    wireWindowSelect();

    var stored = localStorage.getItem('arena-window');
    var storedValid = stored && state.availableWindows.indexOf(stored) !== -1;
    var defaultValid = state.availableWindows.indexOf(DEFAULT_WINDOW) !== -1;
    // Fall back gracefully: prefer the stored choice if it's still a valid
    // window key (a stale key like old '6h' is silently ignored), then the
    // default 7d window, then whatever the server handed us as its default.
    var desired = storedValid ? stored : defaultValid ? DEFAULT_WINDOW : initial.window;

    var payload = initial;
    if (desired && desired !== initial.window) {
      try {
        payload = await fetchBoard(desired);
      } catch (e) {
        return handleFetchError(e);
      }
    }

    state.currentWindow = payload.window;
    var sel = $('window-select');
    if (sel && payload.window) sel.value = payload.window;

    renderBoard(payload);
    fetchMyProgress();
    try {
      await fetchTeamsPage(payload.window);
    } catch (e) {
      // Teams are a secondary view - never block the main board on this.
    }

    setInterval(refreshBoard, REFRESH_MS);
    setInterval(updateFreshnessText, FRESHNESS_TICK_MS);
  }

  async function refreshBoard() {
    if (!state.currentWindow) return;
    try {
      var payload = await fetchBoard(state.currentWindow);
      if (payload.warmingUp) {
        showOnly('warmup-state');
        return;
      }
      renderBoard(payload);
      try {
        await fetchTeamsPage(state.currentWindow);
      } catch (e2) {
        // Teams are a secondary view - never block the main board on this.
      }
      fetchMyProgress();
    } catch (e) {
      handleFetchError(e);
    }
  }

  // ---------------------------------------------------------------------
  // Player profile modal
  // ---------------------------------------------------------------------

  var TREND_WINDOW_DAYS = { yesterday: 1, '7d': 7, '30d': 30 };

  function wireProfileModal() {
    var overlay = $('profile-modal');
    var closeBtn = $('profile-modal-close');
    if (!overlay || !closeBtn) return;
    closeBtn.addEventListener('click', closeProfile);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeProfile();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !overlay.classList.contains('hidden')) closeProfile();
    });
  }

  function closeProfile() {
    var overlay = $('profile-modal');
    if (overlay) overlay.classList.add('hidden');
  }

  // Static reference modal - what each achievement tag means. No fetch, no
  // per-user data; content lives directly in index.html.
  function wireGuideModal() {
    var overlay = $('guide-modal');
    var openBtn = $('guide-btn');
    var closeBtn = $('guide-modal-close');
    if (!overlay || !openBtn || !closeBtn) return;
    var close = function () {
      overlay.classList.add('hidden');
    };
    openBtn.addEventListener('click', function () {
      overlay.classList.remove('hidden');
      closeBtn.focus();
    });
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !overlay.classList.contains('hidden')) close();
    });

    document.querySelectorAll('.guide-tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var name = btn.dataset.guideTab;
        document.querySelectorAll('.guide-tab-btn').forEach(function (b) {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
        });
        document.querySelectorAll('.guide-tab-panel').forEach(function (panel) {
          panel.classList.toggle('hidden', panel.dataset.guideTab !== name);
        });
      });
    });
  }

  async function openProfile(userId) {
    var overlay = $('profile-modal');
    var content = $('profile-modal-content');
    if (!overlay || !content || !userId) return;
    overlay.classList.remove('hidden');
    content.innerHTML = '<div class="profile-modal-status">Loading profile…</div>';
    try {
      var qs = state.currentWindow ? '?window=' + encodeURIComponent(state.currentWindow) : '';
      var data = await fetchJSON('/api/player/' + encodeURIComponent(userId) + qs);
      if (data.warmingUp) {
        content.innerHTML = '<div class="profile-modal-status">Standings are still warming up — check back shortly.</div>';
        return;
      }
      renderProfileModal(data);
      var closeBtn = $('profile-modal-close');
      if (closeBtn) closeBtn.focus();
    } catch (e) {
      var message = 'Could not load this profile.';
      if (e && e.status === 404) message = 'Profile not found.';
      content.innerHTML = '<div class="profile-modal-status">' + escapeHtml(message) + '</div>';
    }
  }

  // Sums `points` over the trailing N days vs. the N days before that
  // (N = the currently-selected window's length). Only meaningful for
  // fixed-length windows (yesterday/7d/30d) - 'all'/'season' have no natural
  // fixed-length "previous period", so this returns null for those and the
  // modal shows the chart without a delta rather than a fabricated one.
  function computeTrend(history, windowKey) {
    var n = TREND_WINDOW_DAYS[windowKey];
    if (!n || !Array.isArray(history) || history.length < n * 2) return null;
    var sum = function (arr) {
      return arr.reduce(function (s, d) {
        return s + (d.points || 0);
      }, 0);
    };
    var current = sum(history.slice(history.length - n));
    var previous = sum(history.slice(history.length - n * 2, history.length - n));
    return { current: current, previous: previous, up: current > previous, flat: current === previous };
  }

  // Below this, the previous period had essentially nothing in it (a couple
  // of requests' worth of points at most) - comparing against it as a %
  // produces nonsense like "33,260%", so it gets its own message instead.
  var TREND_MIN_MEANINGFUL_PREVIOUS = 20;

  function renderTrendBadge(trend) {
    if (!trend) return null;
    var node = el('div', 'profile-trend');

    if (trend.previous < TREND_MIN_MEANINGFUL_PREVIOUS) {
      node.classList.add(trend.current > 0 ? 'up' : 'flat');
      node.textContent = trend.current > 0 ? '🆕 New activity this period' : 'No activity in this period yet';
      return node;
    }

    if (trend.flat) {
      node.classList.add('flat');
      node.textContent = '– No change vs. the previous period';
      return node;
    }

    var rawPct = ((trend.current - trend.previous) / trend.previous) * 100;
    var displayPct = Math.min(100, Math.round(Math.abs(rawPct)));
    var label = rawPct > 100 ? '100%+' : displayPct + '%';
    node.classList.add(trend.up ? 'up' : 'down');
    node.textContent = (trend.up ? '▲ ' : '▼ ') + label + ' vs. the previous period';
    return node;
  }

  function formatShortDate(iso) {
    var d = new Date(iso + 'T00:00:00Z');
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';

  function positionChartTooltip(tooltip, wrap, rect) {
    var wrapBox = wrap.getBoundingClientRect();
    var barBox = rect.getBoundingClientRect();
    tooltip.style.left = barBox.left - wrapBox.left + barBox.width / 2 + 'px';
    tooltip.style.top = barBox.top - wrapBox.top + 'px';
  }

  function renderHistoryChart(history, windowKey) {
    var wrap = el('div', 'profile-chart');
    if (!Array.isArray(history) || !history.length) {
      wrap.appendChild(el('div', 'profile-modal-status', 'Not enough history yet.'));
      return wrap;
    }

    var n = TREND_WINDOW_DAYS[windowKey] || 0;
    var currentStart = n > 0 ? history.length - n : history.length;

    if (n > 0 && currentStart > 0) {
      var legend = el('div', 'chart-legend');
      legend.appendChild(el('span', 'chart-legend-item chart-legend-current', 'Current period'));
      wrap.appendChild(legend);
    }

    var maxVal =
      history.reduce(function (m, d) {
        return Math.max(m, d.points || 0);
      }, 0) || 1;
    var barW = 6;
    var gap = 2;
    var chartH = 84;
    var width = history.length * (barW + gap);

    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + chartH);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'chart-svg');

    var tooltip = el('div', 'chart-tooltip hidden');

    history.forEach(function (d, i) {
      var h = Math.max(2, Math.round(((d.points || 0) / maxVal) * (chartH - 3)));
      var x = i * (barW + gap);
      var y = chartH - h;
      var rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('class', 'chart-bar ' + (i >= currentStart ? 'chart-bar-current' : 'chart-bar-muted'));
      rect.setAttribute('x', x);
      rect.setAttribute('y', y);
      rect.setAttribute('width', barW);
      rect.setAttribute('height', h);
      rect.setAttribute('rx', 2);
      rect.setAttribute('tabindex', '0');
      rect.setAttribute(
        'aria-label',
        formatShortDate(d.date) + ': ' + (d.requests || 0).toLocaleString() + ' requests, ' + formatCompact(d.tokens || 0) + ' tokens'
      );

      var show = function () {
        tooltip.innerHTML = '';
        tooltip.appendChild(el('div', 'chart-tooltip-value', (d.requests || 0).toLocaleString() + ' reqs'));
        tooltip.appendChild(el('div', 'chart-tooltip-date', formatShortDate(d.date) + ' · ' + formatCompact(d.tokens || 0) + ' tok'));
        tooltip.classList.remove('hidden');
        positionChartTooltip(tooltip, wrap, rect);
      };
      var hide = function () {
        tooltip.classList.add('hidden');
      };
      rect.addEventListener('pointerenter', show);
      rect.addEventListener('pointerleave', hide);
      rect.addEventListener('focus', show);
      rect.addEventListener('blur', hide);

      svg.appendChild(rect);
    });

    wrap.appendChild(svg);
    wrap.appendChild(tooltip);

    var axis = el('div', 'chart-axis');
    axis.appendChild(el('span', '', escapeHtml(formatShortDate(history[0].date))));
    axis.appendChild(el('span', '', escapeHtml(formatShortDate(history[history.length - 1].date))));
    wrap.appendChild(axis);

    return wrap;
  }

  function productRow(slug, stats) {
    var meta = productMeta(slug);
    var row = el('div', 'profile-product-row');
    row.appendChild(el('span', 'profile-product-icon', meta.emoji));
    row.appendChild(el('span', 'profile-product-label', escapeHtml(meta.label)));
    row.appendChild(
      el(
        'span',
        'profile-product-stats',
        (stats.requests || 0).toLocaleString() + ' reqs · ' + formatCompact(stats.tokens || 0) + ' tok'
      )
    );
    return row;
  }

  function profileBadgeChip(badge) {
    var chip = el('span', 'profile-badge-chip');
    chip.appendChild(el('span', 'profile-badge-emoji', escapeHtml(badge.emoji || '🏅')));
    if (badge.label) chip.appendChild(el('span', 'profile-badge-label', escapeHtml(badge.label)));
    return chip;
  }

  function statBlock(label, value) {
    var b = el('div', 'profile-stat-block');
    b.appendChild(el('div', 'profile-stat-value', escapeHtml(String(value))));
    b.appendChild(el('div', 'profile-stat-label', escapeHtml(label)));
    return b;
  }

  // Reuses the same computeTierProgress() the personal card already uses,
  // against state.lastMembers - the currently-loaded window's full member
  // list, which is the same window this profile's rank/tier came from.
  function renderTierProgress(container, data) {
    var section = el('div', 'profile-section');
    section.appendChild(el('div', 'profile-section-title', 'Tier Progress'));
    var progress = computeTierProgress({ tier: data.tier, points: data.points }, state.lastMembers || []);
    var track = el('div', 'progress-track');
    var fill = el('div', 'progress-fill');
    fill.style.width = '0%';
    track.appendChild(fill);
    section.appendChild(track);
    section.appendChild(el('div', 'progress-label', escapeHtml(progress.label)));
    container.appendChild(section);
    requestAnimationFrame(function () {
      fill.style.width = progress.pct + '%';
    });
  }

  function renderProfileModal(data) {
    var content = $('profile-modal-content');
    if (!content) return;
    content.innerHTML = '';

    var header = el('div', 'profile-modal-header');
    header.appendChild(avatarNode(data, 'lg'));
    var headInfo = el('div', 'profile-modal-headinfo');
    headInfo.appendChild(el('div', 'profile-modal-name', escapeHtml(data.name || data.email || 'Unknown')));
    var metaLine = el('div', 'profile-modal-meta');
    if (data.tier) {
      var chip = el('span', 'tier-chip', escapeHtml(data.tier));
      chip.style.background = tierColor(data.tier);
      metaLine.appendChild(chip);
    }
    if (typeof data.rank === 'number') {
      metaLine.appendChild(el('span', 'profile-rank', '#' + data.rank + ' · ' + (WINDOW_LABELS[data.window] || data.window || '')));
    }
    headInfo.appendChild(metaLine);
    header.appendChild(headInfo);
    content.appendChild(header);

    var statsGrid = el('div', 'profile-stats-grid');
    statsGrid.appendChild(statBlock('Total Requests', (data.requests || 0).toLocaleString()));
    statsGrid.appendChild(statBlock('Total Token Usage', formatCompact(data.tokens || 0)));
    if (data.streakDays) statsGrid.appendChild(statBlock('Streak', data.streakDays + ' days'));
    content.appendChild(statsGrid);

    renderTierProgress(content, data);

    var badgesSection = el('div', 'profile-section');
    badgesSection.appendChild(el('div', 'profile-section-title', 'Achievements'));
    var badges = Array.isArray(data.badges) ? data.badges : [];
    if (badges.length) {
      var gallery = el('div', 'profile-badges-gallery');
      badges.forEach(function (b) {
        gallery.appendChild(profileBadgeChip(b));
      });
      badgesSection.appendChild(gallery);
    } else {
      badgesSection.appendChild(el('div', 'profile-modal-status', 'No achievements yet — keep using Claude!'));
    }
    content.appendChild(badgesSection);
    renderMilestone(content, data.nextMilestone || null);

    var productsSection = el('div', 'profile-section');
    productsSection.appendChild(el('div', 'profile-section-title', 'Product Usage'));
    var productEntries = Object.keys(data.products || {})
      .map(function (slug) {
        return [slug, data.products[slug]];
      })
      .sort(function (a, b) {
        return (b[1].requests || 0) - (a[1].requests || 0);
      });
    if (productEntries.length) {
      productEntries.forEach(function (entry) {
        productsSection.appendChild(productRow(entry[0], entry[1]));
      });
    } else {
      productsSection.appendChild(el('div', 'profile-modal-status', 'No product usage recorded yet.'));
    }
    content.appendChild(productsSection);

    var historySection = el('div', 'profile-section');
    historySection.appendChild(el('div', 'profile-section-title', 'Usage History'));
    var trendBadge = renderTrendBadge(computeTrend(data.history, data.window));
    if (trendBadge) historySection.appendChild(trendBadge);
    historySection.appendChild(renderHistoryChart(data.history, data.window));
    content.appendChild(historySection);
  }

  // ---------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------

  async function init() {
    wireThemeToggle();
    wireUserChipLogout();
    wireJumpFab();
    wireHallOfFameToggle();
    wireTeamHallOfWeekToggle();
    wireViewToggle();
    wireTmsSubnav();
    wireProfileModal();
    wireGuideModal();

    try {
      state.me = await fetchJSON('/api/me');
    } catch (e) {
      return handleFetchError(e);
    }
    renderUserChip(state.me);

    await loadBoard();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
