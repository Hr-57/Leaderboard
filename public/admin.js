// Claude Arena admin panel - vanilla JS, no build step.
// Loads current settings + the "all time" board, lets an admin edit board
// title, spend visibility, hidden members, display-name overrides, season
// start, and scoring/tier knobs, then POSTs the whole thing back.

(function () {
  'use strict';

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------------------------------------------------------------
  // Theme toggle (same behavior as the main app)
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
  // Sidebar navigation - purely visual regrouping of the same existing
  // cards into named sections; no change to any load/save logic below.
  // ---------------------------------------------------------------------

  function setActiveSection(name) {
    document.querySelectorAll('.admin-section').forEach(function (section) {
      section.classList.toggle('hidden', section.dataset.section !== name);
    });
    document.querySelectorAll('.admin-sidebar-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.section === name);
    });
  }

  function wireSidebar() {
    document.querySelectorAll('.admin-sidebar-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveSection(btn.dataset.section);
      });
    });
  }

  // ---------------------------------------------------------------------
  // Live clock (current time on this machine, ticks every second)
  // ---------------------------------------------------------------------

  function updateLiveClock() {
    var node = $('live-clock');
    if (!node) return;
    node.textContent = new Date().toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function startLiveClock() {
    updateLiveClock();
    setInterval(updateLiveClock, 1000);
  }

  // ---------------------------------------------------------------------
  // Data freshness (when the collector last pushed the payload this admin
  // panel's numbers are based on - separate from the live clock above).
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

  function renderDataFreshness(payload) {
    var node = $('data-freshness');
    if (!node) return;
    if (!payload || payload.warmingUp) {
      node.textContent = 'No data pushed yet - waiting on the first collector cycle.';
      return;
    }
    var generated = formatAbsolute(payload.generatedAt);
    var dataThrough = formatAbsolute(payload.dataThroughAt);
    var bits = [];
    if (generated) bits.push('Last pushed ' + generated);
    if (dataThrough) bits.push('data through ' + dataThrough);
    node.textContent = bits.length ? bits.join(' · ') : 'Last updated: unknown';
  }

  async function loadDataFreshness() {
    try {
      var payload = await fetchJSON('/api/board');
      renderDataFreshness(payload);
    } catch (e) {
      var node = $('data-freshness');
      if (node) node.textContent = 'Could not load data freshness: ' + e.message;
    }
  }

  // ---------------------------------------------------------------------
  // Fetch helpers
  // ---------------------------------------------------------------------

  async function fetchJSON(url, opts) {
    var res = await fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {}));
    var body = await res.json().catch(function () {
      return null;
    });
    if (!res.ok) {
      var msg = (body && (body.error || (body.details && body.details.join('; ')))) || 'request failed: ' + res.status;
      throw new Error(msg);
    }
    return body;
  }

  var state = {
    settings: null,
    members: [],
    quests: [], // working copy of settings.quests, edited in place before save
    unassigned: [],
  };

  var QUEST_WINDOW_LABELS = { season: 'This season', '7d': 'Last 7 days', '30d': 'Last 30 days' };
  var GOAL_WINDOW_LABELS = { season: 'This season', '30d': 'Last 30 days', all: 'All time' };
  var METRIC_LABELS = {
    requests: 'Requests',
    tokens: 'Tokens',
    activityPoints: 'Activity points',
    tms_completed: 'TMS completed',
    tms_updates: 'TMS updates',
  };

  function showStatus(message, isError) {
    var box = $('admin-status');
    box.textContent = message;
    box.classList.remove('hidden');
    box.classList.toggle('admin-status-error', Boolean(isError));
    box.classList.toggle('admin-status-ok', !isError);
  }

  function hideStatus() {
    $('admin-status').classList.add('hidden');
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------

  function renderSettingsIntoForm(settings) {
    $('board-title').value = settings.boardTitle || '';
    $('show-spend').checked = Boolean(settings.showSpend);
    $('season-start').textContent = settings.seasonStartDate ? new Date(settings.seasonStartDate).toLocaleString() : 'never (full history)';

    var scoring = settings.scoring || {};
    $('request-weight').value = scoring.requestWeight ?? '';
    $('tokens-per-point').value = scoring.tokensPerPoint ?? '';
    $('breadth-bonus').value = scoring.breadthBonusPerExtraProduct ?? '';

    renderTierPercentiles(settings.tierPercentiles || []);

    renderGoalIntoForm(settings.goal || {});
    state.quests = Array.isArray(settings.quests) ? JSON.parse(JSON.stringify(settings.quests)) : [];
    renderQuests();
  }

  function renderTierPercentiles(rows) {
    var wrap = $('tier-percentiles');
    wrap.innerHTML = '';
    rows.forEach(function (row, i) {
      var label = row[0];
      var pct = row[1];
      var field = document.createElement('label');
      field.className = 'admin-field';
      var span = document.createElement('span');
      span.textContent = label;
      var input = document.createElement('input');
      input.type = 'number';
      input.className = 'admin-input tier-pct-input';
      input.min = '0';
      input.max = '1';
      input.step = 'any';
      input.value = pct;
      input.dataset.label = label;
      input.dataset.index = String(i);
      field.appendChild(span);
      field.appendChild(input);
      wrap.appendChild(field);
    });
  }

  function collectTierPercentiles() {
    var inputs = document.querySelectorAll('.tier-pct-input');
    var rows = [];
    inputs.forEach(function (input) {
      rows.push([input.dataset.label, Number(input.value)]);
    });
    return rows;
  }

  // ---------------------------------------------------------------------
  // Company Goal
  // ---------------------------------------------------------------------

  function renderGoalIntoForm(goal) {
    goal = goal || {};
    $('goal-enabled').checked = Boolean(goal.enabled);
    $('goal-label').value = goal.label || '';
    $('goal-metric').value = goal.metric || 'requests';
    $('goal-target').value = goal.target ?? 0;
    $('goal-window').value = goal.window || '30d';
  }

  function collectGoal() {
    return {
      enabled: $('goal-enabled').checked,
      label: $('goal-label').value.trim(),
      metric: $('goal-metric').value,
      target: Number($('goal-target').value) || 0,
      window: $('goal-window').value,
    };
  }

  // ---------------------------------------------------------------------
  // Quests
  // ---------------------------------------------------------------------

  function renderQuests() {
    var wrap = $('quests-list');
    wrap.innerHTML = '';
    if (!state.quests.length) {
      wrap.innerHTML = '<p class="admin-hint">No quests yet - add one below.</p>';
      return;
    }

    state.quests.forEach(function (q, i) {
      var row = document.createElement('div');
      row.className = 'quest-admin-row' + (q.active === false ? ' quest-admin-row-inactive' : '');
      row.dataset.index = String(i);

      var identity = document.createElement('div');
      identity.className = 'quest-admin-identity';
      var titleEl = document.createElement('strong');
      titleEl.textContent = q.title || '(untitled quest)';
      identity.appendChild(titleEl);
      if (q.description) {
        identity.appendChild(document.createElement('br'));
        var descEl = document.createElement('span');
        descEl.className = 'admin-hint';
        descEl.textContent = q.description;
        identity.appendChild(descEl);
      }
      var metaEl = document.createElement('div');
      metaEl.className = 'admin-hint quest-admin-meta';
      metaEl.textContent =
        (METRIC_LABELS[q.metric] || q.metric) +
        ' · target ' +
        (q.target ?? 0).toLocaleString() +
        ' · +' +
        (q.bonusPoints ?? 0) +
        ' pts · ' +
        (q.scope === 'team' ? 'Team' : 'Individual') +
        ' · ' +
        (QUEST_WINDOW_LABELS[q.window] || q.window || 'This season');
      identity.appendChild(metaEl);
      row.appendChild(identity);

      var controls = document.createElement('div');
      controls.className = 'quest-admin-controls';

      var activeLabel = document.createElement('label');
      activeLabel.className = 'member-hide';
      var activeBox = document.createElement('input');
      activeBox.type = 'checkbox';
      activeBox.className = 'quest-active-checkbox';
      activeBox.checked = q.active !== false;
      activeLabel.appendChild(activeBox);
      activeLabel.appendChild(document.createTextNode(' Active'));
      activeBox.addEventListener('change', function () {
        state.quests[i].active = activeBox.checked;
        row.classList.toggle('quest-admin-row-inactive', !activeBox.checked);
      });
      controls.appendChild(activeLabel);

      var deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'admin-btn danger quest-delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', function () {
        var ok = window.confirm('Delete quest "' + (q.title || 'this quest') + '"? This takes effect on save.');
        if (!ok) return;
        state.quests.splice(i, 1);
        renderQuests();
      });
      controls.appendChild(deleteBtn);

      row.appendChild(controls);
      wrap.appendChild(row);
    });
  }

  function readNewQuestFromForm() {
    var title = $('quest-title').value.trim();
    if (!title) {
      showStatus('Quest needs a title before you can add it.', true);
      return null;
    }
    var target = Number($('quest-target').value);
    if (!Number.isFinite(target) || target < 0) {
      showStatus('Quest target must be a number >= 0.', true);
      return null;
    }
    return {
      // id left blank - the server generates one on save (see settings.js
      // normalizeQuestsForSave).
      title: title,
      description: $('quest-description').value.trim(),
      metric: $('quest-metric').value,
      target: target,
      bonusPoints: Number($('quest-bonus').value) || 0,
      scope: $('quest-scope').value,
      window: $('quest-window').value,
      active: $('quest-active').checked,
    };
  }

  function clearNewQuestForm() {
    $('quest-title').value = '';
    $('quest-description').value = '';
    $('quest-metric').value = 'requests';
    $('quest-target').value = '';
    $('quest-bonus').value = '0';
    $('quest-scope').value = 'individual';
    $('quest-window').value = 'season';
    $('quest-active').checked = true;
  }

  function wireAddQuest() {
    $('add-quest-btn').addEventListener('click', function () {
      var quest = readNewQuestFromForm();
      if (!quest) return;
      state.quests.push(quest);
      renderQuests();
      clearNewQuestForm();
      showStatus('Quest staged - click "Save changes" to publish it.', false);
    });
  }

  function renderMembers(members) {
    var wrap = $('members-list');
    wrap.innerHTML = '';
    if (!members.length) {
      wrap.innerHTML = '<p class="admin-hint">No members yet.</p>';
      return;
    }

    members.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'member-row' + (m.excluded ? ' member-row-hidden' : '');
      row.dataset.email = m.email;

      var hideLabel = document.createElement('label');
      hideLabel.className = 'member-hide';
      var hideBox = document.createElement('input');
      hideBox.type = 'checkbox';
      hideBox.className = 'member-hide-checkbox';
      hideBox.checked = Boolean(m.excluded);
      hideLabel.appendChild(hideBox);
      hideLabel.appendChild(document.createTextNode(' Hide'));

      var identity = document.createElement('div');
      identity.className = 'member-identity';
      var nameEl = document.createElement('strong');
      nameEl.textContent = m.name || m.email;
      var hiddenTag = document.createElement('span');
      hiddenTag.className = 'member-hidden-tag';
      hiddenTag.textContent = 'Hidden';
      hiddenTag.style.display = m.excluded ? '' : 'none';
      var emailEl = document.createElement('span');
      emailEl.className = 'admin-hint';
      emailEl.textContent = m.email;
      identity.appendChild(nameEl);
      identity.appendChild(hiddenTag);
      identity.appendChild(emailEl);

      hideBox.addEventListener('change', function () {
        row.classList.toggle('member-row-hidden', hideBox.checked);
        hiddenTag.style.display = hideBox.checked ? '' : 'none';
      });

      var overrideInput = document.createElement('input');
      overrideInput.type = 'text';
      overrideInput.className = 'admin-input member-name-input';
      overrideInput.placeholder = 'Display name override';
      overrideInput.value = m.displayNameOverride || '';

      row.appendChild(hideLabel);
      row.appendChild(identity);
      row.appendChild(overrideInput);
      wrap.appendChild(row);
    });
  }

  // ---------------------------------------------------------------------
  // Players & Teams - Unassigned Users list (Claude users with no team
  // mapping in src/orgStructure.js). The Team Hierarchy tree that used to
  // live here was removed; the real org hierarchy is now served entirely by
  // the public Teams tab (GET /api/teams).
  // ---------------------------------------------------------------------

  function memberDetailTable(members) {
    if (!members.length) {
      return '<p class="admin-hint">No members in this team.</p>';
    }
    var rows = members
      .slice()
      .sort(function (a, b) {
        return (b.points || 0) - (a.points || 0);
      })
      .map(function (m) {
        var tagsHtml = (m.achievementTags || [])
          .map(function (t) {
            return '<span class="tag-chip">' + escapeHtml((t.emoji || '') + ' ' + (t.label || '')) + '</span>';
          })
          .join(' ');
        var spend = typeof m.netSpend === 'number' ? '$' + m.netSpend.toFixed(2) : '—';
        return (
          '<tr>' +
          '<td>' + escapeHtml(m.name || m.email) + '<div class="admin-hint">' + escapeHtml(m.email) + '</div></td>' +
          '<td>' + (m.points || 0).toLocaleString() + '</td>' +
          '<td>' + (m.requests || 0).toLocaleString() + '</td>' +
          '<td>' + (m.tokens || 0).toLocaleString() + '</td>' +
          '<td>' + spend + '</td>' +
          '<td>' + (tagsHtml || '<span class="admin-hint">—</span>') + '</td>' +
          '</tr>'
        );
      })
      .join('');
    return (
      '<table class="team-detail-table">' +
      '<thead><tr><th>Member</th><th>Points</th><th>Requests</th><th>Tokens</th><th>Net spend</th><th>Achievement tags</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '</table>'
    );
  }

  function renderUnassigned() {
    var node = $('unassigned-list');
    if (!node) return;
    if (!state.unassigned.length) {
      node.innerHTML = '<p class="admin-hint">Every visible user is mapped to a team. 🎉</p>';
      return;
    }
    node.innerHTML = memberDetailTable(state.unassigned);
  }

  function collectMemberEdits() {
    var excludedEmails = [];
    var displayNameOverrides = {};
    document.querySelectorAll('.member-row').forEach(function (row) {
      var email = row.dataset.email;
      var hide = row.querySelector('.member-hide-checkbox').checked;
      var nameOverride = row.querySelector('.member-name-input').value.trim();
      if (hide) excludedEmails.push(email);
      if (nameOverride) displayNameOverrides[email] = nameOverride;
    });
    return { excludedEmails: excludedEmails, displayNameOverrides: displayNameOverrides };
  }

  // ---------------------------------------------------------------------
  // Load / save
  // ---------------------------------------------------------------------

  async function loadAll() {
    try {
      state.settings = await fetchJSON('/api/admin/settings');
      renderSettingsIntoForm(state.settings);
    } catch (e) {
      showStatus('Failed to load settings: ' + e.message, true);
      return;
    }

    try {
      var membersResp = await fetchJSON('/api/admin/members');
      state.members = Array.isArray(membersResp.members) ? membersResp.members.slice() : [];
      renderMembers(state.members);
      state.unassigned = Array.isArray(membersResp.unassigned) ? membersResp.unassigned : [];
      renderUnassigned();
    } catch (e) {
      $('members-list').innerHTML = '<p class="admin-hint">Failed to load members: ' + escapeHtml(e.message) + '</p>';
      $('unassigned-list').innerHTML = '<p class="admin-hint">Failed to load: ' + escapeHtml(e.message) + '</p>';
    }
  }

  function wireSeasonReset() {
    $('reset-season-btn').addEventListener('click', function () {
      var ok = window.confirm(
        'Start a new season now? This resets standings so scoring counts fresh activity from this moment forward. Past activity is not deleted, just excluded from the new season.'
      );
      if (!ok) return;
      var now = new Date().toISOString();
      $('season-start').textContent = new Date(now).toLocaleString() + ' (unsaved)';
      $('reset-season-btn').dataset.pendingReset = now;
      showStatus('Season reset staged - click "Save changes" to apply.', false);
    });
  }

  async function save() {
    hideStatus();
    var memberEdits = collectMemberEdits();
    var patch = {
      boardTitle: $('board-title').value.trim() || 'Claude Arena',
      showSpend: $('show-spend').checked,
      excludedEmails: memberEdits.excludedEmails,
      displayNameOverrides: memberEdits.displayNameOverrides,
      scoring: {
        requestWeight: Number($('request-weight').value),
        tokensPerPoint: Number($('tokens-per-point').value),
        breadthBonusPerExtraProduct: Number($('breadth-bonus').value),
      },
      tierPercentiles: collectTierPercentiles(),
      goal: collectGoal(),
      quests: state.quests,
    };

    var pendingReset = $('reset-season-btn').dataset.pendingReset;
    if (pendingReset) {
      patch.seasonStartDate = pendingReset;
    }

    try {
      var saved = await fetchJSON('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      state.settings = saved;
      delete $('reset-season-btn').dataset.pendingReset;
      renderSettingsIntoForm(saved);
      showStatus('Saved. Updated ' + new Date(saved.updatedAt).toLocaleString() + ' by ' + saved.updatedBy + '.', false);
    } catch (e) {
      showStatus('Save failed: ' + e.message, true);
    }
  }

  function init() {
    wireThemeToggle();
    wireSidebar();
    startLiveClock();
    wireSeasonReset();
    wireAddQuest();
    $('save-btn').addEventListener('click', save);
    loadAll();
    loadDataFreshness();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
