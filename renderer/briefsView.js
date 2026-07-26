// Apex — the Briefs dock pane. Living specs bound to a persistent builder
// seat, feeding through convened persona seams. Mirrors war-room's dock-pane
// pattern: no truth of its own; main/briefs.js owns the JSON files, this view
// is a projection over the briefList broadcast.
'use strict';
(function () {
  const STATUSES = ['draft', 'in-review', 'approved', 'building', 'built'];
  const STATUS_LABEL = {
    'draft': 'Draft', 'in-review': 'In review',
    'approved': 'Approved', 'building': 'Building', 'built': 'Built',
  };

  const pane = document.createElement('div');
  pane.className = 'sidePane dockPane briefsPane';
  pane.id = 'dock-briefs';
  pane.dataset.tab = 'briefs';
  pane.dataset.order = '45';
  pane.innerHTML =
    '<div class="paneBody bfBody">' +
      '<div class="bfKicker">BRIEFS</div>' +
      '<p class="bfNote">Living specs bound to a persistent builder seat. Convene ' +
        'personas on one; when the seam closes, the discussion lands back on the ' +
        'brief as a spec diff — the builder seat resumes on the update, not the chat.</p>' +
      '<div class="bfRow bfTopRow">' +
        '<button class="bfBtn bfNew" type="button">+ New brief</button>' +
        '<select class="bfFilter"><option value="active">Active</option><option value="all">All</option><option value="built">Built</option></select>' +
      '</div>' +
      // inline creation form — window.prompt() is unsupported in Electron (throws)
      '<div class="bfConvene bfNewForm" hidden>' +
        '<div class="bfConLabel">New brief:</div>' +
        '<input class="bfConNote bfNewTitle" placeholder="Title">' +
        '<input class="bfConNote bfNewPersona" placeholder="Builder persona (blank = Coder)">' +
        '<textarea class="bfSpecEdit bfNewSpec" rows="6" placeholder="Initial spec (markdown; blank to draft in the seat)"></textarea>' +
        '<div class="bfRow">' +
          '<button class="bfBtn bfNewGo" type="button">Create</button>' +
          '<button class="bfBtn bfNewCancel" type="button">Cancel</button>' +
        '</div>' +
      '</div>' +
      '<div class="bfList"></div>' +
    '</div>' +
    '<div class="dockTab" data-tab="briefs">BRIEFS<span class="bDot" hidden></span></div>';
  if (window.ApexShell && ApexShell.registerDockPane)
    ApexShell.registerDockPane(pane, { order: 45 });

  const $ = (s) => pane.querySelector(s);
  const listEl = $('.bfList'), filterEl = $('.bfFilter');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const fmtTime = (ts) => { try { return new Date(ts).toLocaleString(); } catch { return ''; } };

  let briefs = [];
  let seams = [];          // live seam projections (participants + messages) for convened briefs
  let filter = 'active';
  let expandedId = null;   // brief whose spec/history detail is open
  let editingSpec = null;  // brief id whose spec textarea is open
  let convening = null;    // brief id whose convene form is open

  filterEl.onchange = () => { filter = filterEl.value; render(); };

  const newForm = $('.bfNewForm');
  $('.bfNew').onclick = () => { newForm.hidden = !newForm.hidden; if (!newForm.hidden) $('.bfNewTitle').focus(); };
  $('.bfNewCancel').onclick = () => { newForm.hidden = true; };
  $('.bfNewGo').onclick = () => {
    const title = $('.bfNewTitle').value.trim();
    if (!title) { ApexToast('brief needs a title'); return; }
    ApexBus.post('briefCreate', {
      title, spec: $('.bfNewSpec').value, cwd: '',
      persona: $('.bfNewPersona').value.trim() || 'Coder',
    });
    $('.bfNewTitle').value = ''; $('.bfNewSpec').value = ''; $('.bfNewPersona').value = '';
    newForm.hidden = true;
  };

  function statusPill(status) {
    const cls = 'bfPill bfPill-' + status;
    return '<span class="' + cls + '">' + esc(STATUS_LABEL[status] || status) + '</span>';
  }

  function statusMenu(id, current) {
    return '<select class="bfStatusSel" data-id="' + esc(id) + '">' +
      STATUSES.map((s) =>
        '<option value="' + s + '"' + (s === current ? ' selected' : '') + '>' +
        esc(STATUS_LABEL[s]) + '</option>').join('') +
      '</select>';
  }

  function visibleBriefs() {
    if (filter === 'all') return briefs;
    if (filter === 'built') return briefs.filter((b) => b.status === 'built');
    return briefs.filter((b) => b.status !== 'built');
  }

  function render() {
    const shown = visibleBriefs();
    listEl.textContent = '';
    if (!shown.length) {
      listEl.innerHTML = '<div class="bfEmpty">No briefs yet. Start one from a war-room idea, or ' +
        'from the + button above.</div>';
      return;
    }
    for (const b of shown) {
      const card = document.createElement('div');
      card.className = 'bfCard' + (b.id === expandedId ? ' bf-open' : '');
      const originStr = b.origin && b.origin.cardId
        ? 'from war-room card ' + esc(b.origin.cardId) : '';
      const cwdStr = b.cwd ? esc(b.cwd) : '(no cwd)';
      const seam = b.seamId ? seams.find((s) => s.id === b.seamId) : null;
      const seamPart = b.seamId
        ? '<span class="bfSeam">◆ seam active' + (seam
            ? ' — ' + esc(seam.participants.map((p) => p.label).join(', ')) +
              ' · ' + seam.messages.length + ' msg' + (seam.messages.length === 1 ? '' : 's')
            : ' — waiting on close') + '</span>'
        : '';
      card.innerHTML =
        '<div class="bfHead">' +
          '<button class="bfTitleBtn" type="button">' + esc(b.title) + '</button>' +
          statusPill(b.status) +
        '</div>' +
        '<div class="bfMeta">' + cwdStr + (originStr ? ' · ' + originStr : '') +
          (seamPart ? ' · ' + seamPart : '') +
        '</div>' +
        (b.id === expandedId ? renderDetail(b) : '');
      const titleBtn = card.querySelector('.bfTitleBtn');
      titleBtn.onclick = () => {
        expandedId = expandedId === b.id ? null : b.id;
        editingSpec = null; convening = null;
        render();
      };
      if (b.id === expandedId) wireDetail(card, b);
      listEl.appendChild(card);
    }
  }

  function renderDetail(b) {
    const specBlock = editingSpec === b.id
      ? '<textarea class="bfSpecEdit" rows="12">' + esc(b.spec) + '</textarea>' +
        '<div class="bfRow bfSpecBtns">' +
          '<button class="bfBtn bfSpecSave" type="button">Save spec</button>' +
          '<button class="bfBtn bfSpecCancel" type="button">Cancel</button>' +
        '</div>'
      : '<pre class="bfSpec">' + esc(b.spec || '(spec is empty — click Edit to fill it in)') + '</pre>';

    const conveneBlock = convening === b.id
      ? '<div class="bfConvene">' +
          '<div class="bfConLabel">Convene personas (comma-separated preset names):</div>' +
          '<input class="bfConPersonas" placeholder="Architect, Auditor, Advocate">' +
          '<input class="bfConNote" placeholder="Optional: what to ask them">' +
          '<div class="bfRow">' +
            '<button class="bfBtn bfConGo" type="button">Convene</button>' +
            '<button class="bfBtn bfConCancel" type="button">Cancel</button>' +
          '</div>' +
        '</div>'
      : '';

    // live seam window: the discussion so far + an operator line into it
    const seam = b.seamId ? seams.find((s) => s.id === b.seamId) : null;
    const seamBlock = seam
      ? '<div class="bfSeamBox">' +
          '<div class="bfHistLabel">SEAM — ' + esc(seam.participants.map((p) => p.label).join(', ')) + '</div>' +
          '<div class="bfSeamMsgs">' + (seam.messages.slice(-6).map((m) =>
            '<div class="bfSeamMsg"><b>' + esc(m.from) + ':</b> ' + esc(m.text.slice(0, 400)) + '</div>').join('') ||
            '<div class="bfEmpty">No messages yet.</div>') + '</div>' +
          '<div class="bfRow">' +
            '<input class="bfConNote bfSeamSay" placeholder="Say something into the seam…">' +
            '<button class="bfBtn bfSeamSayGo" type="button">Send</button>' +
          '</div>' +
        '</div>'
      : '';

    const history = (b.history || []).slice(-8).reverse().map((h) =>
      '<div class="bfHistRow"><span class="bfHistTs">' + esc(fmtTime(h.ts)) + '</span>' +
      '<span class="bfHistActor">' + esc(h.actor) + '</span>' +
      '<span class="bfHistAction">' + esc(h.action) + '</span>' +
      (h.note ? '<span class="bfHistNote">' + esc(h.note) + '</span>' : '') +
      '</div>').join('');

    return '<div class="bfDetail">' +
      specBlock +
      '<div class="bfRow bfActions">' +
        (b.builderSeatId ? '<button class="bfBtn bfOpenSeat" type="button">Open builder seat</button>' : '') +
        (editingSpec === b.id ? '' : '<button class="bfBtn bfEdit" type="button">Edit spec</button>') +
        (convening === b.id ? '' : (b.seamId
          ? '<button class="bfBtn bfSeamCloseBtn" type="button" title="close the seam and fold the discussion back into the spec">Close seam — fold back</button>'
          : '<button class="bfBtn bfConvene" type="button">Convene…</button>')) +
        statusMenu(b.id, b.status) +
      '</div>' +
      conveneBlock +
      seamBlock +
      (history ? '<div class="bfHist"><div class="bfHistLabel">History</div>' + history + '</div>' : '') +
    '</div>';
  }

  function wireDetail(card, b) {
    const openBtn = card.querySelector('.bfOpenSeat');
    if (openBtn) openBtn.onclick = () => {
      if (window.ApexChat && ApexChat.focusSeat) {
        if (!ApexChat.focusSeat(b.builderSeatId))
          ApexToast('builder seat not open (may have been closed manually)');
      }
    };
    const editBtn = card.querySelector('.bfEdit');
    if (editBtn) editBtn.onclick = () => { editingSpec = b.id; render(); };
    const saveBtn = card.querySelector('.bfSpecSave');
    if (saveBtn) saveBtn.onclick = () => {
      const val = card.querySelector('.bfSpecEdit').value;
      ApexBus.post('briefUpdate', { id: b.id, spec: val, actor: 'operator', note: 'edited from panel' });
      editingSpec = null;
    };
    const cancelBtn = card.querySelector('.bfSpecCancel');
    if (cancelBtn) cancelBtn.onclick = () => { editingSpec = null; render(); };
    const conBtn = card.querySelector('.bfConvene');
    if (conBtn) conBtn.onclick = () => { convening = b.id; render(); };
    // renderer->main reaches ALL main handlers: seams marks the seam closed,
    // then briefs summarizes the discussion into a spec diff on this brief
    const seamCloseBtn = card.querySelector('.bfSeamCloseBtn');
    if (seamCloseBtn) seamCloseBtn.onclick = () => {
      ApexBus.post('seamClose', { seamId: b.seamId });
      ApexToast('closing seam — discussion folds back into the spec shortly');
    };
    const conGo = card.querySelector('.bfConGo');
    if (conGo) conGo.onclick = () => {
      const personas = card.querySelector('.bfConPersonas').value.split(',')
        .map((s) => s.trim()).filter(Boolean);
      const note = card.querySelector('.bfConNote').value.trim();
      if (!personas.length) { ApexToast('convene needs at least one persona'); return; }
      ApexBus.post('briefConvene', { id: b.id, personas, note });
      convening = null;
    };
    const conCancel = card.querySelector('.bfConCancel');
    if (conCancel) conCancel.onclick = () => { convening = null; render(); };
    const statusSel = card.querySelector('.bfStatusSel');
    if (statusSel) statusSel.onchange = () =>
      ApexBus.post('briefStatus', { id: b.id, status: statusSel.value, actor: 'operator' });
    const seamSay = card.querySelector('.bfSeamSay');
    const seamGo = card.querySelector('.bfSeamSayGo');
    if (seamGo) {
      const sendSeam = () => {
        const t = seamSay.value.trim();
        if (!t) return;
        ApexBus.post('seamSend', { seamId: b.seamId, text: t });
        seamSay.value = '';
      };
      seamGo.onclick = sendSeam;
      seamSay.onkeydown = (e) => { if (e.key === 'Enter') sendSeam(); };
    }
  }

  ApexBus.on('briefList', (m) => {
    briefs = (m && m.briefs) || [];
    render();
  });
  // seams broadcast on every message/participant change; this pane is their
  // (only) consumer — it paints the live discussion under the owning brief
  ApexBus.on('seamList', (m) => {
    seams = (m && m.seams) || [];
    render();
  });

  ApexBus.post('briefGet', {});   // first paint
  ApexBus.post('seamGet', {});    // populate seam windows after a reload
})();
