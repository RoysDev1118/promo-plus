const APP_VERSION = 'v3.4.0';

// ВСТАВЬТЕ ВАШИ ДАННЫЕ SUPABASE НИЖЕ:
const SUPABASE_URL = 'https://wpqbevoyunmsjnnpgous.supabase.co';
const SUPABASE_KEY = 'sb_publishable_-dyZ6i8DYYOVKOK6tE1fIw_Glu_KqEF';
const GAS_PROXY_URL = 'https://script.google.com/macros/s/AKfycbyLr2C5dvpuUMtb1HQAsGUw-BeFkEYNCIrWIhIXP1FM3AUHJzlujs4ijRmAhk_ZOIYL1A/exec';

const SECTIONS = [
  { id: 'sets', title: 'Подарочные наборы', icon: '🎁', type: 'sets', active: true },
  { id: 'rim', title: 'РИМ', icon: '📢', type: 'rim', active: true },
  { id: 'souvenirs', title: 'Сувенирка', icon: '🎗️', type: 'souvenirs', active: true, adminOnly: true },
  { id: 'gum', title: 'ГумПомощь', icon: '🤝', type: 'gum', active: true, adminOnly: true },
  { id: 'soon', title: 'Скоро: новый раздел', icon: '✨', type: 'basic', active: false }
];

const ITEM_GROUPS = ['ЗП', 'ЗЩ', 'ОПР', 'ЗН', 'ОСВ', 'Другое'];
let currentRouteMode = 'direct';

function setRouteBadge(route) {
  currentRouteMode = route;
  const badge = document.getElementById('routeBadge');
  if (!badge) return;
  badge.style.display = 'inline-flex';
  badge.classList.remove('is-direct', 'is-proxy');
  if (route === 'direct') {
    badge.textContent = '⚡';
    badge.title = 'Прямое соединение с сервером';
    badge.classList.add('is-direct');
  } else {
    badge.textContent = '🛡️';
    badge.title = 'Соединение через резервный прокси';
    badge.classList.add('is-proxy');
  }
}

function getHeaderValue(headers, targetName) {
  if (!headers) return '';
  const lower = targetName.toLowerCase();
  if (typeof headers.get === 'function') {
    return headers.get(targetName) || headers.get(lower) || '';
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return '';
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function hybridSupabaseFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  const method = (init.method || (typeof input !== 'string' ? input.method : 'GET') || 'GET').toUpperCase();
  const headers = init.headers || (typeof input !== 'string' ? input.headers : {});

  // Подготовка тела запроса заранее, чтобы не потерять поток при переходе с direct на proxy
  let rawBody = init.body || null;
  let bodyBuffer = null;
  if (rawBody && method !== 'GET' && method !== 'HEAD') {
    if (rawBody instanceof Blob) {
      bodyBuffer = await rawBody.arrayBuffer();
    } else if (rawBody instanceof ArrayBuffer) {
      bodyBuffer = rawBody;
    } else if (ArrayBuffer.isView(rawBody)) {
      bodyBuffer = rawBody.buffer;
    }
  }

  // 1. Быстрая прямая попытка (1.2 сек)
  const directCtrl = new AbortController();
  const directTimer = setTimeout(() => directCtrl.abort(), 1200);
  try {
    const directRes = await fetch(url, {
      ...init,
      method,
      headers,
      body: bodyBuffer ? bodyBuffer : rawBody,
      signal: directCtrl.signal
    });
    clearTimeout(directTimer);
    setRouteBadge('direct');
    return directRes;
  } catch (_) {
    clearTimeout(directTimer);
  }

  // 2. Резервный канал через Google Apps Script
  if (!GAS_PROXY_URL || GAS_PROXY_URL.includes('ВСТАВЬТЕ_СЮДА')) {
    throw new Error('Прямой доступ недоступен, а прокси Google не настроен.');
  }

  const path = url.replace(SUPABASE_URL, '');
  const prefer = getHeaderValue(headers, 'Prefer');
  const auth = getHeaderValue(headers, 'Authorization');
  const ct = getHeaderValue(headers, 'Content-Type') || (rawBody instanceof Blob && rawBody.type ? rawBody.type : 'application/json');

  let payloadStr = null;
  let isBase64 = false;

  if (bodyBuffer) {
    payloadStr = arrayBufferToBase64(bodyBuffer);
    isBase64 = true;
  } else if (typeof rawBody === 'string') {
    payloadStr = rawBody;
  }

  const params = new URLSearchParams();
  params.set('path', path);
  params.set('method', method);
  if (prefer) params.set('prefer', prefer);
  if (auth) params.set('auth', auth);
  if (ct) params.set('ct', ct);
  if (isBase64) params.set('isBase64', '1');

  const proxyUrl = `${GAS_PROXY_URL}?${params.toString()}`;
  const proxyInit = {
    method: method === 'GET' ? 'GET' : 'POST',
    redirect: 'follow'
  };

  if (proxyInit.method === 'POST' && payloadStr !== null) {
    proxyInit.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
    proxyInit.body = payloadStr;
  }

  const proxyCtrl = new AbortController();
  const proxyTimer = setTimeout(() => proxyCtrl.abort(), 20000);
  try {
    const res = await fetch(proxyUrl, { ...proxyInit, signal: proxyCtrl.signal });
    clearTimeout(proxyTimer);
    const text = await res.text();

    let parsed = null;
    try { parsed = JSON.parse(text); } catch (_) {}

    setRouteBadge('proxy');

    if (parsed && parsed.__proxy_error) {
      return new Response(parsed.body || '', {
        status: parsed.status || 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    clearTimeout(proxyTimer);
    throw new Error('Нет связи с сервером ни напрямую, ни через резервный прокси.');
  }
}

const imageProxyCache = {};
async function handleImageProxyFallback(imgEl) {
  if (!imgEl || imgEl.dataset.proxyTried === '1') return;
  imgEl.dataset.proxyTried = '1';

  const origSrc = imgEl.dataset.origSrc || imgEl.getAttribute('src') || '';
  if (!origSrc.startsWith(SUPABASE_URL)) return;

  if (imageProxyCache[origSrc]) {
    imgEl.src = imageProxyCache[origSrc];
    return;
  }

  if (!GAS_PROXY_URL || GAS_PROXY_URL.includes('ВСТАВЬТЕ_СЮДА')) return;

  try {
    const path = origSrc.replace(SUPABASE_URL, '');
    const res = await fetch(`${GAS_PROXY_URL}?action=image&path=${encodeURIComponent(path)}`, { redirect: 'follow' });
    const data = await res.json();
    if (data && data.ok && data.dataUrl) {
      imageProxyCache[origSrc] = data.dataUrl;
      imgEl.src = data.dataUrl;
      setRouteBadge('proxy');
    }
  } catch (_) {}
}

function watchPendingImages(containerEl = document, timeoutMs = 1500) {
  const effectiveDelay = (currentRouteMode === 'proxy') ? 50 : timeoutMs;
  setTimeout(() => {
    const imgs = containerEl.querySelectorAll('img[data-orig-src]');
    imgs.forEach(img => {
      if (img.dataset.proxyTried !== '1' && (!img.complete || img.naturalWidth === 0)) {
        handleImageProxyFallback(img);
      }
    });
  }, effectiveDelay);
}


const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: { fetch: hybridSupabaseFetch }
});
let currentUser = null;
let currentSection = null;
let allItems = [];
let cardSlideIndex = {};
let expandedCards = {};

let modalExistingUrls = [];
let modalNewFiles = [];
let modalRemovedUrls = [];

let lbImages = [];
let lbIndex = 0;
let touchStartX = 0;

document.getElementById('appFooter').textContent = `Промо+ • Версия ${APP_VERSION}`;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('installBtn').style.display = 'inline-flex';
});

document.getElementById('installBtn').addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  document.getElementById('installBtn').style.display = 'none';
});

function findItemById(id) {
  return allItems.find(i => String(i.id) === String(id));
}

// Задел под разделение прав доступа (администратор / сборщик накладных)
function getUserRole() {
  if (!currentUser) return 'guest';
  return currentUser.app_metadata?.role || 'admin';
}

function canManageCatalog() {
  return !!currentUser && getUserRole() === 'admin';
}

function canCreateWaybill() {
  return !!currentUser && ['admin', 'operator', 'storekeeper'].includes(getUserRole());
}

const CART_STORAGE_KEY = 'promo_plus_waybill_carts_v1';

function loadAllCarts() {
  try {
    return JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || '{}');
  } catch (_) {
    return {};
  }
}

function saveAllCarts(carts) {
  localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(carts));
}

function getSectionCart(sectionId = currentSection?.id) {
  if (!sectionId) return [];
  const carts = loadAllCarts();
  return Array.isArray(carts[sectionId]) ? carts[sectionId] : [];
}

function setSectionCart(items, sectionId = currentSection?.id) {
  if (!sectionId) return;
  const carts = loadAllCarts();
  carts[sectionId] = items;
  saveAllCarts(carts);
  updateCartBadge();
}

function updateCartBadge() {
  const badge = document.getElementById('cartCountBadge');
  const btn = document.getElementById('openCartBtn');
  if (!badge || !btn) return;
  const cart = getSectionCart();
  badge.textContent = cart.length;
  btn.classList.toggle('has-items', cart.length > 0);
}

async function init() {
  renderHub();
  const { data: { session } } = await db.auth.getSession();
  currentUser = session?.user || null;
  updateAuthUI();
  renderHub();

  db.auth.onAuthStateChange((_event, session) => {
    currentUser = session?.user || null;
    updateAuthUI();
    renderHub();
    if (currentSection) {
      if (currentSection.adminOnly && !currentUser) {
        goHome();
      } else {
        loadCards();
      }
    }
  });

  handleHashRoute();
  window.addEventListener('hashchange', handleHashRoute);
}

function showHubNotice(text) {
  const notice = document.getElementById('hubNotice');
  if (!notice) return;
  notice.textContent = text;
  notice.style.display = 'block';
  clearTimeout(notice._timer);
  notice._timer = setTimeout(() => {
    notice.style.display = 'none';
  }, 3500);
}

function hideHubNotice() {
  const notice = document.getElementById('hubNotice');
  if (notice) notice.style.display = 'none';
}

function renderHub() {
  const container = document.getElementById('hubButtons');
  container.innerHTML = SECTIONS.map(sec => {
    if (!sec.active) {
      return `<button class="hub-btn hub-placeholder" disabled>${sec.icon} ${sec.title}</button>`;
    }
    const isFilling = sec.adminOnly && !currentUser;
    const badge = isFilling ? '<span class="hub-badge">в наполнении</span>' : '';
    return `<button class="hub-btn ${isFilling ? 'hub-filling' : ''}" onclick="openSection('${sec.id}')">${sec.icon} ${sec.title} ${badge}</button>`;
  }).join('');
}

let pendingHighlightCardId = null;

function focusTargetCard(cardId) {
  const idStr = String(cardId);
  const targetItem = allItems.find(i => String(i.id) === idStr);
  if (!targetItem) return;

  if (currentSection?.type === 'sets' && Array.isArray(targetItem.items) && targetItem.items.length > 0) {
    expandedCards[idStr] = true;
    renderCards();
  }

  requestAnimationFrame(() => {
    const cardEl = document.getElementById(`card-${idStr}`);
    if (!cardEl) return;
    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cardEl.classList.remove('highlight-target');
    void cardEl.offsetWidth;
    cardEl.classList.add('highlight-target');
  });
}

function handleHashRoute() {
  const hash = decodeURIComponent(window.location.hash.replace('#', '').trim());
  const cardMatch = hash.match(/^([a-z0-9_-]+)-(\d+)$/i);
  if (cardMatch) {
    const [, secId, cardId] = cardMatch;
    const foundSec = SECTIONS.find(s => s.id === secId && s.active);
    if (foundSec) {
      if (foundSec.adminOnly && !currentUser) {
        goHome(false);
        showHubNotice(`⏳ Раздел «${foundSec.title}» сейчас находится в наполнении`);
        return;
      }
      pendingHighlightCardId = cardId;
      if (currentSection && currentSection.id === foundSec.id && allItems.length > 0) {
        pendingHighlightCardId = null;
        focusTargetCard(cardId);
      } else {
        openSection(foundSec.id, false);
      }
      return;
    }
  }

  const found = SECTIONS.find(s => s.id === hash && s.active);
  if (found) {
    openSection(found.id, false);
  } else {
    goHome(false);
  }
}

function goHome(updateHash = true) {
  currentSection = null;
  hideHubNotice();
  if (updateHash) history.replaceState(null, '', window.location.pathname);
  document.getElementById('hubView').style.display = 'block';
  document.getElementById('sectionView').style.display = 'none';
}

function openSection(sectionId, updateHash = true) {
  const sec = SECTIONS.find(s => s.id === sectionId && s.active);
  if (!sec) return;

  if (sec.adminOnly && !currentUser) {
    goHome(false);
    showHubNotice(`⏳ Раздел «${sec.title}» сейчас находится в наполнении`);
    return;
  }

  hideHubNotice();
  currentSection = sec;
  if (updateHash) window.location.hash = sec.id;

  document.getElementById('hubView').style.display = 'none';
  document.getElementById('sectionView').style.display = 'block';
  document.getElementById('currentSectionTitle').textContent = `${sec.icon} ${sec.title}`;
  document.getElementById('onlyDraftsCheckbox').checked = false;

  updateCartBadge();
  updateAuthUI();
  loadCards();
}
function updateAuthUI() {
  const authBtn = document.getElementById('authBtn');
  const addBtn = document.getElementById('addCardBtn');
  const filterBar = document.getElementById('adminFilterBar');
  const draftWrap = document.getElementById('draftToggleWrap');
  const cartBtn = document.getElementById('openCartBtn');

  if (currentUser) {
    authBtn.classList.add('admin-active');
    authBtn.title = `Пользователь (${currentUser.email}) — нажмите для выхода`;
    if (addBtn) addBtn.style.display = canManageCatalog() ? 'inline-flex' : 'none';
    if (filterBar) filterBar.style.display = (canManageCatalog() || canCreateWaybill()) ? 'flex' : 'none';
    if (draftWrap) draftWrap.style.display = canManageCatalog() ? 'inline-flex' : 'none';
    if (cartBtn) cartBtn.style.display = canCreateWaybill() ? 'inline-flex' : 'none';
    updateCartBadge();
  } else {
    authBtn.classList.remove('admin-active');
    authBtn.title = 'Вход для администратора';
    if (addBtn) addBtn.style.display = 'none';
    if (filterBar) filterBar.style.display = 'none';
  }
}

function handleAuthClick() {
  if (currentUser) {
    if (confirm('Выйти из режима администратора?')) {
      db.auth.signOut();
    }
  } else {
    document.getElementById('authModal').classList.add('open');
  }
}

async function loginAdmin(e) {
  e.preventDefault();
  const btn = document.getElementById('loginSubmitBtn');
  btn.disabled = true;
  btn.textContent = 'Вход...';
  const email = document.getElementById('adminEmail').value.trim();
  const password = document.getElementById('adminPassword').value;

  const { error } = await db.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = 'Войти';

  if (error) {
    alert('Ошибка входа: ' + error.message);
  } else {
    closeModal('authModal');
  }
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

async function loadCards() {
  if (!currentSection) return;
  const grid = document.getElementById('cardsGrid');
  grid.innerHTML = '<div class="empty-state">Загрузка...</div>';

  let query = db
    .from('gift_sets')
    .select('*')
    .eq('category', currentSection.id)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false });

  if (!currentUser) {
    query = query.eq('is_published', true);
  }

  const { data, error } = await query;
  if (error) {
    grid.innerHTML = `<div class="empty-state">Ошибка загрузки: ${error.message}</div>`;
    return;
  }

  allItems = data || [];
  renderCards();

  if (pendingHighlightCardId) {
    const targetId = pendingHighlightCardId;
    pendingHighlightCardId = null;
    focusTargetCard(targetId);
  }
}

function getCardImages(item) {
  if (Array.isArray(item.images) && item.images.length > 0) return item.images;
  if (item.image_url) return [item.image_url];
  return [];
}

function detectGroup(itemObj) {
  if (itemObj.group && ITEM_GROUPS.includes(itemObj.group)) return itemObj.group;
  const nameUpper = (itemObj.name || '').trim().toUpperCase();
  for (const g of ['ЗП', 'ЗЩ', 'ОПР', 'ЗН', 'ОСВ']) {
    if (nameUpper.startsWith(g + ' ') || nameUpper === g) return g;
  }
  return 'Другое';
}

function renderCards() {
  const grid = document.getElementById('cardsGrid');
  const empty = document.getElementById('emptyState');

  const draftsCount = allItems.filter(i => !i.is_published).length;
  document.getElementById('draftsCount').textContent = draftsCount;

  const onlyDrafts = currentUser && document.getElementById('onlyDraftsCheckbox').checked;
  const visibleItems = onlyDrafts ? allItems.filter(i => !i.is_published) : allItems;

  if (visibleItems.length === 0) {
    grid.innerHTML = '';
    empty.style.display = 'block';
    return;
  }

  empty.style.display = 'none';
  grid.innerHTML = visibleItems.map(item => {
    const idStr = String(item.id);
    const imgs = getCardImages(item);
    const slideIdx = Math.min(cardSlideIndex[idStr] || 0, Math.max(0, imgs.length - 1));
    const qty = Number(item.quantity) || 0;
    const isDraft = !item.is_published;

    let mediaHtml = `<div class="no-photo">Нет фото</div>`;
    if (imgs.length > 0) {
      const rawImgUrl = imgs[slideIdx];
      const displayImgUrl = imageProxyCache[rawImgUrl] || rawImgUrl;
      mediaHtml = `
        <img src="${displayImgUrl}" data-orig-src="${rawImgUrl}" alt="${escapeHtml(item.title)}" onerror="handleImageProxyFallback(this)" onclick="openLightbox('${idStr}', ${slideIdx})" />
        ${imgs.length > 1 ? `
          <button type="button" class="gallery-arrow prev" onclick="slideCard('${idStr}', -1)">‹</button>
          <button type="button" class="gallery-arrow next" onclick="slideCard('${idStr}', 1)">›</button>
          <div class="gallery-counter">${slideIdx + 1} / ${imgs.length}</div>
        ` : ''}
      `;
    }

    let compHtml = '';
    if (currentSection.type === 'sets' && Array.isArray(item.items) && item.items.length > 0) {
      const groupTotals = {};
      item.items.forEach(row => {
        const g = detectGroup(row);
        const q = Number(row.qty) || 1;
        groupTotals[g] = (groupTotals[g] || 0) + q;
      });

      const chips = Object.entries(groupTotals)
        .map(([g, total]) => `<span class="group-chip">${escapeHtml(g)}: ${total} шт.</span>`)
        .join('');

      const isExpanded = !!expandedCards[idStr];
      const details = isExpanded ? `
        <ul class="comp-list">
          ${item.items.map(row => `
            <li>
              <span>${escapeHtml(row.name || '')}</span>
              <span class="comp-list-qty">${Number(row.qty) || 1} шт.</span>
            </li>
          `).join('')}
        </ul>
      ` : '';

      compHtml = `
        <div class="comp-summary">${chips}</div>
        <button type="button" class="comp-toggle-btn" onclick="toggleComp('${idStr}')">
          ${isExpanded ? '▲ Скрыть состав' : '▼ Показать полный состав'}
        </button>
        ${details}
      `;
    }

    const showFormatBadge = (currentSection.type === 'rim' || currentSection.type === 'gum' || currentSection.type === 'souvenirs') && item.format;
    const formatHtml = showFormatBadge
      ? `<div class="format-badge">${escapeHtml(item.format)}</div>`
      : '';

    const cartEntry = canCreateWaybill() ? getSectionCart().find(c => String(c.id) === idStr) : null;
    const inCartQty = cartEntry ? Number(cartEntry.qty) || 0 : 0;

    const adminFooter = currentUser ? `
      <div class="card-admin-footer">
        ${canManageCatalog() ? `
          <div class="qty-controls">
            <button type="button" class="qty-btn" onclick="changeQty('${idStr}', -1)">−</button>
            <span class="qty-val">${qty}</span>
            <button type="button" class="qty-btn" onclick="changeQty('${idStr}', 1)">+</button>
          </div>
        ` : '<div></div>'}
        <div class="admin-card-actions">
          ${canCreateWaybill() ? `
            <button type="button" class="card-action-btn btn-cart-add ${inCartQty > 0 ? 'in-cart' : ''}" title="Добавить в накладную" onclick="addToCart('${idStr}')">
              🛒${inCartQty > 0 ? `<span class="cart-in-badge">${inCartQty}</span>` : ''}
            </button>
          ` : ''}
          ${canManageCatalog() ? `
            <button type="button" class="card-action-btn" title="Печать этикетки / маркировки" onclick="openLabelModal('${idStr}')">🏷️</button>
            <button type="button" class="card-action-btn btn-edit" title="Редактировать" onclick="openEditModal('${idStr}')">✏️</button>
            <button type="button" class="card-action-btn btn-del" title="Удалить" onclick="deleteCard('${idStr}')">🗑️</button>
          ` : ''}
        </div>
      </div>
    ` : '';

    return `
      <article id="card-${idStr}" class="card ${isDraft ? 'is-draft' : ''}">
        <div class="card-media">
          ${isDraft ? '<span class="draft-badge">📝 Черновик</span>' : ''}
          ${mediaHtml}
        </div>
        <div class="card-body">
          <div class="card-meta">
            <span class="sku-badge">${item.sku ? 'Арт: ' + escapeHtml(item.sku) : 'Без артикула'}</span>
            <span class="stock-badge ${qty === 0 ? 'zero' : ''}">${qty > 0 ? 'В наличии: ' + qty + ' шт.' : 'Нет в наличии'}</span>
          </div>
          <div class="card-title">${escapeHtml(item.title || '')}</div>
          ${formatHtml}
          ${compHtml}
          ${adminFooter}
        </div>
      </article>
    `;
  }).join('');
  watchPendingImages(grid, 1500);
}

function slideCard(id, dir) {
  const item = findItemById(id);
  if (!item) return;
  const imgs = getCardImages(item);
  if (imgs.length < 2) return;
  const idStr = String(id);
  const cur = cardSlideIndex[idStr] || 0;
  cardSlideIndex[idStr] = (cur + dir + imgs.length) % imgs.length;
  renderCards();
}

function toggleComp(id) {
  const idStr = String(id);
  expandedCards[idStr] = !expandedCards[idStr];
  renderCards();
}

async function changeQty(id, delta) {
  const item = findItemById(id);
  if (!item) return;
  const newQty = Math.max(0, (Number(item.quantity) || 0) + delta);
  item.quantity = newQty;
  renderCards();

  const { error } = await db.from('gift_sets').update({ quantity: newQty }).eq('id', item.id);
  if (error) {
    alert('Не удалось обновить количество: ' + error.message);
    loadCards();
  }
}
function setFormatFieldValue(val) {
  const sel = document.getElementById('fieldFormatSelect');
  const customInput = document.getElementById('fieldFormatCustom');
  const clean = (val || '').trim();

  if (!clean) {
    sel.value = '';
    customInput.value = '';
    customInput.style.display = 'none';
    return;
  }

  const exists = Array.from(sel.options).some(opt => opt.value === clean && opt.value !== '__custom__');
  if (exists) {
    sel.value = clean;
    customInput.value = '';
    customInput.style.display = 'none';
  } else {
    sel.value = '__custom__';
    customInput.value = clean;
    customInput.style.display = 'block';
  }
}

function handleFormatSelectChange() {
  const sel = document.getElementById('fieldFormatSelect');
  const customInput = document.getElementById('fieldFormatCustom');
  if (sel.value === '__custom__') {
    customInput.style.display = 'block';
    customInput.focus();
  } else {
    customInput.style.display = 'none';
    customInput.value = '';
  }
}

function getFormatFieldValue() {
  if (currentSection.type === 'rim') {
    const sel = document.getElementById('fieldFormatSelect');
    const customInput = document.getElementById('fieldFormatCustom');
    return sel.value === '__custom__' ? (customInput.value.trim() || null) : (sel.value.trim() || null);
  }
  if (currentSection.type === 'gum' || currentSection.type === 'souvenirs') {
    return document.getElementById('fieldTypeText').value.trim() || null;
  }
  return null;
}

function openEditModal(id = null) {
  const isSets = currentSection.type === 'sets';
  const isRim = currentSection.type === 'rim';
  const isGum = currentSection.type === 'gum' || currentSection.type === 'souvenirs';

  document.getElementById('compositionFieldGroup').style.display = isSets ? 'block' : 'none';
  document.getElementById('formatFieldGroup').style.display = isRim ? 'block' : 'none';
  document.getElementById('typeTextFieldGroup').style.display = isGum ? 'block' : 'none';
  document.getElementById('fieldPhotos').value = '';

  modalNewFiles = [];
  modalRemovedUrls = [];

  if (id !== null && id !== '') {
    const item = findItemById(id);
    if (!item) return;
    document.getElementById('editModalTitle').textContent = 'Редактировать позицию';
    document.getElementById('editId').value = item.id;
    document.getElementById('fieldSku').value = item.sku || '';
    document.getElementById('fieldQty').value = item.quantity ?? 0;
    document.getElementById('fieldTitle').value = item.title || '';
    setFormatFieldValue(item.format || '');
    document.getElementById('fieldTypeText').value = item.format || '';
    document.getElementById('fieldSort').value = item.sort_order ?? 100;
    document.getElementById('fieldPublished').checked = !!item.is_published;

    modalExistingUrls = [...getCardImages(item)];

    const compContainer = document.getElementById('compRowsContainer');
    compContainer.innerHTML = '';
    if (isSets) {
      const rows = Array.isArray(item.items) && item.items.length > 0 ? item.items : [{ group: 'ЗП', name: '', qty: 1 }];
      rows.forEach(r => addCompRow(detectGroup(r), r.name || '', r.qty || 1));
    }
  } else {
    document.getElementById('editModalTitle').textContent = 'Новая позиция';
    document.getElementById('editId').value = '';
    document.getElementById('fieldSku').value = '';
    document.getElementById('fieldQty').value = 0;
    document.getElementById('fieldTitle').value = '';
    setFormatFieldValue('');
    document.getElementById('fieldTypeText').value = '';
    document.getElementById('fieldSort').value = 100;
    document.getElementById('fieldPublished').checked = false;

    modalExistingUrls = [];
    const compContainer = document.getElementById('compRowsContainer');
    compContainer.innerHTML = '';
    if (isSets) addCompRow('ЗП', '', 1);
  }

  renderModalPhotoPreviews();
  document.getElementById('editModal').classList.add('open');
}

function addCompRow(group = 'ЗП', name = '', qty = 1) {
  const container = document.getElementById('compRowsContainer');
  const div = document.createElement('div');
  div.className = 'comp-edit-row';
  const options = ITEM_GROUPS.map(g => `<option value="${g}" ${g === group ? 'selected' : ''}>${g}</option>`).join('');
  div.innerHTML = `
    <select class="comp-group">${options}</select>
    <input type="text" class="comp-name" placeholder="Наименование" value="${escapeHtml(name)}" />
    <input type="number" class="comp-qty" min="1" value="${qty}" />
    <button type="button" class="remove-row-btn" onclick="this.parentElement.remove()">×</button>
  `;
  container.appendChild(div);
}

function handleNewPhotosSelect(e) {
  const files = Array.from(e.target.files || []);
  const totalCount = modalExistingUrls.length + modalNewFiles.length + files.length;
  if (totalCount > 5) {
    alert('Максимум 5 фотографий на одну карточку.');
    const allowed = Math.max(0, 5 - modalExistingUrls.length - modalNewFiles.length);
    modalNewFiles.push(...files.slice(0, allowed));
  } else {
    modalNewFiles.push(...files);
  }
  e.target.value = '';
  renderModalPhotoPreviews();
}

function renderModalPhotoPreviews() {
  const grid = document.getElementById('photoPreviewGrid');
  const items = [
    ...modalExistingUrls.map((url, idx) => ({ type: 'existing', idx, src: url })),
    ...modalNewFiles.map((file, idx) => ({ type: 'new', idx, src: URL.createObjectURL(file) }))
  ];

  grid.innerHTML = items.map((item, globalIdx) => {
    const resolvedSrc = item.type === 'existing' ? (imageProxyCache[item.src] || item.src) : item.src;
    const imgAttrs = item.type === 'existing'
      ? `data-orig-src="${item.src}" onerror="handleImageProxyFallback(this)"`
      : '';

    return `
      <div class="preview-item">
        <img src="${resolvedSrc}" alt="Фото" ${imgAttrs} />
        <button type="button" class="preview-del" onclick="removeModalPhoto('${item.type}', ${item.idx})">×</button>
        ${globalIdx === 0
          ? '<div class="preview-cover-badge">Главное</div>'
          : (item.type === 'existing'
              ? `<button type="button" class="preview-cover-btn" onclick="makeExistingCover(${item.idx})">На 1-е место</button>`
              : '')}
      </div>
    `;
  }).join('');

  watchPendingImages(grid, 1500);
}


function removeModalPhoto(type, idx) {
  if (type === 'existing') {
    const [removed] = modalExistingUrls.splice(idx, 1);
    if (removed) modalRemovedUrls.push(removed);
  } else {
    modalNewFiles.splice(idx, 1);
  }
  renderModalPhotoPreviews();
}

function makeExistingCover(idx) {
  const [picked] = modalExistingUrls.splice(idx, 1);
  modalExistingUrls.unshift(picked);
  renderModalPhotoPreviews();
}

function compressImage(file, maxSize = 1200, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxSize || height > maxSize) {
        if (width > height) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Ошибка сжатия'))),
        'image/jpeg',
        quality
      );
    };
    img.onerror = () => reject(new Error('Не удалось прочитать изображение'));
    img.src = url;
  });
}

async function deletePhotoFromStorage(publicUrl) {
  if (!publicUrl || !publicUrl.includes('/photos/')) return;
  const path = publicUrl.split('/photos/')[1];
  if (path) {
    await db.storage.from('photos').remove([decodeURIComponent(path)]);
  }
}

async function saveCard(e) {
  e.preventDefault();
  const btn = document.getElementById('saveCardBtn');
  btn.disabled = true;
  btn.textContent = 'Сохранение...';

  try {
    const editId = document.getElementById('editId').value;
    const uploadedUrls = [];

    for (const file of modalNewFiles) {
      const blob = await compressImage(file);
      const fileName = `${currentSection.id}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`;
      const { error: upErr } = await db.storage
        .from('photos')
        .upload(fileName, blob, { contentType: 'image/jpeg' });
      if (upErr) throw upErr;

      const { data: pubData } = db.storage.from('photos').getPublicUrl(fileName);
      uploadedUrls.push(pubData.publicUrl);
    }

    const finalImages = [...modalExistingUrls, ...uploadedUrls].slice(0, 5);

    let itemsList = [];
    if (currentSection.type === 'sets') {
      document.querySelectorAll('#compRowsContainer .comp-edit-row').forEach(row => {
        const group = row.querySelector('.comp-group').value;
        const name = row.querySelector('.comp-name').value.trim();
        const qty = parseInt(row.querySelector('.comp-qty').value, 10) || 1;
        if (name) itemsList.push({ group, name, qty });
      });
    }

    const payload = {
      category: currentSection.id,
      sku: document.getElementById('fieldSku').value.trim() || null,
      title: document.getElementById('fieldTitle').value.trim(),
      quantity: parseInt(document.getElementById('fieldQty').value, 10) || 0,
      sort_order: parseInt(document.getElementById('fieldSort').value, 10) || 100,
      is_published: document.getElementById('fieldPublished').checked,
      format: getFormatFieldValue(),
      items: itemsList,
      images: finalImages,
      image_url: finalImages[0] || null
    };

    if (editId) {
      const { error } = await db.from('gift_sets').update(payload).eq('id', editId);
      if (error) throw error;
    } else {
      const { error } = await db.from('gift_sets').insert([payload]);
      if (error) throw error;
    }

    for (const oldUrl of modalRemovedUrls) {
      await deletePhotoFromStorage(oldUrl);
    }

    closeModal('editModal');
    await loadCards();
  } catch (err) {
    alert('Ошибка при сохранении: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Сохранить';
  }
}

async function deleteCard(id) {
  const item = findItemById(id);
  if (!item) return;
  if (!confirm(`Удалить позицию «${item.title}»?`)) return;

  const imgs = getCardImages(item);
  for (const url of imgs) {
    await deletePhotoFromStorage(url);
  }

  const { error } = await db.from('gift_sets').delete().eq('id', item.id);
  if (error) {
    alert('Ошибка удаления: ' + error.message);
  } else {
    await loadCards();
  }
}

let lbScale = 1, lbX = 0, lbY = 0;
let lbPinchDist = 0, lbPinchScale = 1;
let lbDragStartX = 0, lbDragStartY = 0, lbOriginX = 0, lbOriginY = 0;
let lbIsDragging = false, lbLastTapTime = 0, lbTouchMoved = false;

function applyLbTransform(smooth = false) {
  const img = document.getElementById('lbImg');
  img.style.transition = smooth ? 'transform 0.2s ease-out' : 'none';
  img.style.transform = `translate3d(${lbX}px, ${lbY}px, 0) scale(${lbScale})`;
}

function clampLbPosition() {
  const img = document.getElementById('lbImg');
  const wrap = document.getElementById('lightboxWrap');
  if (!img || !wrap || lbScale <= 1) { lbX = 0; lbY = 0; return; }
  const maxX = Math.max(0, (img.offsetWidth * lbScale - wrap.clientWidth) / 2);
  const maxY = Math.max(0, (img.offsetHeight * lbScale - wrap.clientHeight) / 2);
  lbX = Math.min(maxX, Math.max(-maxX, lbX));
  lbY = Math.min(maxY, Math.max(-maxY, lbY));
}

function resetLbZoom(smooth = false) {
  lbScale = 1; lbX = 0; lbY = 0;
  applyLbTransform(smooth);
}

function openLightbox(itemId, startIdx = 0) {
  const item = findItemById(itemId);
  if (!item) return;
  lbImages = getCardImages(item);
  if (lbImages.length === 0) return;
  lbIndex = startIdx;
  updateLightbox();
  document.getElementById('lightbox').classList.add('open');
}

function updateLightbox() {
  resetLbZoom(false);
  const lbImg = document.getElementById('lbImg');
  const rawUrl = lbImages[lbIndex];
  delete lbImg.dataset.proxyTried;
  lbImg.dataset.origSrc = rawUrl;
  lbImg.onerror = () => handleImageProxyFallback(lbImg);
  lbImg.src = imageProxyCache[rawUrl] || rawUrl;
  if (!imageProxyCache[rawUrl]) {
    watchPendingImages(document.getElementById('lightboxWrap'), 1500);
  }
  const multi = lbImages.length > 1;
  document.getElementById('lbPrev').style.display = multi ? 'block' : 'none';
  document.getElementById('lbNext').style.display = multi ? 'block' : 'none';
  document.getElementById('lbCounter').textContent = multi ? `${lbIndex + 1} / ${lbImages.length}` : '';
}

function stepLightbox(dir) {
  if (lbImages.length < 2) return;
  lbIndex = (lbIndex + dir + lbImages.length) % lbImages.length;
  updateLightbox();
}

function closeLightbox() {
  document.getElementById('lightbox').classList.remove('open');
  resetLbZoom(false);
}

function printLightboxImage() {
  const lbImg = document.getElementById('lbImg');
  const src = lbImg ? lbImg.src : '';
  if (!src) return;

  const printWin = window.open('', '_blank');
  if (!printWin) {
    alert('Браузер заблокировал окно печати. Разрешите всплывающие окна для этого сайта.');
    return;
  }

  printWin.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <title>Печать фотографии</title>
      <style>
        @page { margin: 10mm; }
        body { margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
        img { max-width: 100%; max-height: 96vh; object-fit: contain; }
      </style>
    </head>
    <body>
      <img src="${src}" onload="setTimeout(() => { window.print(); window.close(); }, 150);" />
    </body>
    </html>
  `);
  printWin.document.close();
}
const lbEl = document.getElementById('lightbox');
const lbWrap = document.getElementById('lightboxWrap');
const lbImgEl = document.getElementById('lbImg');

lbWrap.addEventListener('touchstart', (e) => {
  lbTouchMoved = false;
  if (e.touches.length === 2) {
    lbPinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    lbPinchScale = lbScale;
  } else if (e.touches.length === 1) {
    touchStartX = e.touches[0].clientX;
    lbDragStartX = e.touches[0].clientX;
    lbDragStartY = e.touches[0].clientY;
    lbOriginX = lbX; lbOriginY = lbY;
  }
}, { passive: true });

lbWrap.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2) {
    e.preventDefault();
    lbTouchMoved = true;
    const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    lbScale = Math.min(4, Math.max(1, lbPinchScale * (dist / lbPinchDist)));
    clampLbPosition();
    applyLbTransform(false);
  } else if (e.touches.length === 1 && lbScale > 1) {
    e.preventDefault();
    lbTouchMoved = true;
    lbX = lbOriginX + (e.touches[0].clientX - lbDragStartX);
    lbY = lbOriginY + (e.touches[0].clientY - lbDragStartY);
    clampLbPosition();
    applyLbTransform(false);
  }
}, { passive: false });

lbWrap.addEventListener('touchend', (e) => {
  if (e.touches.length === 0) {
    if (lbScale <= 1.02) resetLbZoom(true);
    const now = Date.now();
    if (!lbTouchMoved && e.changedTouches.length === 1) {
      if (now - lbLastTapTime < 280) {
        lbScale = lbScale > 1 ? 1 : 2.5;
        clampLbPosition();
        applyLbTransform(true);
        lbLastTapTime = 0;
        return;
      }
      lbLastTapTime = now;
    }
    if (lbScale === 1 && e.changedTouches.length === 1) {
      const dx = e.changedTouches[0].clientX - touchStartX;
      if (Math.abs(dx) > 45) stepLightbox(dx < 0 ? 1 : -1);
    }
  }
});

lbWrap.addEventListener('wheel', (e) => {
  e.preventDefault();
  lbScale = Math.min(4, Math.max(1, lbScale + (e.deltaY < 0 ? 0.35 : -0.35)));
  clampLbPosition();
  applyLbTransform(true);
}, { passive: false });

lbImgEl.addEventListener('dblclick', (e) => {
  e.stopPropagation();
  lbScale = lbScale > 1 ? 1 : 2.5;
  clampLbPosition();
  applyLbTransform(true);
});

lbImgEl.addEventListener('mousedown', (e) => {
  if (lbScale <= 1) return;
  e.preventDefault();
  lbIsDragging = true;
  lbImgEl.classList.add('is-dragging');
  lbDragStartX = e.clientX; lbDragStartY = e.clientY;
  lbOriginX = lbX; lbOriginY = lbY;
});

window.addEventListener('mousemove', (e) => {
  if (!lbIsDragging) return;
  lbX = lbOriginX + (e.clientX - lbDragStartX);
  lbY = lbOriginY + (e.clientY - lbDragStartY);
  clampLbPosition();
  applyLbTransform(false);
});

window.addEventListener('mouseup', () => {
  if (!lbIsDragging) return;
  lbIsDragging = false;
  lbImgEl.classList.remove('is-dragging');
});

document.addEventListener('keydown', (e) => {
  if (!lbEl.classList.contains('open')) return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowLeft') stepLightbox(-1);
  if (e.key === 'ArrowRight') stepLightbox(1);
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let labelTargetItem = null;
let currentLabelFormat = '58x60';

function openLabelModal(itemId) {
  const item = findItemById(itemId);
  if (!item) return;
  labelTargetItem = item;
  document.getElementById('labelItemTitle').textContent = item.title || 'Без названия';
  document.getElementById('labelItemSku').textContent = item.sku ? `Артикул: ${item.sku}` : 'Без артикула';
  document.getElementById('labelBoxQty').value = Math.max(1, Number(item.quantity) || 1);
  document.getElementById('labelCopies').value = 1;
  setLabelFormat('58x60');
  document.getElementById('labelModal').classList.add('open');
}

function setLabelFormat(fmt) {
  currentLabelFormat = fmt;
  document.getElementById('fmtBtn58').classList.toggle('active', fmt === '58x60');
  document.getElementById('fmtBtnA5').classList.toggle('active', fmt === 'A5');
  document.getElementById('labelBoxQtyLabel').textContent =
    fmt === 'A5' ? 'Всего на паллете / остаток (шт.)' : 'В коробе (шт.)';
}
function makeQrDataUrl(text) {
  const qr = qrcode(0, 'M');
  const utf8Bytes = unescape(encodeURIComponent(String(text)));
  qr.addData(utf8Bytes, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const scale = 8;
  const canvas = document.createElement('canvas');
  canvas.width = count * scale;
  canvas.height = count * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        ctx.fillRect(c * scale, r * scale, scale, scale);
      }
    }
  }
  return canvas.toDataURL('image/png');
}

function getCardDirectUrl(item) {
  const baseUrl = window.location.href.split('#')[0];
  const cat = item.category || currentSection?.id || 'sets';
  return `${baseUrl}#${cat}-${item.id}`;
}

function build58x60Page(item, boxQty, dateStr, cardQr) {
  const title = String(item.title || '').trim();
  const titleFontSize = title.length > 65 ? 8.5 : title.length > 42 ? 10 : 11.5;
  const skuText = item.sku ? `АРТ: ${item.sku}` : 'БЕЗ АРТИКУЛА';
  return [
    {
      columns: [
        { text: skuText, fontSize: 10, bold: true, width: '*' },
        { text: dateStr, fontSize: 8, color: '#444444', alignment: 'right', width: 'auto' }
      ],
      margin: [0, 0, 0, 4]
    },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 148, y2: 0, lineWidth: 0.8 }] },
    { text: title, fontSize: titleFontSize, bold: true, lineHeight: 1.12, margin: [0, 6, 0, 6] },
    {
      columns: [
        {
          width: '*',
          stack: [
            { text: 'В КОРОБЕ:', fontSize: 8, color: '#333333', margin: [0, 8, 0, 1] },
            { text: `${boxQty} шт.`, fontSize: 15, bold: true }
          ]
        },
        { image: cardQr, width: 58, height: 58, alignment: 'right' }
      ]
    }
  ];
}

function buildA5Page(item, totalQty, dateStr, cardQr, wmsQr) {
  const itemsArr = Array.isArray(item.items) ? item.items : [];
  const isDense = itemsArr.length >= 7;
  const titleStr = String(item.title || '').trim();
  const titleFontSize = titleStr.length > 55 ? 12.5 : (isDense ? 13.5 : 14.5);

  const skuText = item.sku ? `Артикул: ${item.sku}` : 'Без артикула';
  const headerCols = [
    {
      width: '*',
      stack: [
        { text: skuText, fontSize: 12.5, bold: true, color: '#1a4b84', margin: [0, 0, 0, 2] },
        { text: titleStr, fontSize: titleFontSize, bold: true, lineHeight: 1.12 }
      ]
    }
  ];
  if (wmsQr) {
    const wmsSize = isDense ? 54 : 60;
    headerCols.push({
      width: wmsSize + 8,
      stack: [
        { image: wmsQr, width: wmsSize, height: wmsSize, alignment: 'right' },
        { text: `#${item.sku}`, fontSize: 7.5, bold: true, alignment: 'center', margin: [8, 1, 0, 0] }
      ]
    });
  }

  const bodyStack = [
    { columns: headerCols, margin: [0, 0, 0, 6] },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 391, y2: 0, lineWidth: 1 }], margin: [0, 0, 0, 6] }
  ];

  if (itemsArr.length > 0) {
    const tblFont = isDense ? 8 : 9;
    const padV = isDense ? 1.8 : 3;
    const headers = ['Группа', 'Наименование позиции', 'На 1 шт.'];
    const widths = [64, '*', 54];

    const rows = [
      headers.map(h => ({ text: h, bold: true, fontSize: tblFont, fillColor: '#f1f5f9' })),
      ...itemsArr.map(r => {
        const perOne = Number(r.qty) || 1;
        return [
          { text: detectGroup(r), fontSize: tblFont - 0.5, color: '#475569' },
          { text: String(r.name || ''), fontSize: tblFont },
          { text: `${perOne} шт.`, fontSize: tblFont, alignment: 'right' }
        ];
      })
    ];
    bodyStack.push({ text: 'Состав набора:', fontSize: 10, bold: true, margin: [0, 0, 0, 3] });
    bodyStack.push({
      table: { headerRows: 1, widths, body: rows },
      layout: {
        hLineWidth: (i) => (i === 0 || i === 1) ? 0.8 : 0.4,
        vLineWidth: () => 0,
        hLineColor: () => '#cbd5e1',
        paddingTop: () => padV,
        paddingBottom: () => padV,
        paddingLeft: () => 3,
        paddingRight: () => 3
      },
      margin: [0, 0, 0, 8]
    });
  } else if (item.format) {
    bodyStack.push({ text: `Формат / Тип: ${item.format}`, fontSize: 10.5, margin: [0, 0, 0, 8] });
  }

  const bottomQrSize = isDense ? 54 : 62;
  bodyStack.push({
    columns: [
      {
        width: 90,
        stack: [
          { image: cardQr, width: bottomQrSize, height: bottomQrSize, alignment: 'left' },
          { text: 'Состав и фото онлайн', fontSize: 7, color: '#475569', alignment: 'left', margin: [0, 2, 0, 0] }
        ]
      },
      {
        width: '*',
        stack: [
          { text: `Всего: ${totalQty} шт.`, fontSize: 18, bold: true, alignment: 'right', margin: [0, 2, 0, 3] },
          dateStr ? { text: `Дата упаковки: ${dateStr}`, fontSize: 9.5, color: '#475569', alignment: 'right' } : { text: '' }
        ]
      }
    ]
  });
  return bodyStack;
}

function generateLabelPdf(mode) {
  if (!labelTargetItem) return;
  if (typeof pdfMake === 'undefined' || typeof qrcode === 'undefined') {
    alert('Библиотеки печати ещё загружаются. Попробуйте через секунду.');
    return;
  }

  const totalQty = Math.max(1, parseInt(document.getElementById('labelBoxQty').value, 10) || 1);
  const copies = Math.min(200, Math.max(1, parseInt(document.getElementById('labelCopies').value, 10) || 1));
  const showDate = document.getElementById('labelShowDate').checked;
  const dateStr = showDate ? new Date().toLocaleDateString('ru-RU') : '';

  const cardQr = makeQrDataUrl(getCardDirectUrl(labelTargetItem));
  const skuClean = String(labelTargetItem.sku || '').trim();
  const wmsQr = (currentLabelFormat === 'A5' && skuClean) ? makeQrDataUrl(`#${skuClean}`) : null;

  const content = [];
  for (let i = 0; i < copies; i++) {
    const pageNodes = currentLabelFormat === '58x60'
      ? build58x60Page(labelTargetItem, totalQty, dateStr, cardQr)
      : buildA5Page(labelTargetItem, totalQty, dateStr, cardQr, wmsQr);
    if (i > 0) pageNodes[0].pageBreak = 'before';
    content.push(...pageNodes);
  }

  const docDef = currentLabelFormat === '58x60'
    ? { pageSize: { width: 164.4, height: 170.1 }, pageMargins: Array(4).fill(8), content }
    : { pageSize: 'A5', pageMargins: Array(4).fill(14), content };

  const safeSku = skuClean || `id-${labelTargetItem.id}`;
  const fileName = `label_${currentLabelFormat}_${safeSku}.pdf`;
  const pdfDoc = pdfMake.createPdf(docDef);

  if (mode === 'print') {
    pdfDoc.print();
  } else if (mode === 'share') {
    if (navigator.share) {
      pdfDoc.getBlob(async (blob) => {
        const file = new File([blob], fileName, { type: 'application/pdf' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: fileName }); return; } catch (_) {}
        }
        pdfDoc.download(fileName);
      });
    } else {
    alert('Функция «Поделиться» не поддерживается этим браузером. Файл будет скачан.');
      pdfDoc.download(fileName);
    }
  } else {
    pdfDoc.download(fileName);
  }
}

function getFilteredStockItems() {
  const showZero = document.getElementById('stockShowZeroCheckbox')?.checked ?? true;
  const includeDrafts = document.getElementById('stockIncludeDraftsCheckbox')?.checked ?? false;

  return allItems.filter(item => {
    if (!includeDrafts && !item.is_published) return false;
    const qty = Number(item.quantity) || 0;
    if (!showZero && qty === 0) return false;
    return true;
  });
}

function openStockListModal() {
  if (!currentSection) return;
  document.getElementById('stockListModalTitle').textContent = `📋 Остатки: ${currentSection.title}`;
  document.getElementById('stockShowZeroCheckbox').checked = true;
  document.getElementById('stockIncludeDraftsCheckbox').checked = false;
  renderStockListTable();
  document.getElementById('stockListModal').classList.add('open');
}

function renderStockListTable() {
  const tbody = document.getElementById('stockListTbody');
  const summary = document.getElementById('stockListSummary');
  const rows = getFilteredStockItems();

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--muted); padding:20px;">Нет позиций по выбранным фильтрам</td></tr>';
    summary.innerHTML = '<span>Позиций: 0</span><span>Всего: 0 шт.</span>';
    return;
  }

  let totalQty = 0;
  tbody.innerHTML = rows.map(item => {
    const qty = Number(item.quantity) || 0;
    totalQty += qty;
    const sku = item.sku ? escapeHtml(item.sku) : '—';
    const title = escapeHtml(item.title || '');
    const draftMark = !item.is_published ? ' 📝' : '';
    return `
      <tr class="${!item.is_published ? 'is-draft-row' : ''}">
        <td class="sku-cell">${sku}</td>
        <td>${title}${draftMark}</td>
        <td class="num ${qty === 0 ? 'zero' : ''}">${qty}</td>
      </tr>
    `;
  }).join('');

  summary.innerHTML = `<span>Позиций: ${rows.length}</span><span>Всего: ${totalQty} шт.</span>`;
}

async function copyStockListToClipboard() {
  const rows = getFilteredStockItems();
  if (rows.length === 0) {
    alert('Список пуст — нечего копировать.');
    return;
  }

  const lines = [
    ['Артикул', 'Наименование', 'Количество'].join('\t'),
    ...rows.map(item => [
      (item.sku || '').trim() || '—',
      (item.title || '').trim().replace(/\s+/g, ' '),
      Number(item.quantity) || 0
    ].join('\t'))
  ];
  const text = lines.join('\n');

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }

    const btn = document.getElementById('copyStockListBtn');
    const origText = btn.textContent;
    btn.textContent = '✅ Скопировано в буфер!';
    setTimeout(() => { btn.textContent = origText; }, 1800);
  } catch (err) {
    alert('Не удалось скопировать: ' + err.message);
  }
}

function addToCart(itemId) {
  if (!currentSection || !canCreateWaybill()) return;
  const item = findItemById(itemId);
  if (!item) return;

  const cart = getSectionCart();
  const idStr = String(item.id);
  const existing = cart.find(c => String(c.id) === idStr);

  if (existing) {
    existing.qty = (Number(existing.qty) || 1) + 1;
    existing.sku = item.sku || '';
    existing.title = item.title || '';
  } else {
    cart.push({
      id: item.id,
      sku: item.sku || '',
      title: item.title || '',
      qty: 1
    });
  }

  setSectionCart(cart);
  renderCards();
}

function hideCartError() {
  const box = document.getElementById('cartErrorAlert');
  if (box) {
    box.style.display = 'none';
    box.innerHTML = '';
  }
}

function showCartError(htmlMsg) {
  const box = document.getElementById('cartErrorAlert');
  if (!box) return;
  box.innerHTML = htmlMsg;
  box.style.display = 'block';
}

function openCartModal() {
  if (!currentSection || !canCreateWaybill()) return;
  hideCartError();

  const numInput = document.getElementById('waybillNumber');
  if (!numInput.value.trim()) numInput.value = '0000';

  const dateInput = document.getElementById('waybillDate');
  if (!dateInput.value.trim()) {
    dateInput.value = new Date().toLocaleDateString('ru-RU');
  }

  document.getElementById('waybillSender').value = `Склад Готовой Продукции (${currentSection.title})`;
  document.getElementById('cartModalTitle').textContent = `🛒 Накладная: ${currentSection.title}`;

  renderCartTable();
  document.getElementById('cartModal').classList.add('open');
}

function renderCartTable() {
  const tbody = document.getElementById('cartTbody');
  const summary = document.getElementById('cartSummary');
  const cart = getSectionCart();

  if (cart.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:24px;">Корзина пуста. Добавьте позиции кнопкой 🛒 на карточках раздела.</td></tr>';
    summary.innerHTML = '<span>Итого наименований: 0</span><span>Итого штук: 0 шт.</span>';
    return;
  }

  let totalPieces = 0;
  tbody.innerHTML = cart.map((entry, idx) => {
    const idStr = String(entry.id);
    const liveItem = findItemById(idStr);
    const stockQty = liveItem ? (Number(liveItem.quantity) || 0) : 0;
    const sku = liveItem ? (liveItem.sku || '') : (entry.sku || '');
    const title = liveItem ? (liveItem.title || '') : (entry.title || '');
    const orderQty = Math.max(1, Number(entry.qty) || 1);
    totalPieces += orderQty;

    const isOver = orderQty > stockQty;

    return `
      <tr class="${isOver ? 'cart-row-over' : ''}">
        <td style="text-align:center; color:var(--muted);">${idx + 1}</td>
        <td class="sku-cell">${sku ? escapeHtml(sku) : '—'}</td>
        <td>${escapeHtml(title)}</td>
        <td class="num ${stockQty === 0 ? 'zero' : ''}">${stockQty}</td>
        <td style="text-align:center;">
          <div class="cart-qty-box">
            <button type="button" class="cart-qty-mini" onclick="stepCartQty('${idStr}', -1)">−</button>
            <input type="number" class="cart-qty-input ${isOver ? 'is-over' : ''}" min="1" value="${orderQty}" onchange="setCartQty('${idStr}', this.value)" />
            <button type="button" class="cart-qty-mini" onclick="stepCartQty('${idStr}', 1)">+</button>
          </div>
        </td>
        <td style="text-align:center;">
          <button type="button" class="cart-del-btn" title="Убрать из накладной" onclick="removeCartItem('${idStr}')">×</button>
        </td>
      </tr>
    `;
  }).join('');

  summary.innerHTML = `<span>Итого наименований: ${cart.length}</span><span>Итого штук: ${totalPieces} шт.</span>`;
}

function stepCartQty(itemId, delta) {
  const cart = getSectionCart();
  const entry = cart.find(c => String(c.id) === String(itemId));
  if (!entry) return;
  entry.qty = Math.max(1, (Number(entry.qty) || 1) + delta);
  setSectionCart(cart);
  hideCartError();
  renderCartTable();
  renderCards();
}

function setCartQty(itemId, rawVal) {
  const cart = getSectionCart();
  const entry = cart.find(c => String(c.id) === String(itemId));
  if (!entry) return;
  const parsed = parseInt(rawVal, 10);
  entry.qty = isNaN(parsed) || parsed < 1 ? 1 : parsed;
  setSectionCart(cart);
  hideCartError();
  renderCartTable();
  renderCards();
}

function removeCartItem(itemId) {
  const cart = getSectionCart().filter(c => String(c.id) !== String(itemId));
  setSectionCart(cart);
  hideCartError();
  renderCartTable();
  renderCards();
}

function clearCurrentCart(skipConfirm = false) {
  const cart = getSectionCart();
  if (cart.length === 0) return;
  if (!skipConfirm && !confirm('Очистить все позиции из текущей накладной?')) return;
  setSectionCart([]);
  hideCartError();
  renderCartTable();
  renderCards();
}

function printWaybillPdf() {
  hideCartError();
  const cart = getSectionCart();
  if (cart.length === 0) {
    showCartError('Корзина пуста. Добавьте хотя бы одну позицию перед печатью.');
    return;
  }

  const recipientEl = document.getElementById('waybillRecipient');
  const recipient = recipientEl.value.trim();
  if (!recipient) {
    showCartError('Укажите <b>Получателя</b> перед печатью накладной.');
    recipientEl.focus();
    return;
  }

  if (typeof pdfMake === 'undefined') {
    alert('Библиотека печати ещё загружается. Попробуйте через секунду.');
    return;
  }

  const docNum = document.getElementById('waybillNumber').value.trim() || '0000';
  const docDate = document.getElementById('waybillDate').value.trim() || new Date().toLocaleDateString('ru-RU');
  const sender = document.getElementById('waybillSender').value.trim();

  let totalPieces = 0;
  const tableBody = [
    [
      { text: '№', bold: true, alignment: 'center', fillColor: '#f1f5f9' },
      { text: 'Артикул', bold: true, fillColor: '#f1f5f9' },
      { text: 'Наименование', bold: true, fillColor: '#f1f5f9' },
      { text: 'Кол-во, шт.', bold: true, alignment: 'right', fillColor: '#f1f5f9' }
    ],
    ...cart.map((entry, idx) => {
      const liveItem = findItemById(entry.id);
      const sku = (liveItem ? liveItem.sku : entry.sku) || '—';
      const title = (liveItem ? liveItem.title : entry.title) || '';
      const qty = Math.max(1, Number(entry.qty) || 1);
      totalPieces += qty;
      return [
        { text: String(idx + 1), alignment: 'center' },
        { text: String(sku) },
        { text: String(title) },
        { text: String(qty), bold: true, alignment: 'right' }
      ];
    })
  ];

  const docDef = {
    pageSize: 'A4',
    pageMargins: [42, 42, 42, 42],
    defaultStyle: { fontSize: 10, color: '#0f172a' },
    content: [
      {
        text: `НАКЛАДНАЯ № ${docNum} от ${docDate}`,
        fontSize: 15,
        bold: true,
        alignment: 'center',
        margin: [0, 0, 0, 8]
      },
      {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: 511, y2: 0, lineWidth: 1.5 }],
        margin: [0, 0, 0, 12]
      },
      {
        table: {
          widths: [95, '*'],
          body: [
            [
              { text: 'Отправитель:', color: '#475569', bold: true, border: [false, false, false, false] },
              { text: sender, bold: true, border: [false, false, false, false] }
            ],
            [
              { text: 'Получатель:', color: '#475569', bold: true, border: [false, false, false, false] },
              { text: recipient, bold: true, border: [false, false, false, false] }
            ]
          ]
        },
        layout: { paddingTop: () => 2, paddingBottom: () => 4, paddingLeft: () => 0, paddingRight: () => 4 },
        margin: [0, 0, 0, 12]
      },
      {
        table: {
          headerRows: 1,
          widths: [32, 85, '*', 75],
          body: tableBody
        },
        layout: {
          hLineWidth: () => 0.7,
          vLineWidth: () => 0.7,
          hLineColor: () => '#475569',
          vLineColor: () => '#475569',
          paddingTop: () => 5,
          paddingBottom: () => 5,
          paddingLeft: () => 6,
          paddingRight: () => 6
        },
        margin: [0, 0, 0, 10]
      },
      {
        text: `Итого наименований: ${cart.length}     Итого штук: ${totalPieces} шт.`,
        fontSize: 11,
        bold: true,
        alignment: 'right',
        margin: [0, 2, 0, 6]
      },
      {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: 511, y2: 0, lineWidth: 1.2 }],
        margin: [0, 0, 0, 24]
      },
      {
        columns: [
          {
            width: '*',
            stack: [
              { text: 'Отпустил: ___________________________', bold: true, fontSize: 10.5 },
              { text: '(подпись / расшифровка)', fontSize: 8, color: '#64748b', margin: [65, 3, 0, 0] }
            ]
          },
          {
            width: '*',
            stack: [
              { text: 'Получил: ___________________________', bold: true, fontSize: 10.5 },
              { text: '(подпись / расшифровка)', fontSize: 8, color: '#64748b', margin: [60, 3, 0, 0] }
            ]
          }
        ]
      }
    ]
  };

  pdfMake.createPdf(docDef).print();
}

async function writeOffWaybillStock() {
  hideCartError();
  const cart = getSectionCart();
  if (cart.length === 0) {
    showCartError('Корзина пуста — нечего списывать.');
    return;
  }

  const writeOffBtn = document.getElementById('writeOffWaybillBtn');
  writeOffBtn.disabled = true;
  writeOffBtn.textContent = 'Проверка остатков...';

  try {
    // 1. Запрашиваем свежие остатки из базы перед списанием
    const ids = cart.map(c => c.id);
    const { data: freshRows, error: fetchErr } = await db
      .from('gift_sets')
      .select('id, sku, title, quantity')
      .in('id', ids);

    if (fetchErr) throw fetchErr;

    const freshMap = new Map((freshRows || []).map(r => [String(r.id), r]));
    const shortages = [];
    let totalPieces = 0;

    for (const entry of cart) {
      const idStr = String(entry.id);
      const dbItem = freshMap.get(idStr);
      const orderQty = Math.max(1, Number(entry.qty) || 1);
      totalPieces += orderQty;

      if (!dbItem) {
        shortages.push(`• «${entry.title}» — карточка не найдена в базе.`);
        continue;
      }

      const currentStock = Number(dbItem.quantity) || 0;
      const localItem = findItemById(idStr);
      if (localItem) localItem.quantity = currentStock;

      if (orderQty > currentStock) {
        const skuPart = dbItem.sku ? ` (арт. ${dbItem.sku})` : '';
        shortages.push(`• <b>${escapeHtml(dbItem.title)}</b>${skuPart}: заказано <b>${orderQty} шт.</b>, на складе <b>${currentStock} шт.</b>`);
      }
    }

    if (shortages.length > 0) {
      renderCartTable();
      renderCards();
      showCartError(
        `<b>Списание отменено — недостаточно остатков:</b><br>${shortages.join('<br>')}<br><span style="display:inline-block; margin-top:6px;">Исправьте количество в таблице ниже и повторите списание.</span>`
      );
      return;
    }

    const docNum = document.getElementById('waybillNumber').value.trim() || '0000';
    if (!confirm(`Списать ${totalPieces} шт. (${cart.length} поз.) по накладной № ${docNum} со склада?`)) {
      return;
    }

    writeOffBtn.textContent = 'Списание...';

    // 2. Списываем каждую позицию
    for (const entry of cart) {
      const idStr = String(entry.id);
      const dbItem = freshMap.get(idStr);
      const newQty = (Number(dbItem.quantity) || 0) - (Math.max(1, Number(entry.qty) || 1));

      const { error: updErr } = await db
        .from('gift_sets')
        .update({ quantity: newQty })
        .eq('id', dbItem.id);

      if (updErr) throw updErr;

      const localItem = findItemById(idStr);
      if (localItem) localItem.quantity = newQty;
    }

    clearCurrentCart(true);
    closeModal('cartModal');
    renderCards();
    alert(`✅ Остатки успешно списаны по накладной № ${docNum}.`);
  } catch (err) {
    showCartError('Ошибка при списании: ' + escapeHtml(err.message));
  } finally {
    writeOffBtn.disabled = false;
    writeOffBtn.textContent = '✅ Списать со склада';
  }
}

init();
