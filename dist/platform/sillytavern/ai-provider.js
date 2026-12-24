import {beginGenerationRequest} from './generation-diagnostic.js';
import { AiProviderError, assertAiCurrent, freezeAiConfig, assertMaxOutputTokens } from '../../shared/ai/provider.js';
import { getSillyTavernContext } from './context.js';
export const PROXY_SOURCES = Object.freeze(['claude', 'openai', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot']);

export function mainSnapshot(context) {
  // Compare only non-secret routing/model fields; never copy the full settings.
  if (typeof context?.getLantaiMainIdentity === 'function') return context.getLantaiMainIdentity();
  const allowed = new Set(['model', 'type', 'chat_completion_source', 'custom_url', 'reverse_proxy',
    ...['openai', 'claude', 'google', 'vertexai', 'openrouter', 'ai21', 'mistralai', 'custom', 'cohere', 'perplexity', 'groq', 'siliconflow', 'minimax', 'electronhub', 'chutes', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'cometapi', 'moonshot', 'fireworks', 'azure_openai', 'zai', 'workers_ai', 'generic', 'mancer', 'togetherai', 'infermaticai', 'dreamgen', 'vllm', 'aphrodite', 'ollama', 'featherless', 'tabby', 'llamacpp'].map(name => `${name}_model`)]);
  const models = settings => Object.fromEntries(Object.keys(settings ?? {})
    .filter(key => allowed.has(key)).sort().map(key => {
      const value = settings[key];
      if (value !== undefined && value !== null && typeof value !== 'string') throw new AiProviderError('unavailable');
      return [key, value];
    }));
  const mainApi = context?.mainApi;
  if (mainApi === 'openai' && typeof context.getChatCompletionModel === 'function') {
    const settings = context.chatCompletionSettings;
    const source = settings?.chat_completion_source;
    const identity = { mainApi, source,
      model: context.getChatCompletionModel(), customUrl: source === 'custom' ? settings?.custom_url : null,
      reverseProxy: PROXY_SOURCES.includes(source) ? settings?.reverse_proxy : null,
      azureBase: source === 'azure_openai' ? settings?.azure_base_url : null,
      azureDeployment: source === 'azure_openai' ? settings?.azure_deployment_name : null,
      azureVersion: source === 'azure_openai' ? settings?.azure_api_version : null,
      vertexMode: source === 'vertexai' ? settings?.vertexai_auth_mode : null,
      vertexRegion: source === 'vertexai' ? settings?.vertexai_region : null,
      vertexProject: source === 'vertexai' ? settings?.vertexai_express_project_id : null };
    if (Object.keys(identity).some(key => identity[key] !== undefined && identity[key] !== null && typeof identity[key] !== 'string')) throw new AiProviderError('unavailable');
    return JSON.stringify(identity);
  }
  return JSON.stringify({ mainApi, chat: mainApi === 'openai' ? models(context?.chatCompletionSettings) : null,
    text: mainApi === 'textgenerationwebui' ? models(context?.textCompletionSettings) : null });
}

function readAssistantText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(block => {
    if (typeof block === 'string') return block;
    if (block?.type === 'text' && typeof block.text === 'string') return block.text;
    return '';
  }).join('');
  return '';
}

function completionLimit(config, limit) {
  if (limit === undefined) return {};
  const officialGpt = new URL(config.endpoint).origin === 'https://api.openai.com'
    && /^gpt-[56](?:[.-][a-z0-9]+)*$/i.test(config.model);
  return officialGpt ? { max_completion_tokens: limit } : { max_tokens: limit };
}

function observeModel(observer, value, authorization = null) {
  if (!observer) return;
  const privateKey = authorization ? JSON.parse(authorization).Authorization.slice('Bearer '.length) : null;
  const safe = typeof value==='string' && /^[a-z0-9][a-z0-9._:/@+-]{0,127}$/i.test(value) && !value.includes('://')
    && (!privateKey || !value.includes(privateKey));
  try { observer(safe ? value : null); } catch { /* Optional observation. */ }
}

// The same pure preparation can drive a prompt preview and actual sending.
// mainApi=null denotes the plugin chat transport; no credentials are included.
export function prepareSillyTavernAiRequest({ task, messages, jsonSchema = null, mainApi = null }) {
  if (typeof task !== 'string' || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(task)
    || !Array.isArray(messages) || !messages.length
    || messages.some(message => !message || !['system', 'user', 'assistant'].includes(message.role)
      || typeof message.content !== 'string')) throw new AiProviderError('request');
  const prepared = [{ role: 'system', content: `[LANTAI_BACKGROUND_TASK:${task}]\nReturn only the requested result.` },
    ...messages.map(({ role, content }) => ({ role, content }))];
  const chatApi = mainApi === null || mainApi === 'openai';
  if (!chatApi && jsonSchema) prepared.unshift({ role: 'system',
    content: `Return strict JSON matching this schema: ${JSON.stringify(jsonSchema.value)}` });
  return { messages: prepared, prompt: chatApi ? prepared
    : prepared.map(({ role, content }) => `[${role}]\n${content}`).join('\n\n'),
  jsonSchema: chatApi && jsonSchema ? { ...jsonSchema, ...(mainApi === 'openai' ? { returnInvalid: true } : {}) } : null };
}

// Interpret explicit host signals without forwarding response text or exceptions.
function hostFailureCode(error) {
  const message = (typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : '').trim();
  const status = error?.status ?? error?.response?.status ?? Number(/^Got response status (\d{3})$/.exec(message)?.[1]);
  const code = error?.code ?? error?.cause?.code;
  if (code === 'insufficient_quota' || error?.quota_error === true || message === 'insufficient_quota') return status === 429 ? 'quota_429' : 'quota';
  if (status === 401 || status === 403) return 'authentication';
  if (status === 404) return 'endpoint';
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504) return 'timeout';
  if (code === 'ECONNRESET' || error?.errno === 'ECONNRESET') return 'connection_lost';
  if (/^(?:request to \S+ failed, reason: )?socket hang up\.?$/i.test(message)) return 'socket_hang_up';
  if (error?.name === 'TimeoutError' || ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
    || /^(?:request timeout|gateway timeout)\.?$/i.test(message)) return 'timeout';
  if (/^too many requests\.?$/i.test(message)) return 'rate_limit';
  if (status === 502) return 'gateway_error';
}

const quotaFailure = result => result?.quota_error === true || result?.error?.code === 'insufficient_quota' || result?.error?.type === 'insufficient_quota';

function assertCompletionSuccess(result) {
  if (result?.error || result?.quota_error === true) {
    const code = hostFailureCode(result.error);
    if (quotaFailure(result)) throw new AiProviderError(['rate_limit','quota_429'].includes(code) ? 'quota_429' : 'quota');
    throw new AiProviderError(code ?? 'http');
  }
}

async function readStreamingCompletion(response, { signal, current, onResponseModel, authorization }) {
  if (/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(response.headers?.get('content-type') ?? '')) {
    const failure = await response.json();
    assertAiCurrent(signal, current);
    assertCompletionSuccess(failure);
    throw new AiProviderError('transport');
  }
  if (typeof response.body?.getReader !== 'function') throw new AiProviderError('transport');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const content = [];
  let buffer = '';
  let data = [];
  let observedModel = false;
  let stopped = false;
  let ended = false;

  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    // Full source validation can snapshot the chat. Check only cancellation
    // while reading chunks, then validate before exposing model data or text.
    readStream: for (;;) {
      assertAiCurrent(signal);
      let chunk;
      try { chunk = await reader.read(); }
      catch (error) { throw new AiProviderError(hostFailureCode(error) ?? 'stream_incomplete'); }
      assertAiCurrent(signal);
      ended = chunk.done;
      buffer += decoder.decode(chunk.value, { stream: !ended });
      const lineBreak = /\r\n|[\r\n]/g;
      let lineStart = 0;
      for (let match; (match = lineBreak.exec(buffer));) {
        // Keep a trailing CR until the next chunk so split CRLF is one newline.
        if (!ended && match[0] === '\r' && lineBreak.lastIndex === buffer.length) break;
        const line = buffer.slice(lineStart, match.index);
        lineStart = lineBreak.lastIndex;
        if (line === 'data' || line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
          continue;
        }
        if (line || !data.length) continue;
        const event = data.join('\n').trim();
        data = [];
        if (!event) continue;
        if (event === '[DONE]') break readStream;
        const result = JSON.parse(event);
        assertCompletionSuccess(result);
        if (onResponseModel && !observedModel && typeof result?.model === 'string') {
          assertAiCurrent(signal, current);
          observedModel = true;
          observeModel(onResponseModel, result.model, authorization);
        }
        const choice = result?.choices?.[0];
        const reason = choice?.finish_reason;
        if (reason === 'length') throw new AiProviderError('output_limit');
        if (reason != null && reason !== 'stop') throw new AiProviderError('http');
        const text = readAssistantText(choice?.delta?.content);
        if (stopped && text) throw new AiProviderError('transport');
        if (text) content.push(text);
        if (reason === 'stop') stopped = true;
      }
      buffer = buffer.slice(lineStart);
      if (ended) {
        if (stopped && !buffer && !data.length) break;
        throw new AiProviderError('stream_incomplete');
      }
    }
    if (onResponseModel && !observedModel) {
      assertAiCurrent(signal, current);
      observeModel(onResponseModel, null, authorization);
    }
    return content.join('');
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

// Host calls and private backend routes live only in this platform adapter.
export function createSillyTavernAiTransport({ getContext = getSillyTavernContext, fetchImpl = globalThis.fetch, resolveCredential, captureCredential } = {}) {
    async function generate({ config: configured, task, taskGroup, messages, jsonSchema = null, signal, isCurrent = () => true, maxTokens, maxOutputTokens, onDispatch, onResponseModel }, execution=null) {
      if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 128)) throw new AiProviderError('request');
      assertMaxOutputTokens(maxOutputTokens);
      if (maxTokens !== undefined && maxOutputTokens !== undefined) throw new AiProviderError('request');
      const outputLimit = maxOutputTokens ?? maxTokens;
      const config = freezeAiConfig(configured);
      assertAiCurrent(signal, isCurrent);
      let context;
      try { context = getContext(); } catch { throw new AiProviderError('unavailable'); }
      const main = config.source === 'sillytavern';
      if (!context || (main && (typeof context.generateRaw !== 'function'
        || !['openai', 'kobold', 'koboldhorde', 'novel', 'textgenerationwebui'].includes(context.mainApi)
        || !context.onlineStatus || context.onlineStatus === 'no_connection'))
        || (!main && (typeof fetchImpl !== 'function' || typeof context.getRequestHeaders !== 'function' || typeof resolveCredential !== 'function'))) {
        throw new AiProviderError('unavailable');
      }
      const snapshot = main ? mainSnapshot(context) : null;
      if(execution&&main&&snapshot!==execution.mainIdentity)throw new AiProviderError('stale');
      const credentialCurrent=()=>{try{return !execution?.credential||typeof execution.credential.resolve()==='string';}catch{return false;}};
      const current = () => {
        if (isCurrent() !== true) return false;
        if (!credentialCurrent())return false;
        if (!main) return true;
        const latest = getContext();
        return Boolean(latest?.onlineStatus && latest.onlineStatus !== 'no_connection' && mainSnapshot(latest) === snapshot);
      };
      const finishDiagnostic=beginGenerationRequest(main?'raw':'independent',taskGroup);
      let diagnosticStatus='failed';
      try {
        assertAiCurrent(signal, current);
        const prepared = prepareSillyTavernAiRequest({ task, messages, jsonSchema, mainApi: main ? context.mainApi : null });
        let text;
        if (main) {
          // generateRaw has no per-call abort option. Ignore late responses;
          // do not stop the user's independent foreground generation.
          // Current ST silently produces {} for non-chat schema extraction;
          // use the raw text path there. Chat invalid text must survive intact
          // rather than being replaced with {} by host extraction.
          if (onDispatch) {
            try {
              const model = context.mainApi === 'openai' && typeof context.getChatCompletionModel === 'function'
                ? context.getChatCompletionModel() : null;
              observeModel(value=>onDispatch({model:value}),model);
            } catch { /* Optional observation. */ }
          }
          text = await context.generateRaw({ prompt: prepared.prompt, api: context.mainApi, jsonSchema: prepared.jsonSchema,
            trimNames: false, quietToLoud: false, instructOverride: false, ...(outputLimit === undefined ? {} : { responseLength: outputLimit }) });
        } else {
          let key;
          try { key = execution?.credential?execution.credential.resolve():resolveCredential(config, { taskGroup }); } catch { throw new AiProviderError('configuration'); }
          if (typeof key !== 'string' || !key.trim() || key.length > 8192 || /[\u0000-\u001f\u007f-\u009f]/.test(key)) throw new AiProviderError('configuration');
          const authorization = JSON.stringify({ Authorization: `Bearer ${key}` });
          key = null;
          const stream = (task.startsWith('event.summary.') && config.eventSummaryStream === true)
            || (task === 'worldDynamics.generate' && config.worldDynamicsStream === true);
          const body = JSON.stringify({ chat_completion_source: 'custom', custom_url: config.endpoint,
            model: config.model, secret_id: `lantai-benmo:plugin-owned:${config.credentialId}`, custom_include_headers: authorization,
            messages: prepared.messages, json_schema: jsonSchema ?? undefined, stream, ...completionLimit(config, outputLimit) });
          const headers = context.getRequestHeaders();
          assertAiCurrent(signal, current);
          if(onDispatch)observeModel(value=>onDispatch({model:value}),config.model,authorization);
          const response = await fetchImpl('/api/backends/chat-completions/generate', {
            method: 'POST', headers, signal, body,
          });
          assertAiCurrent(signal, current);
          if (!response?.ok) {
            const code = hostFailureCode(response);
            if (code && code !== 'rate_limit' && code !== 'gateway_error') throw new AiProviderError(code);
            let failure;
            try { failure = await response?.json(); } catch { /* HTTP status is still authoritative. */ }
            if (quotaFailure(failure)) throw new AiProviderError(code === 'rate_limit' ? 'quota_429' : 'quota');
            throw new AiProviderError(code === 'rate_limit' ? code : hostFailureCode(failure?.error) ?? code ?? 'http');
          }
          if (stream) {
            text = await readStreamingCompletion(response, { signal, current, onResponseModel, authorization });
          } else {
            const result = await response.json();
            assertAiCurrent(signal, current);
            assertCompletionSuccess(result);
            observeModel(onResponseModel,result?.model,authorization);
            if (result?.choices?.[0]?.finish_reason === 'length') throw new AiProviderError('output_limit');
            text = readAssistantText(result?.choices?.[0]?.message?.content);
          }
        }
        assertAiCurrent(signal, current);
        if (typeof text !== 'string' || !text.trim()) throw new AiProviderError('empty_output');
        diagnosticStatus='success';
        return text;
      } catch (error) {
        if(signal?.aborted)diagnosticStatus='cancelled';
        assertAiCurrent(signal, current);
        throw new AiProviderError(error instanceof AiProviderError ? error.code : hostFailureCode(error) ?? 'transport');
      } finally {
        try{finishDiagnostic(diagnosticStatus);}catch{/* Diagnostics cannot affect generation. */}
      }
    }
  return Object.freeze({generate,
    captureSession(configured,{taskGroup}={}) {
      const config=freezeAiConfig(configured),main=config.source==='sillytavern';
      let active=true;
      const execution=main?{mainIdentity:mainSnapshot(getContext())}:{credential:captureCredential?.(config,{taskGroup})};
      if(!main&&typeof execution.credential?.resolve!=='function')throw new AiProviderError('capability');
      if(!main)execution.credential.resolve();
      // Keep the original route for every stage. Native ST settings are checked
      // at stage boundaries and during requests; only Lantai configuration is frozen.
      const isCurrent=()=>{try{return active&&(main?mainSnapshot(getContext())===execution.mainIdentity:typeof execution.credential.resolve()==='string');}catch{return false;}};
      return Object.freeze({isCurrent,generate:args=>{if(!active)throw new AiProviderError('stale');return generate({...args,config,isCurrent:()=>isCurrent()&&args.isCurrent()},execution);},dispose(){active=false;execution.credential?.dispose?.();}});
    },
  });
}
