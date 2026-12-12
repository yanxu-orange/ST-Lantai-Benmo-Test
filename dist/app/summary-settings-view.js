import {replacePageMarkup} from './stable-surface.js';
import { parseNarrativeEvery } from './summary-settings-controller.js';
import { surfaceTheme } from './styles/theme.js';
import { SUMMARY_PROMPT_GROUPS, MERGE_PROMPT_FIELDS, SUMMARY_MODE_DESCRIPTIONS, summaryPromptDefault, hasCustomSummaryFieldRules } from '../shared/settings/summary-prompts.js';
import { BUILTIN_SUMMARY_CLEANING_SHORTCUTS } from '../domain/summary/cleaning.js';
import { createDefaultEventWords } from '../shared/settings/default-event-words.js';
import { getEventLibraries, resolveEventGeneration } from '../shared/settings/event-libraries.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const button = (label, action, extra = '', secondary = false) => `<button type="button" class="ui-button ui-button--${action.startsWith('delete-') ? 'danger' : secondary ? 'secondary' : 'tertiary'}" data-ss-action="${action}" ${extra}>${label}</button>`;
const icon = (name, label, action, extra = '') => `<button type="button" class="ui-icon-button ui-button--tertiary" data-ss-action="${action}" aria-label="${escape(label)}" ${extra}><img class="lt-icon" src="${new URL(`./icons/${name}.svg`, import.meta.url)}" alt=""></button>`;
const switchControl = (checked, action, label, extra = '') => `<button type="button" class="ui-switch" role="switch" aria-checked="${checked}" aria-label="${escape(label)}" data-ss-action="${action}" ${extra}><span class="ui-switch__track" aria-hidden="true"><span class="ui-switch__knob"></span></span></button>`;
const trackingOptions = [['trackingItemsEnabled', '同步追踪物品', '物品追踪已关闭'], ['trackingNpcsEnabled', '同步追踪 NPC', '角色追踪已关闭']];
const narrativeOptions = [['self', '自动更新角色自述'], ['outline', '自动更新故事大纲']];
const narrativeIntervalValue = s => s.narrativeEveryDraft ?? String(s.narrativeInterval.every);
const labels = { exclude: '排除', extract: '提取', replace: '替换' };
const routeLink = (label, action, extraClass = '') => `<button type="button" class="ui-button ui-button--tertiary ui-row lt-summary-link ${extraClass}" data-ss-action="${action}"><span>${label}</span><span aria-hidden="true">›</span></button>`;
const promptTitle = (name, readonly = false) => `<summary><span class="lt-summary-label"><span class="lt-summary-label-text">${escape(name)}</span>${readonly ? '<span class="lt-summary-readonly-tag">只读</span>' : ''}</span><svg class="lt-summary-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>`;
const field = (label, attr, value, textarea = false, prompt = false, rows = 7) => `<label class="ui-field lt-stack"><span class="ui-field__label">${label}</span>${textarea ? `<textarea class="lt-textarea${prompt ? ' lt-prompt-editor' : ''}" ${attr} rows="${rows}" aria-label="${label}">${escape(value)}</textarea>` : `<input class="ui-input" ${attr} value="${escape(value)}" aria-label="${label}">`}</label>`;
const activeWords = (generation, ids) => resolveEventGeneration(generation, ids).eventWords
  .filter(word => word.enabled).map(({ name, definition }) => ({ name, definition }));
const saveAction = (label, action, disabled = false) => `<button type="button" class="ui-button ui-button--primary" data-ss-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;

export function mountSummarySettingsView(container, controller, { readonlyContent } = {}) {
  if (container?.container) { ({ container, controller, readonlyContent } = container); }
  let disposed = false, editingText = false, composing = false, pendingRender = false, renderedRoute = null, dragging = null;
  let latest=controller.inspect(), renderedSnapshot=null;
  const state = () => latest;
  // The shared work-surface toast is ephemeral. An old receipt is not replayed
  // when this DOM is mounted again over the long-lived controller.
  let previousStatus = state().status, savedUntil = 0, savedTimer = null;
  function clearSaved() {
    if (savedTimer !== null) clearTimeout(savedTimer);
    savedTimer = null; savedUntil = 0;
    const notice = container.querySelector('[data-ss-saved]');
    if (notice) { notice.hidden = true; notice.textContent = ''; }
  }
  function observeSaved(s) {
    if (s.error || s.status === 'saving' || s.status === 'loading') clearSaved();
    if (previousStatus === 'saving' && s.status === 'ready' && !s.error && s.message) {
      clearSaved(); savedUntil = Date.now() + 2000;
      savedTimer = setTimeout(clearSaved, 2000);
    }
    previousStatus = s.status;
  }
  function remember(details = true) {
    const main = container.querySelector('.lt-main');
    if (main && renderedRoute) controller.setScroll(renderedRoute, main.scrollTop);
    if (details) for (const detail of container.querySelectorAll('details[data-ss-open]')) controller.setOpen(detail.dataset.ssOpen, detail.open);
  }
  function prompt(item, s, stage = 1) {
    const opened = s.opened[item.key] ? ' open' : '';
    if (item.readonly) {
      let text = item.defaultText;
      if (item.kind === 'words') text = JSON.stringify(activeWords(s.draft, s.savedLibraryIds), null, 2);
      else if (typeof readonlyContent === 'function') text = readonlyContent(item, { mode: s.draft.generationMode, stage, settings: s.draft });
      else if (item.kind === 'drafts') text = '尚待生成。';
      if (item.kind === 'examples' && !text) return '';
      return `<details class="lt-summary-prompt" data-ss-open="${item.key}"${opened}>${promptTitle(item.name, true)}<pre class="lt-summary-readonly" tabindex="0">${escape(text)}</pre></details>`;
    }
    const dirty = Object.hasOwn(s.promptDrafts, item.key), text = dirty ? s.promptDrafts[item.key] : s.draft.promptOverrides[item.key] ?? summaryPromptDefault(item.key);
    const compatibility = item.key === 'informationTracking' && !Object.hasOwn(s.draft.promptOverrides, 'informationTracking') && hasCustomSummaryFieldRules(s.draft, s.draft.generationMode)
      ? '<p class="lt-meta" data-ss-tracking-compatibility>纪念日要求以你自定义的字段填写规则为准。</p>' : '';
    return `<details class="lt-summary-prompt" data-ss-open="${item.key}"${opened}>${promptTitle(item.name)}<form data-ss-form="prompt" data-key="${item.key}" class="lt-summary-prompt-body">${compatibility}<textarea class="lt-textarea lt-prompt-editor" data-ss-field="prompt" data-key="${item.key}" aria-label="${escape(item.name)}" rows="8">${escape(text)}</textarea><p class="lt-status" data-ss-dirty="${item.key}">${dirty ? '尚未保存' : ''}</p><div class="lt-summary-editor-actions">${button('恢复默认', 'restore-prompt', `data-key="${item.key}"`)}${button('取消', 'cancel-prompt', `data-key="${item.key}"`)}<button type="submit" class="ui-button ui-button--secondary" ${dirty ? '' : 'disabled'}>保存</button></div></form></details>`;
  }
  function custom(s) {
    const list = [...s.draft.customPrompts];
    for (const item of Object.values(s.customDrafts)) if (!list.some(saved => saved.id === item.id)) list.push(item);
    return list.length ? list.map(saved => {
      const item = s.customDrafts[saved.id] ?? saved, id = escape(item.id);
      return `<details class="lt-summary-prompt" data-ss-open="custom:${id}" ${s.opened[`custom:${item.id}`] ? 'open' : ''}>${promptTitle(saved.name || '新建自定义提示词')}<form data-ss-form="custom" data-id="${id}" class="lt-summary-prompt-body">${field('名称', `data-ss-field="custom" data-id="${id}" data-field="name"`, item.name)}<label class="ui-field lt-stack"><span class="ui-field__label">插入位置</span><select class="ui-input" data-ss-field="custom" data-id="${id}" data-field="position"><option value="before" ${item.position === 'before' ? 'selected' : ''}>AI 任务之前</option><option value="after" ${item.position === 'after' ? 'selected' : ''}>AI 任务之后</option></select></label>${field('提示词内容', `data-ss-field="custom" data-id="${id}" data-field="content"`, item.content, true, true)}<div class="lt-summary-editor-actions">${button('删除', 'delete-custom', `data-id="${id}"`)}${button('取消', 'cancel-custom', `data-id="${id}"`)}<button class="ui-button ui-button--secondary" type="submit">保存</button></div></form></details>`;
    }).join('') : '<p class="lt-status lt-summary-custom-empty">暂无自定义提示词</p>';
  }
  function narrativeSettings(s) {
    if (!s.narrativeAutoSources) return '';
    const interval = s.narrativeInterval ? `<div class="lt-summary-divider lt-stack" data-ss-narrative-interval>
      <label class="lt-summary-interval-label"><span>每</span><input class="ui-input" type="number" min="1" max="${Number.MAX_SAFE_INTEGER}" step="1" inputmode="numeric" aria-label="自动总结批数" aria-describedby="lt-summary-narrative-estimate" data-ss-field="narrative-every" data-ss-narrative-every value="${escape(narrativeIntervalValue(s))}"><span>批自动总结更新一次</span></label>
      <div class="lt-summary-interval-actions"><p class="lt-meta" id="lt-summary-narrative-estimate" data-ss-narrative-estimate></p>${saveAction('保存', 'save-narrative-interval', true)}</div>
    </div>` : '';
    return `<div class="lt-summary-divider lt-stack">${narrativeOptions.map(([kind, label]) => `<div class="lt-summary-heading"><span>${label}</span>${switchControl(s.narrativeAutoSources[kind] === 'event', 'toggle-narrative', label, `data-kind="${kind}" ${s.narrativeWriteBlocked ? 'disabled' : ''}`)}</div>`).join('')}${interval}<p class="lt-meta">开启后改由事件总结更新，古法对应开关会关闭。</p></div>`;
  }
  function settings(s) {
    return `<section class="lt-summary-section"><h2>总结内容</h2><div class="lt-summary-panel lt-summary-content-panel"><div class="lt-stack"><h3 class="ui-field__label">不参与总结的楼层</h3><div class="lt-entry"><input class="ui-input" data-ss-floor type="number" min="0" step="1" aria-label="输入要排除的楼层" placeholder="输入楼层">${button('添加', 'add-floor', '', true)}</div><div class="lt-tags">${s.excludedFloors.map(value => typeof value === 'number' ? value : value.floor).sort((a, b) => a - b).map(n => `<span class="ui-tag lt-summary-floor"><span>${n}</span>${icon('close', `移除第 ${n} 楼`, 'remove-floor', `data-floor="${n}"`)}</span>`).join('')}</div></div><div class="lt-summary-divider">${routeLink('总结文本清洗', 'cleaning')}</div><div class="lt-summary-divider lt-stack"><p class="lt-meta">在批量总结中同步提取追踪信息，随本批总结一起保存。</p>${trackingOptions.map(([key, label, unavailable]) => `<div class="lt-stack"><div class="lt-summary-heading"><span>${label}</span>${switchControl(s.draft[key] === true, 'toggle-tracking', label, `data-key="${key}" ${s.trackingAvailability?.[key] === false && s.draft[key] !== true ? 'disabled' : ''}`)}</div><p class="lt-meta" data-ss-tracking-hint="${key}" ${s.trackingAvailability?.[key] === false ? '' : 'hidden'}>${unavailable}${s.draft[key] === true ? '，可取消同步' : ''}</p></div>`).join('')}<div class="lt-stack" data-ss-identity-option ${s.draft.trackingItemsEnabled || s.draft.trackingNpcsEnabled ? '' : 'hidden'}><label class="ui-choice ui-choice--control-only"><input type="checkbox" data-ss-identity-references ${s.draft.trackingIdentityReferencesEnabled !== false ? 'checked' : ''}><span>重新生成时对照已有追踪记录</span></label></div></div>${narrativeSettings(s)}</div></section><section class="lt-summary-section"><fieldset class="lt-summary-modes"><legend>生成次数</legend><div>${[['fast', '一次生成'], ['quality', '两次生成'], ['enhanced', '三次生成']].map(([mode, name]) => `<label class="lt-mode" ><input type="radio" name="summary-mode" value="${mode}" ${s.draft.generationMode === mode ? 'checked' : ''}>${name}</label>`).join('')}</div><p class="lt-meta">${SUMMARY_MODE_DESCRIPTIONS[s.draft.generationMode]}</p></fieldset></section><section class="lt-summary-section"><h2>总结记忆提示词</h2>${SUMMARY_PROMPT_GROUPS[s.draft.generationMode].map(group => `<section class="lt-summary-prompt-group" data-prompt-stage="${group.stage}" data-prompt-mode="${s.draft.generationMode}"><h3>${group.title}</h3>${group.items.map(item => prompt(item, s, group.stage)).join('')}</section>`).join('')}</section><section class="lt-summary-section"><h2>合并记忆提示词</h2><div class="lt-summary-prompt-group" data-prompt-stage="merge"><h3>记忆合并</h3>${MERGE_PROMPT_FIELDS.map(item => prompt(item, s)).join('')}</div></section><section class="lt-summary-section"><div class="lt-summary-heading"><h2>自定义提示词</h2>${button('＋ 新建', 'new-custom')}</div><div class="lt-summary-panel lt-summary-custom-panel">${custom(s)}</div></section><section class="lt-summary-section"><h2>事件词库</h2>${routeLink('事件词库管理', 'library', 'lt-summary-library-link')}</section>`;
  }
  function library(s) {
    const libraries = getEventLibraries(s.draft);
    const count = activeWords(s.draft, s.chatLibraryIds).length;
    return `<section class="lt-summary-section" aria-labelledby="ss-chat-libraries"><h2 id="ss-chat-libraries">当前聊天</h2>
      <div class="lt-summary-panel lt-summary-library-list" role="group" aria-labelledby="ss-chat-libraries">
        ${libraries.map(({ id, name, words }) => `<label class="ui-choice lt-summary-library-choice">
          <input type="checkbox" data-ss-chat-library="${escape(id)}" ${s.chatLibraryIds.includes(id) ? 'checked' : ''}>
          <span>${escape(name)}</span><span class="lt-meta">${words.filter(word => word.enabled).length} 词</span>
        </label>`).join('')}
      </div>${button(`预览给 AI 的词表（${count}）`, 'preview-chat-libraries')}
    </section><section class="lt-summary-section">
      <div class="lt-summary-heading"><h2>全局词库</h2>${button('＋ 新建词库', 'edit-library-name')}</div>
      <div class="lt-summary-panel lt-summary-library-list">${libraries.map(({ id, name, words }) => `<button type="button" class="ui-button ui-button--tertiary ui-row lt-summary-link lt-summary-library-row" data-ss-action="open-library" data-id="${escape(id)}">
        <span>${escape(name)}</span><span class="lt-meta">可用 ${words.filter(word => word.enabled).length} / ${words.length}</span><span aria-hidden="true">›</span>
      </button>`).join('')}</div>
    </section>`;
  }
  function libraryPreview(s) {
    const words = activeWords(s.draft, s.chatLibraryIds);
    if (!words.length) return '<p class="lt-status">当前组合没有启用的事件词。</p>';
    return `<dl class="lt-summary-section lt-summary-vocabulary-preview">${words.map(({ name, definition }) =>
      `<div class="lt-stack"><dt>${escape(name)}</dt><dd>${escape(definition)}</dd></div>`).join('')}</dl>`;
  }
  function libraryEditor(s) {
    if (s.restoreLegacyLibrary) return '<p class="lt-status">保存后，原有词库将替换为通用、恋爱和特殊事件三个默认词库。自建词库保留。</p>';
    const words = s.libraryDraft ?? [];
    const book = ['paper-letter','purple-glow'].includes(surfaceTheme(container));
    const restore = s.libraryId === 'legacy' ? button('恢复为三个默认词库', 'restore-words')
      : getEventLibraries({ eventWords: createDefaultEventWords() }).some(item => item.id === s.libraryId) ? button('恢复默认', 'restore-words') : '';
    return `<section class="lt-summary-section"><div class="lt-summary-heading"><p class="lt-meta">${words.length} 条</p>${button('编辑词库', 'edit-library-name')}${book ? '' : restore}</div><div class="lt-summary-heading${book ? ' lt-summary-library-heading' : ''}"><h2>事件词条</h2><div class="lt-summary-library-tools">${book ? restore : ''}${button(book ? '＋ 新增' : '＋ 新增事件词', 'new-word')}${button('多选', 'multi-words', `aria-pressed="${s.libraryMulti}"`)}</div></div>${s.libraryMulti ? `<div class="lt-summary-heading"><p class="lt-status">已选 ${s.librarySelection.length} 条</p><div>${button('启用', 'enable-words')}${button('停用', 'disable-words')}${button('删除', 'delete-words')}</div></div>` : ''}<div class="lt-stack">${words.map((word, index) => {
      const id = escape(word.id), open = s.libraryOpen === word.id;
      return `<article class="lt-summary-word"><div class="lt-summary-word-heading">${s.libraryMulti ? `<input type="checkbox" data-ss-word-select="${id}" aria-label="选择${escape(word.name || '新事件词')}" ${s.librarySelection.includes(word.id) ? 'checked' : ''}>` : ''}${book && open ? `<button type="button" class="ui-button ui-button--tertiary lt-summary-word-collapse" data-ss-action="open-word" data-id="${id}" aria-expanded="true" aria-label="收起第${index + 1}条事件词"><span>${index + 1}</span><span aria-hidden="true">⌄</span></button><input class="ui-input lt-summary-word-name" data-ss-field="word" data-id="${id}" data-field="name" value="${escape(word.name)}" aria-label="第${index + 1}条事件词名称">` : `<button type="button" class="ui-button ui-button--tertiary" data-ss-action="open-word" data-id="${id}" aria-expanded="${open}"><span>${index + 1}</span> ${escape(word.name || '新事件词')}</button>`}${switchControl(word.enabled, 'word-enabled', `${word.enabled ? '停用' : '启用'}${word.name || '新事件词'}`, `data-id="${id}"`)}</div>${open ? `<div class="lt-summary-word-editor lt-stack">${book ? '' : field('事件词', `data-ss-field="word" data-id="${id}" data-field="name"`, word.name)}${field('解释', `data-ss-field="word" data-id="${id}" data-field="definition"${book ? ' data-ss-word-definition' : ''}`, word.definition, true, false, book ? 3 : 7)}<div class="lt-summary-editor-actions">${button('上移', 'move-word-up', `data-id="${id}" ${index === 0 ? 'disabled' : ''}`)}${button('下移', 'move-word-down', `data-id="${id}" ${index === words.length - 1 ? 'disabled' : ''}`)}${button('删除', 'delete-word', `data-id="${id}"`)}</div></div>` : `<p class="lt-meta lt-summary-word-description">${escape(word.definition)}</p>`}</article>`;
    }).join('') || '<p class="lt-status">还没有事件词。</p>'}</div></section>`;
  }
  function libraryName(s) {
    return `<form data-ss-form="library-name" class="lt-stack">${field('词库名称', 'data-ss-field="library-name" required maxlength="32"', s.libraryNameDraft)}</form>`;
  }
  function cleaning(s) {
    const rules = s.draft.summaryCleaning.rules;
    return `<div class="lt-summary-heading">${button(s.quickOpen ? '收起快捷添加' : '快捷添加', 'quick', `aria-expanded="${s.quickOpen}"`)}${button('新建', 'new-rule')}</div>${s.quickOpen ? ['exclude', 'extract'].map(action => `<section class="lt-summary-section"><h2>快捷${labels[action]}</h2>${BUILTIN_SUMMARY_CLEANING_SHORTCUTS.map((rule, index) => ({ ...rule, index })).filter(rule => rule.action === action).map(rule => `<div class="lt-summary-heading"><span>${escape(rule.name)}</span>${button('添加', 'shortcut', `data-index="${rule.index}"`)}</div>`).join('')}</section>`).join('') : ''}<section class="lt-stack" data-ss-rules>${rules.map(rule => `<article class="lt-summary-rule" data-ss-rule="${escape(rule.id)}"><div class="lt-summary-rule-heading"><button type="button" class="ui-icon-button ui-button--tertiary lt-summary-drag" data-ss-drag="${escape(rule.id)}" aria-label="拖动排序${escape(rule.name)}"><svg class="lt-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 7h8M8 12h8M8 17h8"/><circle cx="5" cy="7" r=".8"/><circle cx="5" cy="12" r=".8"/><circle cx="5" cy="17" r=".8"/></svg></button><span>${escape(rule.name)}</span>${switchControl(rule.enabled, 'toggle-rule', `${rule.enabled ? '停用' : '启用'}${rule.name}`, `data-id="${escape(rule.id)}"`)}</div><div class="lt-summary-rule-actions">${button(labels[rule.action] + (rule.enabled ? '中' : ''), 'cycle-rule', `data-id="${escape(rule.id)}" ${rule.action === 'replace' ? 'disabled' : ''}`)}${button('编辑', 'edit-rule', `data-id="${escape(rule.id)}"`)}${button('删除', 'delete-rule', `data-id="${escape(rule.id)}"`)}</div></article>`).join('')}</section>`;
  }
  function rule(s) {
    const item = s.ruleDraft;
    return `<form data-ss-form="rule" class="lt-stack">${field('正则名字', 'data-ss-field="rule" data-field="name"', item.name)}<label class="ui-field lt-stack"><span class="ui-field__label">动作</span><select class="ui-input" data-ss-field="rule" data-field="action">${Object.entries(labels).map(([value, name]) => `<option value="${value}" ${item.action === value ? 'selected' : ''}>${name}</option>`).join('')}</select></label>${field('正则表达式', 'data-ss-field="rule" data-field="pattern" spellcheck="false"', item.pattern, true)}<label class="ui-field lt-stack" data-ss-extract ${item.action === 'extract' ? '' : 'hidden'}><span class="ui-field__label">提取分组</span><input class="ui-input" type="number" min="0" step="1" data-ss-field="rule" data-field="captureGroup" value="${escape(item.captureGroup)}" aria-label="提取分组"></label><div data-ss-replace ${item.action === 'replace' ? '' : 'hidden'}>${field('替换文字', 'data-ss-field="rule" data-field="replacement"', item.replacement, true)}</div></form>`;
  }
  function patchStatus(s) {
    const interval = container.querySelector('[data-ss-narrative-interval]');
    if (interval && s.narrativeInterval) {
      interval.hidden = !Object.values(s.narrativeAutoSources).includes('event');
      const input = interval.querySelector('[data-ss-narrative-every]');
      const save = interval.querySelector('[data-ss-action=save-narrative-interval]');
      const raw = narrativeIntervalValue(s), value = parseNarrativeEvery(raw);
      const { every, batchSize } = s.narrativeInterval;
      const dirty = value !== every;
      if (input.value !== raw && !editingText) input.value = raw;
      input.disabled = s.status !== 'ready' || s.narrativeWriteBlocked || s.autoSaving;
      input.setAttribute('aria-invalid', String(value === null));
      save.disabled = input.disabled || !dirty || value === null;
      save.classList.toggle('lt-summary-interval-saved', !dirty);
      interval.querySelector('[data-ss-narrative-estimate]').textContent = value === null ? '请输入正整数。' : `每批 ${batchSize} 楼时，约每 ${BigInt(batchSize) * BigInt(value)} 楼更新一次。`;
    }
    const identityOption = container.querySelector('[data-ss-identity-option]'), identityCheckbox = container.querySelector('[data-ss-identity-references]');
    if (identityOption) identityOption.hidden = !s.draft?.trackingItemsEnabled && !s.draft?.trackingNpcsEnabled;
    if (identityCheckbox) { identityCheckbox.checked = s.draft?.trackingIdentityReferencesEnabled !== false; identityCheckbox.disabled = s.status !== 'ready' || !!s.autoSaving; }
    const slot = container.querySelector('[data-ss-message]');
    if (slot) { slot.textContent = s.error ? s.message : ''; slot.hidden = !s.error || !s.message; slot.className = 'lt-error'; slot.setAttribute('role', 'alert'); }
    const notice = container.querySelector('[data-ss-saved]');
    if (notice) { notice.hidden = savedUntil <= Date.now(); notice.textContent = notice.hidden ? '' : '已保存'; }
    if (s.status === 'ready') for (const control of container.querySelectorAll('[type=submit], [data-ss-action=save-library], [data-ss-action=save-rule], [data-ss-action=add-floor], [data-ss-action=remove-floor], [data-ss-action=delete-custom]')) control.disabled = !!s.autoSaving;
    for (const form of container.querySelectorAll('[data-ss-form=prompt]')) {
      const dirty = Object.hasOwn(s.promptDrafts, form.dataset.key);
      const p = form.querySelector('[data-ss-dirty]'); if (p) p.textContent = dirty ? '尚未保存' : '';
      const save = form.querySelector('[type=submit]'); if (save) save.disabled = !dirty || s.autoSaving;
    }
  }
  function contentKey(s, omitRules = false, omitMode = false, omitTracking = false, omitNarrative = false) {
    const draft = s.draft && { ...s.draft,
      ...(omitRules ? { summaryCleaning: null } : {}),
      ...(omitMode ? { generationMode: null } : {}),
      ...(omitTracking ? { trackingItemsEnabled: null, trackingNpcsEnabled: null, trackingIdentityReferencesEnabled: null } : {}) };
    return JSON.stringify([s.route, draft, s.trackingAvailability, omitNarrative ? null : s.narrativeAutoSources, omitNarrative ? null : s.narrativeWriteBlocked, s.excludedFloors, s.promptDrafts, s.customDrafts,
      s.chatLibraryIds, s.savedLibraryIds, s.libraryId, s.libraryName, s.libraryNameDraft, s.restoreLegacyLibrary,
      s.libraryDraft, s.libraryOpen, s.librarySelection, s.libraryMulti,
      s.ruleDraft, s.ruleId, s.quickOpen]);
  }
  function patchLightChange(s) {
    const before = renderedSnapshot;
    if (!before || before.route !== s.route || before.status !== 'ready' || s.status !== 'ready') return false;
    if (contentKey(before) === contentKey(s)) { patchStatus(s); return true; }
    if (s.route === 'settings' && contentKey(before, false, false, false, true) === contentKey(s, false, false, false, true)) {
      for (const [kind] of narrativeOptions) {
        const toggle = container.querySelector(`[data-ss-action=toggle-narrative][data-kind=${kind}]`);
        if (!toggle) return false;
        toggle.setAttribute('aria-checked', String(s.narrativeAutoSources[kind] === 'event'));
        toggle.disabled = s.narrativeWriteBlocked === true;
      }
      patchStatus(s); return true;
    }
    if (s.route === 'cleaning' && contentKey(before, true) === contentKey(s, true)) {
      const oldRules = before.draft.summaryCleaning.rules, rules = s.draft.summaryCleaning.rules;
      const shape = list => JSON.stringify(list.map(({ enabled, action, ...rest }) => rest));
      if (shape(oldRules) !== shape(rules)) return false;
      const rows = [...container.querySelectorAll('[data-ss-rule]')];
      if (rows.length !== rules.length) return false;
      for (let i = 0; i < rules.length; i++) {
        const item = rules[i], row = rows[i];
        if (row.dataset.ssRule !== item.id) return false;
        const toggle = row.querySelector('[data-ss-action=toggle-rule]');
        toggle.setAttribute('aria-checked', String(item.enabled));
        toggle.setAttribute('aria-label', `${item.enabled ? '停用' : '启用'}${item.name}`);
        const action = row.querySelector('[data-ss-action=cycle-rule]');
        action.textContent = labels[item.action] + (item.enabled ? '中' : '');
        action.disabled = item.action === 'replace';
      }
      patchStatus(s); return true;
    }
    if (s.route === 'settings' && contentKey(before, false, false, true) === contentKey(s, false, false, true)) {
      for (const [key, , unavailable] of trackingOptions) {
        const toggle = container.querySelector(`[data-ss-action=toggle-tracking][data-key=${key}]`);
        if (!toggle) return false;
        toggle.setAttribute('aria-checked', String(s.draft[key] === true));
        toggle.disabled = s.trackingAvailability?.[key] === false && s.draft[key] !== true;
        const hint = container.querySelector(`[data-ss-tracking-hint=${key}]`);
        if (hint) {
          hint.hidden = s.trackingAvailability?.[key] !== false;
          hint.textContent = unavailable + (s.draft[key] === true ? '，可取消同步' : '');
        }
      }
      patchStatus(s); return true;
    }
    if (s.route === 'settings' && contentKey(before, false, true) === contentKey(s, false, true)) {
      const main = container.querySelector('.lt-main'), scroll = main.scrollTop;
      const fragment = container.ownerDocument.createElement('div'); fragment.innerHTML = settings(s);
      const oldModes = container.querySelector('.lt-summary-modes');
      const oldPrompts = container.querySelector('.lt-summary-prompt-group')?.parentElement;
      const prompts = fragment.querySelector('.lt-summary-prompt-group')?.parentElement;
      if (!oldModes || !oldPrompts || !prompts) return false;
      remember();
      for (const radio of oldModes.querySelectorAll('input[name=summary-mode]')) radio.checked = radio.value === s.draft.generationMode;
      oldModes.querySelector('.lt-meta').textContent = SUMMARY_MODE_DESCRIPTIONS[s.draft.generationMode];
      oldPrompts.replaceWith(prompts);
      main.scrollTop = scroll; patchStatus(s); return true;
    }
    return false;
  }
  function render(snapshot=controller.inspect()) {
    if (disposed) return;
    const s = latest=snapshot; observeSaved(s);
    if (composing) { pendingRender = true; return; }
    if (!editingText && patchLightChange(s)) { renderedSnapshot=s; return; }
    const currentScroll = container.querySelector('.lt-main')?.scrollTop;
    remember(false);
    const previousRoute = renderedRoute;
    if (editingText) { patchStatus(s); return; }
    const active = container.ownerDocument?.activeElement ?? container.getRootNode()?.activeElement;
    const focused = container.getRootNode()?.activeElement ?? active;
    const focusData = focused && container.contains(focused) ? { field: focused.dataset.ssField, key: focused.dataset.key, id: focused.dataset.id, subfield: focused.dataset.field, action: focused.dataset.ssAction, chatLibrary: focused.dataset.ssChatLibrary } : null;
    const selection = focused?.selectionStart != null ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    const titles = { settings: '事件总结设置', library: '事件词库', 'library-preview': '预览给 AI 的词表',
      'library-edit': s.libraryName, 'library-name': s.libraryId ? '编辑词库' : '新建词库', cleaning: '总结文本清洗',
      rule: s.ruleId ? '编辑清洗规则' : '新建清洗规则' };
    const title = escape(titles[s.route]);
    const pages = { settings, library, 'library-preview': libraryPreview, 'library-edit': libraryEditor, 'library-name': libraryName, cleaning, rule };
    const locked = s.status !== 'ready';
    const content = s.draft ? pages[s.route](s) : `<p class="lt-status">${s.status === 'loading' ? '正在读取设置…' : '设置暂不可用。'}</p>`;
    const selectionDirty = s.route === 'library' && (s.chatLibraryIds.length !== s.savedLibraryIds.length || s.chatLibraryIds.some(id => !s.savedLibraryIds.includes(id)));
    const footerActions = {
      library: [button('取消', 'cancel-chat-libraries', selectionDirty ? '' : 'disabled', true), saveAction('保存', 'save-chat-libraries', !selectionDirty)],
      'library-edit': [button('取消', 'cancel-library-edit', '', true), saveAction('保存词库', 'save-library')],
      'library-name': [button('取消', 'cancel-library-edit', '', true), saveAction('完成', 'apply-library-name')],
      rule: [button('取消', 'cancel-rule'), saveAction('保存', 'save-rule')],
    }[s.route];
    replacePageMarkup(container,`<section class="lantai lt-summary-settings ui-workspace ui-graphic-controls" data-ui-theme="${surfaceTheme(container)}" data-memory-settings="event" aria-label="${title}"><header class="lt-header ui-header ui-header--centered">${icon('back', '返回', 'back')}<h1 class="ui-page-title">${title}</h1>${icon('close', '关闭兰台本末', 'close')}</header><main class="lt-main ui-main" tabindex="-1">${content}<p data-ss-message role="${s.error ? 'alert' : 'status'}" class="${s.error ? 'lt-error' : 'lt-status'}" ${s.error && s.message ? '' : 'hidden'}>${s.error ? escape(s.message) : ''}</p>${s.status === 'error' || s.status === 'unconfirmed' ? button('重新读取已保存设置', 'read', '', true) : ''}</main><footer class="lt-footer ui-action-footer" ${footerActions ? '' : 'hidden'}>${footerActions ? `<div class="lt-summary-editor-actions">${footerActions.join('')}</div>` : ''}</footer></section>`);
    if (locked) for (const control of container.querySelectorAll('main input,main textarea,main select,main button,footer button')) control.disabled = true;
    for (const definition of container.querySelectorAll('[data-ss-word-definition]')) fitWordDefinition(definition);
    const saved = container.ownerDocument.createElement('p'); saved.className = 'lt-saved lt-status'; saved.dataset.ssSaved = ''; saved.setAttribute('role', 'status'); saved.hidden = true;
    container.querySelector('.lt-main').after(saved); patchStatus(s);
    const reload = container.querySelector('[data-ss-action=read]'); if (reload) reload.disabled = ['saving', 'loading'].includes(s.status);
    renderedSnapshot=s; renderedRoute = s.route; container.querySelector('.lt-main').scrollTop = s.route === previousRoute && currentScroll != null ? currentScroll : s.scroll[s.route] ?? 0;
    if (focusData && s.route === previousRoute) {
      const controls = [...container.querySelectorAll('input,textarea,select,button')];
      const next = controls.find(node => focusData.chatLibrary ? node.dataset.ssChatLibrary === focusData.chatLibrary : focusData.field ? node.dataset.ssField === focusData.field && node.dataset.key === focusData.key && node.dataset.id === focusData.id && node.dataset.field === focusData.subfield : focusData.action && node.dataset.ssAction === focusData.action && node.dataset.id === focusData.id && node.dataset.key === focusData.key);
      next?.focus({ preventScroll: true }); if (selection && next?.setSelectionRange) { try { next.setSelectionRange(...selection); } catch { /* Number fields do not have a caret API. */ } }
    }
    if (previousRoute && s.route !== previousRoute && s.route.startsWith('library')) {
      const target = s.route === 'library-name' ? container.querySelector('[data-ss-field=library-name]') : container.querySelector('.lt-main');
      target?.focus({ preventScroll: true });
    }
  }
  function fitWordDefinition(target) {
    if (!target?.hasAttribute?.('data-ss-word-definition')) return;
    const style = container.ownerDocument.defaultView?.getComputedStyle?.(target);
    const min = Number.parseFloat(style?.minHeight) || 96;
    const max = Number.parseFloat(style?.maxHeight) || 224;
    target.style.height = '0px';
    target.style.height = `${Math.min(max, Math.max(min, (target.scrollHeight || 0) + 2))}px`;
  }
  function write(target) {
    if (composing || !target.dataset.ssField) return;
    editingText = true;
    try {
      const type = target.dataset.ssField;
      if (type === 'prompt') controller.editPrompt(target.dataset.key, target.value);
      if (type === 'custom') controller.editCustom(target.dataset.id, target.dataset.field, target.value);
      if (type === 'word') controller.editWord(target.dataset.id, target.dataset.field, target.value);
      if (type === 'library-name') controller.editLibraryName(target.value);
      if (type === 'rule') controller.editRule(target.dataset.field, target.value);
      if (type === 'narrative-every') controller.editNarrativeInterval(target.value);
    } finally { editingText = false; }
    if (target.dataset.ssField === 'rule' && target.dataset.field === 'action') {
      container.querySelector('[data-ss-extract]').hidden = target.value !== 'extract'; container.querySelector('[data-ss-replace]').hidden = target.value !== 'replace';
    }
  }
  function input(event) { fitWordDefinition(event.target); if (!event.isComposing) write(event.target); }
  function change(event) { const t = event.target; if (t.hasAttribute('data-ss-identity-references')) controller.setIdentityReferences(t.checked); else if (t.name === 'summary-mode') controller.setMode(t.value); else if (t.hasAttribute('data-ss-chat-library')) controller.selectChatLibrary(t.dataset.ssChatLibrary, t.checked); else if (t.hasAttribute('data-ss-word-select')) controller.selectWord(t.dataset.ssWordSelect, t.checked); else write(t); }
  function submit(event) { event.preventDefault(); if (composing) return; const form = event.target; if (form.dataset.ssForm === 'prompt') controller.savePrompt(form.dataset.key); if (form.dataset.ssForm === 'custom') controller.saveCustom(form.dataset.id); if (form.dataset.ssForm === 'rule') controller.saveRule(); if (form.dataset.ssForm === 'library-name') controller.applyLibraryName(); }
  function click(event) {
    const b = event.target.closest('button[data-ss-action]'); if (!b || b.disabled) return;
    const a = b.dataset.ssAction, id = b.dataset.id, key = b.dataset.key, s = state();
    const actions = { back: () => controller.back(), close: () => controller.close(), read: () => controller.read(), cleaning: () => controller.navigate('cleaning'), library: () => controller.navigate('library'),
      'preview-chat-libraries': () => controller.previewChatLibraries(), 'cancel-chat-libraries': () => controller.cancelChatLibraries(), 'save-chat-libraries': () => controller.saveChatLibraries(),
      'open-library': () => controller.openLibrary(id), 'edit-library-name': () => controller.beginLibraryName(), 'apply-library-name': () => controller.applyLibraryName(),
      'cancel-library-edit': () => controller.back(),
      'toggle-tracking': () => controller.toggleTracking(key),
      'toggle-narrative': () => controller.toggleNarrative(b.dataset.kind),
      'save-narrative-interval': () => controller.saveNarrativeInterval(),
      'restore-prompt': () => controller.restorePrompt(key), 'cancel-prompt': () => controller.cancelPrompt(key), 'new-custom': () => controller.newCustom(), 'cancel-custom': () => controller.cancelCustom(id), 'delete-custom': () => controller.deleteCustom(id),
      'open-word': () => controller.openWord(id), 'new-word': () => controller.newWord(), 'word-enabled': () => controller.editWord(id, 'enabled', !s.libraryDraft.find(word => word.id === id).enabled),
      'move-word-up': () => controller.moveWord(id, -1), 'move-word-down': () => controller.moveWord(id, 1), 'delete-word': () => controller.deleteWords([id]), 'restore-words': () => controller.restoreWords(), 'multi-words': () => controller.toggleWordMulti(),
      'enable-words': () => controller.toggleSelectedWords(true), 'disable-words': () => controller.toggleSelectedWords(false), 'delete-words': () => controller.deleteWords(s.librarySelection), 'save-library': () => controller.saveLibrary(),
      quick: () => controller.toggleQuick(), shortcut: () => controller.addShortcut(Number(b.dataset.index)), 'new-rule': () => controller.beginRule(), 'edit-rule': () => controller.beginRule(id), 'toggle-rule': () => controller.toggleRule(id),
      'cycle-rule': () => controller.cycleRule(id), 'delete-rule': () => controller.deleteRule(id), 'cancel-rule': () => controller.cancelRule(), 'save-rule': () => controller.saveRule(),
      'remove-floor': () => controller.removeFloor(Number(b.dataset.floor)), 'add-floor': async () => { const input = container.querySelector('[data-ss-floor]'); const value = input.value; if (await controller.addFloor(value)) { const next = container.querySelector('[data-ss-floor]'); if (next) next.value = ''; } } };
    actions[a]?.();
  }
  function toggle(event) { if (event.target.dataset.ssOpen) controller.setOpen(event.target.dataset.ssOpen, event.target.open); }
  function pointerDown(event) { const handle = event.target.closest('[data-ss-drag]'); if (!handle || event.button !== 0 || handle.disabled) return; event.preventDefault(); dragging = { node: handle.closest('[data-ss-rule]'), handle, pointerId: event.pointerId }; dragging.node.classList.add('is-dragging'); handle.setPointerCapture(event.pointerId); }
  function pointerMove(event) { if (!dragging || dragging.pointerId !== event.pointerId) return; event.preventDefault(); const list = container.querySelector('[data-ss-rules]'); const next = [...list.children].filter(row => row !== dragging.node).find(row => { const rect = row.getBoundingClientRect(); return event.clientY < rect.top + rect.height / 2; }) ?? null; if (dragging.node.nextElementSibling !== next) list.insertBefore(dragging.node, next); }
  function pointerUp(event) { if (!dragging || dragging.pointerId !== event.pointerId) return; const ids = [...container.querySelector('[data-ss-rules]').children].map(row => row.dataset.ssRule); if (dragging.handle.hasPointerCapture(event.pointerId)) dragging.handle.releasePointerCapture(event.pointerId); dragging = null; controller.reorderRules(ids); }
  function pointerCancel(event) { if (!dragging || dragging.pointerId !== event.pointerId) return; dragging = null; render(); }
  function keydown(event) { const h = event.target.closest('[data-ss-drag]'); if (!h || !['ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); const ids = state().draft.summaryCleaning.rules.map(rule => rule.id), i = ids.indexOf(h.dataset.ssDrag), to = i + (event.key === 'ArrowUp' ? -1 : 1); if (to < 0 || to >= ids.length) return; [ids[i], ids[to]] = [ids[to], ids[i]]; controller.reorderRules(ids); }
  const startComposition = () => { composing = true; };
  const endComposition = event => { composing = false; fitWordDefinition(event.target); write(event.target); if (pendingRender) { pendingRender = false; render(); } };
  function keydownSettings(event) {
    if (event.key === 'Enter' && !event.isComposing && event.target.hasAttribute('data-ss-narrative-every')) {
      event.preventDefault();
      controller.saveNarrativeInterval();
    } else keydown(event);
  }
  const events = { input, change, submit, click, toggle, pointerdown: pointerDown, pointermove: pointerMove, pointerup: pointerUp, pointercancel: pointerCancel, keydown: keydownSettings, compositionstart: startComposition, compositionend: endComposition };
  for (const [name, handler] of Object.entries(events)) container.addEventListener(name, handler, name === 'toggle');
  const off = controller.subscribe(render); render();
  return Object.freeze({ dispose() { if (disposed) return; remember(); disposed = true; clearSaved(); off(); for (const [name, handler] of Object.entries(events)) container.removeEventListener(name, handler, name === 'toggle'); } });
}
