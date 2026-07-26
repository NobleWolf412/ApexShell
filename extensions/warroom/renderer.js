// War Room — dock pane. Watch five personas deliberate live, interject mid-debate,
// review the ranked ideas. Talks to main over the bus; owns no truth of its own.
'use strict';
(function () {
  const PERSONAS = [
    { key: 'brainstormer', label: 'Brainstormer' },
    { key: 'architect', label: 'Architect' },
    { key: 'auditor', label: 'Auditor' },
    { key: 'advocate', label: 'User Advocate' },
    { key: 'contrarian', label: 'Contrarian' },
    { key: 'operator', label: 'You' },
  ];
  const LABEL = Object.fromEntries(PERSONAS.map((p) => [p.key, p.label]));
  const PHASES = ['diverge', 'clash', 'converge'];

  const pane = document.createElement('div');
  pane.className = 'sidePane dockPane warroomPane';
  pane.id = 'dock-warroom';
  pane.dataset.tab = 'warroom';
  pane.dataset.order = '40';
  pane.innerHTML =
    '<div class="paneBody wrBody">' +
      '<div class="wrKicker">WAR ROOM</div>' +
      '<p class="wrNote">Five personas deliberate to invent ideas no single agent would reach. ' +
        'Cheap hidden seats, a hard token budget, and a ranked idea list at the end.</p>' +

      '<section class="wrCard wrSetup">' +
        '<textarea class="wrTopic" rows="2" placeholder="The topic / problem to chew on…"></textarea>' +
        '<div class="wrRow">' +
          '<button class="wrBtn wrRepo" type="button" title="the repo the room reasons about">Repo: (none)</button>' +
          '<button class="wrBtn wrCfgToggle" type="button" title="models, budget, rounds">⚙ config</button>' +
        '</div>' +
        '<div class="wrRow wrHistoryRow">' +
          '<select class="wrHistory" title="reload a past session\'s ideas + transcript"><option value="">Past sessions…</option></select>' +
        '</div>' +
        '<div class="wrConfig" hidden>' +
          '<div class="wrCfgRow"><span>Brainstormer</span><select class="wrM" data-k="brainstormer"></select></div>' +
          '<div class="wrCfgRow"><span>Architect</span><select class="wrM" data-k="architect"></select></div>' +
          '<div class="wrCfgRow"><span>Auditor</span><select class="wrM" data-k="auditor"></select></div>' +
          '<div class="wrCfgRow"><span>User Advocate</span><select class="wrM" data-k="advocate"></select></div>' +
          '<div class="wrCfgRow"><span>Contrarian</span><select class="wrM" data-k="contrarian"></select></div>' +
          '<div class="wrCfgRow"><span>Budget (k tokens)</span><input class="wrBudget" type="number" min="10" max="150" step="5"></div>' +
          '<div class="wrCfgRow"><span>Rounds</span><select class="wrRounds"><option value="3">3 (diverge·clash·converge)</option><option value="2">2 (diverge·converge)</option></select></div>' +
          '<div class="wrCfgRow"><span>Context files (≤3, one per line)</span></div>' +
          '<textarea class="wrCtxFiles" rows="2" placeholder="relative/path.js"></textarea>' +
          '<button class="wrBtn wrCharterToggle" type="button" style="margin-top:6px;width:100%">▸ Persona charters</button>' +
          '<div class="wrCharters" hidden>' +
            '<div class="wrCharterNote">Override a persona\'s built-in charter for all future sessions. Blank = use default.</div>' +
            '<div class="wrCfgRow" style="margin-top:6px"><span>Brainstormer</span></div>' +
            '<textarea class="wrCharter" data-k="brainstormer" rows="3" placeholder="(using built-in charter)"></textarea>' +
            '<div class="wrCfgRow"><span>Architect</span></div>' +
            '<textarea class="wrCharter" data-k="architect" rows="3" placeholder="(using built-in charter)"></textarea>' +
            '<div class="wrCfgRow"><span>Auditor</span></div>' +
            '<textarea class="wrCharter" data-k="auditor" rows="3" placeholder="(using built-in charter)"></textarea>' +
            '<div class="wrCfgRow"><span>User Advocate</span></div>' +
            '<textarea class="wrCharter" data-k="advocate" rows="3" placeholder="(using built-in charter)"></textarea>' +
            '<div class="wrCfgRow"><span>Contrarian</span></div>' +
            '<textarea class="wrCharter" data-k="contrarian" rows="3" placeholder="(using built-in charter)"></textarea>' +
          '</div>' +
        '</div>' +
        '<button class="wrBtn wrStart" type="button">Start deliberation</button>' +
      '</section>' +

      '<section class="wrCard wrLiveCard" hidden>' +
        '<div class="wrStrip">' +
          '<div class="wrPips"></div>' +
          '<div class="wrMeter" title="estimated tokens spent"><div class="wrMeterFill"></div><span class="wrMeterTx"></span></div>' +
        '</div>' +
        '<div class="wrRow">' +
          '<button class="wrBtn wrWrap" type="button" title="skip to the ranked list now">Wrap up</button>' +
          '<button class="wrBtn wrStop" type="button" title="stop and keep what exists">Stop</button>' +
        '</div>' +
        '<div class="wrStream" aria-live="polite"></div>' +
        '<div class="wrRow wrSayRow">' +
          '<input class="wrSay" placeholder="Interject — lands on the next turn…">' +
          '<button class="wrBtn wrSayBtn" type="button">Send</button>' +
        '</div>' +
      '</section>' +

      '<section class="wrCard wrIdeasCard" hidden>' +
        '<div class="wrLabel"><span class="wrIdeasCount">IDEAS</span>' +
          '<span class="wrIdeasTools">' +
            '<button class="wrBtn wrFilter" type="button" title="show only the ideas you approved">Approved only</button>' +
            '<button class="wrBtn wrReport" type="button">Write report</button></span></div>' +
        '<div class="wrReportPath"></div>' +
        '<div class="wrIdeas"></div>' +
      '</section>' +
    '</div>' +
    // the dock pull-handle: shell.js attachPull() binds to this; without a
    // .dockTab element registerDockPane throws and the tab never draws.
    '<div class="dockTab" data-tab="warroom">WAR ROOM</div>';
  // Do NOT pre-parent: registerDockPane inserts the pane into .sideWrap itself
  // (only when it has no parent). Appending to body first strands it in the wrong
  // container and the absolutely-positioned tab misaligns over its neighbour.
  if (window.ApexShell && ApexShell.registerDockPane) ApexShell.registerDockPane(pane, { order: 40 });

  const $ = (s) => pane.querySelector(s);
  const $$ = (s) => pane.querySelectorAll(s);
  const topicEl = $('.wrTopic'), repoBtn = $('.wrRepo'), ctxEl = $('.wrCtxFiles');
  const cfgBox = $('.wrConfig'), budgetEl = $('.wrBudget'), roundsEl = $('.wrRounds');
  const charterBox = $('.wrCharters'), charterToggle = $('.wrCharterToggle');
  const liveCard = $('.wrLiveCard'), pipsEl = $('.wrPips'), streamEl = $('.wrStream');
  const meterFill = $('.wrMeterFill'), meterTx = $('.wrMeterTx');
  const ideasCard = $('.wrIdeasCard'), ideasEl = $('.wrIdeas'), reportPathEl = $('.wrReportPath');
  const countEl = $('.wrIdeasCount'), filterBtn = $('.wrFilter');
  const sayEl = $('.wrSay'), historyEl = $('.wrHistory');

  for (const sel of $$('.wrM')) {
    for (const mdl of ['haiku', 'sonnet', 'opus', 'fable']) {
      const o = document.createElement('option'); o.value = mdl; o.textContent = mdl; sel.appendChild(o);
    }
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  // config push (debounced-ish: on change)
  function pushConfig() {
    const models = {};
    for (const sel of $$('.wrM')) models[sel.dataset.k] = sel.value;
    const charters = {};
    for (const ta of $$('.wrCharter')) charters[ta.dataset.k] = ta.value;
    ApexBus.post('warroomConfig', { models, budget: (Number(budgetEl.value) || 55) * 1000, rounds: Number(roundsEl.value), charters });
  }
  $('.wrCfgToggle').onclick = () => { cfgBox.hidden = !cfgBox.hidden; };
  charterToggle.onclick = () => {
    charterBox.hidden = !charterBox.hidden;
    charterToggle.textContent = (charterBox.hidden ? '▸' : '▾') + ' Persona charters';
  };
  for (const sel of $$('.wrM')) sel.onchange = pushConfig;
  budgetEl.onchange = pushConfig; roundsEl.onchange = pushConfig;
  for (const ta of $$('.wrCharter')) ta.onchange = pushConfig;
  repoBtn.onclick = () => ApexBus.post('warroomPickRepo', {});
  $('.wrStart').onclick = () => {
    const topic = topicEl.value.trim();
    if (!topic) return;
    ApexBus.post('warroomStart', { topic, contextFiles: ctxEl.value });
  };
  $('.wrWrap').onclick = () => ApexBus.post('warroomWrapup', {});
  $('.wrStop').onclick = () => ApexBus.post('warroomStop', {});
  $('.wrReport').onclick = () => ApexBus.post('warroomExport', {});
  filterBtn.onclick = () => { approvedOnly = !approvedOnly; renderIdeas(lastCards); };
  const sendSay = () => { const t = sayEl.value.trim(); if (t) { ApexBus.post('warroomSay', { text: t }); sayEl.value = ''; } };
  $('.wrSayBtn').onclick = sendSay;
  sayEl.onkeydown = (e) => { if (e.key === 'Enter') sendSay(); };

  // ---- history picker: reload a past session's ideas + transcript ----
  function histLabel(s) {
    const when = (s.started || '').slice(0, 10) || '?';
    const topic = String(s.topic || '').replace(/\s+/g, ' ').trim();
    const short = topic.length > 44 ? topic.slice(0, 43) + '…' : (topic || '(untitled)');
    return when + ' · ' + (s.count || 0) + ' ideas — ' + short;
  }
  function renderHistory(list) {
    const keep = historyEl.value;
    historyEl.textContent = '';
    const def = document.createElement('option');
    def.value = ''; def.textContent = (list && list.length) ? 'Past sessions…' : 'No past sessions';
    historyEl.appendChild(def);
    (list || []).forEach((s) => {
      const o = document.createElement('option');
      o.value = s.id; o.textContent = histLabel(s);
      if (s.current) o.selected = true;
      historyEl.appendChild(o);
    });
    if (keep && historyEl.querySelector('option[value="' + keep + '"]')) historyEl.value = keep;
  }
  historyEl.onchange = () => { if (historyEl.value) ApexBus.post('warroomLoad', { id: historyEl.value }); };
  ApexBus.on('warroomHistoryList', (m) => renderHistory(m && m.sessions));

  // ---- live stream ----
  let atBottom = true;
  streamEl.onscroll = () => { atBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 40; };
  function msgEl(persona) {
    let el = streamEl.querySelector('.wrMsg.wr-cur[data-persona="' + persona + '"]');
    if (!el) {
      el = document.createElement('div');
      el.className = 'wrMsg wr-cur'; el.dataset.persona = persona;
      el.innerHTML = '<b class="wrWho">' + esc(LABEL[persona] || persona) + '</b><span class="wrTx"></span>';
      streamEl.appendChild(el);
    }
    return el;
  }
  function seal() { for (const e of streamEl.querySelectorAll('.wrMsg.wr-cur')) e.classList.remove('wr-cur'); }
  function autoscroll() { if (atBottom) streamEl.scrollTop = streamEl.scrollHeight; }

  ApexBus.on('warroomSpeaking', (m) => { seal(); msgEl(m.persona); autoscroll(); });
  ApexBus.on('warroomDelta', (m) => { const e = msgEl(m.persona); e.querySelector('.wrTx').textContent += m.text || ''; autoscroll(); });
  ApexBus.on('warroomStatement', (m) => {
    // authoritative: replace the streaming bubble's text with the final statement
    if (m.persona === 'operator') { seal(); }
    const e = msgEl(m.persona);
    e.querySelector('.wrTx').textContent = m.text || '';
    e.classList.remove('wr-cur');
    autoscroll();
  });

  function renderPips(phase, round, total) {
    pipsEl.textContent = '';
    PHASES.slice(0, total || 3).forEach((ph) => {
      const s = document.createElement('span');
      s.className = 'wrPip' + (ph === phase ? ' wr-on' : '');
      s.textContent = ph;
      pipsEl.appendChild(s);
    });
  }
  function renderMeter(est, budget) {
    const pct = budget ? Math.min(100, Math.round((est / budget) * 100)) : 0;
    meterFill.style.width = pct + '%';
    meterFill.classList.toggle('wr-hot', pct > 85);
    meterTx.textContent = Math.round((est || 0) / 1000) + 'k / ' + Math.round((budget || 0) / 1000) + 'k';
  }
  let approvedOnly = false;
  let lastCards = [];
  let lastRepo = '';
  // Turn an approved idea card into a first-turn build brief for a working seat.
  function buildBrief(c) {
    const L = ['Build this idea from a War Room deliberation' + (lastRepo ? ' (repo: ' + lastRepo + ')' : '') + '.', ''];
    L.push('# ' + (c.title || 'Untitled') + (c.feasibility ? '  [' + c.feasibility + ' feasibility]' : ''));
    if (c.pitch) { L.push(''); L.push('What: ' + c.pitch); }
    if (c.novelty) L.push('Why it matters: ' + c.novelty);
    if (c.evidence) L.push('Grounding: ' + c.evidence);
    const champs = (c.champions || []).map((k) => LABEL[k] || k).join(', ');
    if (champs) L.push('Argued by: ' + champs);
    L.push('', 'First verify the grounding against the actual code, then propose a concrete plan before making edits.');
    return L.join('\n');
  }
  function renderIdeas(cards, repo) {
    lastCards = cards || [];
    if (typeof repo === 'string') lastRepo = repo;
    ideasEl.textContent = '';
    const approvedN = lastCards.filter((c) => c.status === 'approved').length;
    countEl.textContent = 'IDEAS' + (approvedN ? ' · ' + approvedN + ' approved' : '');
    filterBtn.classList.toggle('wr-on', approvedOnly);
    const shown = approvedOnly ? lastCards.filter((c) => c.status === 'approved') : lastCards;
    if (!lastCards.length) { ideasEl.innerHTML = '<div class="wrEmpty">No ideas yet.</div>'; return; }
    if (!shown.length) { ideasEl.innerHTML = '<div class="wrEmpty">No approved ideas yet — click Approve on the ones you want to keep.</div>'; return; }
    shown.forEach((c) => {
      const status = c.status || 'proposed';
      const card = document.createElement('div');
      card.className = 'wrIdea wr-' + status;
      const badges = [c.feasibility]; if (c.exists) badges.push('exists');
      const pill = status === 'approved' ? '<span class="wrStatusPill wr-ap">✓ Approved</span>'
        : status === 'dismissed' ? '<span class="wrStatusPill wr-di">Dismissed</span>' : '';
      card.innerHTML =
        '<div class="wrIdeaHead"><b>' + esc(c.title) + '</b>' +
          '<span class="wrBadges">' + pill + badges.map((b) => '<span class="wrBadge">' + esc(b) + '</span>').join('') + '</span></div>' +
        (c.pitch ? '<div class="wrPitch">' + esc(c.pitch) + '</div>' : '') +
        (c.novelty ? '<div class="wrMeta">✦ ' + esc(c.novelty) + '</div>' : '') +
        (c.evidence ? '<div class="wrMeta">⌖ ' + esc(c.evidence) + '</div>' : '') +
        '<div class="wrMeta wrChamps">argued by: ' + esc((c.champions || []).map((k) => LABEL[k] || k).join(', ')) + '</div>' +
        '<div class="wrRow wrIdeaBtns">' +
          '<button class="wrBtn wrApprove' + (status === 'approved' ? ' wr-on' : '') + '" type="button">' + (status === 'approved' ? '✓ Approved' : 'Approve') + '</button>' +
          '<button class="wrBtn wrDismiss' + (status === 'dismissed' ? ' wr-on' : '') + '" type="button">' + (status === 'dismissed' ? 'Dismissed' : 'Dismiss') + '</button>' +
          (status === 'approved' ? '<button class="wrBtn wrBuild" type="button" title="create a living brief and open its persistent builder seat">Build →</button>' : '') +
        '</div>';
      // click toggles: a second click on an active verb clears it back to proposed
      card.querySelector('.wrApprove').onclick = () =>
        ApexBus.post('warroomIdeaStatus', { id: c.id, status: status === 'approved' ? 'proposed' : 'approved' });
      card.querySelector('.wrDismiss').onclick = () =>
        ApexBus.post('warroomIdeaStatus', { id: c.id, status: status === 'dismissed' ? 'proposed' : 'dismissed' });
      const buildBtn = card.querySelector('.wrBuild');
      if (buildBtn) buildBtn.onclick = () => ApexBus.post('briefCreate', {
        title: c.title || 'Untitled', spec: buildBrief(c),
        cwd: lastRepo || '', persona: 'Coder', origin: { cardId: c.id || '' },
      });
      ideasEl.appendChild(card);
    });
  }

  let lastStmtCount = 0;
  ApexBus.on('warroomStatus', (m) => {
    repoBtn.textContent = 'Repo: ' + (m.repoName || '(none)');
    if (m.id && document.activeElement !== historyEl) {
      const opt = historyEl.querySelector('option[value="' + m.id + '"]');
      if (opt) historyEl.value = m.id;
    }
    if (m.models) for (const sel of $$('.wrM')) if (m.models[sel.dataset.k] && document.activeElement !== sel) sel.value = m.models[sel.dataset.k];
    if (m.charters) for (const ta of $$('.wrCharter')) if (document.activeElement !== ta) ta.value = m.charters[ta.dataset.k] || '';
    if (document.activeElement !== budgetEl && m.budget) budgetEl.value = Math.round(m.budget / 1000);
    if (document.activeElement !== roundsEl && m.rounds) roundsEl.value = String(m.rounds);

    const has = !!m.topic;
    liveCard.hidden = !has;
    renderPips(m.phase, m.round, m.totalRounds);
    renderMeter(m.estTokens, m.sessionBudget || m.budget);

    // rebuild stream on (re)load if the renderer is empty but a transcript exists
    if (Array.isArray(m.statements) && m.statements.length && streamEl.children.length <= lastStmtCount) {
      streamEl.textContent = '';
      for (const s of m.statements) {
        const e = document.createElement('div');
        e.className = 'wrMsg'; e.dataset.persona = s.persona;
        e.innerHTML = '<b class="wrWho">' + esc(LABEL[s.persona] || s.persona) + '</b><span class="wrTx">' + esc(s.text) + '</span>';
        streamEl.appendChild(e);
      }
      lastStmtCount = m.statements.length;
      autoscroll();
    }

    const done = m.stopReason && !m.running;
    ideasCard.hidden = !(m.cards && m.cards.length) && !done;
    // roomRepo = the LOADED session's repo (a restored session may target a
    // different repo than the picker); Build→ briefs must use it for cwd
    renderIdeas(m.cards, m.roomRepo || m.repo);
    reportPathEl.textContent = m.reportPath ? ('report: ' + m.reportPath) : '';
  });

  ApexBus.on('warroomStarted', () => { streamEl.textContent = ''; lastStmtCount = 0; ideasCard.hidden = true; });
  ApexBus.on('warroomDone', (m) => { seal(); ideasCard.hidden = false; });

  ApexBus.post('warroomStatus', {});    // first paint
  ApexBus.post('warroomHistory', {});   // populate the past-sessions picker
})();
