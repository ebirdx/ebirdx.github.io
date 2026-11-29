// Page builder for the home page and the five tools. Each HTML page sets
// <body data-page="home"> or <body data-tool="..."> and loads this module.

import {
  createClient,
  createTtlCache,
  fetchNearbySpeciesCodes,
  fetchTaxonomy,
  HOTSPOT_CACHE_TTL_MS,
  TAXONOMY_CACHE_TTL_MS,
} from './ebird.js';
import { buildSpeciesIndex, normalizeName, searchSpecies } from './species-search.js';
import { mapExportHtml, toCsv } from './aggregate.js';
import { TOOLS, toolById } from './tools.js';

const API_KEY_STORAGE = 'ebirdApiKey';
const L = window.L;
// Fields always shown; the rest go under "More options".
const MAIN_FIELDS = new Set(['species', 'latitude', 'longitude', 'radius_km', 'distance_km']);
const TOUCH = window.matchMedia('(pointer: coarse)').matches;

// ── Small helpers ──

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'text') node.textContent = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (value === true) node.setAttribute(name, '');
    else node.setAttribute(name, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const local = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* storage full or blocked */
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

/** A JSON get/set store over Web Storage; drops old cache entries when the quota is reached. */
function jsonStore(storage, prefix) {
  const full = (key) => prefix + key;
  return {
    get(key) {
      try {
        const raw = storage.getItem(full(key));
        return raw ? JSON.parse(raw) : undefined;
      } catch {
        return undefined;
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      try {
        storage.setItem(full(key), raw);
      } catch {
        try {
          for (let i = storage.length - 1; i >= 0; i -= 1) {
            const name = storage.key(i);
            if (name && name.startsWith(prefix)) storage.removeItem(name);
          }
          storage.setItem(full(key), raw);
        } catch {
          /* still too big: skip caching */
        }
      }
    },
    delete(key) {
      try {
        storage.removeItem(full(key));
      } catch {
        /* ignore */
      }
    },
  };
}

function downloadFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = h('a', { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Renders a table cell / meta value: string, {code}, {count}, {link, href}, or {text, sub}. */
function renderValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return String(value);
  if ('code' in value) return h('code', { text: value.code });
  if ('count' in value) return h('span', { class: 'app-results-count', text: String(value.count) });
  if ('link' in value) {
    return value.link ? h('a', { href: value.href, target: '_blank', rel: 'noopener', text: value.link }) : '';
  }
  if ('text' in value) {
    return [value.text, value.sub ? h('div', { class: 'cell-muted' }, renderValue(value.sub)) : null];
  }
  return '';
}

// ── Page chrome ──

function renderNav(activeFile) {
  const links = h(
    'div',
    { class: 'app-nav__links', id: 'nav-links' },
    [{ file: 'index.html', navLabel: 'Home' }, ...TOOLS].map((item) =>
      h('a', {
        class: `app-nav__link${item.file === activeFile ? ' app-nav__link--active' : ''}`,
        href: item.file,
        text: item.navLabel,
      }),
    ),
  );
  const toggle = h('button', {
    class: 'app-nav__toggle',
    type: 'button',
    'aria-label': 'Toggle navigation',
    'aria-expanded': 'false',
    text: '☰',
    onclick: () => {
      const open = links.classList.toggle('app-nav__links--open');
      toggle.setAttribute('aria-expanded', String(open));
    },
  });
  return h(
    'nav',
    { class: 'app-nav' },
    h(
      'div',
      { class: 'app-nav__inner' },
      h(
        'a',
        { class: 'app-nav__brand', href: 'index.html' },
        h('div', { class: 'app-nav__logo', 'aria-hidden': 'true', text: '🐦' }),
        h(
          'div',
          {},
          h('div', { class: 'app-nav__title', text: 'eBird Explorer' }),
          h('div', { class: 'app-nav__subtitle', text: 'Bird sightings & hotspots' }),
        ),
      ),
      toggle,
      links,
    ),
  );
}

function renderFooter() {
  return h(
    'footer',
    { class: 'app-footer' },
    'Bird data from ',
    h('a', { href: 'https://ebird.org', target: '_blank', rel: 'noopener', text: 'eBird' }),
    ' · Map © ',
    h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener', text: 'OpenStreetMap' }),
    ' contributors',
  );
}

// ── Home page ──

function renderHome() {
  document.body.append(
    renderNav('index.html'),
    h(
      'main',
      { class: 'app-main' },
      h(
        'div',
        { class: 'index-hero' },
        h('h1', { class: 'index-hero__title', text: 'Find birds near you' }),
        h('p', {
          class: 'index-hero__desc',
          text: 'See what birds people have reported recently, find the best birding hotspots, and track down a particular species — on a map, using eBird data.',
        }),
      ),
      h(
        'div',
        { class: 'tool-grid' },
        TOOLS.map((tool) =>
          h(
            'a',
            { class: 'tool-card', href: tool.file },
            h('div', { class: 'tool-card__icon', text: tool.icon }),
            h('h2', { class: 'tool-card__title', text: tool.title }),
            h('p', { class: 'tool-card__desc', text: tool.cardDescription }),
            h('span', { class: 'tool-card__cta', text: 'Open →' }),
          ),
        ),
      ),
      h(
        'div',
        { class: 'index-info' },
        infoCard(
          'Get a free eBird key',
          'Searches need a free key from ',
          h('a', { href: 'https://ebird.org/api/keygen', target: '_blank', rel: 'noopener', text: 'eBird' }),
          '. It stays in your browser and is only sent to eBird.',
        ),
        infoCard(
          'Pick a place',
          'Use your location, tap the map, or type coordinates.',
        ),
        infoCard(
          'Save your results',
          'Save the map to open later, or download the results as a spreadsheet (CSV).',
        ),
      ),
    ),
    renderFooter(),
  );
}

function infoCard(title, ...text) {
  return h(
    'div',
    { class: 'index-info__card' },
    h('h3', { class: 'index-info__title', text: title }),
    h('p', { class: 'index-info__text' }, ...text),
  );
}

// ── Form ──

function fieldId(name) {
  return `id_${name}`;
}

function renderField(field) {
  const id = fieldId(field.name);
  const help = field.help ? h('div', { class: 'form-text', text: field.help }) : null;
  const error = h('div', { class: 'field-error', id: `${id}_error`, hidden: true });
  if (field.type === 'checkbox') {
    return h(
      'div',
      { class: 'form-group form-group--check' },
      h(
        'div',
        { class: 'form-check' },
        h('input', { type: 'checkbox', id, name: field.name }),
        h('label', { for: id, text: field.label }),
      ),
      help,
      error,
    );
  }
  const input = h('input', {
    type: field.type === 'number' ? 'number' : field.type,
    id,
    name: field.name,
    step: field.type === 'number' ? (field.integer ? '1' : 'any') : null,
    min: field.min,
    max: field.max,
    placeholder: field.placeholder,
    // Phone number pads have no minus key, so fields that accept negatives keep the default keyboard.
    inputmode:
      field.type === 'number' && !(field.min < 0) ? (field.integer ? 'numeric' : 'decimal') : null,
    autocomplete: field.autocomplete || 'off',
    spellcheck: field.type === 'text' ? 'false' : null,
    'aria-describedby': `${id}_error`,
  });
  return h(
    'div',
    { class: 'form-group' },
    h('label', { class: 'form-label', for: id, text: field.label }),
    input,
    help,
    error,
  );
}

function renderApiKeyField() {
  return [
    h(
      'div',
      { class: 'form-group' },
      h('label', { class: 'form-label', for: 'id_api_key', text: 'eBird API key' }),
      h('input', {
        type: 'password',
        id: 'id_api_key',
        name: 'api_key',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-describedby': 'id_api_key_error',
      }),
      h(
        'div',
        { class: 'form-text' },
        'Free from eBird: ',
        h('a', { href: 'https://ebird.org/api/keygen', target: '_blank', rel: 'noopener', text: 'get your key' }),
        '. It is only sent to eBird.',
      ),
      h('div', { class: 'field-error', id: 'id_api_key_error', hidden: true }),
    ),
    h(
      'div',
      { class: 'form-group form-group--check' },
      h(
        'div',
        { class: 'form-check' },
        h('input', { type: 'checkbox', id: 'id_remember_key', name: 'remember_key' }),
        h('label', { for: 'id_remember_key', text: 'Remember my key on this device' }),
      ),
    ),
  ];
}

function readField(form, field) {
  const input = form.elements[field.name];
  if (field.type === 'checkbox') return { value: input.checked };
  const raw = input.value.trim();
  if (!raw) {
    if (field.type === 'number' && input.validity?.badInput) return { error: 'Enter a number.' };
    return field.required ? { error: 'This is required.' } : { value: null };
  }
  if (field.type !== 'number') return { value: raw };
  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: 'Enter a number.' };
  if (field.integer && !Number.isInteger(value)) return { error: 'Enter a whole number.' };
  const outOfRange = (field.min != null && value < field.min) || (field.max != null && value > field.max);
  if (outOfRange) {
    if (field.min != null && field.max != null) return { error: `Enter a number from ${field.min} to ${field.max}.` };
    return field.min != null ? { error: `Enter ${field.min} or more.` } : { error: `Enter ${field.max} or less.` };
  }
  return { value };
}

function setFieldError(form, name, message) {
  const error = form.querySelector(`#${fieldId(name)}_error`);
  const input = form.elements[name];
  if (error) {
    error.textContent = message || '';
    error.hidden = !message;
  }
  if (input && input.setAttribute) {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function validateForm(form, tool) {
  const values = {};
  let firstInvalid = null;
  const apiKey = form.elements.api_key.value.trim();
  setFieldError(form, 'api_key', apiKey ? '' : 'Enter your eBird API key.');
  if (!apiKey) firstInvalid = form.elements.api_key;
  for (const field of tool.fields) {
    const { value, error } = readField(form, field);
    setFieldError(form, field.name, error);
    if (error && !firstInvalid) firstInvalid = form.elements[field.name];
    values[field.name] = value;
  }
  if (firstInvalid) {
    const collapsed = firstInvalid.closest('details');
    if (collapsed) collapsed.open = true;
    firstInvalid.focus();
    return null;
  }
  return { apiKey, values };
}

function formDraftKey(tool) {
  return `ebirdForm:${tool.id}`;
}

function saveFormDraft(form, tool) {
  const draft = {};
  for (const field of tool.fields) {
    const input = form.elements[field.name];
    draft[field.name] = field.type === 'checkbox' ? input.checked : input.value;
  }
  local.set(formDraftKey(tool), JSON.stringify(draft));
}

function restoreForm(form, tool) {
  let draft = {};
  try {
    draft = JSON.parse(local.get(formDraftKey(tool)) || '{}') || {};
  } catch {
    draft = {};
  }
  for (const field of tool.fields) {
    const input = form.elements[field.name];
    const value = field.name in draft ? draft[field.name] : field.initial;
    if (field.type === 'checkbox') input.checked = Boolean(value);
    else if (value !== undefined && value !== null) input.value = value;
  }
  const storedKey = local.get(API_KEY_STORAGE);
  form.elements.api_key.value = storedKey || '';
  form.elements.remember_key.checked = storedKey !== null || local.get(`${API_KEY_STORAGE}:remember`) !== 'false';
}

function rememberKey(form) {
  const remember = form.elements.remember_key.checked;
  local.set(`${API_KEY_STORAGE}:remember`, String(remember));
  if (remember) local.set(API_KEY_STORAGE, form.elements.api_key.value.trim());
  else local.remove(API_KEY_STORAGE);
}

// ── Bird name suggestions ──

/**
 * Turns the Bird input into a combobox (WAI-ARIA 1.2 pattern) with name suggestions.
 * loadIndex() returns the searchable species list; loadNearby() returns codes seen near the pin, or null.
 */
function attachSpeciesAutocomplete(input, { loadIndex, loadNearby }) {
  const listId = `${input.id}_listbox`;
  const list = h('ul', { class: 'combobox__list', id: listId, role: 'listbox', 'aria-label': 'Bird suggestions', hidden: true });
  const status = h('span', { class: 'visually-hidden', role: 'status' });
  const wrapper = h('div', { class: 'combobox' });
  input.replaceWith(wrapper);
  wrapper.append(input, list, status);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', listId);

  let index = null;
  let nearby = null;
  let rows = [];
  let options = [];
  let active = -1;
  let requestId = 0;

  function open() {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function setActive(next) {
    active = next;
    options.forEach((option, i) => {
      option.classList.toggle('is-active', i === active);
      option.setAttribute('aria-selected', String(i === active));
    });
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', options[active].id);
      options[active].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }
  function choose(row) {
    input.value = row.comName;
    close();
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function showMessage(text) {
    rows = [];
    options = [];
    list.replaceChildren(h('li', { class: 'combobox__message', text }));
    status.textContent = text;
    open();
  }
  function render() {
    rows = searchSpecies(index, input.value, 8, nearby);
    if (!rows.length) {
      showMessage('No matching birds. You can still search for exactly what you typed.');
      return;
    }
    options = rows.map((row, i) => {
      const option = h(
        'li',
        { class: 'combobox__option', id: `${listId}_${i}`, role: 'option', 'aria-selected': 'false' },
        h('span', { class: 'combobox__name', text: row.comName }),
        nearby?.has(row.speciesCode) ? h('span', { class: 'combobox__tag', text: 'Seen nearby' }) : null,
        h('span', { class: 'combobox__sci', text: row.sciName }),
      );
      option.addEventListener('click', () => choose(row));
      return option;
    });
    list.replaceChildren(...options);
    active = -1;
    status.textContent = `${rows.length} ${rows.length === 1 ? 'suggestion' : 'suggestions'}`;
    open();
  }
  async function update() {
    if (normalizeName(input.value).length < 2) {
      close();
      return;
    }
    const id = ++requestId;
    if (!index) {
      showMessage('Loading bird names…');
      try {
        index = await loadIndex();
      } catch {
        if (id === requestId) showMessage("Couldn't load bird names. You can still type the full name.");
        return;
      }
      if (id !== requestId || document.activeElement !== input) return;
    }
    render();
  }

  input.addEventListener('input', update);
  input.addEventListener('focus', () => {
    // Start loading early so suggestions are ready by the second letter.
    loadIndex()
      .then((loaded) => {
        index = loaded;
      })
      .catch(() => {});
    loadNearby()
      .then((codes) => {
        nearby = codes;
        if (codes && index && !list.hidden && rows.length) render();
      })
      .catch(() => {});
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) {
        update();
        return;
      }
      if (!options.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length);
    } else if (event.key === 'Enter' && !list.hidden && active >= 0) {
      event.preventDefault();
      choose(rows[active]);
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
    }
  });
  // Keep focus in the input while tapping a suggestion, so the click lands.
  list.addEventListener('pointerdown', (event) => event.preventDefault());
  input.addEventListener('blur', close);
}

// ── Progress overlay ──

function createProgressOverlay(tool) {
  const title = h('div', { class: 'progress-overlay__text', text: tool.progressTitle });
  const spinner = h('div', { class: 'progress-overlay__spinner', role: 'status', 'aria-label': 'Loading' });
  const spot = h('div', { class: 'progress-overlay__spot', 'aria-live': 'polite' });
  const sub = h('div', { class: 'progress-overlay__sub', text: 'Preparing search' });
  const logText = h('textarea', {
    class: 'progress-overlay__log-text',
    readonly: true,
    rows: '8',
    'aria-label': tool.logLabel ? `List of ${tool.logLabel}` : 'Progress',
  });
  const logPanel = h('div', { class: 'progress-overlay__log-panel', hidden: true }, logText);
  const logToggle = h('button', {
    type: 'button',
    class: 'progress-overlay__log-toggle',
    'aria-expanded': 'false',
    hidden: true,
  });
  const cancelBtn = h('button', { type: 'button', class: 'app-btn app-btn--secondary', text: 'Cancel' });
  const closeBtn = h('button', { type: 'button', class: 'app-btn app-btn--secondary', text: 'Close', hidden: true });
  const root = h(
    'div',
    { class: 'progress-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': tool.progressTitle },
    h(
      'div',
      { class: 'progress-overlay__panel' },
      spinner,
      title,
      spot,
      sub,
      logToggle,
      logPanel,
      h('div', { class: 'progress-overlay__actions' }, cancelBtn, closeBtn),
    ),
  );

  let lines = [];
  let logOpen = false;
  function updateLogToggle() {
    logToggle.textContent = `${logOpen ? 'Hide' : 'Show'} ${tool.logLabel}${lines.length ? ` (${lines.length})` : ''}`;
  }
  logToggle.addEventListener('click', () => {
    logOpen = !logOpen;
    logPanel.hidden = !logOpen;
    logToggle.setAttribute('aria-expanded', String(logOpen));
    updateLogToggle();
    logText.scrollTop = logText.scrollHeight;
  });
  function log(line) {
    lines.push(line);
    logText.value = lines.join('\n');
    logText.scrollTop = logText.scrollHeight;
    logToggle.hidden = false;
    updateLogToggle();
  }
  function setSpot(text) {
    spot.textContent = text || '';
    spot.classList.remove('progress-overlay__spot--update');
    void spot.offsetWidth;
    spot.classList.add('progress-overlay__spot--update');
  }
  closeBtn.addEventListener('click', () => {
    root.style.display = 'none';
  });

  return {
    root,
    onCancel(handler) {
      cancelBtn.addEventListener('click', handler);
    },
    start() {
      lines = [];
      logOpen = false;
      logText.value = '';
      logPanel.hidden = true;
      logToggle.hidden = true;
      title.textContent = tool.progressTitle;
      spinner.style.display = '';
      cancelBtn.hidden = false;
      closeBtn.hidden = true;
      setSpot('Getting ready…');
      sub.textContent = '';
      root.style.display = 'flex';
      cancelBtn.focus();
    },
    update(event) {
      if (event.type === 'rate-limited') {
        sub.textContent = `eBird asked us to slow down. Continuing in ${Math.round(event.waitSeconds)} seconds…`;
        return;
      }
      setSpot(event.name);
      if (event.total > 0 && event.current > 0) {
        const unit = tool.countLabel.charAt(0).toUpperCase() + tool.countLabel.slice(1);
        // "Area 1 of 1" says nothing, so the counter only appears for searches split into parts.
        sub.textContent = event.total > 1 ? `${unit} ${event.current} of ${event.total}` : '';
        if (tool.logLabel) log(`${event.current}. ${event.name}`);
      } else {
        sub.textContent = '';
      }
    },
    fail(message) {
      spinner.style.display = 'none';
      title.textContent = "Search didn't finish";
      setSpot(message);
      cancelBtn.hidden = true;
      closeBtn.hidden = false;
      closeBtn.focus();
    },
    hide() {
      root.style.display = 'none';
    },
  };
}

// ── Map ──

function createMap(element, { onPick }) {
  const map = L.map(element).setView([20, 0], 2);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    referrerPolicy: 'strict-origin-when-cross-origin',
  }).addTo(map);

  // On touch screens one finger scrolls the page; two fingers move the map (full screen allows one).
  if (TOUCH) map.dragging.disable();

  let centerMarker = null;
  let layers = [];

  function setCenter(lat, lng, { pan = false } = {}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (centerMarker) centerMarker.setLatLng([lat, lng]);
    else centerMarker = L.marker([lat, lng], { title: 'Search center', keyboard: false }).addTo(map);
    if (pan) map.setView([lat, lng], Math.max(map.getZoom(), 7));
  }

  map.on('click', (event) => {
    setCenter(event.latlng.lat, event.latlng.lng);
    onPick(event.latlng.lat, event.latlng.lng);
  });

  function popupContent(marker, value, label) {
    const box = h('div', {}, h('strong', { text: marker.title }), h('br'), `${value} ${label}`);
    if (marker.subtitle) box.append(h('br'), marker.subtitle);
    if (marker.lines?.length) {
      box.append(h('div', { class: 'popup-lines' }, marker.lines.map((line, i) => [i ? h('br') : null, line])));
    }
    return box;
  }

  return {
    leaflet: map,
    setCenter,
    setFullscreen(on) {
      if (TOUCH) {
        if (on) map.dragging.enable();
        else map.dragging.disable();
      }
      map.invalidateSize();
    },
    showMarkers(markers, metric, label, { fit = true } = {}) {
      for (const layer of layers) map.removeLayer(layer);
      layers = [];
      const max = Math.max(0, ...markers.map((m) => m.values[metric] || 0));
      for (const marker of markers) {
        const value = marker.values[metric] || 0;
        const ratio = max ? Math.max(0, value) / max : 0;
        const circle = L.circleMarker([marker.lat, marker.lng], {
          radius: 6 + ratio * 18,
          color: '#1b6b4a',
          fillColor: '#2d9b6a',
          fillOpacity: 0.65,
          weight: 1,
        });
        circle.bindPopup(() => popupContent(marker, value, label), {
          maxWidth: Math.min(300, window.innerWidth - 80),
          autoPanPadding: [16, 16],
        });
        circle.addTo(map);
        layers.push(circle);
      }
      if (fit && layers.length) map.fitBounds(L.featureGroup(layers).getBounds().pad(0.3));
    },
  };
}

// ── Tool page ──

function renderToolPage(tool) {
  document.title = `${tool.title} — eBird Explorer`;
  const overlay = createProgressOverlay(tool);

  const submitBtn = h('button', { type: 'submit', class: 'app-btn app-btn--primary app-btn--block', text: tool.submitLabel });
  const formAlert = h('div', { class: 'app-alert app-alert--danger', role: 'alert', hidden: true });
  const locateBtn = h('button', {
    type: 'button',
    class: 'app-btn app-btn--secondary locate-btn',
    text: '📍 Use my location',
    hidden: !('geolocation' in navigator),
  });
  const mainFields = tool.fields.filter((field) => MAIN_FIELDS.has(field.name));
  const moreFields = tool.fields.filter((field) => !MAIN_FIELDS.has(field.name));
  // Optional settings start collapsed on small screens so the map is closer to the top.
  const moreOptions = moreFields.length
    ? h(
        'details',
        { class: 'form-more', open: window.matchMedia('(min-width: 992px)').matches },
        h('summary', { text: 'More options' }),
        h('div', { class: 'form-more__body' }, moreFields.map(renderField)),
      )
    : null;
  const form = h(
    'form',
    { class: 'app-form', novalidate: true },
    formAlert,
    renderApiKeyField(),
    mainFields.map((field) => {
      if (field.name === 'latitude') return null;
      if (field.name === 'longitude') {
        const lat = mainFields.find((f) => f.name === 'latitude');
        return [h('div', { class: 'form-row' }, renderField(lat), renderField(field)), locateBtn];
      }
      return renderField(field);
    }),
    moreOptions,
    submitBtn,
  );

  const metricButtons = tool.metrics.length > 1
    ? tool.metrics.map((metric, index) =>
        h('button', {
          type: 'button',
          class: `app-btn app-btn--secondary${index === 0 ? ' active' : ''}`,
          'data-metric': metric,
          'aria-pressed': String(index === 0),
          text: metric === 'species' ? 'Species' : 'Birds',
        }),
      )
    : [];
  const fullscreenBtn = h('button', { type: 'button', class: 'app-btn app-btn--secondary', text: 'Full screen' });
  const saveMapBtn = h('button', { type: 'button', class: 'app-btn app-btn--secondary', text: 'Save map', disabled: true });
  const csvBtn = h('button', { type: 'button', class: 'app-btn app-btn--secondary', text: 'Download CSV', disabled: true });
  const mapElement = h('div', { id: 'map' });
  const mapCard = h(
    'div',
    { id: 'map-card', class: 'app-card mb-4' },
    h(
      'div',
      { class: 'app-card__header app-card__header--toolbar' },
      h('span', {
        class: 'app-card__header-hint',
        text: TOUCH ? 'Tap the map to move the pin · two fingers to pan' : 'Click the map to move the pin',
      }),
      h(
        'div',
        { class: 'app-toolbar' },
        metricButtons.length
          ? h('div', { class: 'app-btn-group', role: 'group', 'aria-label': 'Marker metric' }, metricButtons)
          : null,
        h('div', { class: 'app-btn-group', role: 'group', 'aria-label': 'Map actions' }, fullscreenBtn, saveMapBtn, csvBtn),
      ),
    ),
    h('div', { class: 'app-card__body app-card__body--flush' }, mapElement),
  );
  const resultsArea = h('div', { 'aria-live': 'polite' });

  // Search card: the header toggles the form, so after a search the map and results move up.
  const searchSummary = h('span', { class: 'search-toggle__summary' });
  const searchToggle = h(
    'button',
    { type: 'button', class: 'app-card__header search-toggle', 'aria-expanded': 'true', 'aria-controls': 'search-body' },
    h(
      'span',
      { class: 'search-toggle__text' },
      h(
        'span',
        { class: 'app-card__header-title' },
        h('span', { class: 'app-card__header-icon', text: tool.icon }),
        'Search',
      ),
      searchSummary,
    ),
    h('span', { class: 'search-toggle__action', 'aria-hidden': 'true' }),
  );
  const searchBody = h('div', { class: 'app-card__body', id: 'search-body' }, form);
  const searchCard = h('div', { class: 'app-card search-card' }, h('h2', { class: 'search-card__heading' }, searchToggle), searchBody);

  document.body.append(
    overlay.root,
    renderNav(tool.file),
    h(
      'main',
      { class: 'app-main' },
      h(
        'header',
        { class: 'app-hero' },
        h('h1', { class: 'app-hero__title', text: tool.title }),
        h('p', { class: 'app-hero__desc', text: tool.description }),
      ),
      h(
        'div',
        { class: 'app-layout' },
        h(
          'aside',
          { class: 'app-sidebar' },
          searchCard,
        ),
        h('section', {}, mapCard, resultsArea),
      ),
    ),
    renderFooter(),
  );

  restoreForm(form, tool);

  function searchSummaryText() {
    const value = (name) => form.elements[name]?.value.trim();
    const parts = [];
    if (value('species')) parts.push(value('species'));
    const lat = Number.parseFloat(value('latitude'));
    const lng = Number.parseFloat(value('longitude'));
    if (Number.isFinite(lat) && Number.isFinite(lng)) parts.push(`${lat.toFixed(2)}, ${lng.toFixed(2)}`);
    const distance = value('radius_km') || value('distance_km');
    if (distance) parts.push(`${distance} km`);
    return parts.join(' · ');
  }

  function setSearchCollapsed(collapsed) {
    searchBody.hidden = collapsed;
    searchCard.classList.toggle('search-card--collapsed', collapsed);
    searchToggle.setAttribute('aria-expanded', String(!collapsed));
    searchSummary.textContent = collapsed ? searchSummaryText() : '';
    // The map's width can change with the layout; Leaflet re-measures on resize.
    window.dispatchEvent(new Event('resize'));
  }

  searchToggle.addEventListener('click', () => {
    const collapsed = !searchBody.hidden;
    setSearchCollapsed(collapsed);
    if (!collapsed) form.querySelector('input:not([type=hidden])')?.focus({ preventScroll: true });
  });

  // Map and coordinate fields stay in sync.
  const latInput = form.elements.latitude;
  const lngInput = form.elements.longitude;
  const map = createMap(mapElement, {
    onPick(lat, lng) {
      latInput.value = lat.toFixed(5);
      lngInput.value = lng.toFixed(5);
      setFieldError(form, 'latitude', '');
      setFieldError(form, 'longitude', '');
      saveFormDraft(form, tool);
    },
  });
  const syncCenter = (pan) => map.setCenter(Number.parseFloat(latInput.value), Number.parseFloat(lngInput.value), { pan });
  latInput.addEventListener('change', () => syncCenter(true));
  lngInput.addEventListener('change', () => syncCenter(true));
  syncCenter(true);

  locateBtn.addEventListener('click', () => {
    const label = locateBtn.textContent;
    locateBtn.disabled = true;
    locateBtn.textContent = '📍 Finding your location…';
    const done = () => {
      locateBtn.disabled = false;
      locateBtn.textContent = label;
    };
    navigator.geolocation.getCurrentPosition(
      (position) => {
        done();
        latInput.value = position.coords.latitude.toFixed(5);
        lngInput.value = position.coords.longitude.toFixed(5);
        setFieldError(form, 'latitude', '');
        setFieldError(form, 'longitude', '');
        saveFormDraft(form, tool);
        syncCenter(true);
      },
      (error) => {
        done();
        setFieldError(
          form,
          'longitude',
          error.code === error.PERMISSION_DENIED
            ? 'Location access is off for this site. Allow it in your browser settings, or tap the map.'
            : 'Your location could not be found. Try again, or tap the map.',
        );
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60 * 1000 },
    );
  });
  form.addEventListener('change', () => saveFormDraft(form, tool));

  // Results state.
  let currentView = null;
  let metric = tool.metrics[0];

  function showMarkers(fit) {
    if (!currentView) return;
    map.showMarkers(currentView.markers, metric, currentView.metricLabels[metric], { fit });
  }

  for (const button of metricButtons) {
    button.addEventListener('click', () => {
      metric = button.dataset.metric;
      for (const other of metricButtons) {
        const active = other === button;
        other.classList.toggle('active', active);
        other.setAttribute('aria-pressed', String(active));
      }
      showMarkers(true);
    });
  }

  function renderResults(result) {
    currentView = tool.view(result);
    showMarkers(true);
    saveMapBtn.disabled = currentView.markers.length === 0;
    csvBtn.disabled = currentView.csv.rows.length === 0;

    resultsArea.replaceChildren();
    if (currentView.rows.length === 0) {
      resultsArea.append(
        h(
          'div',
          { class: 'app-empty' },
          h('div', { class: 'app-empty__icon', text: tool.emptyIcon }),
          h('p', {
            class: 'app-empty__text',
            text: 'No birds found for this search. Try a bigger search radius, more days back, or another place.',
          }),
        ),
      );
      return;
    }
    resultsArea.append(
      h(
        'div',
        { class: 'app-card' },
        h('div', { class: 'app-card__header' }, h('p', { class: 'app-results-meta m-0' }, currentView.meta.map(renderValue))),
        h(
          'div',
          { class: 'app-table-wrap' },
          h(
            'table',
            { class: 'app-table' },
            h('thead', {}, h('tr', {}, currentView.columns.map((col) => h('th', { scope: 'col', text: col.label })))),
            h(
              'tbody',
              {},
              currentView.rows.map((row) =>
                h(
                  'tr',
                  {},
                  currentView.columns.map((col) =>
                    h('td', { 'data-label': col.label }, h('div', { class: 'cell-value' }, renderValue(col.cell(row)))),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderEmptyState() {
    resultsArea.replaceChildren(
      h(
        'div',
        { class: 'app-empty' },
        h('div', { class: 'app-empty__icon', text: tool.emptyIcon }),
        h('p', { class: 'app-empty__text', text: tool.emptyText }),
      ),
    );
  }

  // Last result survives a reload within the tab.
  const resultKey = `ebirdResult:${tool.id}`;
  const lastResult = jsonStore(window.sessionStorage, '').get(resultKey);
  if (lastResult) {
    // Collapse first so the map is fitted to its final (wider) size.
    setSearchCollapsed(true);
    map.leaflet.invalidateSize();
    renderResults(lastResult);
  }
  else renderEmptyState();

  // Toolbar actions.
  let fullscreenBackdrop = null;
  function exitFullscreen() {
    mapCard.classList.remove('map-fullscreen');
    document.body.classList.remove('overflow-hidden');
    fullscreenBackdrop?.remove();
    fullscreenBtn.textContent = 'Full screen';
    map.setFullscreen(false);
  }
  fullscreenBtn.addEventListener('click', () => {
    if (mapCard.classList.contains('map-fullscreen')) {
      exitFullscreen();
      return;
    }
    fullscreenBackdrop ??= h('div', { class: 'map-fullscreen-overlay', onclick: exitFullscreen });
    document.body.append(fullscreenBackdrop);
    mapCard.classList.add('map-fullscreen');
    document.body.classList.add('overflow-hidden');
    fullscreenBtn.textContent = 'Exit full screen';
    map.setFullscreen(true);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && mapCard.classList.contains('map-fullscreen')) exitFullscreen();
  });

  saveMapBtn.addEventListener('click', () => {
    if (!currentView) return;
    const html = mapExportHtml({
      title: `${tool.title} — eBird Explorer map`,
      markers: currentView.markers.map((m) => ({
        lat: m.lat,
        lng: m.lng,
        value: m.values[metric] || 0,
        title: m.subtitle ? `${m.title} (${m.subtitle})` : m.title,
        lines: m.lines,
      })),
      valueLabel: currentView.metricLabels[metric],
    });
    downloadFile(currentView.mapFilename, html, 'text/html');
  });
  csvBtn.addEventListener('click', () => {
    if (!currentView) return;
    downloadFile(currentView.csv.filename, toCsv(currentView.csv.headers, currentView.csv.rows), 'text/csv');
  });

  // Searching.
  const hotspotCache = createTtlCache(jsonStore(window.sessionStorage, 'ebirdCache:'), HOTSPOT_CACHE_TTL_MS);
  const taxonomyCache = createTtlCache(jsonStore(window.localStorage, 'ebirdTaxonomy:'), TAXONOMY_CACHE_TTL_MS);
  let controller = null;

  // Bird name suggestions (species tools only). The species list needs no key;
  // "seen nearby" ranking uses the key and the pin when both are there.
  if (form.elements.species) {
    let indexPromise = null;
    const loadIndex = () =>
      (indexPromise ??= fetchTaxonomy(createClient({ apiKey: '' }), taxonomyCache)
        .then(buildSpeciesIndex)
        .catch((error) => {
          indexPromise = null;
          throw error;
        }));
    const nearbyCache = createTtlCache(jsonStore(window.sessionStorage, 'ebirdNearby:'), 60 * 60 * 1000);
    const nearbyRequests = new Map();
    const loadNearby = async () => {
      const apiKey = form.elements.api_key.value.trim();
      const lat = Number.parseFloat(latInput.value);
      const lng = Number.parseFloat(lngInput.value);
      if (!apiKey || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const key = `${lat.toFixed(1)}:${lng.toFixed(1)}`;
      const cached = nearbyCache.get(key);
      if (cached) return new Set(cached);
      if (!nearbyRequests.has(key)) {
        nearbyRequests.set(
          key,
          fetchNearbySpeciesCodes(createClient({ apiKey }), lat, lng)
            .then((codes) => {
              nearbyCache.set(key, [...codes]);
              return codes;
            })
            .finally(() => nearbyRequests.delete(key)),
        );
      }
      return nearbyRequests.get(key);
    };
    attachSpeciesAutocomplete(form.elements.species, { loadIndex, loadNearby });
  }

  overlay.onCancel(() => controller?.abort());
  window.addEventListener('beforeunload', (event) => {
    if (controller && !controller.signal.aborted) event.preventDefault();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    formAlert.hidden = true;
    const valid = validateForm(form, tool);
    if (!valid) return;
    saveFormDraft(form, tool);
    rememberKey(form);

    controller = new AbortController();
    submitBtn.disabled = true;
    setSearchCollapsed(true);
    overlay.start();
    const onProgress = (progressEvent) => overlay.update(progressEvent);
    const client = createClient({ apiKey: valid.apiKey, signal: controller.signal, onProgress });
    try {
      const result = await tool.run({ client, values: valid.values, onProgress, hotspotCache, taxonomyCache });
      jsonStore(window.sessionStorage, '').set(resultKey, result);
      overlay.hide();
      renderResults(result);
      // The collapsed search header stays in view with the map right below it.
      searchCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      // Reopen the form so the search can be changed and run again.
      setSearchCollapsed(false);
      if (error?.name === 'AbortError') {
        overlay.hide();
      } else {
        const message = error?.message || 'Search failed. Please try again.';
        formAlert.textContent = message;
        formAlert.hidden = false;
        overlay.fail(message);
        if (error?.status === 401 || error?.status === 403) setFieldError(form, 'api_key', 'eBird did not accept this key.');
      }
    } finally {
      controller = null;
      submitBtn.disabled = false;
    }
  });
}

// ── Entry ──

const toolId = document.body.dataset.tool;
if (toolId) {
  const tool = toolById(toolId);
  if (tool) renderToolPage(tool);
} else {
  renderHome();
}
