// --- 1. ЖИВОЙ КАНАЛ СВЯЗИ (REALTIME) ---
function initRealtime() {
  if (sbClient) return;
  if (!window.supabase) { setTimeout(initRealtime, 300); return; }
  sbClient = window.supabase.createClient(SB_URL, SB_KEY, {
    global: { headers: { Authorization: 'Bearer ' + getAuthToken() } }
  });

  realtimeChannel = sbClient.channel('bach_live_room', {
    config: { broadcast: { self: false, ack: true } }
  });

  realtimeChannel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bach_messages' }, async (payload) => {
    const m = payload.new;
    if (!m || isUserBlocked(m.sender_id)) return;
    if (isCallSignalMsg(m)) {
      if (!knownMsgIds.has(m.id) && me && m.sender_id !== me.id && m.chat_id && m.chat_id.includes(me.id) && Math.abs(Date.now() - (m.created_at || 0)) < 90000) {
        knownMsgIds.add(m.id);
        try { handleIncomingSignalData(m.chat_id, JSON.parse(m.text)); } catch (e) {}
      }
      return;
    }
    if (!knownMsgIds.has(m.id)) {
      knownMsgIds.add(m.id);
      if (m.text && m.text.startsWith('E2EE:')) {
        m.text = await decryptE2EEText(m.chat_id, m.text);
        m._wasEncrypted = true;
      }
      messages.push(m);
      saveCachedData();
      if (me && m.sender_id !== me.id && (m.chat_id.startsWith('ch_') || m.chat_id.startsWith('grp_') || m.chat_id.includes(me.id))) {
        playMsgSound();
        const previewTxt = m.media_type === 'sticker' ? '🦋 Стикер' : (m.media_type === 'circle' ? '🎥 Видеокружочек' : (m.text || '📎 Вложение'));
        showSysNotification(m.sender_name || 'Новое сообщение в Bach', previewTxt, m.chat_id, false);
      }
      renderChatList(false);
      if (currentChat && currentChat.id === m.chat_id) renderMessages(false);
      if (currentCommentsPostId && m.chat_id === 'cmt_' + currentCommentsPostId) renderCommentsList();
    }
  });

  realtimeChannel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'bach_messages' }, async (payload) => {
    const m = payload.new;
    if (!m) return;
    if (m.text && m.text.startsWith('E2EE:')) {
      m.text = await decryptE2EEText(m.chat_id, m.text);
      m._wasEncrypted = true;
    }
    const idx = messages.findIndex(x => x.id === m.id);
    if (idx !== -1) {
      messages.splice(idx, 1, m);
      saveCachedData();
      if (currentChat && currentChat.id === m.chat_id) renderMessages(false);
    }
  });

  realtimeChannel.on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'bach_messages' }, (payload) => {
    const oldM = payload.old;
    if (!oldM || !oldM.id) return;
    messages = messages.filter(x => x.id !== oldM.id);
    saveCachedData();
    renderChatList(false);
    if (currentChat) renderMessages(false);
  });

  realtimeChannel.on('broadcast', { event: 'call_signal' }, ({ payload }) => {
    if (payload && me && payload.targetUserId === me.id) {
      handleIncomingSignalData(payload.chatId, payload.signal);
    }
  });

  realtimeChannel.on('broadcast', { event: 'typing' }, ({ payload }) => {
    if (!payload || !me || payload.senderId === me.id || isUserBlocked(payload.senderId)) return;
    if (currentChat && currentChat.id === payload.chatId) {
      const subEl = document.getElementById('cv-sub');
      subEl.textContent = payload.mode === 'voice'
        ? `🎤 ${payload.senderName || 'Собеседник'} записывает голосовое...`
        : (payload.mode === 'circle' ? `🎥 ${payload.senderName || 'Собеседник'} записывает кружочек...` : `✍️ ${payload.senderName || 'Собеседник'} печатает...`);
      subEl.style.color = '#f472b6';
      clearTimeout(window._typingClearTimer);
      window._typingClearTimer = setTimeout(() => {
        subEl.style.color = '';
        if (currentChat && currentChat.type === 'private' && currentChat.peerId) {
          const peer = users.find(u => u.id === currentChat.peerId);
          subEl.textContent = formatLastSeen(peer && peer.updated_at);
        } else if (currentChat) {
          subEl.textContent = currentChat.sub;
        }
      }, 2800);
    }
  });

  realtimeChannel.subscribe((status) => { realtimeReady = (status === 'SUBSCRIBED'); });
}

function sendTypingStatus(mode = 'text') {
  if (!currentChat || !realtimeChannel || !realtimeReady || !me) return;
  realtimeChannel.send({
    type: 'broadcast', event: 'typing',
    payload: { chatId: currentChat.id, senderId: me.id, senderName: me.name, mode }
  }).catch(() => {});
}
// --- 2. МГНОВЕННЫЙ КЭШ И БЫСТРАЯ ЗАГРУЗКА ДАННЫХ ---
function loadCachedData() {
  try {
    const cu = JSON.parse(localStorage.getItem('bach_cache_users') || 'null');
    const cc = JSON.parse(localStorage.getItem('bach_cache_channels') || 'null');
    const cm = JSON.parse(localStorage.getItem('bach_cache_messages') || 'null');
    const cs = JSON.parse(localStorage.getItem('bach_cache_statuses') || 'null');
    if (Array.isArray(cu) && cu.length) users = cu;
    if (Array.isArray(cc) && cc.length) channels = cc;
    if (Array.isArray(cm) && cm.length) {
      messages = cm;
      cm.forEach(m => knownMsgIds.add(m.id));
    }
    if (Array.isArray(cs)) {
      const dayAgo = Date.now() - 86400000;
      statuses = cs.filter(s => (s.created_at || 0) > dayAgo);
    }
    renderStories();
    renderChatList(true);
  } catch (e) {}
}

function saveCachedData() {
  try {
    localStorage.setItem('bach_cache_users', JSON.stringify(users.slice(0, 100)));
    localStorage.setItem('bach_cache_channels', JSON.stringify(channels.slice(0, 40)));
    localStorage.setItem('bach_cache_messages', JSON.stringify(messages.slice(-160)));
    localStorage.setItem('bach_cache_statuses', JSON.stringify(statuses.slice(0, 25)));
  } catch (e) {}
}
async function loadAllData() {
  try {
    const [uData, cData, mData, sData] = await Promise.all([
      sbFetch('bach_users?select=id,name,phone,phone10,bio,avatar,allow_phone,is_vip,updated_at&order=updated_at.desc&limit=100'),
      sbFetch('bach_channels?select=*&order=created_at.asc&limit=40'),
      sbFetch('bach_messages?select=*&media_type=neq.call_signal&order=created_at.desc&limit=200'),
      sbFetch('bach_statuses?select=*&order=created_at.desc&limit=25')
    ]);
    if (Array.isArray(mData)) mData.reverse();
    if (Array.isArray(uData)) {
      users = uData;
      if (me) {
        const freshMe = users.find(u => u.id === me.id);
        if (freshMe && Boolean(freshMe.is_vip) !== Boolean(me.is_vip)) {
          me.is_vip = Boolean(freshMe.is_vip);
          localStorage.setItem('bach_me', JSON.stringify(me));
        }
      }
    }
    if (Array.isArray(cData)) {
      const map = new Map([
        ['ch_blog', { id: 'ch_blog', title: 'История жизни (Блог)', bio: 'Личный блог и заметки сообщества Bach', owner_id: 'system' }],
        ['ch_general', { id: 'ch_general', title: 'Общий чат Bach', bio: 'Общение всех участников мессенджера', owner_id: 'system' }]
      ]);
      cData.forEach(c => map.set(c.id, c));
      channels = Array.from(map.values());
    }
    if (Array.isArray(mData)) {
      const normalMsgs = mData.filter(m => !isCallSignalMsg(m) && m.media_type !== 'ref_bonus' && !isUserBlocked(m.sender_id));
      await decryptMessagesBatch(normalMsgs);

      if (isFirstLoad && !localStorage.getItem('bach_read_init_' + (me ? me.id : ''))) {
        const nowTs = Date.now();
        normalMsgs.forEach(m => { lastReadMap[m.chat_id] = nowTs; });
        localStorage.setItem('bach_last_read', JSON.stringify(lastReadMap));
        if (me) localStorage.setItem('bach_read_init_' + me.id, '1');
      }

      const newIncoming = normalMsgs.filter(m => !knownMsgIds.has(m.id) && me && m.sender_id !== me.id && (m.chat_id.startsWith('ch_') || m.chat_id.startsWith('grp_') || m.chat_id.includes(me.id)));
      if (!isFirstLoad && newIncoming.length) {
        playMsgSound();
        const last = newIncoming[newIncoming.length - 1];
        showSysNotification(last.sender_name || 'Новое сообщение в Bach', last.text || '📎 Вложение', last.chat_id, false);
      }
      normalMsgs.forEach(m => knownMsgIds.add(m.id));
      isFirstLoad = false;

      const queuedItems = await getOfflineQueueItems();
      const cloudIds = new Set(normalMsgs.map(x => x.id));
      for (const qi of queuedItems) {
        if (!cloudIds.has(qi.id)) {
          const copyM = { ...qi.msg, _queued: true };
          if (copyM.text && copyM.text.startsWith('E2EE:')) copyM.text = await decryptE2EEText(copyM.chat_id, copyM.text);
          normalMsgs.push(copyM);
        }
      }
            const mergedIds = new Set(normalMsgs.map(x => x.id));
      const keepLocal = messages.filter(m =>
        !mergedIds.has(m.id) &&
        ((m.chat_id && m.chat_id.startsWith('ai_')) || (Date.now() - (m.created_at || 0) < 30000))
      );
      messages = normalMsgs.concat(keepLocal).sort((a, b) => (a.created_at || 0) - (b.created_at || 0));

    }
    if (Array.isArray(sData)) {
      const dayAgo = Date.now() - 86400000;
      statuses = sData.filter(s => (s.created_at || 0) > dayAgo && !isUserBlocked(s.user_id));
    }
    saveCachedData();
  } catch (e) {}

  renderStories();
  renderChatList(false);
  if (currentChat) renderMessages(false);
  if (currentCommentsPostId) renderCommentsList();
}
// --- 3. ПАПКИ ДЛЯ ЧАТОВ И ВКЛАДКИ ---
let customFolders = JSON.parse(localStorage.getItem('bach_custom_folders') || '[]');
let pinnedChatIds = JSON.parse(localStorage.getItem('bach_pinned_chats') || '[]');
let secretChatIds = JSON.parse(localStorage.getItem('bach_secret_chats') || '[]');
let lastReadMap = JSON.parse(localStorage.getItem('bach_last_read') || '{}');

function saveCustomFolders() {
  localStorage.setItem('bach_custom_folders', JSON.stringify(customFolders));
  renderCustomFolderTabs();
}

function renderCustomFolderTabs() {
  const box = document.getElementById('custom-folders-tabs');
  if (!box) return;
  box.innerHTML = customFolders.map(f =>
    `<button class="tab ${activeTab === 'folder_' + f.id ? 'active' : ''}" onclick="setTab('folder_${f.id}', this)" oncontextmenu="deleteCustomFolder(event, '${f.id}')">📁 ${esc(f.name)}</button>`
  ).join('');
}

function createCustomFolder() {
  const name = prompt('Название новой папки (например: Работа, Семья, Учёба):');
  if (!name || !name.trim()) return;
  customFolders.push({ id: 'fld_' + Date.now(), name: name.trim(), chatIds: [] });
  saveCustomFolders();
}

function deleteCustomFolder(e, folderId) {
  if (e) e.preventDefault();
  const fld = customFolders.find(f => f.id === folderId);
  if (!fld || !confirm(`Удалить папку «${fld.name}»?`)) return;
  customFolders = customFolders.filter(f => f.id !== folderId);
  if (activeTab === 'folder_' + folderId) activeTab = 'all';
  saveCustomFolders();
  renderChatList(true);
}

function toggleChatInFolder(folderId, chatId) {
  const fld = customFolders.find(f => f.id === folderId);
  if (!fld) return;
  if (!Array.isArray(fld.chatIds)) fld.chatIds = [];
  if (fld.chatIds.includes(chatId)) fld.chatIds = fld.chatIds.filter(id => id !== chatId);
  else fld.chatIds.push(chatId);
  saveCustomFolders();
  renderFolderChipsInProfile('pp-folders-list', chatId);
  renderFolderChipsInProfile('ci-folders-list', chatId);
  renderChatList(true);
}

function renderFolderChipsInProfile(containerId, chatId) {
  const box = document.getElementById(containerId);
  if (!box) return;
  if (!customFolders.length) {
    box.innerHTML = '<span style="font-size:12px;color:var(--muted);">Папок пока нет — создайте папку кнопкой «📁 + Папка»</span>';
    return;
  }
  box.innerHTML = customFolders.map(f => {
    const inFld = Array.isArray(f.chatIds) && f.chatIds.includes(chatId);
    return `<button type="button" class="${inFld ? 'btn-primary' : 'btn-secondary'}" style="width:auto;padding:6px 10px;font-size:12px;" onclick='toggleChatInFolder(${JSON.stringify(f.id)}, ${JSON.stringify(chatId)})'>${inFld ? '✓ ' : '+ '}📁 ${esc(f.name)}</button>`;
  }).join('');
}

function setTab(tab, el) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  if (el) el.classList.add('active');
  renderChatList(true);
}
// --- 4. 24-ЧАСОВЫЕ СТАТУСЫ (ГРУППИРОВКА ПО ПОЛЬЗОВАТЕЛЮ И СТРАНИЧКИ) ---
let lastStoriesHash = '';
let viewingUserStories = [];
let viewingStoryIdx = 0;
let viewingStoryObj = null;

function renderStories() {
  const bar = document.getElementById('stories-bar');
  const hash = JSON.stringify(statuses.map(s => [s.id, s.user_id, s.user_name, s.text, s.media_type]));
  if (hash === lastStoriesHash) return;
  lastStoriesHash = hash;

  const byUser = new Map();
  statuses.forEach(st => {
    const uid = st.user_id || st.user_name || 'unknown';
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(st);
  });

  let html = `<div class="story-item" onclick="openStoryCreator()"><div class="story-ring add"><div class="story-inner">+</div></div><div class="story-name">Мой статус</div></div>`;
  byUser.forEach((list, uid) => {
    const latest = list[0];
    const av = latest.user_avatar ? `<img src="${latest.user_avatar}" loading="lazy" decoding="async">` : (latest.user_name || '🦋')[0];
    const countMark = list.length > 1 ? ` (${list.length})` : '';
    html += `<div class="story-item" onclick='openUserStories(${JSON.stringify(uid)})'><div class="story-ring"><div class="story-inner">${av}</div></div><div class="story-name">${esc((latest.user_name || 'Участник') + countMark)}</div></div>`;
  });
  bar.innerHTML = html;
}

function openStoryCreator() {
  pendingStoryCircleBlob = null;
  const f = document.getElementById('story-file');
  if (f) f.value = '';
  const prev = document.getElementById('story-media-preview');
  if (prev) prev.textContent = '';
  openModal('story-modal');
}

function onStoryFilePicked(inp) {
  const file = inp.files && inp.files[0];
  const prev = document.getElementById('story-media-preview');
  if (!file) {
    if (prev) prev.textContent = '';
    return;
  }
  pendingStoryCircleBlob = null;
  const isVid = file.type.startsWith('video/');
  if (prev) prev.textContent = (isVid ? '🎬 Выбрано видео: ' : '🖼 Выбрано фото: ') + file.name;
}

function openUserStories(uid) {
  const list = statuses
    .filter(s => (s.user_id || s.user_name || 'unknown') === uid)
    .slice()
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  if (!list.length) return;
  viewingUserStories = list;
  viewingStoryIdx = 0;
  renderStorySlide();
  openModal('view-story-modal');
}

function nextStorySlide() {
  if (viewingStoryIdx + 1 < viewingUserStories.length) {
    viewingStoryIdx++;
    renderStorySlide();
  } else {
    closeViewStory();
  }
}

function prevStorySlide() {
  if (viewingStoryIdx > 0) {
    viewingStoryIdx--;
    renderStorySlide();
  }
}
function renderStorySlide() {
  const st = viewingUserStories[viewingStoryIdx];
  if (!st) return closeViewStory();
  viewingStoryObj = st;

  const total = viewingUserStories.length;
  document.getElementById('vs-author').textContent = (st.user_name || 'Статус') + (total > 1 ? ` (${viewingStoryIdx + 1}/${total})` : '');
  document.getElementById('vs-text').textContent = st.text || '';

  const modalBox = document.querySelector('#view-story-modal .modal');
  let segBar = document.getElementById('vs-segments');
  if (!segBar && modalBox) {
    segBar = document.createElement('div');
    segBar.id = 'vs-segments';
    segBar.className = 'story-segments';
    modalBox.querySelector('.modal-head').insertAdjacentElement('afterend', segBar);
  }
  if (segBar) {
    segBar.innerHTML = total > 1
      ? viewingUserStories.map((_, i) => `<div class="story-seg ${i < viewingStoryIdx ? 'done' : (i === viewingStoryIdx ? 'active' : '')}" onclick="viewingStoryIdx=${i};renderStorySlide()"></div>`).join('')
      : '';
  }

  const img = document.getElementById('vs-img');
  const vid = document.getElementById('vs-video');
  img.classList.add('hidden');
  img.src = '';
  img.onclick = nextStorySlide;
  if (vid) {
    vid.pause();
    vid.src = '';
    vid.className = 'hidden';
  }

  if (st.media) {
    const isVid = st.media_type === 'video' || st.media_type === 'circle' || /\.(mp4|webm|mov)(\?|$)/i.test(st.media);
    if (isVid && vid) {
      vid.src = st.media;
      vid.className = st.media_type === 'circle' ? 'video-circle-status' : 'story-video-full';
      vid.play().catch(() => {});
    } else {
      img.src = st.media;
      img.classList.remove('hidden');
    }
  }

  const isMine = me && st.user_id === me.id;
  document.getElementById('vs-delete-btn').classList.toggle('hidden', !isMine);
  document.getElementById('vs-react-row').classList.toggle('hidden', isMine);

  const closeBtn = document.querySelector('#view-story-modal .btn-primary');
  if (closeBtn) {
    if (viewingStoryIdx + 1 < total) {
      closeBtn.textContent = 'Дальше ➔';
      closeBtn.onclick = nextStorySlide;
    } else {
      closeBtn.textContent = 'Закрыть';
      closeBtn.onclick = closeViewStory;
    }
  }
}

function closeViewStory() {
  const vid = document.getElementById('vs-video');
  if (vid) {
    vid.pause();
    vid.src = '';
    vid.className = 'hidden';
  }
  closeModal('view-story-modal');
}

async function reactToStory(emoji) {
  if (!viewingStoryObj || !me || viewingStoryObj.user_id === me.id) return;
  const targetUser = users.find(u => u.id === viewingStoryObj.user_id);
  const stSnippet = (viewingStoryObj.text || 'Статус').slice(0, 30);
  closeViewStory();
  const cid = getPrivateChatId(me.id, viewingStoryObj.user_id);
  const now = new Date();
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const msg = {
    id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    chat_id: cid, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
    text: `${emoji} Реакция на статус «${stSnippet}»`, media: '', media_type: '', file_name: '', time, edited: false, reactions: {}, created_at: Date.now()
  };
  knownMsgIds.add(msg.id);
  messages.push(msg);
  renderChatList(false);
  await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(msg) });
  if (targetUser) sendBackgroundPush(targetUser.id, me.name, `${emoji} Оценил(а) ваш статус`, false, cid);
  alert(`Реакция ${emoji} отправлена в личный чат!`);
}

async function deleteCurrentStory() {
  if (!viewingStoryObj || !me || viewingStoryObj.user_id !== me.id) return;
  const delId = viewingStoryObj.id;
  statuses = statuses.filter(s => s.id !== delId);
  viewingUserStories = viewingUserStories.filter(s => s.id !== delId);
  saveCachedData();
  renderStories();
  if (viewingUserStories.length > 0) {
    if (viewingStoryIdx >= viewingUserStories.length) viewingStoryIdx = viewingUserStories.length - 1;
    renderStorySlide();
  } else {
    closeViewStory();
  }
  try { await sbFetch('bach_statuses?id=eq.' + encodeURIComponent(delId), { method: 'DELETE' }); } catch (e) {}
}

async function publishStory() {
  const text = document.getElementById('story-text').value.trim();
  const fileInp = document.getElementById('story-file');
  const file = fileInp && fileInp.files ? fileInp.files[0] : null;
  if (!text && !file && !pendingStoryCircleBlob) return alert('Добавьте текст, фото, видео или запишите кружочек');

  const btn = document.querySelector('#story-modal .btn-primary');
  if (btn) { btn.disabled = true; btn.textContent = 'Публикуем...'; }

  try {
    let media = '';
    let mType = '';

    if (pendingStoryCircleBlob) {
      media = await uploadToStorage(pendingStoryCircleBlob, pendingStoryCircleExt || 'webm');
      mType = 'circle';
    } else if (file) {
      if (file.size > 40 * 1024 * 1024) throw new Error('Файл слишком большой (максимум 40 МБ)');
      if (file.type.startsWith('video/')) {
        const ext = (file.name.split('.').pop() || 'mp4').toLowerCase();
        media = await uploadToStorage(file, ext);
        mType = 'video';
      } else {
        const blob = await compressImageToBlob(file, 1080);
        media = await uploadToStorage(blob, 'jpg');
        mType = 'image';
      }
    }

    const st = {
      id: 'st_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      user_id: me.id, user_name: me.name, user_avatar: me.avatar || '',
      text, media, media_type: mType, created_at: Date.now()
    };
    statuses.unshift(st);
    saveCachedData();
    renderStories();
    closeModal('story-modal');
    document.getElementById('story-text').value = '';
    if (fileInp) fileInp.value = '';
    pendingStoryCircleBlob = null;
    const prev = document.getElementById('story-media-preview');
    if (prev) prev.textContent = '';
    await sbFetch('bach_statuses', { method: 'POST', body: JSON.stringify(st) });
  } catch (err) {
    alert('Не удалось опубликовать статус: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Опубликовать'; }
  }
}
// --- 5. СПИСОК ЧАТОВ БЕЗ МЕРЦАНИЯ ---
function togglePinChat(e, chatId) {
  e.stopPropagation();
  if (pinnedChatIds.includes(chatId)) pinnedChatIds = pinnedChatIds.filter(id => id !== chatId);
  else pinnedChatIds.unshift(chatId);
  localStorage.setItem('bach_pinned_chats', JSON.stringify(pinnedChatIds));
  renderChatList(true);
}

function markChatRead(chatId) {
  lastReadMap[chatId] = Date.now();
  localStorage.setItem('bach_last_read', JSON.stringify(lastReadMap));
}

function getAllChatItems(tabFilter = 'all', searchQ = '') {
  const q = searchQ.trim().toLowerCase();
  const isSecretMode = (q === 'secret');
  const isCustomFolder = tabFilter.startsWith('folder_');
  const activeFolderObj = isCustomFolder ? customFolders.find(f => 'folder_' + f.id === tabFilter) : null;
  const q10 = normPhone10(q);
  let items = [];

  if (!isSecretMode && (tabFilter === 'all' || tabFilter === 'private' || isCustomFolder)) {
    items.push({ id: 'ai_' + (me ? me.id : 'me'), type: 'ai', title: 'Bach AI', sub: 'Умный помощник • идеи, тексты и ответы', avatar: '🤖' });
    items.push({ id: 'saved_' + (me ? me.id : 'me'), type: 'saved', title: 'Избранное', sub: 'Личные заметки и медиа', avatar: '⭐' });
  }
  if (!isSecretMode) {
    channels.forEach(ch => {
      const isGroup = ch.id.startsWith('grp_');
      const owner = users.find(u => u.id === ch.owner_id);
      const isVipTop = Boolean(owner && owner.is_vip);
      if (tabFilter === 'all' || tabFilter === 'unread' || isCustomFolder || (isGroup && tabFilter === 'groups') || (!isGroup && tabFilter === 'channels')) {
        items.push({ id: ch.id, ownerId: ch.owner_id, isVipTop, type: isGroup ? 'group' : 'channel', title: ch.title, sub: ch.bio || (isGroup ? 'Группа • пишут все' : 'Канал • пишет автор'), avatar: isGroup ? '👥' : '📢' });
      }
    });
  }
  if (isSecretMode || tabFilter === 'all' || tabFilter === 'unread' || tabFilter === 'private' || isCustomFolder) {
    users.forEach(u => {
      if (!me || u.id === me.id || isUserBlocked(u.id)) return;
      const cid = getPrivateChatId(me.id, u.id);
      const isSec = secretChatIds.includes(cid);
      if (isSecretMode !== isSec) return;
      const hasMsgs = messages.some(m => m.chat_id === cid);
      const matchPhone = q10.length >= 4 && u.allow_phone !== false && (u.phone10 || normPhone10(u.phone)).includes(q10);
      const matchName = q && !isSecretMode && (u.name || '').toLowerCase().includes(q);
      const inFolder = activeFolderObj && Array.isArray(activeFolderObj.chatIds) && activeFolderObj.chatIds.includes(cid);
      if (isSecretMode || hasMsgs || matchPhone || matchName || inFolder) {
        items.push({ id: cid, peerId: u.id, isVip: Boolean(u.is_vip), type: 'private', title: (isSec ? '🕵️ ' : '') + u.name, sub: u.bio || u.phone || 'Участник Bach', avatar: u.avatar || (u.name || '🦋')[0], isImg: !!u.avatar });
      }
    });
  }
  if (isCustomFolder) {
    const allowedIds = (activeFolderObj && Array.isArray(activeFolderObj.chatIds)) ? activeFolderObj.chatIds : [];
    items = items.filter(it => allowedIds.includes(it.id));
  }
  if (tabFilter === 'unread' && !isSecretMode) {
    items = items.filter(it => {
      const readTs = lastReadMap[it.id] || 0;
      return messages.some(m => m.chat_id === it.id && !hiddenMsgIds.includes(m.id) && me && m.sender_id !== me.id && !(m.reactions && m.reactions._read) && (m.created_at || 0) > readTs);
    });
  }
  if (q && !isSecretMode) items = items.filter(it => it.title.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q) || q10.length >= 4);

  items.sort((a, b) => {
    const ap = pinnedChatIds.includes(a.id) ? 1 : 0, bp = pinnedChatIds.includes(b.id) ? 1 : 0;
    if (ap !== bp) return bp - ap;
    const al = messages.filter(m => m.chat_id === a.id).pop();
    const bl = messages.filter(m => m.chat_id === b.id).pop();
    return ((bl && bl.created_at) || 0) - ((al && al.created_at) || 0);
  });
  return items;
}

let lastChatListHash = '';
function renderChatList(force = false) {
  const q = document.getElementById('global-search').value;
  const items = getAllChatItems(activeTab, q);
  const hash = JSON.stringify(items.map(it => {
    const chatMsgs = messages.filter(m => m.chat_id === it.id && !hiddenMsgIds.includes(m.id));
    const last = chatMsgs[chatMsgs.length - 1];
    const readTs = lastReadMap[it.id] || 0;
    const unread = (currentChat && currentChat.id === it.id) ? 0 : chatMsgs.filter(m => me && m.sender_id !== me.id && !(m.reactions && m.reactions._read) && (m.created_at || 0) > readTs).length;
    return [it.id, it.title, pinnedChatIds.includes(it.id), last ? last.id : '', last ? last.text : '', unread];
  }));
  if (!force && hash === lastChatListHash) return;
  lastChatListHash = hash;

  const list = document.getElementById('chat-list');
  list.innerHTML = items.map(it => {
    const chatMsgs = messages.filter(m => m.chat_id === it.id && !hiddenMsgIds.includes(m.id));
    const lastMsg = chatMsgs[chatMsgs.length - 1];
    const readTs = lastReadMap[it.id] || 0;
    const unreadCount = (currentChat && currentChat.id === it.id) ? 0 : chatMsgs.filter(m => me && m.sender_id !== me.id && !(m.reactions && m.reactions._read) && (m.created_at || 0) > readTs).length;
    const isPinned = pinnedChatIds.includes(it.id);

    let preview = it.sub;
    if (lastMsg) {
      if (lastMsg.media_type === 'poll') preview = '📊 Опрос';
      else if (lastMsg.media_type === 'sticker') preview = '🦋 Стикер';
      else if (lastMsg.media_type === 'circle') preview = '🎥 Видеокружочек';
      else if (lastMsg.media_type === 'gift') preview = '🎁 Подарок';
      else if (lastMsg.media_type === 'ttt') preview = '❌⭕ Крестики-нолики';
      else if (lastMsg.media_type === 'audio') preview = '🎤 Голосовое';
      else if (lastMsg.media_type === 'video') preview = '🎬 Видео';
      else preview = lastMsg.text || (lastMsg.file_name ? '📎 ' + lastMsg.file_name : '🖼 Фото');
    }
    const avHtml = it.isImg ? `<img src="${it.avatar}" loading="lazy" decoding="async">` : esc(it.avatar);
    const badgeHtml = unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : '';
    const vipTag = it.isVip ? '<span class="vip-badge">👑 VIP</span>' : (it.isVipTop ? '<span class="vip-badge">👑 ТОП</span>' : '');
    const e2eeTag = isChatE2EE(it.id) ? '<span class="e2ee-pill">🔐 E2EE</span>' : '';
    return `<div class="chat-item" onclick='openChat(${JSON.stringify(it).replace(/'/g, "&#39;")})'><div class="chat-avatar">${avHtml}</div><div class="chat-info"><div class="chat-top"><div class="chat-title">${esc(it.title)}${vipTag}${e2eeTag}</div><div style="display:flex;align-items:center;gap:4px;"><span class="chat-time">${esc(lastMsg ? lastMsg.time : '')}</span><button class="pin-chat-btn ${isPinned ? 'pinned' : ''}" onclick='togglePinChat(event, ${JSON.stringify(it.id)})'>📌</button></div></div><div style="display:flex;justify-content:space-between;align-items:center;gap:6px;"><div class="chat-preview">${esc(preview)}</div>${badgeHtml}</div></div></div>`;
  }).join('');
}

// --- 6. ОТКРЫТИЕ И ЗАКРЫТИЕ ЧАТА ---
let subscribedChannelIds = JSON.parse(localStorage.getItem('bach_sub_channels') || '["ch_blog","ch_general"]');
let lastMsgsRenderKey = '';

function formatLastSeen(ts) {
  if (!ts) return 'был(а) недавно';
  const diff = Date.now() - Number(ts);
  if (diff < 90000) return '🟢 в сети';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `был(а) ${mins} мин. назад`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `был(а) ${hrs} ч. назад`;
  return 'был(а) недавно';
}

function getChannelSubCount(chId) {
  const base = (chId === 'ch_blog' || chId === 'ch_general') ? Math.max(users.length, 2) : 1;
  return base + (subscribedChannelIds.includes(chId) && base === 1 ? 1 : 0);
}

function updateChannelSubUI() {
  const btn = document.getElementById('btn-sub-channel');
  if (!btn) return;
  if (!currentChat || currentChat.type !== 'channel') { btn.classList.add('hidden'); return; }
  btn.classList.remove('hidden');
  const isSub = subscribedChannelIds.includes(currentChat.id);
  btn.textContent = isSub ? '✓ Подписан' : '➕ Подписаться';
  btn.className = isSub ? 'btn-secondary' : 'btn-primary';
  btn.style.cssText = 'width:auto;padding:7px 12px;font-size:12px;';
  document.getElementById('cv-sub').textContent = `👥 ${getChannelSubCount(currentChat.id)} подписчиков`;
}

function toggleChannelSubscribe() {
  if (!currentChat || currentChat.type !== 'channel') return;
  if (subscribedChannelIds.includes(currentChat.id)) {
    subscribedChannelIds = subscribedChannelIds.filter(id => id !== currentChat.id);
  } else {
    subscribedChannelIds.push(currentChat.id);
  }
  localStorage.setItem('bach_sub_channels', JSON.stringify(subscribedChannelIds));
  updateChannelSubUI();
  renderChatList(false);
}

function toggleChatSearch() {
  const bar = document.getElementById('chat-search-bar');
  const inp = document.getElementById('chat-search-input');
  bar.classList.toggle('hidden');
  inp.value = '';
  if (!bar.classList.contains('hidden')) inp.focus();
  else { lastMsgsRenderKey = ''; renderMessages(true); }
}

function openChat(chatObj) {
  currentChat = chatObj;
  lastMsgsRenderKey = '';
  markChatRead(chatObj.id);
  if (typeof cancelReply === 'function') cancelReply();
  document.getElementById('chat-search-bar').classList.add('hidden');
  document.getElementById('chat-search-input').value = '';

  const e2eeBadge = isChatE2EE(chatObj.id) ? '<span class="e2ee-pill">🔐 E2EE</span>' : '';
  const vipBadge = chatObj.isVip ? '<span class="vip-badge">👑 VIP</span>' : '';
  document.getElementById('cv-title').innerHTML = esc(chatObj.title) + vipBadge + e2eeBadge;

  if (chatObj.type === 'private' && chatObj.peerId) {
    const peer = users.find(u => u.id === chatObj.peerId);
    document.getElementById('cv-sub').textContent = formatLastSeen(peer && peer.updated_at);
  } else {
    document.getElementById('cv-sub').textContent = chatObj.sub;
  }

  document.getElementById('cv-avatar').innerHTML = chatObj.isImg ? `<img src="${chatObj.avatar}">` : esc(chatObj.avatar);
  document.getElementById('cv-call-actions').classList.toggle('hidden', chatObj.type !== 'private');

  const disBtn = document.getElementById('btn-disappear');
  if (disBtn) {
    disBtn.classList.toggle('hidden', chatObj.type !== 'private');
    if (typeof updateDisappearBtnUI === 'function') updateDisappearBtnUI();
  }
  const sumBtn = document.getElementById('btn-ai-summary');
  if (sumBtn) sumBtn.classList.toggle('hidden', chatObj.type !== 'group' && chatObj.type !== 'channel');

  updateChannelSubUI();
  document.getElementById('messages').className = localStorage.getItem('bach_wallpaper') || '';
  document.getElementById('chat-view').classList.remove('hidden');

  const isReadOnly = (chatObj.type === 'channel' && chatObj.ownerId && chatObj.ownerId !== 'system' && me && chatObj.ownerId !== me.id);
  document.querySelector('.composer').classList.toggle('hidden', isReadOnly);
  updateActionBtn();
  if (typeof updatePinnedBar === 'function') updatePinnedBar();
  document.getElementById('messages').innerHTML = '';
  renderMessages(true);
}

function closeChat() {
  currentChat = null;
  if (typeof cancelReply === 'function') cancelReply();
  if (isRecording) cancelVoiceRec();
  document.querySelectorAll('.video-circle').forEach(v => v.pause());
  document.getElementById('sticker-drawer').classList.add('hidden');
  document.getElementById('chat-view').classList.add('hidden');
  renderChatList(false);
}

function formatMsgDateLabel(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (msgDay === today) return 'Сегодня';
  if (msgDay === today - 86400000) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

async function markIncomingMessagesAsRead(list) {
  if (!me || !currentChat || currentChat.type !== 'private') return;
  const unread = list.filter(m => m.sender_id !== me.id && !(m.reactions && m.reactions._read));
  for (const m of unread) {
    const nextReacts = { ...(m.reactions || {}), _read: true };
    m.reactions = nextReacts;
    sbFetch('bach_messages?id=eq.' + encodeURIComponent(m.id), {
      method: 'PATCH', body: JSON.stringify({ reactions: nextReacts })
    }).catch(() => {});
  }
}
function buildSingleMessageHTML(m) {
  const isMe = me && m.sender_id === me.id;
  const isSticker = m.media_type === 'sticker';
  const isCircle = m.media_type === 'circle';
  const senderObj = users.find(u => u.id === m.sender_id);
  const senderCrown = (senderObj && senderObj.is_vip) ? ' 👑' : '';

  let mediaHtml = '';
  if (m.media && !isSticker) {
    if (isCircle) {
      mediaHtml = `<div class="circle-frame" onclick="toggleVideoCirclePlay(event, this)">
        <video class="video-circle" src="${m.media}#t=0.05" playsinline preload="metadata" onended="this.parentElement.querySelector('.circle-badge').textContent='▶️ Смотреть'"></video>
        <div class="circle-badge">▶️ Смотреть</div></div>`;
    } else if (m.media_type === 'image') {
      mediaHtml = `<img class="msg-media" src="${m.media}" loading="lazy" onclick="event.stopPropagation();openLightbox('${m.media}')">`;
    } else if (m.media_type === 'video') {
      mediaHtml = `<video class="msg-media" src="${m.media}" controls playsinline preload="none" onclick="event.stopPropagation()"></video>`;
    } else if (m.media_type === 'audio') {
      mediaHtml = `<div class="audio-wrap" onclick="event.stopPropagation()">
        <audio class="msg-audio" src="${m.media}" controls preload="none"></audio>
        <button class="speed-btn" onclick="cycleAudioSpeed(event, this)">1x</button></div>`;
    } else {
      mediaHtml = `<a class="msg-file" href="${m.media}" download="${esc(m.file_name || 'file')}" onclick="event.stopPropagation()">📎 ${esc(m.file_name || 'Скачать файл')}</a>`;
    }
  }

  const reacts = (m.media_type !== 'poll' && m.media_type !== 'ttt' && m.reactions && typeof m.reactions === 'object')
    ? Object.entries(m.reactions).filter(([k, c]) => k !== '_ttl' && k !== '_read' && Number(c) > 0) : [];
  const reactHtml = reacts.length
    ? `<div class="reactions-row">${reacts.map(([e, c]) => `<span class="reaction-pill" onclick='toggleReactionById(event, ${JSON.stringify(m.id)}, ${JSON.stringify(e)})'>${e} ${c}</span>`).join('')}</div>`
    : '';

  let rawText = m.text || '', quoteHtml = '';
  if (rawText.startsWith('↩️ ') && rawText.includes('\n')) {
    const lines = rawText.split('\n');
    const header = lines.shift().replace('↩️ ', '');
    rawText = lines.join('\n');
    quoteHtml = `<div class="reply-quote"><div class="reply-quote-author">${esc(header)}</div></div>`;
  }

  const textHtml = rawText.startsWith('📍 Геопозиция:')
    ? `<a href="${esc(rawText.split(' ').pop())}" target="_blank" onclick="event.stopPropagation()" style="color:#38bdf8;text-decoration:underline;font-weight:600;">📍 Открыть точку на карте</a>`
    : (rawText ? `<div>${esc(rawText)}</div>` : '');

  let specialHtml = '';
  if (m.media_type === 'ttt') {
    try {
      const g = JSON.parse(m.text || '{}');
      const board = g.board || ['','','','','','','','',''];
      const st = g.winner ? `🏆 Победитель: ${g.winner}` : (board.every(x => x) ? '🤝 Ничья!' : `Ход: ${g.turn || '❌'}`);
      specialHtml = `<div><div style="font-weight:700;font-size:13px;margin-bottom:4px;">❌⭕ Крестики-нолики • ${st}</div>
        <div class="ttt-grid">${board.map((c, idx) => `<button class="ttt-cell" onclick='playTicTacToeMove(event, ${JSON.stringify(m.id)}, ${idx})'>${esc(c)}</button>`).join('')}</div></div>`;
    } catch (e) {}
  } else if (m.media_type === 'gift') {
    specialHtml = `<div class="gift-card"><div style="font-size:40px;margin-bottom:4px;">${esc(m.file_name || '🎁')}</div><div style="font-weight:700;font-size:14px;">${esc(rawText)}</div></div>`;
  } else if (m.media_type === 'poll') {
    try {
      const pData = JSON.parse(m.text || '{}');
      const votes = (m.reactions && typeof m.reactions === 'object') ? m.reactions : {};
      specialHtml = `<div class="poll-card"><div class="poll-q">📊 ${esc(pData.q || 'Опрос')}</div>${(pData.opts || []).map((opt, idx) =>
        `<button class="poll-opt" onclick='votePoll(event, ${JSON.stringify(m.id)}, ${idx})'><span>${esc(opt)}</span><strong>${Number(votes['opt_' + idx] || 0)}</strong></button>`
      ).join('')}</div>`;
    } catch (e) {}
  }

  const viewsCount = currentChat.type === 'channel' ? Math.max(1, getChannelSubCount(currentChat.id)) : 0;
  const isRead = Boolean(m.reactions && m.reactions._read);
  const ticksHtml = currentChat.type === 'channel'
    ? `<span>👁 ${viewsCount}</span>`
    : (isMe ? (m._queued ? `<span title="В очереди">⏳</span>` : `<span class="msg-ticks ${isRead ? 'read' : ''}">${isRead ? '✓✓' : '✓'}</span>`) : '');

  let discussHtml = '';
  if (currentChat.type === 'channel') {
    const cmtCount = messages.filter(x => x.chat_id === 'cmt_' + m.id).length;
    discussHtml = `<button class="channel-discuss-btn" onclick='openPostComments(event, ${JSON.stringify(m.id)})'><span>💬 Обсудить (${cmtCount})</span><span>→</span></button>`;
  }

  const ttlBadge = ((m.reactions && m.reactions._ttl) || 0) ? `<span>⏱️</span>` : '';
  const encBadge = m._wasEncrypted ? `<span title="AES-GCM">🔐</span>` : '';
  const stickerHtml = m.media ? `<img class="custom-sticker-msg" src="${m.media}">` : `<img class="sticker-anim-msg" src="${getAnimStickerUrl(m.text)}">`;
  const bodyHtml = specialHtml || (isSticker ? stickerHtml : (isCircle ? '' : textHtml));

  return `<div class="msg-sender">${esc(m.sender_name || 'Участник')}${senderCrown}</div>
    ${quoteHtml}${bodyHtml}${mediaHtml}${reactHtml}${discussHtml}
    <div class="msg-meta">${encBadge}${ttlBadge}${m.edited ? '<span>изм.</span>' : ''}<span>${esc(m.time || '')}</span>${ticksHtml}</div>`;
}
function renderMessages(forceScroll = false) {
  if (!currentChat) return;
  markChatRead(currentChat.id);
  const box = document.getElementById('messages');
  const searchQ = (document.getElementById('chat-search-input').value || '').trim().toLowerCase();
  const list = messages.filter(m =>
    m.chat_id === currentChat.id &&
    !hiddenMsgIds.includes(m.id) &&
    (!searchQ || (m.text || '').toLowerCase().includes(searchQ))
  );
  markIncomingMessagesAsRead(list);

  const renderKey = currentChat.id + '|' + searchQ + '|' + JSON.stringify(
    list.map(m => [m.id, m.text, m.media, m.edited, m.reactions, m._queued])
  );
  if (renderKey === lastMsgsRenderKey && !forceScroll) return;

  const wasAtBottom = forceScroll || (box.scrollHeight - box.scrollTop - box.clientHeight) < 120;
  const prevTop = box.scrollTop;
  const prevHeight = box.scrollHeight;
  lastMsgsRenderKey = renderKey;

  const validIds = new Set(list.map(m => m.id));
  Array.from(box.querySelectorAll('.msg[data-mid]')).forEach(el => {
    if (!validIds.has(el.getAttribute('data-mid'))) el.remove();
  });
  box.querySelectorAll('.date-divider').forEach(el => el.remove());

  let lastDateStr = '';
  list.forEach(m => {
    const dateLabel = formatMsgDateLabel(m.created_at);
    if (dateLabel && dateLabel !== lastDateStr) {
      lastDateStr = dateLabel;
      const divEl = document.createElement('div');
      divEl.className = 'date-divider';
      divEl.textContent = dateLabel;
      box.appendChild(divEl);
    }

    const msgKey = JSON.stringify([m.text, m.media, m.edited, m.reactions, m._queued]);
    let el = document.getElementById('msg-el-' + m.id);
    if (!el) {
      const isMe = me && m.sender_id === me.id;
      const isSticker = m.media_type === 'sticker';
      const isCircle = m.media_type === 'circle';
      el = document.createElement('div');
      el.id = 'msg-el-' + m.id;
      el.setAttribute('data-mid', m.id);
      el.setAttribute('data-key', msgKey);
      el.className = `msg ${isMe ? 'me' : ''} ${isSticker ? 'sticker-msg' : ''} ${isCircle ? 'circle-msg' : ''}`;
      el.onclick = () => openMsgActions(m.id);
      el.ondblclick = (e) => quickHeart(e, m.id);
      el.innerHTML = buildSingleMessageHTML(m);
      box.appendChild(el);
    } else {
      if (el.getAttribute('data-key') !== msgKey) {
        el.setAttribute('data-key', msgKey);
        el.innerHTML = buildSingleMessageHTML(m);
      }
      box.appendChild(el);
    }
  });

  if (wasAtBottom) {
    box.scrollTop = box.scrollHeight;
  } else {
    box.scrollTop = prevTop + (box.scrollHeight - prevHeight);
  }
}
// --- 7. ОТПРАВКА СООБЩЕНИЙ, ОТВЕТЫ И ПЕРЕСЫЛКА ---
let replyingToMsg = null;
let forwardingMsgObj = null;
let lastTypingSent = 0;

function onComposerInput() {
  updateActionBtn();
  if (!currentChat || !realtimeChannel || !realtimeReady || !me) return;
  if (Date.now() - lastTypingSent > 2000) {
    lastTypingSent = Date.now();
    sendTypingStatus('text');
  }
}

function scheduleCurrentText() {
  const inp = document.getElementById('msg-input');
  const text = inp.value.trim();
  if (!text || !currentChat) return;
  const minsStr = prompt('Через сколько минут отправить сообщение? (например: 1, 5, 30):', '1');
  if (!minsStr) return;
  const mins = Math.max(0.1, Number(minsStr) || 1);
  const targetChat = { ...currentChat };
  inp.value = '';
  updateActionBtn();
  alert(`⏰ Сообщение запланировано и отправится через ${mins} мин.`);
  setTimeout(async () => {
    const prev = currentChat;
    currentChat = targetChat;
    await pushMessage({ text });
    currentChat = prev;
  }, Math.round(mins * 60000));
}

async function sendText() {
  const inp = document.getElementById('msg-input');
  const text = inp.value.trim();
  if (!text || !currentChat) return;
  inp.value = '';
  updateActionBtn();
  await pushMessage({ text });
}

async function sendSticker(stickerId) {
  if (!currentChat) return;
  document.getElementById('sticker-drawer').classList.add('hidden');
  await pushMessage({ text: stickerId, media_type: 'sticker' });
}

function startReplyMsg() {
  if (!selectedMsg) return;
  replyingToMsg = selectedMsg;
  closeModal('msg-modal');
  document.getElementById('reply-bar-name').textContent = 'Ответ: ' + (replyingToMsg.sender_name || 'Участник');
  const preview = replyingToMsg.media_type === 'sticker' ? '🦋 Стикер'
    : (replyingToMsg.media_type === 'circle' ? '🎥 Видеокружочек' : (replyingToMsg.text || '📎 Вложение'));
  document.getElementById('reply-bar-text').textContent = preview;
  document.getElementById('reply-bar').classList.remove('hidden');
  document.getElementById('msg-input').focus();
}

function cancelReply() {
  replyingToMsg = null;
  const bar = document.getElementById('reply-bar');
  if (bar) bar.classList.add('hidden');
}

function forwardSelectedMsg() {
  if (!selectedMsg) return;
  forwardingMsgObj = selectedMsg;
  closeModal('msg-modal');
  const targets = [];
  if (me) targets.push({ id: 'saved_' + me.id, title: '⭐ Избранное' });
  channels.forEach(c => targets.push({ id: c.id, title: (c.id.startsWith('grp_') ? '👥 ' : '📢 ') + c.title }));
  users.forEach(u => {
    if (me && u.id !== me.id && !isUserBlocked(u.id)) {
      targets.push({ id: getPrivateChatId(me.id, u.id), title: '👤 ' + u.name });
    }
  });
  const box = document.getElementById('forward-targets-list');
  box.innerHTML = targets.map(t =>
    `<div class="user-row"><div style="font-weight:600;">${esc(t.title)}</div>
    <button class="btn-primary" style="width:auto;padding:7px 14px;" onclick='confirmForwardTo(${JSON.stringify(t.id)}, ${JSON.stringify(t.title)})'>Отправить</button></div>`
  ).join('');
  openModal('forward-modal');
}

async function confirmForwardTo(targetChatId, targetTitle) {
  if (!forwardingMsgObj) return;
  const mFwd = forwardingMsgObj;
  forwardingMsgObj = null;
  closeModal('forward-modal');
  const now = new Date();
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const isSpecial = ['sticker', 'poll', 'circle', 'ttt'].includes(mFwd.media_type);
  const fwdText = isSpecial ? mFwd.text : (`↪️ Переслано от ${mFwd.sender_name || 'Участника'}:\n` + (mFwd.text || ''));
  const useEnc = isChatE2EE(targetChatId) && fwdText && !mFwd.media_type;
  const cloudFwdText = useEnc ? await encryptE2EEText(targetChatId, fwdText) : fwdText;
  const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  const localMsg = {
    id: msgId, chat_id: targetChatId, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
    text: fwdText, media: mFwd.media || '', media_type: mFwd.media_type || '', file_name: mFwd.file_name || '',
    time, edited: false, reactions: {}, created_at: Date.now(), _wasEncrypted: useEnc
  };
  const cloudMsg = { ...localMsg, text: cloudFwdText };
  delete cloudMsg._wasEncrypted;

  knownMsgIds.add(msgId);
  messages.push(localMsg);
  saveCachedData();
  renderChatList(false);
  if (currentChat && currentChat.id === targetChatId) renderMessages(true);

  try {
    if (!navigator.onLine) throw new Error('offline');
    await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(cloudMsg) });
  } catch (e) {
    localMsg._queued = true;
    await enqueueOfflineMessage(cloudMsg, null);
    if (currentChat && currentChat.id === targetChatId) renderMessages(true);
  }
  alert('Переслано в «' + targetTitle.replace(/^[^\s]+\s/, '') + '» ✅');
}
async function pushMessage(payload) {
  const now = new Date();
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  let finalText = payload.text || '';

  if (replyingToMsg && !['sticker', 'poll', 'call_signal', 'circle', 'ttt'].includes(payload.media_type)) {
    const snip = (replyingToMsg.text || '📎 Вложение').slice(0, 45);
    finalText = `↩️ ${replyingToMsg.sender_name || 'Участник'}: ${snip}\n${finalText}`;
    cancelReply();
  }

  const ttlMs = (currentChat.type === 'private' && payload.media_type !== 'call_signal') ? getChatTtl(currentChat.id) : 0;
  const ttlExp = ttlMs > 0 ? (Date.now() + ttlMs) : 0;
  const canEncrypt = (currentChat.type === 'private' && isChatE2EE(currentChat.id) && finalText && !payload.media_type);
  const encryptedText = canEncrypt ? await encryptE2EEText(currentChat.id, finalText) : finalText;
  const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  const localMsg = {
    id: msgId, chat_id: currentChat.id, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
    text: finalText, media: payload.media || '', media_type: payload.media_type || '', file_name: payload.file_name || '',
    time, edited: false, reactions: ttlExp ? { _ttl: ttlExp } : {}, created_at: Date.now(), _wasEncrypted: canEncrypt
  };
  const cloudMsg = { ...localMsg, text: encryptedText };
  delete cloudMsg._wasEncrypted;

  knownMsgIds.add(msgId);
  if (payload.media_type !== 'call_signal') {
    messages.push(localMsg);
    saveCachedData();
    renderMessages(true);
    playSendSound();
  }

      if (currentChat.type === 'ai' && payload.text) {
    const aiChatId = currentChat.id;
    const subEl = document.getElementById('cv-sub');
    if (subEl) { subEl.textContent = '🤖 Bach AI думает...'; subEl.style.color = '#f472b6'; }

    // Сохраняем ваше сообщение в базу, чтобы оно никогда не исчезало
    sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(cloudMsg) }).catch(() => {});

    const history = messages
      .filter(m => m.chat_id === aiChatId && m.text)
      .slice(-8)
      .map(m => ({ role: m.sender_id === 'bach_ai' ? 'assistant' : 'user', content: m.text }));

    try {
      const res = await fetch(SB_URL + '/functions/v1/bach-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY, 'Authorization': 'Bearer ' + getAuthToken() },
        body: JSON.stringify({ history })
      });
      const data = await res.json();
      const replyText = (data && data.reply) ? data.reply : generateBachAiReply(payload.text);
      const nowR = new Date();
      const timeR = String(nowR.getHours()).padStart(2, '0') + ':' + String(nowR.getMinutes()).padStart(2, '0');
      const aiMsgId = 'ai_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);

      const aiMsg = {
        id: aiMsgId, chat_id: aiChatId, sender_id: 'bach_ai', sender_name: 'Bach AI 🤖',
        sender_avatar: '', text: replyText, media: '', media_type: '',
        file_name: '', time: timeR, edited: false, reactions: {}, created_at: Date.now()
      };
      knownMsgIds.add(aiMsgId);
      messages.push(aiMsg);
      saveCachedData();
      if (currentChat && currentChat.id === aiChatId) renderMessages(true);
      playMsgSound();
      // Сохраняем ответ ИИ в базу
      sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(aiMsg) }).catch(() => {});
    } catch (e) {
      const fallbackMsg = {
        id: 'ai_' + Date.now(), chat_id: aiChatId, sender_id: 'bach_ai', sender_name: 'Bach AI 🤖',
        sender_avatar: '', text: generateBachAiReply(payload.text), media: '', media_type: '',
        file_name: '', time, edited: false, reactions: {}, created_at: Date.now()
      };
      knownMsgIds.add(fallbackMsg.id);
      messages.push(fallbackMsg);
      saveCachedData();
      if (currentChat && currentChat.id === aiChatId) renderMessages(true);
      sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(fallbackMsg) }).catch(() => {});
    } finally {
      if (subEl && currentChat && currentChat.id === aiChatId) {
        subEl.style.color = '';
        subEl.textContent = currentChat.sub;
      }
    }
    return;
  }

  const pushBody = payload.media_type === 'sticker' ? '🦋 Стикер'
    : (payload.media_type === 'circle' ? '🎥 Видеокружочек' : (canEncrypt ? '🔐 Зашифрованное сообщение' : (payload.text || '📎 Вложение')));
  const pushMeta = (payload.media_type !== 'call_signal' && currentChat && currentChat.type === 'private' && currentChat.peerId)
    ? { peerId: currentChat.peerId, title: me.name || 'Bach', body: pushBody, chatId: currentChat.id } : null;

  try {
    if (!navigator.onLine) throw new Error('offline');
    await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(cloudMsg) });
    if (pushMeta) sendBackgroundPush(pushMeta.peerId, pushMeta.title, pushMeta.body, false, pushMeta.chatId);
  } catch (e) {
    if (payload.media_type !== 'call_signal') {
      localMsg._queued = true;
      await enqueueOfflineMessage(cloudMsg, pushMeta);
      renderMessages(true);
    }
  }
}

// --- 8. ДЕЙСТВИЯ С СООБЩЕНИЯМИ, РЕАКЦИИ, ИГРЫ И ОПРОСЫ ---
let myReactedMap = JSON.parse(localStorage.getItem('bach_my_reacted') || '{}');

function openMsgActions(msgId) {
  selectedMsg = messages.find(m => m.id === msgId);
  if (!selectedMsg) return;
  const isMine = me && selectedMsg.sender_id === me.id;
  const canEdit = isMine && selectedMsg.text && !['sticker', 'poll', 'circle', 'ttt'].includes(selectedMsg.media_type);
  document.getElementById('btn-edit-msg').style.display = canEdit ? 'block' : 'none';
  document.getElementById('btn-del-all').style.display = isMine ? 'block' : 'none';
  openModal('msg-modal');
}

async function toggleReactionById(e, msgId, emoji) {
  if (e) e.stopPropagation();
  const msg = messages.find(m => m.id === msgId);
  if (!msg || msg.media_type === 'poll' || msg.media_type === 'ttt') return;
  const key = msgId + '_' + emoji;
  const r = { ...(msg.reactions || {}) };
  if (myReactedMap[key]) {
    r[emoji] = Math.max(0, (r[emoji] || 1) - 1);
    if (!r[emoji]) delete r[emoji];
    delete myReactedMap[key];
  } else {
    r[emoji] = (r[emoji] || 0) + 1;
    myReactedMap[key] = true;
  }
  localStorage.setItem('bach_my_reacted', JSON.stringify(myReactedMap));
  msg.reactions = r;
  saveCachedData();
  renderMessages(false);
  await sbFetch('bach_messages?id=eq.' + encodeURIComponent(msgId), { method: 'PATCH', body: JSON.stringify({ reactions: r }) });
}

function quickHeart(e, msgId) { if (e) e.stopPropagation(); toggleReactionById(null, msgId, '❤️'); }
async function reactMsg(emoji) { if (!selectedMsg) return; const id = selectedMsg.id; closeModal('msg-modal'); await toggleReactionById(null, id, emoji); }

async function editSelectedMsg() {
  if (!selectedMsg) return;
  const next = prompt('Изменить сообщение:', selectedMsg.text);
  if (next === null || !next.trim()) return;
  const plainNext = next.trim();
  const useEnc = currentChat && currentChat.type === 'private' && isChatE2EE(selectedMsg.chat_id);
  const cloudNext = useEnc ? await encryptE2EEText(selectedMsg.chat_id, plainNext) : plainNext;
  selectedMsg.text = plainNext;
  selectedMsg.edited = true;
  selectedMsg._wasEncrypted = useEnc;
  saveCachedData();
  closeModal('msg-modal');
  renderMessages(false);
  await sbFetch('bach_messages?id=eq.' + encodeURIComponent(selectedMsg.id), {
    method: 'PATCH', body: JSON.stringify({ text: cloudNext, edited: true })
  });
}

function deleteForMe() {
  if (!selectedMsg) return;
  hiddenMsgIds.push(selectedMsg.id);
  localStorage.setItem('bach_hidden_msgs', JSON.stringify(hiddenMsgIds));
  closeModal('msg-modal');
  renderMessages(false);
}

async function deleteForAll() {
  if (!selectedMsg) return;
  const delId = selectedMsg.id;
  messages = messages.filter(m => m.id !== delId);
  saveCachedData();
  closeModal('msg-modal');
  renderMessages(false);
  await sbFetch('bach_messages?id=eq.' + encodeURIComponent(delId), { method: 'DELETE' });
}

function pinSelectedMsg() {
  if (!selectedMsg || !currentChat) return;
  const label = selectedMsg.media_type === 'sticker' ? '🦋 Стикер' : (selectedMsg.text || '📎 Вложение');
  localStorage.setItem('bach_pin_' + currentChat.id, JSON.stringify({ id: selectedMsg.id, text: label }));
  closeModal('msg-modal');
  updatePinnedBar();
}

function unpinMsg() { if (!currentChat) return; localStorage.removeItem('bach_pin_' + currentChat.id); updatePinnedBar(); }

function scrollToPinnedMsg() {
  if (!currentChat) return;
  try {
    const data = JSON.parse(localStorage.getItem('bach_pin_' + currentChat.id) || 'null');
    if (data && data.id) {
      const el = document.getElementById('msg-el-' + data.id);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.style.outline = '2px solid #ec4899'; setTimeout(() => { el.style.outline = ''; }, 1500); }
    }
  } catch (e) {}
}

function updatePinnedBar() {
  if (!currentChat) return;
  const raw = localStorage.getItem('bach_pin_' + currentChat.id);
  const bar = document.getElementById('pinned-bar');
  if (raw) {
    let txt = raw;
    try { const parsed = JSON.parse(raw); if (parsed && parsed.text) txt = parsed.text; } catch (e) {}
    document.getElementById('pinned-text').textContent = '📌 ' + txt;
    bar.classList.remove('hidden');
  } else bar.classList.add('hidden');
}

async function startTicTacToeGame() {
  if (!currentChat) return;
  closeModal('games-modal');
  await pushMessage({ text: JSON.stringify({ board: ['','','','','','','','',''], turn: '❌', winner: '' }), media_type: 'ttt' });
}

async function playTicTacToeMove(e, msgId, cellIdx) {
  e.stopPropagation();
  const msg = messages.find(m => m.id === msgId);
  if (!msg) return;
  try {
    const g = JSON.parse(msg.text || '{}');
    if (g.winner || g.board[cellIdx]) return;
    g.board[cellIdx] = g.turn;
    const wins = ['012', '345', '678', '036', '147', '258', '048', '246'];
    for (const line of wins) {
      const a = g.board[Number(line[0])], b = g.board[Number(line[1])], c = g.board[Number(line[2])];
      if (a && a === b && b === c) g.winner = a;
    }
    g.turn = g.turn === '❌' ? '⭕' : '❌';
    msg.text = JSON.stringify(g);
    saveCachedData();
    renderMessages(false);
    await sbFetch('bach_messages?id=eq.' + encodeURIComponent(msgId), { method: 'PATCH', body: JSON.stringify({ text: msg.text }) });
  } catch (err) {}
}

async function rollDiceInChat() {
  if (!currentChat) return;
  closeModal('games-modal');
  const num = Math.floor(Math.random() * 6) + 1;
  await pushMessage({ text: `🎲 Бросил(а) кубик: выпало число ${num}!` });
}

function sendMyLocation() {
  closeModal('games-modal');
  if (!currentChat || !navigator.geolocation) return alert('Геолокация не поддерживается.');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const lat = pos.coords.latitude.toFixed(6), lon = pos.coords.longitude.toFixed(6);
    await pushMessage({ text: '📍 Геопозиция: https://' + 'yandex.ru' + `/maps/?pt=${lon},${lat}&z=16&l=map` });
  }, () => alert('Разрешите доступ к геолокации в настройках телефона.'));
}

async function sendPoll() {
  const q = document.getElementById('poll-question').value.trim();
  const o1 = document.getElementById('poll-opt-1').value.trim();
  const o2 = document.getElementById('poll-opt-2').value.trim();
  const o3 = document.getElementById('poll-opt-3').value.trim();
  if (!q || !o1 || !o2) return alert('Введите вопрос и минимум 2 варианта ответа');
  const opts = o3 ? [o1, o2, o3] : [o1, o2];
  document.getElementById('poll-question').value = '';
  document.getElementById('poll-opt-1').value = '';
  document.getElementById('poll-opt-2').value = '';
  document.getElementById('poll-opt-3').value = '';
  closeModal('poll-modal');
  await pushMessage({ text: JSON.stringify({ q, opts }), media_type: 'poll' });
}

async function votePoll(e, msgId, optIdx) {
  e.stopPropagation();
  const msg = messages.find(m => m.id === msgId);
  if (!msg) return;
  const r = { ...(msg.reactions || {}) };
  r['opt_' + optIdx] = Number(r['opt_' + optIdx] || 0) + 1;
  msg.reactions = r;
  saveCachedData();
  renderMessages(false);
  await sbFetch('bach_messages?id=eq.' + encodeURIComponent(msgId), { method: 'PATCH', body: JSON.stringify({ reactions: r }) });
}
// --- 9. КОММЕНТАРИИ, ПОДАРКИ И BACH AI ---
let currentCommentsPostId = null;

function openPostComments(e, postId) {
  if (e) e.stopPropagation();
  currentCommentsPostId = postId;
  renderCommentsList();
  openModal('comments-modal');
}

function renderCommentsList() {
  if (!currentCommentsPostId) return;
  const box = document.getElementById('comments-list');
  const list = messages.filter(m => m.chat_id === 'cmt_' + currentCommentsPostId);
  if (!list.length) {
    box.innerHTML = '<p style="text-align:center;color:var(--muted);font-size:13px;padding:20px;">Пока нет комментариев. Будьте первым!</p>';
    return;
  }
  box.innerHTML = list.map(c =>
    `<div style="background:var(--panel2);padding:10px 12px;border-radius:14px;">
      <div style="font-size:11px;font-weight:700;color:#f472b6;margin-bottom:2px;">${esc(c.sender_name || 'Участник')} • ${esc(c.time || '')}</div>
      <div style="font-size:13px;">${esc(c.text || '')}</div></div>`
  ).join('');
  box.scrollTop = box.scrollHeight;
}

async function sendPostComment() {
  const inp = document.getElementById('comment-input');
  const text = inp.value.trim();
  if (!text || !currentCommentsPostId || !me) return;
  inp.value = '';
  const now = new Date();
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const cmt = {
    id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    chat_id: 'cmt_' + currentCommentsPostId, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
    text, media: '', media_type: '', file_name: '', time, edited: false, reactions: {}, created_at: Date.now()
  };
  knownMsgIds.add(cmt.id);
  messages.push(cmt);
  saveCachedData();
  renderCommentsList();
  if (currentChat) renderMessages(false);
  await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(cmt) });
}

async function sendGiftToPeer(giftTitle, giftEmoji) {
  if (!currentChat || currentChat.type !== 'private') return;
  closeModal('gift-modal');
  await pushMessage({ text: `${me.name} подарил(а) вам: ${giftTitle}`, media_type: 'gift', file_name: giftEmoji });
}

function giftVipToPeer() {
  if (!currentChat || currentChat.type !== 'private' || !currentChat.peerId) return;
  closeModal('gift-modal');
  const url = 'https://' + 'yoomoney.ru' + '/quickpay/confirm.xml?receiver=4100119700670863&quickpay-form=shop&targets=' +
    encodeURIComponent('Подарок Bach VIP') + '&paymentType=AC&sum=199&label=' + encodeURIComponent(currentChat.peerId);
  window.open(url, '_blank');
}

function summarizeChatAI() {
  if (!currentChat) return;
  const list = messages.filter(m => m.chat_id === currentChat.id && !hiddenMsgIds.includes(m.id)).slice(-15);
  if (!list.length) return alert('В этом чате пока нечего пересказывать.');
  const lines = list.filter(m => m.text && !m.media_type).slice(-5).map(m => `• ${m.sender_name}: ${m.text.slice(0, 60)}`);
  alert('✨ Краткая суть последних сообщений:\n\n' + (lines.length ? lines.join('\n') : 'Участники обменивались медиа и стикерами.'));
}

function generateBachAiReply(userText) {
  const q = userText.toLowerCase();
  if (q.includes('поздрав') || q.includes('рождения')) {
    return '🎉 Вот тёплое поздравление:\n«С днём рождения! Пусть каждый день приносит яркие эмоции, вдохновение и рядом всегда будут близкие люди! 🦋✨»';
  }
  if (q.includes('иде') || q.includes('пост') || q.includes('канал')) {
    return '💡 3 идеи для поста:\n1. «Мой главный инсайт недели»\n2. Опрос для подписчиков\n3. Закулисье дня с видеокружочком 🎥';
  }
  if (q.includes('привет') || q.includes('как дела')) {
    return 'Привет! 🦋 Я Bach AI — твой встроенный помощник. Напиши мне: «придумай поздравление» или «идеи для поста»!';
  }
  return `🤖 Bach AI принял запрос: «${userText}».\n\nПопробуйте записать плавный видеокружочек 🎥 или сыграть с другом в крестики-нолики 🎮 прямо в чате!`;
}

// --- 10. ИСЧЕЗАЮЩИЕ СООБЩЕНИЯ И ЭКСПОРТ ---
const TTL_STEPS = new Array(0, 15000, 60000, 3600000);
const TTL_LABELS = { 0: '⏱️', 15000: '⏱️ 15с', 60000: '⏱️ 1м', 3600000: '⏱️ 1ч' };
function getChatTtl(chatId) { return Number(localStorage.getItem('bach_ttl_' + chatId) || 0); }

function updateDisappearBtnUI() {
  const btn = document.getElementById('btn-disappear');
  if (!btn || !currentChat) return;
  const cur = getChatTtl(currentChat.id);
  btn.textContent = TTL_LABELS[cur] || '⏱️';
  btn.style.borderColor = cur > 0 ? '#ec4899' : '';
}

function cycleDisappearTimer() {
  if (!currentChat) return;
  const cur = getChatTtl(currentChat.id);
  const next = TTL_STEPS[(TTL_STEPS.indexOf(cur) + 1) % TTL_STEPS.length];
  localStorage.setItem('bach_ttl_' + currentChat.id, String(next));
  updateDisappearBtnUI();
  const names = { 0: 'Выключено', 15000: '15 секунд', 60000: '1 минуту', 3600000: '1 час' };
  alert('⏱️ Таймер исчезающих сообщений: ' + names[next]);
}

function exportCurrentChatTxt() {
  if (!currentChat) return;
  const list = messages.filter(m => m.chat_id === currentChat.id && !hiddenMsgIds.includes(m.id));
  if (!list.length) return alert('В этом чате пока нет сообщений для экспорта.');
  const lines = [`Экспорт чата «${currentChat.title}» из Bach Messenger`, '----------------------------------------', ''];
  list.forEach(m => {
    const body = m.media_type === 'circle' ? '[Видеокружочек]' : (m.text || '[Медиа]');
    lines.push(`[${m.time || ''}] ${m.sender_name || 'Участник'}: ${body}`);
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
  a.download = `Bach_${currentChat.title.replace(/[^a-zA-Zа-яА-Я0-9_-]/g, '_')}.txt`;
  a.click();
}
// --- 11. ПРОФИЛИ, ЧЁРНЫЙ СПИСОК И ПОИСК ЛЮДЕЙ ---
function toggleSecretChat() {
  if (!currentChat || currentChat.type !== 'private') return;
  if (secretChatIds.includes(currentChat.id)) {
    secretChatIds = secretChatIds.filter(id => id !== currentChat.id);
    alert('🔓 Чат возвращён в общий список.');
  } else {
    secretChatIds.push(currentChat.id);
    closeChat();
    alert('🕵️ Чат скрыт! Введите слово secret в поиске, чтобы открыть его.');
  }
  localStorage.setItem('bach_secret_chats', JSON.stringify(secretChatIds));
  renderChatList(true);
}

function blockCurrentPeer() {
  if (!currentChat || currentChat.type !== 'private' || !currentChat.peerId) return;
  if (!confirm(`Добавить «${currentChat.title}» в чёрный список?`)) return;
  if (!blockedUserIds.includes(currentChat.peerId)) {
    blockedUserIds.push(currentChat.peerId);
    localStorage.setItem('bach_blocked_users', JSON.stringify(blockedUserIds));
  }
  closeChat();
  alert('Пользователь заблокирован 🚫');
}

function unblockUser(uid) {
  blockedUserIds = blockedUserIds.filter(id => id !== uid);
  localStorage.setItem('bach_blocked_users', JSON.stringify(blockedUserIds));
  const blEl = document.getElementById('bl-count');
  if (blEl) blEl.textContent = blockedUserIds.length;
  openBlacklistModal();
  renderChatList(true);
}

function openBlacklistModal() {
  const box = document.getElementById('blacklist-items');
  if (!blockedUserIds.length) {
    box.innerHTML = '<p style="text-align:center;color:var(--muted);font-size:13px;padding:16px;">Чёрный список пуст</p>';
  } else {
    box.innerHTML = blockedUserIds.map(uid => {
      const u = users.find(x => x.id === uid);
      const name = u ? u.name : ('Пользователь ' + uid.slice(0, 6));
      return `<div class="user-row"><div><div style="font-weight:600;">${esc(name)}</div></div>
        <button class="btn-secondary" style="padding:6px 12px;font-size:12px;" onclick="unblockUser('${uid}')">Разблокировать</button></div>`;
    }).join('');
  }
  openModal('blacklist-modal');
}

function clearCurrentChatHistory() {
  if (!currentChat || !confirm('Скрыть все сообщения в этом чате у себя?')) return;
  const ids = messages.filter(m => m.chat_id === currentChat.id).map(m => m.id);
  hiddenMsgIds = Array.from(new Set(hiddenMsgIds.concat(ids)));
  localStorage.setItem('bach_hidden_msgs', JSON.stringify(hiddenMsgIds));
  closeModal('community-info-modal');
  lastMsgsRenderKey = '';
  renderMessages(true);
  renderChatList(true);
}

async function deleteCurrentCommunity() {
  if (!currentChat || !['group', 'channel'].includes(currentChat.type)) return;
  if (!confirm(`Удалить «${currentChat.title}» для всех?`)) return;
  const delId = currentChat.id;
  channels = channels.filter(c => c.id !== delId);
  saveCachedData();
  closeModal('community-info-modal');
  closeChat();
  try { await sbFetch('bach_channels?id=eq.' + encodeURIComponent(delId), { method: 'DELETE' }); } catch (e) {}
}

function openPeerProfile() {
  if (!currentChat || ['ai', 'saved'].includes(currentChat.type)) return;
  if (['group', 'channel'].includes(currentChat.type)) {
    const isGrp = currentChat.type === 'group';
    document.getElementById('ci-head').textContent = isGrp ? 'О группе' : 'О канале';
    document.getElementById('ci-avatar').textContent = isGrp ? '👥' : '📢';
    document.getElementById('ci-title').textContent = currentChat.title;
    document.getElementById('ci-meta').textContent = isGrp ? 'Групповой чат Bach' : `👥 ${getChannelSubCount(currentChat.id)} подписчиков`;
    document.getElementById('ci-bio').textContent = currentChat.sub || '—';
    renderFolderChipsInProfile('ci-folders-list', currentChat.id);
    const isOwner = me && currentChat.ownerId === me.id;
    document.getElementById('ci-delete-btn').classList.toggle('hidden', !isOwner);
    openModal('community-info-modal');
    return;
  }
  const peer = users.find(u => u.id === currentChat.peerId);
  const name = (peer && peer.name) || currentChat.title;
  const av = (peer && peer.avatar) || (currentChat.isImg ? currentChat.avatar : '');
  document.getElementById('pp-avatar').innerHTML = av ? `<img src="${av}">` : esc((name || '🦋')[0]);
  document.getElementById('pp-name').innerHTML = esc(name) + ((peer && peer.is_vip) ? '<span class="vip-badge">👑 VIP</span>' : '');
  document.getElementById('pp-status').textContent = formatLastSeen(peer && peer.updated_at);
  document.getElementById('pp-bio').textContent = (peer && peer.bio) || 'На связи в Bach 🦋';
  renderFolderChipsInProfile('pp-folders-list', currentChat.id);
  const phoneBox = document.getElementById('pp-phone-box');
  if (peer && peer.allow_phone !== false && peer.phone) {
    document.getElementById('pp-phone').textContent = peer.phone;
    phoneBox.classList.remove('hidden');
  } else phoneBox.classList.add('hidden');
  openModal('peer-profile-modal');
}

function openNewChatModal() { document.getElementById('modal-user-search').value = ''; openModal('newchat-modal'); loadAllData(); renderDirectory(); }

async function importPhonebook() {
  if ('contacts' in navigator && 'ContactsManager' in window) {
    try {
      const picked = await navigator.contacts.select(['name', 'tel'], { multiple: true });
      picked.forEach(c => {
        const tel = (c.tel && c.tel[0]) || '';
        if (tel) phonebookContacts.push({ name: (c.name && c.name[0]) || 'Контакт', phone: tel, phone10: normPhone10(tel) });
      });
      localStorage.setItem('bach_pb', JSON.stringify(phonebookContacts));
      renderDirectory();
    } catch (e) {}
  } else {
    const manual = prompt('Введите имя и номер (например: Анна +79001234567):');
    if (manual) {
      phonebookContacts.push({ name: manual.replace(/[+0-9\s()-]/g, '').trim() || 'Контакт', phone: manual, phone10: normPhone10(manual) });
      localStorage.setItem('bach_pb', JSON.stringify(phonebookContacts));
      renderDirectory();
    }
  }
}

function renderDirectory() {
  const q = document.getElementById('modal-user-search').value.trim().toLowerCase();
  const q10 = normPhone10(q);
  const box = document.getElementById('directory-list');
  box.innerHTML = '';
  const list = users.filter(u => (!me || u.id !== me.id) && (!q || (u.name || '').toLowerCase().includes(q) || (q10.length >= 4 && u.allow_phone !== false && (u.phone10 || normPhone10(u.phone)).includes(q10))));
  list.forEach(u => {
    const row = document.createElement('div');
    row.className = 'user-row';
    row.innerHTML = `<div><div style="font-weight:600;">${esc(u.name)}</div><div style="font-size:12px;color:var(--muted);">${u.allow_phone !== false ? esc(u.phone || '') : 'Номер скрыт'}</div></div>`;
    const btn = document.createElement('button');
    btn.className = 'btn-primary'; btn.style.cssText = 'width:auto;padding:7px 14px;'; btn.textContent = 'Написать';
    btn.onclick = () => startDirect(u);
    row.appendChild(btn); box.appendChild(row);
  });
  if (!box.innerHTML) box.innerHTML = '<p style="text-align:center;color:var(--muted);font-size:13px;padding:16px;">Никого не найдено</p>';
}

function startDirect(u) {
  closeModal('newchat-modal');
  openChat({ id: getPrivateChatId(me.id, u.id), peerId: u.id, isVip: Boolean(u.is_vip), type: 'private', title: u.name, sub: u.bio || u.phone || 'Участник Bach', avatar: u.avatar || (u.name || '🦋')[0], isImg: !!u.avatar });
}

let newCommunityType = 'group';
function selectCommunityType(t) {
  newCommunityType = t;
  document.getElementById('type-group-btn').className = t === 'group' ? 'btn-primary' : 'btn-secondary';
  document.getElementById('type-channel-btn').className = t === 'channel' ? 'btn-primary' : 'btn-secondary';
}

async function createChannel() {
  const title = document.getElementById('ch-title').value.trim();
  const bio = document.getElementById('ch-bio').value.trim() || 'Сообщество в Bach';
  if (!title) return alert('Введите название');
  const ch = { id: (newCommunityType === 'group' ? 'grp_' : 'ch_') + Date.now(), title, bio, owner_id: me.id, created_at: Date.now() };
  channels.push(ch);
  saveCachedData();
  document.getElementById('ch-title').value = '';
  document.getElementById('ch-bio').value = '';
  closeModal('channel-modal'); closeModal('newchat-modal');
  renderChatList(true);
  await sbFetch('bach_channels', { method: 'POST', body: JSON.stringify(ch) });
}

// --- 12. НАСТРОЙКИ, VIP, PIN-КОД И МГНОВЕННЫЙ ЗАПУСК ИЗ КЭША ---
document.getElementById('set-avatar-input').addEventListener('change', async (e) => {
  if (e.target.files[0]) {
    tempSetAvatar = await fileToBase64(e.target.files[0], 200);
    document.getElementById('set-avatar-prev').innerHTML = '<img src="' + tempSetAvatar + '">';
  }
});

function highlightOptionBtn(groupId, val) {
  const box = document.getElementById(groupId);
  if (!box) return;
  box.querySelectorAll('button').forEach(b => b.classList.toggle('opt-active', b.getAttribute('data-val') === (val || '')));
}

function toggleTheme(isLight) {
  document.body.classList.toggle('light', isLight);
  localStorage.setItem('bach_theme', isLight ? 'light' : 'dark');
}

function setChatWallpaper(wpClass, isVipOnly = false) {
  if (isVipOnly && !(me && me.is_vip)) return alert('👑 Золотые обои доступны только с Bach VIP!');
  localStorage.setItem('bach_wallpaper', wpClass || '');
  const box = document.getElementById('messages');
  if (box) box.className = wpClass || '';
  highlightOptionBtn('wp-btns', wpClass);
}

function setBubbleColor(cls, isVipOnly = false) {
  if (isVipOnly && !(me && me.is_vip)) return alert('👑 Цветные сообщения доступны только с Bach VIP!');
  document.body.classList.remove('bubble-gold', 'bubble-emerald', 'bubble-neon', 'bubble-ruby');
  if (cls) document.body.classList.add(cls);
  localStorage.setItem('bach_bubble_color', cls || '');
  highlightOptionBtn('bubble-btns', cls);
}

function setFontSize(cls) {
  document.body.classList.remove('font-sm', 'font-lg');
  if (cls) document.body.classList.add(cls);
  localStorage.setItem('bach_font_size', cls || '');
  highlightOptionBtn('font-btns', cls);
}

function openSettingsModal() {
  if (!me) return;
  tempSetAvatar = me.avatar || '';
  document.getElementById('set-avatar-prev').innerHTML = me.avatar ? `<img src="${me.avatar}">` : '🦋';
  document.getElementById('set-name').value = me.name || '';
  document.getElementById('set-phone').value = me.phone || '';
  document.getElementById('set-bio').value = me.bio || '';
  document.getElementById('set-allow-phone').checked = me.allow_phone !== false;
  document.getElementById('set-light-theme').checked = document.body.classList.contains('light');
  document.getElementById('bl-count').textContent = blockedUserIds.length;
  const pinLbl = document.getElementById('pin-status-lbl');
  if (pinLbl) pinLbl.textContent = localStorage.getItem('bach_app_pin') ? 'Вкл' : 'Выкл';
  highlightOptionBtn('wp-btns', localStorage.getItem('bach_wallpaper') || '');
  highlightOptionBtn('bubble-btns', localStorage.getItem('bach_bubble_color') || '');
  highlightOptionBtn('font-btns', localStorage.getItem('bach_font_size') || '');
  openModal('settings-modal');
}

async function saveSettings() {
  const name = document.getElementById('set-name').value.trim();
  if (!name) return alert('Имя не может быть пустым');
  me.name = name;
  me.phone = document.getElementById('set-phone').value.trim();
  me.phone10 = normPhone10(me.phone);
  me.bio = document.getElementById('set-bio').value.trim();
  me.allow_phone = document.getElementById('set-allow-phone').checked;
  me.avatar = tempSetAvatar;
  localStorage.setItem('bach_me', JSON.stringify(me));
  closeModal('settings-modal');
  await syncUserToCloud();
  loadAllData();
}
function openDonateVip() {
  if (!me) return;
  const url = 'https://' + 'yoomoney.ru' + '/quickpay/confirm.xml?receiver=4100119700670863&quickpay-form=shop&targets=' +
    encodeURIComponent('Bach VIP навсегда') + '&paymentType=AC' + '&' + 'sum=199&label=' + encodeURIComponent(me.id);
  window.open(url, '_blank');
}

function inviteFriend() {
  if (!me) return;
  const link = window.location.origin + window.location.pathname + '?ref=' + encodeURIComponent(me.id);
  if (navigator.share) navigator.share({ title: 'Bach Messenger', text: 'Присоединяйся ко мне в Bach Messenger 🦋', url: link }).catch(() => {});
  else if (navigator.clipboard) { navigator.clipboard.writeText(link); alert('🎁 Ссылка скопирована:\n' + link); }
}

function configureAppPin() {
  const curPin = localStorage.getItem('bach_app_pin');
  if (curPin) {
    if (confirm('Отключить защиту PIN-кодом?')) {
      localStorage.removeItem('bach_app_pin');
      document.getElementById('pin-status-lbl').textContent = 'Выкл';
    }
    return;
  }
  const p = prompt('Придумайте 4-значный PIN-код:');
  if (p && /^\d{4}$/.test(p.trim())) {
    localStorage.setItem('bach_app_pin', p.trim());
    document.getElementById('pin-status-lbl').textContent = 'Вкл';
    alert('🔒 PIN-код установлен!');
  } else if (p !== null) alert('PIN-код должен состоять ровно из 4 цифр.');
}

function checkUnlockPin(showErr = false) {
  const saved = localStorage.getItem('bach_app_pin');
  const inp = document.getElementById('pin-unlock-input');
  if (!saved || !inp) return;
  if (inp.value === saved) { inp.value = ''; closeModal('pin-lock-screen'); }
  else if (showErr || inp.value.length === 4) { inp.value = ''; alert('❌ Неверный PIN-код'); }
}

function logout() {
  localStorage.removeItem('bach_me');
  localStorage.removeItem('bach_session');
  location.reload();
}

let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('install-banner').classList.remove('hidden');
});

async function installPWA() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  document.getElementById('install-banner').classList.add('hidden');
}

(async function bootApp() {
  if (localStorage.getItem('bach_theme') === 'light') document.body.classList.add('light');
  const savedBubble = localStorage.getItem('bach_bubble_color');
  if (savedBubble) document.body.classList.add(savedBubble);
  const savedFont = localStorage.getItem('bach_font_size');
  if (savedFont) document.body.classList.add(savedFont);
  renderCustomFolderTabs();
  updateOfflineBannerUI();

  if (localStorage.getItem('bach_app_pin')) openModal('pin-lock-screen');

  await handleAuthCallback();
  if (!me) {
    document.getElementById('auth-screen').classList.remove('hidden');
    return;
  }

  loadCachedData();
  initRealtime();
  bindOneSignalUser();
  syncUserToCloud();
  loadAllData();
  flushOfflineQueue();

  let lastPing = Date.now(), pollTick = 0;
  setInterval(() => {
    pollTick++;
    if (navigator.onLine) flushOfflineQueue();
    if (!realtimeReady && sbClient && realtimeChannel) {
      realtimeChannel.subscribe((status) => { realtimeReady = (status === 'SUBSCRIBED'); });
    }
    if (Date.now() - lastPing > 30000) { lastPing = Date.now(); syncUserToCloud(); }
    if ((!realtimeReady && pollTick % 5 === 0) || (realtimeReady && pollTick % 20 === 0)) loadAllData();
    if (currentChat && currentChat.type === 'private' && currentChat.peerId) {
      const peer = users.find(u => u.id === currentChat.peerId);
      if (peer) document.getElementById('cv-sub').textContent = formatLastSeen(peer.updated_at);
    }
  }, 2000);
})();
