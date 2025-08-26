(() => {
  const els = {
    baseUrl: document.getElementById('baseUrl'),
    modelSelect: document.getElementById('modelSelect'),
    refreshModels: document.getElementById('refreshModels'),
    modelInfo: document.getElementById('modelInfo'),
    temperature: document.getElementById('temperature'),
    tempVal: document.getElementById('tempVal'),
    systemPrompt: document.getElementById('systemPrompt'),
    messages: document.getElementById('messages'),
    composer: document.getElementById('composer'),
    userInput: document.getElementById('userInput'),
    sendBtn: document.getElementById('sendBtn'),
    stopBtn: document.getElementById('stopBtn'),
    clearChat: document.getElementById('clearChat'),
    exportChat: document.getElementById('exportChat'),
    importChat: document.getElementById('importChat'),
    msgTpl: document.getElementById('msgTpl')
  };

  const STORE_KEY = 'ollama-chat-v1';
  let state = {
    baseUrl: els.baseUrl.value,
    model: '',
    temperature: parseFloat(els.temperature.value),
    systemPrompt: '',
    messages: []
  };
  let streamAbort = null;

  // ---------- Utils
  const save = () => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({
      baseUrl: state.baseUrl,
      model: state.model,
      temperature: state.temperature,
      systemPrompt: state.systemPrompt,
      messages: state.messages
    })); } catch {}
  };

  const load = () => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      Object.assign(state, data);
      els.baseUrl.value = state.baseUrl || els.baseUrl.value;
      els.temperature.value = state.temperature ?? 0.7;
      els.tempVal.textContent = els.temperature.value;
      els.systemPrompt.value = state.systemPrompt || '';
    } catch {}
  };

  const autoResize = (ta) => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
  };

  const el = (selector, root=document) => root.querySelector(selector);

  const escapeHTML = (s) => s
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

  // Very small markdown-ish formatting (code fences + links)
  const renderText = (txt) => {
    // Code fences
    const parts = txt.split(/```/);
    let html = '';
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        // code block, allow optional first line as language
        const lines = parts[i].split('\n');
        const first = lines[0].trim();
        const lang = first && !parts[i].includes('\n') ? '' : '';
        const body = parts[i].startsWith(first+'\n') ? parts[i].slice(first.length+1) : parts[i];
        html += `<pre><code>${escapeHTML(body)}</code></pre>`;
      } else {
        // links
        const withLinks = parts[i].replace(
          /(https?:\/\/[^\s)]+)|(\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b)/gi,
          (m) => `<a href="${m}" target="_blank" rel="noopener noreferrer">${m}</a>`
        );
        html += escapeHTML(withLinks).replace(/\n/g,'<br>');
      }
    }
    return html;
  };

  const addMessage = (role, content) => {
    const tpl = els.msgTpl.content.cloneNode(true);
    const node = tpl.firstElementChild;
    node.classList.add(role === 'user' ? 'me' : 'assistant');
    node.querySelector('.bubble').innerHTML = renderText(content);
    els.messages.appendChild(node);
    els.messages.scrollTop = els.messages.scrollHeight;
    return node.querySelector('.bubble');
  };

  const updateAssistantBubble = (bubble, delta) => {
    bubble.innerHTML += renderText(delta);
    els.messages.scrollTop = els.messages.scrollHeight;
  };

  const setLoading = (loading) => {
    els.sendBtn.disabled = loading;
    els.stopBtn.disabled = !loading;
    els.userInput.disabled = loading;
  };

  // ---------- Models
  async function loadModels() {
    const base = els.baseUrl.value.trim();
    try {
      els.modelSelect.innerHTML = `<option>Chargement…</option>`;
      const res = await fetch(`${base}/api/tags`);
      if (!res.ok) throw new Error('HTTP '+res.status);
      const data = await res.json(); // { models: [{name, model, details, ...}] }
      els.modelSelect.innerHTML = '';
      (data.models || []).forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.name || m.model || '';
        opt.textContent = m.name || m.model || '';
        els.modelSelect.appendChild(opt);
      });
      // Keep previous selection if possible
      if (state.model && [...els.modelSelect.options].some(o => o.value === state.model)) {
        els.modelSelect.value = state.model;
      } else if (els.modelSelect.options.length) {
        state.model = els.modelSelect.value = els.modelSelect.options[0].value;
      }
      els.modelInfo.textContent = state.model ? `Modèle sélectionné : ${state.model}` : '';
      save();
    } catch (e) {
      els.modelSelect.innerHTML = `<option>Aucun modèle détecté</option>`;
      els.modelInfo.textContent = `Impossible de charger les modèles (${e.message}). Vérifie que Ollama tourne et que l’URL est correcte.`;
    }
  }

  // ---------- Chat
  function buildPayload() {
    const msgs = [];
    const sys = els.systemPrompt.value.trim();
    if (sys) msgs.push({ role: 'system', content: sys });
    // Add history
    for (const m of state.messages) msgs.push(m);
    // Add latest user message (pushed just before call)
    return {
      model: state.model,
      messages: msgs,
      // you can send options to tune generation
      options: {
        temperature: parseFloat(els.temperature.value)
      }
      // stream: true // (streaming is on by default)
    };
  }

  async function sendMessage(text) {
    const base = els.baseUrl.value.trim();
    const userMsg = { role: 'user', content: text };
    state.messages.push(userMsg);
    addMessage('user', text);

    // Prepare assistant bubble
    const bubble = addMessage('assistant', '');
    setLoading(true);

    const payload = buildPayload();
    let assistantText = '';

    streamAbort = new AbortController();

    try {
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: streamAbort.signal
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      // Stream JSONL
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          try {
            const obj = JSON.parse(line);
            // /api/chat streaming chunks come as { message: { role, content }, done?: boolean }
            // (be robust if we ever hit /api/generate: { response: "..." })
            const piece = obj?.message?.content ?? obj?.response ?? '';
            if (piece) {
              assistantText += piece;
              updateAssistantBubble(bubble, piece);
            }
            if (obj?.done) {
              break;
            }
          } catch (e) {
            // ignore parse errors for partial lines
          }
        }
      }

      // Save assistant message
      state.messages.push({ role: 'assistant', content: assistantText || '(vide)' });
      save();
    } catch (err) {
      if (err.name === 'AbortError') {
        updateAssistantBubble(bubble, '\n\n_(interrompu)_');
      } else {
        updateAssistantBubble(bubble, `\n\n**Erreur :** ${err.message}`);
      }
    } finally {
      setLoading(false);
      streamAbort = null;
    }
  }

  // ---------- Wire UI
  load();

  // Render history if any
  if (state.messages.length) {
    for (const m of state.messages) addMessage(m.role, m.content);
  }

  // Load models initially
  loadModels();

  els.refreshModels.addEventListener('click', loadModels);

  els.modelSelect.addEventListener('change', () => {
    state.model = els.modelSelect.value;
    els.modelInfo.textContent = `Modèle sélectionné : ${state.model}`;
    save();
  });

  els.temperature.addEventListener('input', () => {
    els.tempVal.textContent = els.temperature.value;
    state.temperature = parseFloat(els.temperature.value);
    save();
  });

  els.systemPrompt.addEventListener('input', () => {
    state.systemPrompt = els.systemPrompt.value;
    save();
  });

  els.baseUrl.addEventListener('change', () => {
    state.baseUrl = els.baseUrl.value.trim();
    save();
    loadModels();
  });

  els.userInput.addEventListener('input', (e) => autoResize(e.target));
  els.userInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      els.composer.requestSubmit();
    }
  });

  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.userInput.value.trim();
    if (!text || !state.model) return;
    els.userInput.value = '';
    autoResize(els.userInput);
    sendMessage(text);
  });

  els.stopBtn.addEventListener('click', () => {
    if (streamAbort) {
      streamAbort.abort();
      setLoading(false);
    }
  });

  els.clearChat.addEventListener('click', () => {
    if (!confirm('Supprimer toute la conversation ?')) return;
    state.messages = [];
    save();
    els.messages.innerHTML = '';
  });

  els.exportChat.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `chat-ollama-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
    a.click(); URL.revokeObjectURL(url);
  });

  els.importChat.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      Object.assign(state, {
        baseUrl: data.baseUrl ?? state.baseUrl,
        model: data.model ?? state.model,
        temperature: data.temperature ?? state.temperature,
        systemPrompt: data.systemPrompt ?? '',
        messages: Array.isArray(data.messages) ? data.messages : []
      });
      // Re-render UI
      els.baseUrl.value = state.baseUrl;
      els.temperature.value = state.temperature;
      els.tempVal.textContent = String(state.temperature);
      els.systemPrompt.value = state.systemPrompt;
      save();
      await loadModels();
      if (state.model) els.modelSelect.value = state.model;
      els.messages.innerHTML = '';
      for (const m of state.messages) addMessage(m.role, m.content);
      alert('Conversation importée ✅');
    } catch (err) {
      alert('Import impossible : ' + err.message);
    } finally {
      e.target.value = '';
    }
  });
})();
