const storageKey = 'game-catalog-v4';
const photoDbName = 'game-collection-photos-v4';

const $ = id => document.getElementById(id);
const make = (tag, text) => { const e = document.createElement(tag); if(text != null) e.textContent = text; return e; };

let state = {
  catalogs: {},
  items: [],
  itemState: {},
  itemMeta: {},
  settings: {selectedCatalog:'', selectedPage:'Все', search:'', missingOnly:false},
  customItemIds: []
};
let photos = {};
let editingId = null;

function uid(){ return 'id_' + Math.random().toString(36).slice(2, 10); }
function keyForItem(item){ return item.id; }

function initializeState(){
  let saved = null;
  try{ saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch(e){}

  state.catalogs = saved?.catalogs || {'Моя коллекция':{pages:['Основное']}};
  state.items = Array.isArray(saved?.allItems) ? saved.allItems : [];
  state.itemState = saved?.itemState || {};
  state.itemMeta = saved?.itemMeta || {};
  state.settings = saved?.settings || {selectedCatalog:Object.keys(state.catalogs)[0] || 'Моя коллекция', selectedPage:'Все', search:'', missingOnly:false};
  state.customItemIds = saved?.customItemIds || [];

  const customItems = Array.isArray(saved?.customItems) ? saved.customItems : [];
  for(const item of (saved?.allItems ? [] : customItems)){
    if(item && item.id && item.catalog && item.page && item.name){
      state.items.push({...item, custom:true});
      if(!state.catalogs[item.catalog]) state.catalogs[item.catalog] = {pages:['Основное']};
      if(!state.catalogs[item.catalog].pages.includes(item.page)) state.catalogs[item.catalog].pages.push(item.page);
    }
  }

  if(!state.settings.selectedCatalog || !state.catalogs[state.settings.selectedCatalog]){
    state.settings.selectedCatalog = Object.keys(state.catalogs)[0] || 'Моя коллекция';
  }
  if(!getPagesForSelectedCatalog().includes(state.settings.selectedPage)) state.settings.selectedPage = 'Все';
}

function persistState(sync = true){
  const customItems = state.items.filter(x => x.custom);
  const data = {
    catalogs: state.catalogs,
    allItems: state.items,
    itemState: state.itemState,
    itemMeta: state.itemMeta,
    settings: state.settings,
    customItemIds: state.customItemIds,
    customItems
  };
  try{localStorage.setItem(storageKey, JSON.stringify(data));}catch(e){notice("Ошибка локального сохранения: "+e.message)}
  if(sync) scheduleSync();
}

function getItemState(id, item){
  return state.itemState[id] || {status:item.status || 'Ищу', price:item.price || '', paid:''};
}
function saveItemState(id, patch){
  const item = state.items.find(x => x.id === id);
  state.itemState[id] = {...getItemState(id, item), ...patch};
  persistState();
  renderStats();
}

function getPagesForSelectedCatalog(){
  const cat = state.settings.selectedCatalog;
  const pages = state.catalogs[cat]?.pages || ['Основное'];
  return ['Все', ...pages];
}

function renderStats(){
  const active = state.items.filter(x => x.catalog !== 'DLC');
  const bought = active.filter(x => getItemState(x.id, x).status === 'Куплено').length;
  const remainingBudget = active.filter(x => !['Куплено','Не нужно'].includes(getItemState(x.id, x).status)).reduce((sum, item) => sum + (Number(getItemState(item.id, item).price) || 0), 0);
  const customCount = state.items.filter(x => x.custom).length;
  $('stats').textContent = `Куплено: ${bought} / ${active.length} · Осталось: ${remainingBudget.toLocaleString('ru-RU')} ₽ · Своих карточек: ${customCount}`;
}

function renderCatalogTabs(){
  const box = $('catalogTabs');
  box.replaceChildren();
  Object.keys(state.catalogs).forEach(name => {
    const btn = make('button', name);
    if(name === state.settings.selectedCatalog) btn.className = 'active';
    btn.onclick = () => {
      state.settings.selectedCatalog = name;
      state.settings.selectedPage = 'Все';
      persistState(false);
      renderAll();
    };
    box.append(btn);
  });
}

function renderPageTabs(){
  const box = $('pageTabs');
  box.replaceChildren();
  getPagesForSelectedCatalog().forEach(page => {
    const btn = make('button', page);
    if(page === state.settings.selectedPage) btn.className = 'active';
    btn.onclick = () => {
      state.settings.selectedPage = page;
      persistState(false);
      renderGrid();
      renderPageTabs();
    };
    box.append(btn);
  });
}

function placeholderArt(item, art){
  art.innerHTML = '';
  if(item.catalog === 'DLC' && !item.coverUrl && !item.coverPack){
    const symbol = make('span', 'DLC');
    symbol.className = 'dlc-symbol';
    const wrap = make('div');
    wrap.className = 'cover-placeholder';
    wrap.append(symbol, make('strong', item.name), make('span', 'Цифровое дополнение'));
    art.append(wrap);
    return;
  }
  const badge = make('div', 'Нет обложки');
  badge.className = 'missing-badge';
  const wrap = make('div');
  wrap.className = 'cover-placeholder';
  const strong = make('strong', item.name);
  const small = make('div', item.platform || 'Без платформы');
  small.className = 'small';
  const hint = make('div', 'Добавь своё фото или перетащи обложку сюда');
  hint.className = 'small';
  wrap.append(strong, small, hint);
  art.append(badge, wrap);
}

const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open(photoDbName, 1);
  req.onupgradeneeded = () => req.result.createObjectStore('photos');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function dbPut(key, value){
  const db = await dbReady;
  return new Promise((ok, fail) => {
    const tx = db.transaction('photos', 'readwrite');
    if(value === null) tx.objectStore('photos').delete(key); else tx.objectStore('photos').put(value, key);
    tx.oncomplete = ok;
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}
async function loadPhotos(){
  const db = await dbReady;
  return new Promise((ok, fail) => {
    const req = db.transaction('photos').objectStore('photos').openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if(cur){ photos[cur.key] = cur.value; cur.continue(); }
      else ok();
    };
    req.onerror = () => fail(req.error);
  });
}

function notice(text){ $('notice').textContent = text; }

async function imageData(file){
  if(!file || !file.type.startsWith('image/')) throw new Error('Выбери файл изображения');
  const obj = URL.createObjectURL(file);
  try{
    const img = new Image();
    img.src = obj;
    await img.decode();
    const scale = Math.min(1, 900 / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.width * scale));
    cv.height = Math.max(1, Math.round(img.height * scale));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,cv.width,cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(obj);
  }
}

const coverPacks = new Map();

async function fetchCoverPack(path){
  const cacheKey = new URL('./' + path, location.href);
  const localCache = await globalThis.caches?.open('game-collection-cover-packs-v1').catch(() => null);
  const stored = await localCache?.match(cacheKey).catch(() => null);
  if(stored) return stored.json();
  if(!cloud) return null;
  const file = await api('GET', undefined, path);
  if(!file?.content) return null;
  const data = decode64(file.content);
  const pack = JSON.parse(data);
  localCache?.put(cacheKey, new Response(data)).catch(() => {});
  return pack;
}

async function coverImageSource(item){
  const path = item.coverPack;
  if(!/^cover-packs\/[a-f0-9]{64}\.json$/.test(path || '')) return item.coverUrl;
  if(!coverPacks.has(path)){
    const request = fetchCoverPack(path).catch(() => null).then(pack => {
      if(!pack) coverPacks.delete(path);
      return pack;
    });
    coverPacks.set(path, request);
  }
  const pack = await coverPacks.get(path);
  const content = pack?.[item.id];
  return typeof content === 'string' && /^[A-Za-z0-9+/]+=*$/.test(content)
    ? 'data:image/jpeg;base64,' + content
    : item.coverUrl;
}

function renderReferenceCover(item, art){
  const image = new Image();
  image.alt = item.name;
  image.referrerPolicy = 'no-referrer';
  image.loading = 'lazy';
  image.onerror = () => {
    if(item.coverUrl && image.getAttribute('src') !== item.coverUrl){
      image.src = item.coverUrl;
    }else{
      placeholderArt(item, art);
    }
  };
  if(item.coverCaption){
    const caption = make('span', item.coverCaption);
    caption.className = 'cover-caption';
    art.append(caption);
  }
  coverImageSource(item).then(source => {
    if(!art.isConnected) return;
    if(!source){
      placeholderArt(item, art);
      return;
    }
    image.src = source;
    art.prepend(image);
  });
}

function photoPanel(item, card){
  const art = make('div');
  art.className = 'art';
  const key = keyForItem(item);
  if(photos[key]){
    const img = new Image();
    img.src = photos[key];
    img.alt = item.name;
    art.append(img);
    const customBadge = make('div', 'Своё фото');
    customBadge.className = 'custom-badge';
    art.append(customBadge);
  } else if(item.coverPack || item.coverUrl){
    renderReferenceCover(item, art);
  } else {
    placeholderArt(item, art);
  }
  card.append(art);

  const fileInput = make('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.hidden = true;

  const tools = make('div');
  tools.className = 'photo-tools';
  const uploadBtn = make('button', photos[key] ? 'Заменить фото' : '＋ Загрузить фото');
  uploadBtn.type = 'button';
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => upload(fileInput.files[0]);

  async function upload(file){
    if(!file) return;
    try{
      const data = await imageData(file);
      if(!state.items.some(entry => entry.id === key)) return;
      await dbPut(key, data);
      photos[key] = data;
      scheduleSync();
      renderGrid();
      notice('Фото сохранено: ' + item.name);
    } catch(e){
      notice('Не удалось сохранить фото: ' + e.message);
    }
  }

  art.ondragover = e => { e.preventDefault(); art.classList.add('drag'); };
  art.ondragleave = () => art.classList.remove('drag');
  art.ondrop = e => { e.preventDefault(); art.classList.remove('drag'); upload(e.dataTransfer.files[0]); };

  tools.append(uploadBtn, fileInput);
  const urlBtn = make('button', 'URL обложки');
  urlBtn.onclick = () => {
    const value = prompt('Прямая HTTPS-ссылка на изображение (пусто — убрать)', item.coverUrl || '');
    if(value === null) return;
    const url = value.trim();
    if(url && !/^https:\/\//i.test(url)) return notice('Нужна HTTPS-ссылка');
    item.coverUrl = url;
    delete item.coverPack;
    delete item.coverCaption;
    delete item.coverSource;
    persistState();
    renderGrid();
  };
  tools.append(urlBtn);
  if(photos[key]){
    const del = make('button', 'Удалить своё фото');
    del.type = 'button';
    del.onclick = async () => {
      await dbPut(key, null);
      delete photos[key];
      scheduleSync();
      renderGrid();
      notice('Фото удалено: ' + item.name);
    };
    tools.append(del);
  }
  const search = make('a', 'Найти обложку');
  search.href = 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(`${item.catalog} ${item.name} ${item.platform} PAL PEGI box cover`);
  search.target = '_blank';
  search.rel = 'noopener noreferrer';
  tools.append(search);
  if(!photos[key] && typeof item.coverSource === 'string' && item.coverSource.startsWith('https://')){
    const source = make('a', 'Источник фото');
    source.href = item.coverSource;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    tools.append(source);
  }
  card.append(tools);
}

function matchesFilters(item){
  if(item.catalog !== state.settings.selectedCatalog) return false;
  if(state.settings.selectedPage !== 'Все' && item.page !== state.settings.selectedPage) return false;
  const query = state.settings.search.trim().toLowerCase();
  if(query){
    const hay = [item.name, item.platform, item.page, item.catalog].join(' ').toLowerCase();
    if(!hay.includes(query)) return false;
  }
  if(state.settings.missingOnly){
    if(photos[keyForItem(item)]) return false;
  }
  return true;
}

const marketLabels = {
  listings: 'Объявления',
  archive: 'Архив объявлений',
  used: 'Б/у в магазине',
  retail: 'Новая в магазине',
  sold: 'Зарубежные продажи'
};
const rubles = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});

function renderMarket(card, market){
  if(!market || !Number.isFinite(market.min) || market.min <= 0 ||
     !marketLabels[market.kind] || !Array.isArray(market.sources)) return;
  const panel = make('div');
  panel.className = 'market';
  const low = rubles.format(market.min);
  const range = market.max > market.min ? low + '–' + rubles.format(market.max) : low;
  panel.append(make('strong', 'Ориентир ' + range + ' ₽'));
  panel.append(make('span', marketLabels[market.kind] + ' · ' + market.date));
  if(market.note) panel.append(make('span', market.note));
  const sources = make('div');
  sources.className = 'market-sources';
  for(const [index, url] of market.sources.entries()){
    if(typeof url !== 'string' || !url.startsWith('https://')) continue;
    const link = make('a', 'Источник' + (market.sources.length > 1 ? ' ' + (index + 1) : ''));
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    sources.append(link);
  }
  panel.append(sources);
  card.append(panel);
}

function renderGrid(){
  const grid = $('grid');
  grid.replaceChildren();
  const visible = state.items.filter(matchesFilters);
  if(!visible.length){
    const panel = make('div');
    panel.className = 'panel';
    panel.innerHTML = '<h3>Ничего не найдено</h3><div class="small">Попробуй сменить каталог, страницу или снять фильтр «Без своего фото».</div>';
    grid.append(panel);
    return;
  }

  visible.forEach(item => {
    const s = getItemState(item.id, item);
    const card = make('article');
    card.className = 'card';
    photoPanel(item, card);

    const row = make('div');
    row.className = 'title-row';
    const titleWrap = make('div');
    const title = make('h4', item.name);
    const sub = make('div', `${item.catalog} · ${item.page}`);
    sub.className = 'small';
    titleWrap.append(title, sub);
    row.append(titleWrap);
    card.append(row);

    const meta = make('div', [item.platform, item.region, item.media].filter(Boolean).join(' · '));
    meta.className = 'meta';
    card.append(meta);

    if(item.note){
      const note = make('div', item.note);
      note.className = 'small';
      note.style.marginTop = '8px';
      card.append(note);
    }

    const price = make('div', 'Цель: ' + (Number(s.price || 0).toLocaleString('ru-RU')) + ' ₽');
    price.className = 'price';
    renderMarket(card, item.market);
    card.append(price);

    const stack = make('div');
    stack.className = 'stack';
    const target = make('input');
    target.type = 'number';
    target.value = s.price || '';
    target.placeholder = 'Целевая цена, ₽';
    target.onchange = () => { saveItemState(item.id, {price: target.value}); price.textContent = 'Цель: ' + Number(target.value || 0).toLocaleString('ru-RU') + ' ₽'; };
    const paid = make('input');
    paid.type = 'number';
    paid.value = s.paid || '';
    paid.placeholder = 'Фактически оплачено, ₽';
    paid.onchange = () => saveItemState(item.id, {paid: paid.value});
    const status = make('select');
    ['Ищу','Заказано','Куплено','Не нужно','Проверить'].forEach(v => {
      const o = make('option', v); o.value = v; status.append(o);
    });
    status.value = s.status || 'Ищу';
    status.onchange = () => saveItemState(item.id, {status: status.value});
    stack.append(target, paid, status);
    card.append(stack);

    const actions = make('div');
    actions.className = 'footer-actions';
    const editBtn = make('button', 'Редактировать');
    editBtn.type = 'button';
    editBtn.onclick = () => openEditor(item);
    actions.append(editBtn);
    for(const [label,step] of [['↑',-1],['↓',1]]){const b=make('button',label);b.title='Переместить карточку';b.onclick=()=>{const peers=state.items.filter(x=>x.catalog===item.catalog&&x.page===item.page);const next=peers[peers.indexOf(item)+step];if(!next)return;const i=state.items.indexOf(item),j=state.items.indexOf(next);[state.items[i],state.items[j]]=[state.items[j],state.items[i]];persistState();renderGrid();};actions.append(b);}

    if(true){
      const removeBtn = make('button', 'Удалить');
      removeBtn.type = 'button';
      removeBtn.className = 'warn';
      removeBtn.onclick = () => deleteItem(item.id);
      actions.append(removeBtn);
    }
    card.append(actions);
    grid.append(card);
  });
}

function openEditor(item = null){
  editingId = item?.id || null;
  $('editorTitle').textContent = item ? 'Редактировать карточку' : 'Новая карточка';
  fillCatalogOptions(item?.catalog || state.settings.selectedCatalog);
  $('fCatalog').value = item?.catalog || state.settings.selectedCatalog;
  const defaultPage = item?.page || (state.settings.selectedPage === 'Все' ? (state.catalogs[$('fCatalog').value]?.pages?.[0] || 'Основное') : state.settings.selectedPage);
  fillPageOptions($('fCatalog').value, defaultPage);
  $('fName').value = item?.name || '';
  $('fPlatform').value = item?.platform || '';
  $('fRegion').value = item?.region || 'EUR / PAL';
  $('fMedia').value = item?.media || 'Картридж';
  $('fPrice').value = getItemState(item?.id || '', item || {price:''}).price || item?.price || '';
  $('fStatus').value = getItemState(item?.id || '', item || {status:'Ищу'}).status || item?.status || 'Ищу';
  $('fNote').value = item?.note || '';
  $('deleteItemBtn').classList.toggle('hidden', !item);
  $('editorDialog').showModal();
}

function fillCatalogOptions(selected){
  const sel = $('fCatalog');
  sel.replaceChildren();
  Object.keys(state.catalogs).forEach(name => {
    const o = make('option', name); o.value = name; sel.append(o);
  });
  sel.value = selected || Object.keys(state.catalogs)[0];
}
function fillPageOptions(catalog, selected){
  const sel = $('fPage');
  sel.replaceChildren();
  (state.catalogs[catalog]?.pages || ['Основное']).forEach(name => {
    const o = make('option', name); o.value = name; sel.append(o);
  });
  sel.value = selected || (state.catalogs[catalog]?.pages?.[0] || 'Основное');
}
$('fCatalog').addEventListener('change', () => fillPageOptions($('fCatalog').value));

function deleteItem(id){
  const item = state.items.find(x => x.id === id);
  if(!item) return;
  if(!confirm('Удалить карточку «' + item.name + '»?')) return;
  const pKey = keyForItem(item);
  dbPut(pKey, null).catch(() => {});
  delete photos[pKey];
  state.items = state.items.filter(x => x.id !== id);
  delete state.itemState[id];
  state.customItemIds = state.customItemIds.filter(x => x !== id);
  delete state.itemMeta[id];
  persistState();
  renderAll();
}

$('editorForm').addEventListener('submit', e => {
  e.preventDefault();
  const payload = {
    catalog: $('fCatalog').value,
    page: $('fPage').value,
    name: $('fName').value.trim(),
    platform: $('fPlatform').value.trim(),
    region: $('fRegion').value.trim(),
    media: $('fMedia').value.trim(),
    price: $('fPrice').value,
    note: $('fNote').value.trim(),
    status: $('fStatus').value
  };
  if(!payload.name){ notice('Название обязательно'); return; }

  if(editingId){
    const item = state.items.find(x => x.id === editingId);
    if(!item) return notice('Карточка больше не существует');
    Object.assign(item, payload);
    if(item.custom){
      saveItemState(item.id, {price: payload.price, status: payload.status});
    } else {
      state.itemMeta[item.id] = {...(state.itemMeta[item.id] || {}), ...payload};
      saveItemState(item.id, {price: payload.price, status: payload.status});
    }
  } else {
    const id = uid();
    state.items.push({...payload, id, custom:true});
    state.customItemIds.push(id);
    saveItemState(id, {price: payload.price, status: payload.status, paid:''});
  }
  if(!state.catalogs[payload.catalog]) state.catalogs[payload.catalog] = {pages:['Основное']};
  if(!state.catalogs[payload.catalog].pages.includes(payload.page)) state.catalogs[payload.catalog].pages.push(payload.page);
  persistState();
  $('editorDialog').close();
  renderAll();
  notice(editingId ? 'Карточка обновлена' : 'Карточка добавлена');
});

$('deleteItemBtn').onclick = () => {
  if(editingId) {
    $('editorDialog').close();
    deleteItem(editingId);
  }
};
$('closeEditor').onclick = () => $('editorDialog').close();

$('addCatalogBtn').onclick = () => {
  const name = prompt('Название нового каталога:', 'Новый каталог');
  if(!name) return;
  const clean = name.trim();
  if(!clean) return;
  if(Object.hasOwn(state.catalogs,clean)||['__proto__','constructor','prototype'].includes(clean)) return notice('Недопустимое или существующее имя');
  state.catalogs[clean] = {pages:['Основное']};
  state.settings.selectedCatalog = clean;
  state.settings.selectedPage = 'Все';
  persistState();
  renderAll();
  notice('Каталог создан: ' + clean);
};

$('addPageBtn').onclick = () => {
  const cat = state.settings.selectedCatalog;
  const name = prompt(`Новая страница для каталога «${cat}»:`, 'Основное');
  if(!name) return;
  const clean = name.trim();
  if(!clean) return;
  if(clean==='Все'||state.catalogs[cat].pages.includes(clean)) return notice('Страница уже существует');
  state.catalogs[cat].pages.push(clean);
  state.settings.selectedPage = clean;
  persistState();
  renderPageTabs();
  renderGrid();
  notice('Страница создана: ' + clean);
};

$('addItemBtn').onclick = () => openEditor();
$('search').addEventListener('input', e => {
  state.settings.search = e.target.value;
  persistState(false);
  renderGrid();
});
$('toggleMissing').onclick = () => {
  state.settings.missingOnly = !state.settings.missingOnly;
  $('toggleMissing').textContent = 'Без своего фото: ' + (state.settings.missingOnly ? 'вкл' : 'выкл');
  persistState(false);
  renderGrid();
};

$('backupBtn').onclick = () => {
  const data = snapshot();
  const blob = new Blob([JSON.stringify(data)], {type:'application/json'});
  const a = make('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = 'game_collection_backup_v5.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$('restoreBtn').onclick = () => $('restoreInput').click();
$('restoreInput').onchange = async () => {
  try{
    const file = $('restoreInput').files[0];
    if(!file) return;
    const data = JSON.parse(await file.text());
    if(![2,4].includes(data.version)) throw new Error('Неверный формат копии');
    if(!confirm('Загрузить копию? Текущие данные будут частично заменены.')) return;

    await applySnapshot(data);
    scheduleSync();
    notice('Копия восстановлена');
  } catch(e){
    notice('Ошибка загрузки: ' + e.message);
  } finally {
    $('restoreInput').value = '';
  }
};

$('exportCsv').onclick = () => {
  const quote = v => '"' + String(v ?? '').replaceAll('"','""') + '"';
  const rows = [['Каталог','Страница','Название','Платформа','Регион','Носитель','Цель ₽','Оплачено ₽','Статус','Примечание']];
  state.items.forEach(item => {
    const s = getItemState(item.id, item);
    rows.push([item.catalog, item.page, item.name, item.platform, item.region, item.media, s.price, s.paid || '', s.status, item.note || '']);
  });
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(quote).join(';')).join('\r\n')], {type:'text/csv;charset=utf-8'});
  const a = make('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = 'game_collection.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function renderAll(){
  $('emptyCollection').hidden = state.items.length > 0;
  $('search').value = state.settings.search || '';
  $('toggleMissing').textContent = 'Без своего фото: ' + (state.settings.missingOnly ? 'вкл' : 'выкл');
  renderStats();
  renderCatalogTabs();
  renderPageTabs();
  renderGrid();
}


function snapshot(){
  return {
    version: 4, catalogs: state.catalogs, allItems: state.items,
    itemState: state.itemState, settings: state.settings, photos
  };
}

let cloud = null;
let sha = null;
let syncTimer;
let syncBusy = false;
let ready = false;
let applying = false;
let localRevision = 0;
const configKey = 'game-collection-github-v5';
const dirtyKey = 'game-collection-dirty-v5';
const lastKey = 'game-collection-last-v5';

function cloudStatus(text){
  $('cloudStatus').textContent = text;
}

function hasPendingChanges(){
  return localStorage.getItem(dirtyKey) === '1';
}

function scheduleSync(){
  if(applying) return;
  localRevision++;
  localStorage.setItem(dirtyKey, '1');
  queueSync();
}

function queueSync(){
  if(!ready || !hasPendingChanges()) return;
  cloudStatus('Есть несохранённые изменения');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushCloud, 1600);
}

async function githubRequest(method, suffix, body){
  const repo = cloud.repo.split('/').map(encodeURIComponent).join('/');
  const response = await fetch('https://api.github.com/repos/' + repo + suffix, {
    method,
    headers: {
      Authorization: 'Bearer ' + cloud.token,
      Accept: 'application/vnd.github+json',
      ...(body && {'Content-Type': 'application/json'})
    },
    cache: 'no-store',
    redirect: 'error',
    body: body && JSON.stringify(body)
  });
  if(response.status === 404 && method === 'GET') return null;
  if(!response.ok) throw Error('GitHub HTTP ' + response.status);
  return response.json();
}

function api(method, body, path = 'collection.json'){
  const file = path.split('/').map(encodeURIComponent).join('/');
  const ref = method === 'GET' ? '?ref=' + encodeURIComponent(cloud.branch) : '';
  return githubRequest(method, '/contents/' + file + ref, body);
}

function encode64(text){
  const bytes = new TextEncoder().encode(text);
  const parts = [];
  for(let i = 0; i < bytes.length; i += 16384){
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  }
  return btoa(parts.join(''));
}

function decode64(encoded){
  return new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/\s/g, '')), c => c.charCodeAt(0)));
}

async function hashPhoto(data){
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function rememberSnapshot(newSha){
  sha = newSha;
  localStorage.setItem(lastKey, JSON.stringify({repo: cloud.repo, branch: cloud.branch, sha}));
}

async function pullCloud(file){
  if(!file?.content) throw Error('Файл collection.json недоступен');
  const revision = localRevision;
  const data = JSON.parse(decode64(file.content));
  if(data.version === 5){
    data.photos = Object.create(null);
    const images = new Map();
    for(const [id, path] of Object.entries(data.photoFiles || {})){
      if(!/^covers\/[a-f0-9]{64}\.jpg$/.test(path)) throw Error('Некорректный путь к фото');
      if(!images.has(path)){
        const photo = await api('GET', undefined, path);
        if(!photo?.content) throw Error('Не найдена обложка ' + id);
        images.set(path, 'data:image/jpeg;base64,' + photo.content.replace(/\s/g, ''));
      }
      data.photos[id] = images.get(path);
    }
    data.version = 4;
  }
  if(revision !== localRevision || document.querySelector('#editorDialog[open]')){
    throw Error('Дождись завершения локальных правок перед загрузкой');
  }
  await applySnapshot({...data, settings: state.settings});
  rememberSnapshot(file.sha);
  localStorage.removeItem(dirtyKey);
}

async function pushCloud(){
  if(!ready || syncBusy || !hasPendingChanges()) return;
  syncBusy = true;
  cloudStatus('Синхронизация…');
  const revision = localRevision;
  try{
    const snap = structuredClone(snapshot());
    const current = await api('GET');
    if((current?.sha || null) !== sha){
      throw Error('Коллекция изменена на другом устройстве. Сохрани локальную копию и загрузи версию GitHub.');
    }
    const previous = current?.content ? JSON.parse(decode64(current.content)).photoFiles : {};
    const savedPaths = new Set(Object.values(previous || {}));
    const itemIds = new Set(snap.allItems.map(item => item.id));
    const manifest = Object.create(null);
    for(const [id, data] of Object.entries(snap.photos)){
      if(!itemIds.has(id)) continue;
      let jpeg = data;
      if(!data.startsWith('data:image/jpeg;base64,')){
        const [header, encoded] = data.split(',');
        const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
        jpeg = await imageData(new Blob([bytes], {type: header.slice(5, -7)}));
      }
      const path = 'covers/' + await hashPhoto(jpeg) + '.jpg';
      if(!savedPaths.has(path) && !await api('GET', undefined, path)){
        await api('PUT', {message: 'Add cover', content: jpeg.split(',')[1], branch: cloud.branch}, path);
      }
      savedPaths.add(path);
      manifest[id] = path;
    }
    delete snap.photos;
    delete snap.settings;
    const payload = JSON.stringify({...snap, version: 5, photoFiles: manifest});
    if(new TextEncoder().encode(payload).length > 1000000) throw Error('Коллекция превышает 1 МБ');
    const result = await api('PUT', {
      message: 'Save collection', content: encode64(payload),
      branch: cloud.branch, ...(sha && {sha})
    });
    rememberSnapshot(result.content.sha);
    if(revision === localRevision) localStorage.removeItem(dirtyKey);
    cloudStatus('GitHub: сохранено ' + new Date().toLocaleTimeString());
    queueSync();
  }catch(error){
    cloudStatus('Не сохранено в GitHub. ' + error.message);
  }finally{
    syncBusy = false;
  }
}

async function connectCloud(config){
  if(syncBusy) return;
  syncBusy = true;
  cloud = config;
  ready = false;
  cloudStatus('Подключение…');
  try{
    const repo = await githubRequest('GET', '');
    if(repo?.visibility !== 'private') throw Error('Нужен доступ к приватному репозиторию');
    const branch = await githubRequest('GET', '/branches/' + encodeURIComponent(config.branch));
    if(!branch) throw Error('Ветка недоступна');
    const file = await api('GET');
    const last = JSON.parse(localStorage.getItem(lastKey) || 'null');
    const sameRepo = last?.repo === config.repo && last?.branch === config.branch;
    if(file && (!sameRepo || last.sha !== file.sha)){
      if((hasPendingChanges() || (!sameRepo && state.items.length)) &&
         !confirm('Заменить локальную коллекцию версией GitHub? Для сохранения правок сначала скачай резервную копию.')){
        throw Error('Загрузка отменена');
      }
      await pullCloud(file);
    }else{
      sha = file?.sha || null;
      if(!file) localStorage.setItem(dirtyKey, '1');
    }
    if(config.remember) localStorage.setItem(configKey, JSON.stringify(config));
    else localStorage.removeItem(configKey);
    ready = true;
    renderGrid();
    cloudStatus('GitHub подключён');
    queueSync();
  }catch(error){
    cloud = null;
    cloudStatus('Ошибка подключения. ' + error.message);
  }finally{
    syncBusy = false;
  }
}

async function refreshCloud(force = false){
  if(!ready || syncBusy || document.querySelector('dialog[open]')) return;
  if(!force && (document.hidden || hasPendingChanges())) return;
  syncBusy = true;
  try{
    const latest = await api('GET');
    if(!latest){
      if(force) cloudStatus('Файл collection.json отсутствует');
      return;
    }
    if(force || (latest.sha !== sha && !hasPendingChanges())){
      await pullCloud(latest);
      cloudStatus('GitHub: коллекция загружена');
    }
  }catch(error){
    cloudStatus('Ошибка обновления. ' + error.message);
  }finally{
    syncBusy = false;
    queueSync();
  }
}

async function applySnapshot(data){
  if(applying) throw Error('Дождись завершения загрузки');
  applying = true;
  const main = document.querySelector('main');
  main.inert = true;
  try{
    if(data.version === 2){
      if(!state.items.length) throw Error('Сначала подключи исходную коллекцию или загрузи полную копию v4');
      const itemState = {...state.itemState};
      const nextPhotos = {...photos};
      for(const [index, value] of Object.entries(data.saved || {})){
        if(state.items.some(item => item.id === 'base_' + index)) itemState['base_' + index] = value;
      }
      for(const item of state.items){
        const key = [item.catalog, item.name, item.platform].join('|');
        if(data.photos?.[key]) nextPhotos[item.id] = data.photos[key];
      }
      await replacePhotos(nextPhotos);
      state.itemState = itemState;
    }else if(data.version === 4 && Array.isArray(data.allItems) && Object.keys(data.catalogs || {}).length){
      const ids = new Set(data.allItems.map(item => item.id));
      const nextPhotos = Object.fromEntries(Object.entries(data.photos || {}).filter(([id, value]) =>
        ids.has(id) && typeof value === 'string' && /^data:image\/[^;,]+;base64,/.test(value)));
      await replacePhotos(nextPhotos);
      state.catalogs = data.catalogs;
      state.items = data.allItems;
      state.itemState = data.itemState || {};
      state.settings = {...state.settings, ...data.settings};
      state.customItemIds = state.items.filter(item => item.custom).map(item => item.id);
      state.itemMeta = {};
    }else{
      throw Error('Некорректная копия коллекции');
    }
    if(!Object.hasOwn(state.catalogs, state.settings.selectedCatalog)){
      state.settings.selectedCatalog = Object.keys(state.catalogs)[0];
    }
    if(!getPagesForSelectedCatalog().includes(state.settings.selectedPage)) state.settings.selectedPage = 'Все';
    persistState(false);
    renderAll();
  }finally{
    applying = false;
    main.inert = false;
  }
}

async function replacePhotos(nextPhotos){
  const db = await dbReady;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('photos', 'readwrite');
    const store = tx.objectStore('photos');
    store.clear();
    for(const [id, value] of Object.entries(nextPhotos)) store.put(value, id);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  photos = nextPhotos;
}

window.addEventListener('beforeunload', event => {
  if(cloud && (hasPendingChanges() || syncBusy)){
    event.preventDefault();
    event.returnValue = '';
  }
});
$('syncNow').onclick = () => {
  if(!ready) return notice('Сначала подключи GitHub');
  if(hasPendingChanges()) pushCloud();
  else refreshCloud(true);
};
$('githubBtn').onclick = () => {
  if(syncBusy) return notice('Дождись завершения синхронизации');
  if(!cloud){
    $('githubDialog').showModal();
    return;
  }
  const action = prompt('1 — загрузить с GitHub; 2 — отключить и удалить сохранённый токен', '1');
  if(action === '1' && (!hasPendingChanges() || confirm('Заменить несохранённые локальные правки версией GitHub?'))){
    refreshCloud(true);
  }
  if(action === '2'){
    clearTimeout(syncTimer);
    cloud = null;
    ready = false;
    localStorage.removeItem(configKey);
    cloudStatus('Локальный режим');
  }
};
$('closeGitHub').onclick = () => $('githubDialog').close();
$('githubDialog').addEventListener('close', () => { $('githubToken').value = ''; });
$('githubForm').onsubmit = event => {
  event.preventDefault();
  const repo = $('githubRepo').value.trim().toLowerCase();
  const branch = $('githubBranch').value.trim();
  const token = $('githubToken').value.trim();
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo) || !branch || !token.startsWith('github_pat_')){
    return alert('Укажи репозиторий, ветку и fine-grained token GitHub');
  }
  $('githubDialog').close();
  connectCloud({repo, branch, token, remember: $('rememberGitHub').checked});
};
setInterval(refreshCloud, 30000);
window.addEventListener('focus', () => refreshCloud());
window.addEventListener('online', queueSync);

$('manageBtn').onclick=()=>{let c=state.settings.selectedCatalog,p=state.settings.selectedPage;let action=prompt('1 — переименовать каталог\n2 — удалить каталог\n3 — переименовать страницу\n4 — удалить страницу\n5 — переместить каталог выше\n6 — переместить страницу выше','1');if(!action)return;let cs=state.catalogs;let ps=cs[c].pages;let n;if(action==='1'){n=prompt('Новое имя',c)?.trim();if(!n||Object.hasOwn(cs,n)||['__proto__','constructor','prototype'].includes(n))return;cs[n]=cs[c];delete cs[c];state.items.forEach(x=>{if(x.catalog===c)x.catalog=n;});state.settings.selectedCatalog=n;}else if(action==='2'){if(Object.keys(cs).length<2||!confirm('Удалить каталог и все его карточки?'))return;for(const x of state.items.filter(x=>x.catalog===c)){delete state.itemState[x.id];delete photos[x.id];dbPut(x.id,null).catch(()=>{});}state.items=state.items.filter(x=>x.catalog!==c);delete cs[c];state.settings.selectedCatalog=Object.keys(cs)[0];state.settings.selectedPage='Все';}else if(action==='3'&&p!=='Все'){n=prompt('Новое имя страницы',p)?.trim();if(!n||n==='Все'||ps.includes(n))return;ps[ps.indexOf(p)]=n;state.items.forEach(x=>{if(x.catalog===c&&x.page===p)x.page=n;});state.settings.selectedPage=n;}else if(action==='4'&&p!=='Все'){if(ps.length<2||!confirm('Удалить страницу и карточки?'))return;for(const x of state.items.filter(x=>x.catalog===c&&x.page===p)){delete state.itemState[x.id];delete photos[x.id];dbPut(x.id,null).catch(()=>{});}state.items=state.items.filter(x=>!(x.catalog===c&&x.page===p));ps.splice(ps.indexOf(p),1);state.settings.selectedPage='Все';}else if(action==='5'){let keys=Object.keys(cs),i=keys.indexOf(c);if(i>0){[keys[i-1],keys[i]]=[keys[i],keys[i-1]];state.catalogs=Object.fromEntries(keys.map(k=>[k,cs[k]]));}}else if(action==='6'){let i=ps.indexOf(p);if(i>0)[ps[i-1],ps[i]]=[ps[i],ps[i-1]];}else return;persistState();renderAll();};

$('themeBtn').onclick=()=>{document.body.classList.toggle('light');localStorage.setItem('game-collection-theme',document.body.classList.contains('light')?'light':'dark');};
try{document.body.classList.toggle('light',localStorage.getItem('game-collection-theme')==='light');}catch(e){}
initializeState();
loadPhotos().then(() => {
  renderAll();
  try{const cfg=JSON.parse(localStorage.getItem(configKey)||"null");if(cfg)connectCloud(cfg,true);}catch(e){cloudStatus("Не удалось прочитать подключение");}
}).catch(() => {
  renderAll();
  notice('Хранилище фото недоступно. Лучше открыть файл в Chrome.');
});
