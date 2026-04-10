// ═══════════════════════════════════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════════════════════════════════
const LS_SORT_KEY     = 'homily-sort';
const EXCERPT_CONTEXT = 130;
const MAX_EXCERPTS    = 3;
const PAGE_SIZE       = 30;

// ═══════════════════════════════════════════════════════════════════
//  STATE
// ═══════════════════════════════════════════════════════════════════
let HOMILIES         = [];
let UD               = emptyUserData();
let activeTag        = null;
let filterTranscript = false;
let filterFavorites  = false;
let filterNotes      = false;
let currentPage      = 1;
let currentSort      = localStorage.getItem(LS_SORT_KEY) || 'date-desc';

// Maps cardId → homily key — avoids embedding raw keys in HTML strings
const CARD_KEYS = {};

// File selected in the Add Homily modal: { name, path, key }
let pendingTxtFile = null;

// ═══════════════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════════════

// "audio/2025-2026-a/41623.txt" → "41623"
function txKey(transcriptFile) {
  if (!transcriptFile) return null;
  const base = transcriptFile.split('/').pop();
  return base.replace(/\.txt$/i, '');
}

// Stable identity key for favorites/notes storage
function homKey(h) {
  const k = txKey(h.transcriptFile);
  return k || `${h.date}::${h.title}`;
}

// ═══════════════════════════════════════════════════════════════════
//  USER DATA
// ═══════════════════════════════════════════════════════════════════
function emptyUserData() {
  return { _version: 1, favorites: [], notes: {}, tags: {} };
}

function mergeUserData(base, incoming) {
  return {
    _version:  1,
    favorites: Array.isArray(incoming.favorites)                      ? incoming.favorites : base.favorites,
    notes:     (typeof incoming.notes === 'object' && incoming.notes) ? incoming.notes     : base.notes,
    tags:      (typeof incoming.tags  === 'object' && incoming.tags)  ? incoming.tags      : base.tags,
  };
}

const isFav     = key => UD.favorites.includes(key);
const getNote   = key => UD.notes[key]  || '';
const getTags   = key => UD.tags[key]   || [];
const allUDTags = ()  => [...new Set(Object.values(UD.tags).flat())].sort();

let _saveTimer = null;
function saveUD() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => window.homily.saveUserData(UD).catch(console.error), 600);
}

// ═══════════════════════════════════════════════════════════════════
//  LOAD — catalog + all transcripts on boot
// ═══════════════════════════════════════════════════════════════════
async function loadData() {
  setBanner('loading', 'Loading homilies…');
  try {
    const [baseRaw, userRaw, availableKeys, userData] = await Promise.all([
      window.homily.getHomilies(),
      window.homily.getUserHomilies(),
      window.homily.getAvailableTranscripts(),
      window.homily.getUserData(),
    ]);

    if (!baseRaw?.length && !userRaw?.length) {
      setBanner('error', 'No homilies found. Check your ~/Documents/Homily Search folder.');
      return;
    }

    // User-added entries shadow base catalog entries with the same transcriptFile
    const userByTxFile = new Map();
    (userRaw || []).forEach(h => {
      if (h.transcriptFile) userByTxFile.set(h.transcriptFile, h);
    });

    const base = (baseRaw || []).map(h =>
      (h.transcriptFile && userByTxFile.has(h.transcriptFile))
        ? { ...userByTxFile.get(h.transcriptFile), _userAdded: true }
        : h
    );

    const baseTxFiles     = new Set((baseRaw || []).map(h => h.transcriptFile).filter(Boolean));
    const newUserHomilies = (userRaw || [])
      .filter(h => !h.transcriptFile || !baseTxFiles.has(h.transcriptFile))
      .map(h => ({ ...h, _userAdded: true }));

    const availSet = new Set(availableKeys);
    HOMILIES = [...base, ...newUserHomilies].map(h => ({
      ...h,
      _transcriptText:   '',
      _transcriptStatus: (h.transcriptFile && availSet.has(txKey(h.transcriptFile)))
        ? 'available' : 'none',
    }));

    UD = mergeUserData(emptyUserData(), userData || {});

    document.getElementById('sortSelect').value = currentSort;
    buildFilters();
    setBanner(null);
    render();

    // Load all transcript text in the background
    const toLoad = HOMILIES.filter(h => h._transcriptStatus === 'available');
    if (toLoad.length) {
      setBanner('loading', `Loading ${toLoad.length} transcript${toLoad.length !== 1 ? 's' : ''}…`);
      const allTranscripts = await window.homily.getAllTranscripts();
      HOMILIES.forEach(h => {
        if (h._transcriptStatus !== 'available') return;
        const k    = txKey(h.transcriptFile);
        const text = k && allTranscripts[k];
        if (text) {
          h._transcriptText   = text;
          h._transcriptStatus = 'loaded';
        } else {
          h._transcriptStatus = 'missing';
        }
      });
      setBanner(null);
      render();
    }

  } catch (e) {
    setBanner('error', `Error loading data: ${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════════
//  BANNER / TOAST
// ═══════════════════════════════════════════════════════════════════
function setBanner(type, msg) {
  document.getElementById('loading-banner').classList.remove('visible');
  document.getElementById('error-banner').classList.remove('visible');
  if (type === 'loading') {
    document.getElementById('loading-msg').textContent = msg;
    document.getElementById('loading-banner').classList.add('visible');
  } else if (type === 'error') {
    document.getElementById('error-banner').textContent = msg;
    document.getElementById('error-banner').classList.add('visible');
  }
}

function showToast(msg, isError = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className   = 'toast-visible' + (isError ? ' toast-error' : '');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = ''; }, 3500);
}

// ═══════════════════════════════════════════════════════════════════
//  ADD HOMILY MODAL
// ═══════════════════════════════════════════════════════════════════
function openAddHomilyModal() {
  resetModal();
  document.getElementById('modal-overlay').style.display = 'flex';
}

function closeAddHomilyModal() {
  document.getElementById('modal-overlay').style.display = 'none';
  resetModal();
}

function resetModal() {
  pendingTxtFile = null;
  document.getElementById('dropZoneIdle').style.display  = 'flex';
  document.getElementById('dropZoneReady').style.display = 'none';
  document.getElementById('dropZone').classList.remove('has-file', 'drag-over');
  ['f-episode','f-date','f-series','f-church-year','f-title','f-subtitle',
   'f-liturgical','f-gospel','f-readings','f-description','f-scriptures']
    .forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('episode-warn').style.display = 'none';
  document.getElementById('modal-error').textContent    = '';
  document.getElementById('modalSaveBtn').disabled      = true;
  document.getElementById('fileInput').value            = '';
}

async function handleTxtFile(file) {
  if (!file || !file.name.endsWith('.txt')) {
    document.getElementById('modal-error').textContent = 'Please select a .txt file.';
    return;
  }
  const key = file.name.replace(/\.txt$/i, '');
  pendingTxtFile = { name: file.name, path: file.path, key };

  document.getElementById('dropZoneIdle').style.display  = 'none';
  document.getElementById('dropZoneReady').style.display = 'flex';
  document.getElementById('dropZoneFilename').textContent = file.name;
  document.getElementById('dropZone').classList.add('has-file');
  document.getElementById('modal-error').textContent = '';
  document.getElementById('f-episode').value = key;

  const exists = await window.homily.transcriptExists(key);
  const warnEl = document.getElementById('episode-warn');
  if (exists) {
    warnEl.textContent   = `A transcript for "${file.name}" already exists — saving will replace it.`;
    warnEl.style.display = 'block';
  } else {
    warnEl.style.display = 'none';
  }

  document.getElementById('modalSaveBtn').disabled = false;
  document.getElementById('f-date').focus();
}

// ── Drag and drop ────────────────────────────────────────────────
const dropZone = document.getElementById('dropZone');
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', e => { if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('drag-over'); });
dropZone.addEventListener('drop', e => { e.preventDefault(); dropZone.classList.remove('drag-over'); handleTxtFile(e.dataTransfer.files[0]); });

document.getElementById('browseBtn').addEventListener('click', () => document.getElementById('fileInput').click());
document.getElementById('fileInput').addEventListener('change', e => handleTxtFile(e.target.files[0]));

document.getElementById('dropZoneClearBtn').addEventListener('click', () => {
  pendingTxtFile = null;
  document.getElementById('dropZoneIdle').style.display  = 'flex';
  document.getElementById('dropZoneReady').style.display = 'none';
  document.getElementById('dropZone').classList.remove('has-file');
  document.getElementById('f-episode').value            = '';
  document.getElementById('episode-warn').style.display = 'none';
  document.getElementById('modalSaveBtn').disabled       = true;
  document.getElementById('fileInput').value             = '';
});

async function saveHomily() {
  const date    = document.getElementById('f-date').value.trim();
  const title   = document.getElementById('f-title').value.trim();
  const errorEl = document.getElementById('modal-error');

  if (!pendingTxtFile) { errorEl.textContent = 'Please select a transcript file.'; return; }
  if (!date)           { errorEl.textContent = 'Date is required.';                return; }
  if (!title)          { errorEl.textContent = 'Title is required.';               return; }
  errorEl.textContent = '';

  const entry = {
    transcriptFile:       pendingTxtFile.name,
    hasTranscript:        true,
    date,
    title,
    episode:              document.getElementById('f-episode').value.trim()      || null,
    series:               document.getElementById('f-series').value.trim()       || null,
    church_year:          document.getElementById('f-church-year').value.trim()  || null,
    subtitle:             document.getElementById('f-subtitle').value.trim()     || null,
    liturgical_day:       document.getElementById('f-liturgical').value.trim()   || null,
    gospel:               document.getElementById('f-gospel').value.trim()       || null,
    readings:             document.getElementById('f-readings').value.trim()     || null,
    description:          document.getElementById('f-description').value.trim()  || null,
    scriptures_referenced:document.getElementById('f-scriptures').value.trim()   || null,
  };

  const saveBtn = document.getElementById('modalSaveBtn');
  saveBtn.disabled    = true;
  saveBtn.textContent = 'Saving…';

  const result = await window.homily.addHomily(entry, pendingTxtFile.path);
  saveBtn.disabled    = false;
  saveBtn.textContent = 'Save Homily';

  if (!result.ok) { errorEl.textContent = `Save failed: ${result.error}`; return; }

  const transcriptText = await window.homily.getTranscript(pendingTxtFile.key);
  closeAddHomilyModal();

  const newH = {
    ...entry,
    _userAdded:        true,
    _transcriptText:   transcriptText || '',
    _transcriptStatus: transcriptText ? 'loaded' : 'none',
  };

  const existingIdx = HOMILIES.findIndex(h => h.transcriptFile === entry.transcriptFile);
  if (existingIdx >= 0) HOMILIES[existingIdx] = newH;
  else                  HOMILIES.push(newH);

  render();
  showToast(`"${title}" saved.`);
}

document.getElementById('addHomilyBtn').addEventListener('click',   openAddHomilyModal);
document.getElementById('modalCloseBtn').addEventListener('click',  closeAddHomilyModal);
document.getElementById('modalCancelBtn').addEventListener('click', closeAddHomilyModal);
document.getElementById('modalSaveBtn').addEventListener('click',   saveHomily);
document.getElementById('modal-overlay').addEventListener('click', function (e) {
  if (e.target === this) closeAddHomilyModal();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('modal-overlay').style.display !== 'none')
    closeAddHomilyModal();
});

// ═══════════════════════════════════════════════════════════════════
//  EXPORT / IMPORT
// ═══════════════════════════════════════════════════════════════════
document.getElementById('exportBtn').addEventListener('click', async () => {
  const result = await window.homily.exportUserData(UD);
  if (result.canceled) return;
  result.ok ? showToast('Data saved successfully.') : showToast(`Save failed: ${result.error}`, true);
});

document.getElementById('importBtn').addEventListener('click', async () => {
  const result = await window.homily.importUserData();
  if (result.canceled) return;
  if (!result.ok) { showToast(`Load failed: ${result.error}`, true); return; }
  UD = mergeUserData(emptyUserData(), result.data);
  await window.homily.saveUserData(UD);
  buildFilters();
  render();
  const f = UD.favorites.length, n = Object.keys(UD.notes).length;
  showToast(`Loaded: ${f} favorite${f !== 1 ? 's' : ''}, ${n} note${n !== 1 ? 's' : ''}.`);
});

// ═══════════════════════════════════════════════════════════════════
//  SEARCH HELPERS
// ═══════════════════════════════════════════════════════════════════
function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US',
    { year: 'numeric', month: 'long', day: 'numeric' });
}

function dateSearchTokens(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return [
    dt.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    dt.toLocaleDateString('en-US', { year: 'numeric', month: 'long' }),
    String(y), iso,
  ];
}

function escRE(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function countMatches(text, query) {
  if (!text || !query) return 0;
  return (text.match(new RegExp(escRE(query), 'gi')) || []).length;
}

function buildExcerpts(text, query) {
  const re = new RegExp(escRE(query), 'gi');
  const positions = []; let m;
  while ((m = re.exec(text)) !== null) positions.push(m.index);
  if (!positions.length) return { excerpts: [], total: 0 };
  const snippets = [], usedKeys = new Set();
  for (const pos of positions) {
    const bucket = Math.floor(pos / (EXCERPT_CONTEXT * 2));
    if (usedKeys.has(bucket)) continue;
    usedKeys.add(bucket);
    const start = Math.max(0, pos - EXCERPT_CONTEXT);
    const end   = Math.min(text.length, pos + query.length + EXCERPT_CONTEXT);
    let snip    = text.slice(start, end).replace(/\s+/g, ' ');
    snip = snip.replace(new RegExp(`(${escRE(query)})`, 'gi'), '<mark>$1</mark>');
    snippets.push(
      (start > 0         ? '<span class="excerpt-ellipsis">…</span>' : '') + snip +
      (end < text.length ? '<span class="excerpt-ellipsis">…</span>' : '')
    );
  }
  return { excerpts: snippets, total: positions.length };
}

function hl(text, query) {
  if (!query || !text) return text || '';
  return text.replace(new RegExp(`(${escRE(query)})`, 'gi'), '<mark>$1</mark>');
}

function scoreHomily(h, query) {
  if (!query) return 0;
  const q = query.toLowerCase(), key = homKey(h);
  let score = 0;
  if (h.title.toLowerCase().includes(q))                score += 10;
  if ((h.description || '').toLowerCase().includes(q))  score += 5;
  if ((h.subtitle    || '').toLowerCase().includes(q))  score += 4;
  if ((h.series      || '').toLowerCase().includes(q))  score += 3;
  if (getTags(key).some(t => t.toLowerCase().includes(q))) score += 3;
  score += countMatches(h._transcriptText, query);
  return score;
}

function matchesHomily(h, query) {
  const key = homKey(h);
  if (filterTranscript && h._transcriptStatus !== 'loaded') return false;
  if (filterFavorites  && !isFav(key))   return false;
  if (filterNotes      && !getNote(key)) return false;
  if (activeTag && !getTags(key).includes(activeTag)) return false;
  if (!query) return true;
  const q = query.toLowerCase();
  const meta = [
    h.title, h.description, h.subtitle, h.series,
    h.scriptures_referenced, h.liturgical_day, h.gospel, h.readings,
    h.church_year,
    h.church_year ? 'year ' + h.church_year.toLowerCase() : '',
    h.episode ? String(h.episode) : '',
    ...dateSearchTokens(h.date),
    ...getTags(key),
  ];
  return meta.some(f => f && f.toLowerCase().includes(q))
      || h._transcriptText.toLowerCase().includes(q);
}

// ═══════════════════════════════════════════════════════════════════
//  READINGS
// ═══════════════════════════════════════════════════════════════════
const BOOK_PAT = (function() {
  const books = [
    '1 Thessalonians','2 Thessalonians','1 Corinthians','2 Corinthians',
    '1 Chronicles','2 Chronicles','1 Maccabees','2 Maccabees',
    '1 Samuel','2 Samuel','1 Kings','2 Kings',
    '1 Timothy','2 Timothy','1 Peter','2 Peter','1 John','2 John','3 John',
    'Genesis','Exodus','Leviticus','Numbers','Deuteronomy','Joshua','Judges','Ruth',
    'Ezra','Nehemiah','Tobit','Judith','Esther','Job','Psalm','Proverbs',
    'Ecclesiastes','Song','Wisdom','Sirach','Isaiah','Jeremiah','Lamentations',
    'Baruch','Ezekiel','Daniel','Hosea','Joel','Amos','Obadiah','Jonah','Micah',
    'Nahum','Habakkuk','Zephaniah','Haggai','Zechariah','Malachi',
    'Matthew','Mark','Luke','John','Acts','Romans','Galatians','Ephesians',
    'Philippians','Colossians','Titus','Philemon','Hebrews','James','Jude','Revelation',
  ];
  const pats = books.map(b => b[0] >= '0' && b[0] <= '9'
    ? b[0] + ' ?' + b.slice(2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(pats.join('|'), 'g');
})();

function splitReadings(str) {
  if (!str) return [];
  const positions = []; let m;
  BOOK_PAT.lastIndex = 0;
  while ((m = BOOK_PAT.exec(str)) !== null) positions.push(m.index);
  if (!positions.length) return [str.trim()];
  const result = [];
  for (let i = 0; i < positions.length; i++) {
    const end   = i + 1 < positions.length ? positions[i + 1] : str.length;
    const chunk = str.slice(positions[i], end).trim().replace(/[,;]+$/, '');
    if (chunk) result.push(chunk);
  }
  return result;
}

function labelReadings(lines) {
  // Updated regex: handles both "Psalm" and "Psalms"
  const gospelRe = /^(Matthew|Mark|Luke|John)\b/i;
  const psalmRe  = /^Psalms?\b/i;
  const nonGospel = lines.filter(l => !gospelRe.test(l.trim()));
  let firstUsed = false;
  return nonGospel.map(line => {
    line = line.trim();
    if (psalmRe.test(line)) return { label: 'Responsorial Psalm', text: line };
    if (!firstUsed) { firstUsed = true; return { label: 'First Reading', text: line }; }
    return { label: 'Second Reading', text: line };
  });
}

function buildReadingsHtml(h, query, cardId) {
  if (!h.gospel && !h.readings) return '';
  const labeled = labelReadings(splitReadings(h.readings));

  // Fold liturgical_day and church_year into the "more" dropdown
  const liturgicalLines = [];
  if (h.liturgical_day) liturgicalLines.push(
    `<div class="readings-line"><span class="reading-lbl">Liturgical Day:</span> ${hl(h.liturgical_day, query)}</div>`
  );
  if (h.church_year) liturgicalLines.push(
    `<div class="readings-line"><span class="reading-lbl">Liturgical Year:</span> Year ${hl(h.church_year, query)}</div>`
  );

  const hasDropdown = labeled.length || liturgicalLines.length;
  const moreBtn = hasDropdown
    ? ` <span class="readings-more-btn" onclick="toggleReadings('${cardId}')">more…</span>` : '';
  const linesHtml = hasDropdown
    ? `<div class="readings-body" id="${cardId}-readings" style="display:none">` +
        labeled.map(r =>
          `<div class="readings-line"><span class="reading-lbl">${r.label}:</span> ${hl(r.text, query)}</div>`
        ).join('') +
        liturgicalLines.join('') +
      '</div>'
    : '';
  return `<p class="card-gospel"><span class="gospel-lbl">Gospel:</span> ${hl(h.gospel, query)}${moreBtn}</p>${linesHtml}`;
}

function toggleReadings(cardId) {
  const body = document.getElementById(cardId + '-readings');
  if (!body) return;
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  const btn = body.previousElementSibling?.querySelector('.readings-more-btn');
  if (btn) btn.textContent = open ? 'more…' : 'less…';
}

// ═══════════════════════════════════════════════════════════════════
//  RENDER CARD
// ═══════════════════════════════════════════════════════════════════
function renderCard(h, query, idx) {
  const cardId = `hc${idx}`;
  const key    = homKey(h);

  // Register key so inline handlers can look it up without embedding raw strings
  CARD_KEYS[cardId] = key;

  const hasTranscript = h._transcriptStatus === 'loaded';
  const favored       = isFav(key);
  const note          = getNote(key);

  const episodeBadge = h.episode != null
    ? `<span class="card-episode">Ep. ${h.episode}</span>` : '';
  const userBadge = h._userAdded
    ? `<span class="user-added-badge">Added</span>` : '';

  const favBtn = `<button
    class="fav-btn${favored ? ' active' : ''}"
    title="${favored ? 'Remove from favorites' : 'Add to favorites'}"
    onclick="toggleFavorite('${cardId}', this)">${favored ? '★' : '☆'}</button>`;

  const transcriptDot = h._transcriptStatus !== 'pending'
    ? `<span class="avail-dot ${hasTranscript ? 'transcript-yes' : 'transcript-no'}">
         ${hasTranscript ? '📄 Transcript' : '· No transcript'}</span>` : '';
  const availHtml = transcriptDot ? `<div class="avail-dots">${transcriptDot}</div>` : '';

  // Title with optional series prefix
  const titleHtml = `<div class="card-title">
    ${h.series ? `<span class="card-series">${hl(h.series, query)}</span><span class="card-series-sep">: </span>` : ''}${hl(h.title, query)}
  </div>`;

  // Subtitle
  const subtitleHtml = h.subtitle
    ? `<div class="card-subtitle">${hl(h.subtitle, query)}</div>` : '';

  // Description (replaces summary)
  const descriptionHtml = (h.description && h.description.trim())
    ? `<p class="card-description">${hl(h.description, query)}</p>` : '';

  // Scriptures referenced — shown near the transcript toggle
  const scripturesHtml = h.scriptures_referenced
    ? `<div class="scriptures-referenced"><span class="scriptures-label">Scriptures Referenced:</span> ${hl(h.scriptures_referenced, query)}</div>`
    : '';

  // Excerpts
  let excerptHtml = '';
  if (query && hasTranscript && h._transcriptText) {
    const { excerpts, total } = buildExcerpts(h._transcriptText, query);
    if (excerpts.length) {
      const shown = excerpts.slice(0, MAX_EXCERPTS), hidden = excerpts.slice(MAX_EXCERPTS);
      excerptHtml = `
        <div class="excerpts-block">
          <div class="excerpts-label">Transcript matches <span class="match-count">${total}</span></div>
          ${shown.map(e => `<div class="excerpt">${e}</div>`).join('')}
          ${hidden.length
            ? `<div id="${cardId}-more" style="display:none">
                 ${hidden.map(e => `<div class="excerpt">${e}</div>`).join('')}
               </div>
               <button class="show-more-btn" onclick="toggleMore('${cardId}',${hidden.length})">
                 + Show ${hidden.length} more passage${hidden.length > 1 ? 's' : ''}
               </button>` : ''}
        </div>`;
    }
  }

  // Full transcript toggle
  let transcriptToggleHtml = '';
  if (hasTranscript) {
    let safe = h._transcriptText.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    if (query) safe = safe.replace(new RegExp(`(${escRE(query)})`, 'gi'), '<mark>$1</mark>');
    transcriptToggleHtml = `
      ${scripturesHtml}
      <button class="transcript-toggle" onclick="toggleTranscript('${cardId}')">▸ View Full Transcript</button>
      <div class="transcript-full" id="${cardId}-transcript">${safe}</div>`;
  } else if (h.scriptures_referenced) {
    // Show scriptures even when there's no transcript
    transcriptToggleHtml = scripturesHtml;
  }

  // Notes
  const safeNote = note.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const notesHtml = `
    <div class="notes-section" id="${cardId}-notes-wrap">
      <button class="notes-toggle" onclick="toggleNotes('${cardId}')">✎ Notes${note ? ' ●' : ''}</button>
      <div class="notes-body" id="${cardId}-notes-body" style="display:none">
        <textarea class="notes-textarea" id="${cardId}-notes-ta"
          placeholder="Your personal notes on this homily…"
          oninput="saveNote('${cardId}', this.value)">${safeNote}</textarea>
        <div class="notes-hint">Saved automatically to your local app data</div>
      </div>
    </div>`;

  return `
    <div class="homily-card${favored ? ' is-favorite' : ''}${h._userAdded ? ' is-user-added' : ''}" id="${cardId}">
      <div class="card-body">
        <div class="card-top">
          ${episodeBadge}
          <div class="card-top-meta">
            <div class="card-date">${formatDate(h.date)}</div>
            ${h.liturgical_day ? `<div class="card-liturgical">${hl(h.liturgical_day, query)}</div>` : ''}
            ${userBadge}
          </div>
          ${favBtn}
        </div>
        ${titleHtml}
        ${subtitleHtml}
        ${availHtml}
        ${descriptionHtml}
        ${buildReadingsHtml(h, query, cardId)}
        ${excerptHtml}
      </div>
      ${transcriptToggleHtml}
      ${notesHtml}
    </div>`;
}

// ═══════════════════════════════════════════════════════════════════
//  RENDER
// ═══════════════════════════════════════════════════════════════════
function render() {
  const query = document.getElementById('searchInput').value.trim();
  document.getElementById('clearBtn').classList.toggle('visible', query.length > 0);

  let filtered = HOMILIES.filter(h => matchesHomily(h, query));
  filtered.sort((a, b) => {
    switch (currentSort) {
      case 'date-desc':    return b.date.localeCompare(a.date);
      case 'date-asc':     return a.date.localeCompare(b.date);
      case 'episode-desc': return (b.episode ?? -1) - (a.episode ?? -1);
      case 'episode-asc':  return (a.episode ?? -1) - (b.episode ?? -1);
      case 'relevance':    return query
        ? scoreHomily(b, query) - scoreHomily(a, query)
        : b.date.localeCompare(a.date);
      default: return 0;
    }
  });

  window._lastRendered = filtered;
  currentPage = 1;
  renderPage(filtered, query);
}

function renderPage(filtered, query) {
  // Rebuild key map for this page
  Object.keys(CARD_KEYS).forEach(k => delete CARD_KEYS[k]);

  const resultsEl = document.getElementById('results');
  const visible   = filtered.slice(0, currentPage * PAGE_SIZE);
  const remaining = filtered.length - visible.length;

  if (!filtered.length) {
    const raw = document.getElementById('searchInput').value.trim();
    resultsEl.innerHTML = raw.length > 0 && raw.length < 3
      ? `<div class="empty-state"><div class="symbol">✦</div><p>Enter at least 3 characters to search.</p></div>`
      : `<div class="empty-state"><div class="symbol">✦</div><p>No homilies found.</p></div>`;
  } else {
    resultsEl.innerHTML =
      visible.map((h, i) => renderCard(h, query, i)).join('') +
      (remaining > 0
        ? `<div class="load-more-wrap">
             <button class="load-more-btn" onclick="loadMore()">
               Load More <span class="load-more-count">(${remaining} remaining)</span>
             </button>
             <button class="load-more-btn load-all-btn" onclick="loadAll()">Show All</button>
           </div>` : '');
  }

  const showing   = Math.min(currentPage * PAGE_SIZE, filtered.length);
  const favCount  = UD.favorites.length;
  const noteCount = Object.keys(UD.notes).length;
  let countText   = filtered.length === HOMILIES.length
    ? `Showing ${showing} of ${HOMILIES.length} homilies`
    : `${showing} of ${filtered.length} matched (${HOMILIES.length} total)`;
  if (favCount)  countText += ` &nbsp;·&nbsp; ⭐ ${favCount}`;
  if (noteCount) countText += ` &nbsp;·&nbsp; ✎ ${noteCount}`;
  document.getElementById('resultCount').innerHTML = countText;
}

function loadMore() {
  currentPage++;
  renderPage(window._lastRendered, document.getElementById('searchInput').value.trim());
  const firstNew = document.querySelectorAll('.homily-card')[(currentPage - 1) * PAGE_SIZE];
  if (firstNew) firstNew.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function loadAll() {
  currentPage = Math.ceil((window._lastRendered || []).length / PAGE_SIZE) + 1;
  renderPage(window._lastRendered, document.getElementById('searchInput').value.trim());
}

// ═══════════════════════════════════════════════════════════════════
//  USER DATA MUTATIONS
// ═══════════════════════════════════════════════════════════════════
function toggleFavorite(cardId, btn) {
  const key = CARD_KEYS[cardId];
  if (!key) return;
  const idx = UD.favorites.indexOf(key);
  if (idx >= 0) {
    UD.favorites.splice(idx, 1);
    btn.textContent = '☆'; btn.classList.remove('active');
    btn.title = 'Add to favorites';
    btn.closest('.homily-card').classList.remove('is-favorite');
  } else {
    UD.favorites.push(key);
    btn.textContent = '★'; btn.classList.add('active');
    btn.title = 'Remove from favorites';
    btn.closest('.homily-card').classList.add('is-favorite');
  }
  saveUD();
  if (filterFavorites) render(); else updateCountLine();
}

function saveNote(cardId, text) {
  const key = CARD_KEYS[cardId];
  if (!key) return;
  if (text.trim()) UD.notes[key] = text;
  else             delete UD.notes[key];
  saveUD();
  const btn = document.querySelector(`#${cardId}-notes-wrap .notes-toggle`);
  if (btn) btn.textContent = '✎ Notes' + (text.trim() ? ' ●' : '');
  if (filterNotes) render(); else updateCountLine();
}

function updateCountLine() {
  const el = document.getElementById('resultCount');
  if (!el) return;
  let base = el.innerHTML.replace(/\s*&nbsp;·&nbsp;.*/s, '');
  if (UD.favorites.length)          base += ` &nbsp;·&nbsp; ⭐ ${UD.favorites.length}`;
  if (Object.keys(UD.notes).length) base += ` &nbsp;·&nbsp; ✎ ${Object.keys(UD.notes).length}`;
  el.innerHTML = base;
}

// ═══════════════════════════════════════════════════════════════════
//  CARD TOGGLES
// ═══════════════════════════════════════════════════════════════════
function toggleNotes(cardId) {
  const body = document.getElementById(`${cardId}-notes-body`);
  if (!body) return;
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  if (!open) document.getElementById(`${cardId}-notes-ta`)?.focus();
}

function toggleTranscript(cardId) {
  const el  = document.getElementById(`${cardId}-transcript`);
  const btn = el?.previousElementSibling;
  if (!el) return;
  el.classList.toggle('open');
  if (btn) btn.textContent = el.classList.contains('open')
    ? '▾ Hide Transcript' : '▸ View Full Transcript';
}

function toggleMore(cardId, hiddenCount) {
  const moreEl = document.getElementById(`${cardId}-more`);
  const btn    = moreEl?.nextElementSibling;
  if (!moreEl) return;
  const isOpen = moreEl.style.display !== 'none';
  moreEl.style.display = isOpen ? 'none' : 'block';
  if (btn) btn.textContent = isOpen
    ? `+ Show ${hiddenCount} more passage${hiddenCount > 1 ? 's' : ''}`
    : '▴ Hide extra passages';
}

// ═══════════════════════════════════════════════════════════════════
//  FILTERS
// ═══════════════════════════════════════════════════════════════════
function buildFilters() {
  const bar = document.getElementById('filterBar');
  bar.innerHTML = allUDTags()
    .map(t => `<button class="filter-chip" data-tag="${t}">${t}</button>`)
    .join('');
  bar.querySelectorAll('.filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTag = activeTag === btn.dataset.tag ? null : btn.dataset.tag;
      bar.querySelectorAll('.filter-chip').forEach(b =>
        b.classList.toggle('active', b.dataset.tag === activeTag));
      render();
    });
  });
}

// ═══════════════════════════════════════════════════════════════════
//  EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════════
document.getElementById('qf-transcript').addEventListener('click', function () {
  filterTranscript = !filterTranscript;
  this.classList.toggle('active-transcript', filterTranscript); render();
});
document.getElementById('qf-favorites').addEventListener('click', function () {
  filterFavorites = !filterFavorites;
  this.classList.toggle('active-favorites', filterFavorites); render();
});
document.getElementById('qf-notes').addEventListener('click', function () {
  filterNotes = !filterNotes;
  this.classList.toggle('active-notes', filterNotes); render();
});
document.getElementById('sortSelect').addEventListener('change', e => {
  currentSort = e.target.value;
  localStorage.setItem(LS_SORT_KEY, currentSort); render();
});
document.getElementById('searchInput').addEventListener('input', () => {
  const q = document.getElementById('searchInput').value.trim();
  if (q.length === 0 || q.length >= 3) render();
  else document.getElementById('clearBtn').classList.toggle('visible', q.length > 0);
});
document.getElementById('clearBtn').addEventListener('click', () => {
  document.getElementById('searchInput').value = ''; render();
});

// ═══════════════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════════════
loadData();
