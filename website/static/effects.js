'use strict';

function animateScene(scene) {
  const button = scene.querySelector('.motion');
  const motes = scene.querySelector('.embers');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  for (let n = 0; n < 12; n++) {
    const spark = document.createElement('i');
    const x = Math.random() * 22 - 11;
    spark.style.setProperty('--period', (2.6 + Math.random() * 2) + 's');
    spark.style.setProperty('--wait', (-n * .41) + 's');
    spark.style.setProperty('--start', x + 'px');
    spark.style.setProperty('--bend', (x * 1.2 + 5) + 'px');
    spark.style.setProperty('--end', (x * 1.6 - 8) + 'px');
    motes.append(spark);
  }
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
