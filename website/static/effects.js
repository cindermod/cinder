'use strict';

function animateScene(scene) {
  const button = scene.querySelector('.motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const motionSetting = () => { button.hidden = reduced.matches; };
  motionSetting();
  reduced.addEventListener('change', motionSetting);
  button.addEventListener('click', () => {
    const paused = scene.classList.toggle('still');
    button.setAttribute('aria-label', paused ? 'Play scenery' : 'Pause scenery');
  });
}

function example(id, convert) {
  const field = document.getElementById(id);
  const result = document.querySelector('output[for="' + id + '"]');
  const refresh = () => { result.textContent = convert(field.value); };
  field.readOnly = false;
  field.addEventListener('input', refresh);
  refresh();
}

function filterPlugins(filters) {
  const search = document.getElementById('query');
  const system = document.getElementById('system');
  const rating = document.getElementById('rating');
  const items = [...document.querySelectorAll('.entries li')].map(row => ({
    row,
    terms: row.firstElementChild.textContent.toLowerCase(),
    states: [...row.querySelectorAll('dd')].map(label => label.dataset.state)
  }));
  function filter() {
    const term = search.value.toLowerCase().trim();
    let count = 0;
    for (const {row,terms,states} of items) {
      row.hidden = !terms.includes(term) || !!rating.value && states[system.selectedIndex] !== rating.value;
      if (!row.hidden) count++;
    }
    document.getElementById('matches').textContent = count + (count === 1 ? ' plugin' : ' plugins');
    document.getElementById('none').hidden = count > 0;
  }
  function options() {
    const choices = new Set(items.map(item => item.states[system.selectedIndex]));
    rating.length = 1;
    for (const state of [...choices].sort()) rating.add(new Option(state,state));
    filter();
  }
  system.addEventListener('change', options);
  rating.addEventListener('change', filter);
  search.addEventListener('input', filter);
  filters.hidden = false;
  options();
}

const filters = document.querySelector('.filter');
if (filters) filterPlugins(filters);
const scene = document.querySelector('.scene');
if (scene) {
  example('short', text => text.replaceAll('/brb', 'be right back'));
  example('draft', text => text.length.toLocaleString('en-US') + ' / 2,000');
  animateScene(scene);
}

function trackChapter(reader) {
  const links = [...reader.querySelectorAll('aside a')];
  const parts = links.map(link => document.getElementById(link.hash.slice(1)));
  let current = -1;
  let queued = false;
  function highlight() {
    queued = false;
    let active = 0;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].getBoundingClientRect().top <= window.innerHeight * .28) active = i;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
      active = parts.length - 1;
    }
    if (active === current) return;
    if (current >= 0) links[current].removeAttribute('aria-current');
    links[active].setAttribute('aria-current', 'location');
    current = active;
  }
  function queue() {
    if (!queued) requestAnimationFrame(highlight);
    queued = true;
  }
  window.addEventListener('scroll', queue, {passive:true});
  window.addEventListener('resize', queue);
  highlight();
}
const reader = document.querySelector('.reader');
if (reader) trackChapter(reader);

const authorFilter = document.getElementById('find-author');
if (authorFilter) {
  const box = authorFilter.querySelector('input');
  const total = authorFilter.querySelector('[role=status]');
  const names = [...document.querySelectorAll('.authors details')];
  function filterAuthors() {
    const term = box.value.trim().toLowerCase();
    let count = 0;
    for (const author of names) {
      author.hidden = !author.textContent.toLowerCase().includes(term);
      if (!author.hidden) count++;
    }
    total.textContent = count + (count === 1 ? ' match' : ' matches');
  }
  authorFilter.hidden = false;
  box.addEventListener('input', filterAuthors);
  filterAuthors();
}

const waveDraft = document.getElementById('wave-draft');
if (waveDraft) {
  const replacement = document.getElementById('wave-text');
  const preview = document.querySelector('.wave-demo output');
  function showWave() {
    preview.textContent = waveDraft.value.replaceAll('o/', replacement.value);
  }
  for (const field of [waveDraft, replacement]) {
    field.readOnly = false;
    field.addEventListener('input', showWave);
  }
  showWave();
}

function setupPlatforms(picker) {
  const links = [...picker.querySelectorAll('a')];
  const guides = links.map(link => document.getElementById(link.hash.slice(1)));
  const notes = document.querySelectorAll('.setup-help [data-system]');
  const hint = document.getElementById('device-hint');
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|CrOS/i.test(navigator.userAgent)
    || (/Mac/i.test(platform) && navigator.maxTouchPoints > 1);
  let detected;
  if (!mobile) {
    if (/^Win/i.test(platform)) detected = 'windows';
    else if (/^Mac/i.test(platform)) detected = 'mac';
    else if (/^Linux/i.test(platform) && !/arm|aarch/i.test(platform)) detected = 'linux';
  }

  function show(id) {
    links.forEach((link, index) => {
      const current = guides[index].id === id;
      if (current && guides[index].hidden) {
        guides[index].querySelector('input[checked]').checked = true;
      }
      guides[index].hidden = !current;
      if (current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    for (const note of notes) {
      note.hidden = !!id && !note.dataset.system.split(' ').includes(id);
    }
    const names = {windows: 'Windows', mac: 'macOS', linux: 'Linux'};
    hint.textContent = id && id !== detected ? 'Showing the ' + names[id] + ' guide'
      : detected ? names[detected] + ' detected on this device'
      : 'Cinder runs on desktop computers. Pick a system to see its guide.';
  }

  function fromAddress() {
    const target = document.getElementById(location.hash.slice(1));
    show(guides.includes(target) ? target.id : detected);
    if (target?.matches('.setup-help details')) target.open = true;
  }
  links.forEach((link, index) => {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(null, '', link.hash);
      show(guides[index].id);
    });
    link.addEventListener('keydown', event => {
      const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: links.length - 1}[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      const choice = links[(next + links.length) % links.length];
      choice.focus();
      choice.click();
    });
  });
  window.addEventListener('hashchange', fromAddress);
  fromAddress();
}
const platformPicker = document.querySelector('.platforms');
if (platformPicker) setupPlatforms(platformPicker);

const byteInput = document.getElementById('byte-input');
if (byteInput && window.TextEncoder) {
  const box = byteInput.closest('.byte-lab');
  const output = box.querySelector('output');
  const encoder = new TextEncoder();
  function measureInput() {
    const text = byteInput.value;
    const points = [...text].length;
    const bytes = encoder.encode(text).length;
    output.textContent = points + (points === 1 ? ' code point' : ' code points')
      + ' · ' + bytes + (bytes === 1 ? ' byte' : ' bytes');
  }
  byteInput.addEventListener('input', measureInput);
  measureInput();
  box.hidden = false;
}

for (const figure of document.querySelectorAll('.listing')) {
  const button = document.createElement('button');
  const code = figure.querySelector('code');
  const caption = figure.querySelector('figcaption');
  button.type = 'button';
  button.textContent = 'Copy';
  button.setAttribute('aria-live', 'polite');
  let reset;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(code);
      button.textContent = 'Selected';
    }
    clearTimeout(reset);
    reset = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  });
  caption.append(button);
}
