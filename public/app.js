/* DeepSeek Chat — static client. All state lives in localStorage; network calls go
   through /api/chat so the key is never bundled into the page. */

const LS_CHATS = 'dsc.chats.v1';
const LS_SETTINGS = 'dsc.settings.v1';
const LS_ACTIVE = 'dsc.active.v1';

const DEFAULT_MODELS = [
  { id: 'deepseek-chat', label: 'DeepSeek V3 · chat' },
  { id: 'deepseek-reasoner', label: 'DeepSeek R1 · think' },
  { id: 'deepseek-v3', label: 'DeepSeek V3' },
  { id: 'deepseek-r1', label: 'DeepSeek R1' },
  { id: 'deepseek-coder', label: 'DeepSeek Coder' },
  { id: 'deepseek-r1-distill-llama-70b', label: 'R1 distill · Llama 70B' },
  { id: 'deepseek-v3.1', label: 'DeepSeek V3.1' },
];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const els = {
  app: $('#app'),
  sidebar: $('#sidebar'),
  scrim: $('#scrim'),
  chatList: $('#chatList'),
  chatTitle: $('#chatTitle'),
  chatSub: $('#chatSub'),
  modelSelect: $('#modelSelect'),
  messages: $('#messages'),
  empty: $('#empty'),
  chips: $('#chips'),
  composer: $('#composer'),
  input: $('#input'),
  sendBtn: $('#sendBtn'),
  attachBtn: $('#attachBtn'),
  fileInput: $('#fileInput'),
  attachments: $('#attachments'),
  settingsModal: $('#settingsModal'),
  setKey: $('#setKey'),
  setBase: $('#setBase'),
  setSystem: $('#setSystem'),
  setTemp: $('#setTemp'),
  tempOut: $('#tempOut'),
  toasts: $('#toasts'),
  keyDot: $('#keyDot'),
  newChat: $('#newChat'),
  openSidebar: $('#openSidebar'),
  closeSidebar: $('#closeSidebar'),
  settingsBtn: $('#settingsBtn'),
  closeSettings: $('#closeSettings'),
  saveSettings: $('#saveSettings'),
  clearChats: $('#clearChats'),
};

const state = {
  chats: [],
  activeId: null,
  settings: { apiKey: '', baseUrl: '', system: '', temperature: 0.7, custom: [] },
  pending: [],
  streaming: null,
  models: DEFAULT_MODELS.slice(),
  serverKey: false,
};

/* ------------------------------------------------------------------ storage */

function load() {
  try {
    state.chats = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
  } catch {
    state.chats = [];
  }
  if (!Array.isArray(state.chats)) state.chats = [];
  try {
    const saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
    state.settings = { ...state.settings, ...(saved && typeof saved === 'object' ? saved : {}) };
  } catch {
    /* ignore */
  }
  state.activeId = localStorage.getItem(LS_ACTIVE) || null;
  if (!state.chats.some((c) => c.id === state.activeId)) {
    state.activeId = state.chats[0]?.id ?? null;
  }
}

function persistChats() {
  try {
    localStorage.setItem(LS_CHATS, JSON.stringify(state.chats));
  } catch {
    toast('Storage is full — delete a chat to keep saving.', true);
  }
}

function persistSettings() {
  localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings));
  localStorage.setItem(LS_ACTIVE, state.activeId || '');
}

function save() {
  persistChats();
  persistSettings();
}

const activeChat = () => state.chats.find((c) => c.id === state.activeId) || null;

function newChat(switchTo = true) {
  const chat = {
    id: uid(),
    title: 'New chat',
    model: state.settings.model || 'deepseek-chat',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.chats.unshift(chat);
  if (switchTo) state.activeId = chat.id;
  save();
  renderSidebar();
  if (switchTo) {
    renderChat();
    els.input.focus();
  }
  return chat;
}

/* ------------------------------------------------------------------- toasts */

function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' err' : '');
  el.textContent = message;
  els.toasts.append(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s ease, transform .25s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 260);
  }, isError ? 5200 : 2600);
}

/* ----------------------------------------------------------------- markdown */

const escapeHtml = (str) =>
  String(str).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );

function inlineMd(text) {
  return text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(>])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    )
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}

function mdToHtml(source) {
  const blocks = [];
  let text = escapeHtml(source);

  text = text.replace(/```([A-Za-z0-9+#._-]*)[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g, (_m, lang, code) => {
    const safeCode = code.replace(/\n+$/, '');
    const idx =
      blocks.push(
        `<div class="codeblock"><div class="codebar"><span>${lang || 'code'}</span>` +
          `<button class="codecopy" type="button" data-copy="${encodeURIComponent(safeCode)}">copy</button>` +
          `</div><pre><code>${safeCode}</code></pre></div>`,
      ) - 1;
    return `\n@@B${idx}@@\n`;
  });

  const out = [];
  let list = null;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inlineMd(para.join(' '))}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(
        `<${list.tag}>${list.items
          .map((item) => `<li>${inlineMd(item)}</li>`)
          .join('')}</${list.tag}>`,
      );
      list = null;
    }
  };

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }

    const placeholder = trimmed.match(/^@@B(\d+)@@$/);
    if (placeholder) {
      flushPara();
      flushList();
      out.push(blocks[Number(placeholder[1])]);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      const level = Math.min(heading[1].length + 2, 6);
      out.push(`<h${level}>${inlineMd(heading[2])}</h${level}>`);
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flushPara();
      flushList();
      out.push('<hr>');
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      flushPara();
      flushList();
      out.push(`<blockquote>${inlineMd(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);

    if (bullet) {
      flushPara();
      if (!list || list.tag !== 'ul') {
        flushList();
        list = { tag: 'ul', items: [] };
      }
      list.items.push(bullet[1]);
      continue;
    }

    if (numbered) {
      flushPara();
      if (!list || list.tag !== 'ol') {
        flushList();
        list = { tag: 'ol', items: [] };
      }
      list.items.push(numbered[1]);
      continue;
    }

    if (list) {
      list.items[list.items.length - 1] += ' ' + trimmed;
      continue;
    }

    para.push(trimmed);
  }

  flushPara();
  flushList();
  return out.join('');
}

/* ------------------------------------------------------------------ sidebar */

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderSidebar() {
  els.chatList.replaceChildren();
  const chats = state.chats.slice().sort((a, b) => b.updatedAt - a.updatedAt);

  if (!chats.length) {
    const hint = document.createElement('p');
    hint.className = 'list-label';
    hint.textContent = 'No chats yet';
    els.chatList.append(hint);
    return;
  }

  for (const chat of chats) {
    const item = document.createElement('div');
    item.className = 'chat-item' + (chat.id === state.activeId ? ' active' : '');
    item.dataset.id = chat.id;
    item.innerHTML = `
      <span class="ti">
        <span class="name">${escapeHtml(chat.title || 'New chat')}</span>
        <span class="meta">${escapeHtml(chat.model || 'deepseek-chat')} · ${timeAgo(chat.updatedAt)}</span>
      </span>
      <button class="del" title="Delete chat" aria-label="Delete chat">
        <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>
      </button>`;

    item.addEventListener('click', (event) => {
      if (event.target.closest('.del')) {
        deleteChat(chat.id);
        return;
      }
      switchChat(chat.id);
    });

    item.addEventListener('dblclick', () => {
      const next = window.prompt('Rename chat', chat.title);
      if (next && next.trim()) {
        chat.title = next.trim();
        save();
        renderSidebar();
        renderHeader();
      }
    });

    els.chatList.append(item);
  }
}

function deleteChat(id) {
  const index = state.chats.findIndex((c) => c.id === id);
  if (index < 0) return;
  state.chats.splice(index, 1);
  if (state.activeId === id) {
    state.activeId = state.chats[0]?.id ?? null;
  }
  save();
  renderSidebar();
  renderChat();
}

function switchChat(id) {
  if (state.streaming) stopStreaming();
  state.activeId = id;
  localStorage.setItem(LS_ACTIVE, id);
  renderSidebar();
  renderChat();
  closeNav();
}

/* -------------------------------------------------------------------- header */

function modelOptions() {
  const seen = new Set();
  const list = [];
  for (const model of [...state.models, ...DEFAULT_MODELS]) {
    if (!model || !model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    list.push(model);
  }
  return list;
}

function renderHeader() {
  const chat = activeChat();
  els.chatTitle.textContent = chat ? chat.title || 'New chat' : 'New chat';
  els.chatSub.textContent = chat
    ? `${chat.messages.length} message${chat.messages.length === 1 ? '' : 's'} · streaming enabled`
    : 'Ready when you are';

  const current = chat?.model || state.settings.model || 'deepseek-chat';
  els.modelSelect.replaceChildren();
  for (const model of modelOptions()) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.label;
    option.selected = model.id === current;
    els.modelSelect.append(option);
  }
  const custom = document.createElement('option');
  custom.value = '__custom';
  custom.textContent = '+ custom model id…';
  els.modelSelect.append(custom);

  if (!modelOptions().some((m) => m.id === current)) {
    const opt = document.createElement('option');
    opt.value = current;
    opt.textContent = current;
    opt.selected = true;
    els.modelSelect.append(opt);
  }
}

/* ------------------------------------------------------------------ messages */

function renderChat() {
  els.messages.replaceChildren();
  const chat = activeChat();

  if (!chat || !chat.messages.length) {
    els.empty.hidden = false;
    els.messages.hidden = true;
    renderHeader();
    return;
  }

  els.empty.hidden = true;
  els.messages.hidden = false;

  for (const message of chat.messages) {
    appendMessage(message, false);
  }
  renderHeader();
  scrollToBottom(true);
}

function scrollToBottom(force = false) {
  const nearBottom =
    els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 220;
  if (force || nearBottom) els.messages.scrollTop = els.messages.scrollHeight;
}

function appendMessage(message) {
  const wrapper = document.createElement('article');
  wrapper.className = `msg ${message.role}`;
  wrapper.dataset.id = message.id;

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = message.role === 'user' ? 'You' : '◈';
  if (message.role === 'user') avatar.style.fontSize = '10px';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  wrapper.append(avatar, bubble);
  els.messages.append(wrapper);
  els.messages.hidden = false;
  els.empty.hidden = true;

  if (message.role === 'user') {
    if (message.content) {
      const text = document.createElement('div');
      text.textContent = message.content;
      bubble.append(text);
    }
    if (message.images?.length) {
      const shots = document.createElement('div');
      shots.className = 'shots';
      for (const src of message.images) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = 'Attached image';
        img.loading = 'lazy';
        img.addEventListener('click', () => openLightbox(src));
        shots.append(img);
      }
      bubble.append(shots);
    }
    return { el: wrapper, update() {} };
  }

  /* assistant */
  const thinking = document.createElement('details');
  thinking.className = 'thinking';
  thinking.hidden = true;
  thinking.open = true;
  thinking.innerHTML = '<summary>Reasoning</summary><div class="reason"></div>';
  const reasonEl = thinking.querySelector('.reason');

  const body = document.createElement('div');
  body.className = 'prose';

  const actions = document.createElement('div');
  actions.className = 'msg-actions';
  actions.innerHTML = `
    <button data-act="copy" title="Copy reply">
      <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5h10"/></svg>Copy
    </button>
    <button data-act="regen" title="Regenerate reply">
      <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/></svg>Retry
    </button>`;

  actions.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.act === 'copy') {
      await copyText(message.content || '');
    }
    if (button.dataset.act === 'regen') regenerate(message);
  });

  bubble.append(thinking, body, actions);

  const update = () => {
    if (message.reasoning) {
      thinking.hidden = false;
      reasonEl.textContent = message.reasoning;
      reasonEl.scrollTop = reasonEl.scrollHeight;
    }
    body.innerHTML = mdToHtml(message.content || '') +
      (state.streaming && state.streaming.msgId === message.id ? '<span class="caret"></span>' : '');
    if (state.streaming?.msgId === message.id && !message.content && !message.reasoning) {
      body.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    }
    actions.style.display = message.role === 'assistant' ? '' : 'none';
  };

  if (message.error) {
    const err = document.createElement('div');
    err.className = 'msg-error';
    err.textContent = message.error;
    bubble.append(err);
  }

  update();
  return { el: wrapper, update, thinking, body };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Clipboard blocked by the browser', true);
  }
}

function openLightbox(src) {
  const box = document.createElement('div');
  box.className = 'lightbox';
  const img = document.createElement('img');
  img.src = src;
  img.alt = 'Attachment';
  box.append(img);
  box.addEventListener('click', () => box.remove());
  document.body.append(box);
}

/* ------------------------------------------------------------------ streaming */

function buildMessages(chat) {
  const out = [];
  if (state.settings.system?.trim()) {
    out.push({ role: 'system', content: state.settings.system.trim() });
  }
  const history = chat.messages.filter((m) => !m.error && (m.content || m.images?.length));
  // Drop a trailing empty assistant placeholder.
  while (history.length && history[history.length - 1].role === 'assistant' && !history[history.length - 1].content) {
    history.pop();
  }
  for (const message of history) {
    if (message.role === 'user' && message.images?.length) {
      const parts = [];
      if (message.content) parts.push({ type: 'text', text: message.content });
      for (const url of message.images) parts.push({ type: 'image_url', image_url: { url } });
      out.push({ role: 'user', content: parts });
    } else {
      out.push({ role: message.role, content: message.content || '' });
    }
  }
  return out;
}

function extractError(text, status) {
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not json */
  }
  const candidate =
    parsed?.error?.message ||
    (typeof parsed?.error === 'string' ? parsed.error : '') ||
    parsed?.message ||
    parsed?.detail;
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();

  const body = (text || '').trim();
  if (/^<!doctype|^<html/i.test(body)) {
    return `Request failed (HTTP ${status}) — the API returned an HTML page. That usually means the base URL is wrong or the gateway blocked the request (for example an IP allowlist).`;
  }
  if (body) return body.slice(0, 400);
  return `Request failed (HTTP ${status}).`;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(text) {
  const chat = activeChat();
  if (!chat || state.streaming) return;

  const content = (text ?? els.input.value).trim();
  if (!content && !state.pending.length) return;

  const userMessage = {
    id: uid(),
    role: 'user',
    content,
    images: state.pending.map((p) => p.dataUrl),
    createdAt: Date.now(),
  };

  chat.messages.push(userMessage);
  if (chat.title === 'New chat' || !chat.title) {
    chat.title = content ? content.replace(/\s+/g, ' ').slice(0, 48) : 'Image chat';
  }
  chat.updatedAt = Date.now();
  chat.model = chat.model || els.modelSelect.value;

  state.pending = [];
  renderAttachments();
  els.input.value = '';
  autoGrow();
  els.empty.hidden = true;
  els.messages.hidden = false;

  appendMessage(userMessage);
  renderSidebar();
  renderHeader();
  save();
  scrollToBottom(true);

  await runAssistant(chat);
}

async function runAssistant(chat) {
  const assistant = {
    id: uid(),
    role: 'assistant',
    content: '',
    reasoning: '',
    model: chat.model,
    createdAt: Date.now(),
  };
  chat.messages.push(assistant);

  const view = appendMessage(assistant);
  view.el.classList.add('streaming');
  scrollToBottom(true);

  const controller = new AbortController();
  state.streaming = { chatId: chat.id, msgId: assistant.id, controller };
  setBusy(true);
  view.update();

  let lastPaint = 0;
  const paint = (force = false) => {
    const now = performance.now();
    if (!force && now - lastPaint < 60) return;
    lastPaint = now;
    view.update();
    scrollToBottom();
  };

  try {
    const payload = {
      model: chat.model || els.modelSelect.value || 'deepseek-chat',
      messages: buildMessages(chat),
      stream: true,
      stream_options: { include_usage: true },
      temperature: Number(state.settings.temperature ?? 0.7),
    };

    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': state.settings.apiKey || '',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(extractError(text, response.status));
    }

    const type = response.headers.get('content-type') || '';
    if (!response.body || type.includes('application/json')) {
      // Non-streaming fallback.
      const data = await response.json();
      const choice = data?.choices?.[0]?.message;
      assistant.content = choice?.content || '';
      assistant.reasoning = choice?.reasoning_content || '';
      if (!assistant.content && !assistant.reasoning) {
        throw new Error('The model returned an empty response.');
      }
      paint(true);
      return;
    }

    await consumeStream(response, assistant, paint);

    if (!assistant.content && !assistant.reasoning) {
      throw new Error('The model returned an empty response. Try a different model.');
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      assistant.stopped = true;
      if (!assistant.content) assistant.content = '_Stopped._';
    } else {
      assistant.error = err?.message || 'Something went wrong.';
    }
  } finally {
    state.streaming = null;
    view.el.classList.remove('streaming');
    setBusy(false);
    view.update();
    if (assistant.error) {
      const box = document.createElement('div');
      box.className = 'msg-error';
      box.textContent = assistant.error;
      view.body.after(box);
      if (/image|vision|multimodal/i.test(assistant.error)) {
        toast('This model may not accept images — pick a vision model.', true);
      }
    }
    chat.updatedAt = Date.now();
    save();
    renderSidebar();
    renderHeader();
    scrollToBottom();
  }
}

async function consumeStream(response, assistant, paint) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let usage = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;

      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      if (!data) continue;

      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }

      if (chunk.usage) usage = chunk.usage;
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.reasoning_content === 'string') {
        assistant.reasoning += delta.reasoning_content;
      }
      if (typeof delta.content === 'string') {
        assistant.content += delta.content;
      }
      if (Array.isArray(delta.content)) {
        for (const part of delta.content) {
          if (typeof part?.text === 'string') assistant.content += part.text;
        }
      }
      paint();
    }
  }

  if (usage) assistant.usage = usage;
  paint(true);
}

function setBusy(busy) {
  els.composer.classList.toggle('busy', Boolean(busy));
  els.sendBtn.disabled = false;
  els.input.focus({ preventScroll: true });
}

function stopStreaming() {
  if (state.streaming?.controller) {
    state.streaming.controller.abort();
  }
}

async function regenerate(message) {
  const chat = activeChat();
  if (!chat || state.streaming) return;
  const index = chat.messages.findIndex((m) => m.id === message.id);
  if (index < 0) return;
  chat.messages.splice(index);
  save();
  renderChat();
  await runAssistant(chat);
}

/* ---------------------------------------------------------------- attachments */

const MAX_IMAGES = 4;
const MAX_BYTES = 12 * 1024 * 1024;

async function toDataUrl(file) {
  if (file.size > MAX_BYTES) throw new Error('Image is larger than 12 MB.');
  const bitmap = await loadImage(file);
  if (!bitmap) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
  }

  const max = 1280;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const quality = canvas.width * canvas.height > 900_000 ? 0.72 : 0.85;
  return canvas.toDataURL('image/jpeg', quality);
}

function loadImage(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

async function addFiles(files) {
  const images = Array.from(files || []).filter((f) => f.type.startsWith('image/'));
  if (!images.length) {
    toast('Only image files can be attached.', true);
    return;
  }
  for (const file of images) {
    if (state.pending.length >= MAX_IMAGES) {
      toast(`Up to ${MAX_IMAGES} images per message.`, true);
      break;
    }
    try {
      const dataUrl = await toDataUrl(file);
      state.pending.push({ id: uid(), name: file.name, dataUrl });
    } catch (err) {
      toast(err.message || 'Could not attach that image.', true);
    }
  }
  renderAttachments();
}

function renderAttachments() {
  els.attachments.replaceChildren();
  els.attachments.hidden = state.pending.length === 0;
  for (const item of state.pending) {
    const chip = document.createElement('div');
    chip.className = 'shot';
    chip.innerHTML = `<img alt="${escapeHtml(item.name)}" src="${item.dataUrl}" /><button title="Remove" aria-label="Remove image">×</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      state.pending = state.pending.filter((p) => p.id !== item.id);
      renderAttachments();
    });
    chip.querySelector('img').addEventListener('click', () => openLightbox(item.dataUrl));
    els.attachments.append(chip);
  }
}

/* -------------------------------------------------------------------- layout */

function autoGrow() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(els.input.scrollHeight, 200) + 'px';
}

function openNav() {
  els.app.classList.add('nav-open');
  els.scrim.hidden = false;
}

function closeNav() {
  els.app.classList.remove('nav-open');
  els.scrim.hidden = true;
}

function openSettings() {
  els.setKey.value = state.settings.apiKey || '';
  els.setBase.value = state.settings.baseUrl || '';
  els.setSystem.value = state.settings.system || '';
  els.setTemp.value = String(state.settings.temperature ?? 0.7);
  els.tempOut.textContent = Number(els.setTemp.value).toFixed(1);
  els.settingsModal.hidden = false;
  els.setKey.focus();
}

function closeSettings() {
  els.settingsModal.hidden = true;
}

async function refreshHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    state.serverKey = Boolean(data.keyConfigured);
    updateKeyDot();
    if (data.baseUrl && !state.settings.baseUrl) {
      els.setBase.placeholder = data.baseUrl;
    }
  } catch {
    updateKeyDot();
  }
}

function updateKeyDot() {
  const hasKey = Boolean(state.settings.apiKey) || state.serverKey;
  els.keyDot.className = 'key-dot ' + (hasKey ? 'ok' : 'bad');
  els.keyDot.lastElementChild.textContent = hasKey
    ? state.serverKey && !state.settings.apiKey
      ? 'server key'
      : 'key set'
    : 'no key';
}

async function loadModels() {
  try {
    const res = await fetch('/api/models', {
      headers: { 'x-api-key': state.settings.apiKey || '' },
    });
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data?.data) ? data.data : [];
    const live = list
      .map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: m?.id, label: m?.id }))
      .filter((m) => m.id);
    if (!live.length) return;
    const merged = [];
    const seen = new Set();
    for (const model of [...live, ...state.models]) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      merged.push(model);
    }
    state.models = merged;
    renderHeader();
  } catch {
    /* offline or blocked — keep the built-in list */
  }
}

/* -------------------------------------------------------------------- events */

els.newChat.addEventListener('click', () => {
  newChat(true);
  closeNav();
});

els.openSidebar.addEventListener('click', openNav);
els.closeSidebar.addEventListener('click', closeNav);
els.scrim.addEventListener('click', closeNav);

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.streaming) {
    stopStreaming();
    return;
  }
  send();
});

els.input.addEventListener('input', autoGrow);
els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (!state.streaming) send();
  }
});

els.input.addEventListener('paste', (event) => {
  const files = Array.from(event.clipboardData?.files || []);
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  }
});

els.attachBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  addFiles(els.fileInput.files);
  els.fileInput.value = '';
});

document.addEventListener('dragenter', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) document.body.classList.add('dragging');
});

document.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
});

document.addEventListener('drop', (event) => {
  document.body.classList.remove('dragging');
  const files = event.dataTransfer?.files;
  if (files?.length) {
    event.preventDefault();
    addFiles(files);
  }
});

els.chips.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-prompt]');
  if (!button) return;
  els.input.value = button.dataset.prompt;
  autoGrow();
  els.input.focus();
  send();
});

els.modelSelect.addEventListener('change', () => {
  const chat = activeChat();
  const value = els.modelSelect.value;
  if (value === '__custom') {
    const custom = window.prompt('Model id (e.g. deepseek-chat)', 'deepseek-chat');
    const id = (custom || '').trim();
    if (id) {
      state.models.unshift({ id, label: id });
      if (chat) {
        chat.model = id;
        chat.updatedAt = Date.now();
        save();
      }
      renderHeader();
      els.modelSelect.value = id;
      renderSidebar();
    } else {
      renderHeader();
    }
    return;
  }
  if (chat) {
    chat.model = value;
    save();
    renderSidebar();
    renderHeader();
    toast(`Model: ${value}`);
  }
});

els.messages.addEventListener('click', (event) => {
  const copy = event.target.closest('.codecopy');
  if (!copy) return;
  copyText(decodeURIComponent(copy.dataset.copy || ''));
});

els.keyDot.addEventListener('click', openSettings);
els.settingsBtn.addEventListener('click', openSettings);
els.closeSettings.addEventListener('click', closeSettings);
els.settingsModal.addEventListener('click', (event) => {
  if (event.target === els.settingsModal) closeSettings();
});

els.setTemp.addEventListener('input', () => {
  els.tempOut.textContent = Number(els.setTemp.value).toFixed(1);
});

els.saveSettings.addEventListener('click', () => {
  state.settings.apiKey = els.setKey.value.trim();
  state.settings.baseUrl = els.setBase.value.trim();
  state.settings.system = els.setSystem.value;
  state.settings.temperature = Number(els.setTemp.value);
  save();
  updateKeyDot();
  closeSettings();
  toast('Settings saved');
  loadModels();
});

els.clearChats.addEventListener('click', () => {
  if (!window.confirm('Delete every chat? This cannot be undone.')) return;
  state.chats = [];
  state.activeId = null;
  save();
  renderSidebar();
  renderChat();
  closeSettings();
  toast('All chats deleted');
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!els.settingsModal.hidden) {
      closeSettings();
      return;
    }
    if (state.streaming) {
      stopStreaming();
      return;
    }
    if (els.app.classList.contains('nav-open')) closeNav();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    newChat(true);
  }
});

/* --------------------------------------------------------------------- boot */

load();
if (!state.chats.length) newChat(true);

renderSidebar();
renderChat();
renderAttachments();
renderHeader();
refreshHealth();
loadModels();
autoGrow();
